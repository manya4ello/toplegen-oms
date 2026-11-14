/**
 * AuthService rules that only a real database can prove: what a transaction
 * rolls back, which rows a write fence refuses after admission, and what a
 * concurrent writer can change between a read and a write.
 */
import { createHash, randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { hashPassword, cloneDefaultAuthRoles } from './auth.seed';
import { AuthService } from './auth.service';
import type { AuthUser } from './auth.types';
import { seedRecoveryCredentials } from '../../test/helpers/recovery-credentials';

jest.setTimeout(90_000);

const testPostgresUrl = process.env.TEST_POSTGRES_URL;
const describePostgres =
  process.env.AUTH_SERVICE_PG_TESTS === 'true' && testPostgresUrl
    ? describe
    : describe.skip;

const PASSWORD = 'Correct-password-for-fixture-1';
const NEW_PASSWORD = 'New-password-for-reset-fixture-1';
const USER_NOT_FOUND = 'User not found';
const INVALID_LINK = 'Invalid or expired reset link';

describePostgres('AuthService on PostgreSQL', () => {
  const passwordHash = hashPassword(PASSWORD);
  let db: PrismaClient;
  let service: AuthService;
  let tenantId: string;
  let actor: AuthUser;
  /** Runs inside the offboarding transaction, after the service admitted the request. */
  let afterAdmission: (tx: PrismaClient) => Promise<unknown>;
  let mutationClient: (tx: unknown) => unknown;

  function buildService(prisma: unknown) {
    return new AuthService(
      prisma as never,
      { recordEvent: jest.fn().mockResolvedValue(undefined) } as never,
      {
        getTenant: jest.fn().mockRejectedValue(new Error('no tenant')),
      } as never,
      {
        getTenantId: () => tenantId,
        getScopedTenantId: () => tenantId,
      } as never,
      {
        check: jest.fn().mockResolvedValue({ locked: false, failures: 0 }),
        record: jest.fn().mockResolvedValue(undefined),
      } as never,
      { issue: () => 'claim-code' } as never,
      undefined,
      { isSingleCompany: false, assertTenantAllowed: jest.fn() } as never,
      {
        offboardAuthorizedUser: async (
          _actor: unknown,
          _userId: string,
          mutation?: (tx: unknown) => Promise<void>,
        ) => {
          await db.$transaction(async (tx) => {
            await afterAdmission(tx as never);
            await mutation?.(mutationClient(tx));
          });
          return { personalConnectors: 0, revokedGrants: 0 };
        },
      } as never,
    );
  }

  async function employee(overrides: Record<string, unknown> = {}) {
    const id = randomUUID();
    return db.authUser.create({
      data: {
        id,
        tenantId,
        login: `user-${id}`,
        email: `${id}@example.test`,
        displayName: 'Synthetic employee',
        passwordHash,
        rolesJson: ['sales_manager'],
        ...overrides,
      },
    });
  }

  const row = (id: string) => db.authUser.findUnique({ where: { id } });
  const credentialsOf = async (id: string) => {
    const current = await db.authUser.findUniqueOrThrow({ where: { id } });
    return {
      passwordHash: current.passwordHash,
      authorizationEpoch: current.authorizationEpoch,
      lastLoginAt: current.lastLoginAt,
      updatedAt: current.updatedAt,
    };
  };
  const moveToAnotherTenant = (tx: PrismaClient, id: string) =>
    tx.authUser.update({
      where: { id },
      data: { tenantId: `moved-${randomUUID()}` },
    });
  const removeRow = (tx: PrismaClient, id: string) =>
    tx.authUser.delete({ where: { id } });

  beforeAll(async () => {
    process.env.AUTH_SESSION_SECRET =
      'synthetic-auth-service-pg-session-secret';
    db = new PrismaClient({
      datasources: { db: { url: testPostgresUrl } },
      transactionOptions: { maxWait: 30_000, timeout: 30_000 },
    });
    await db.$connect();
    Object.defineProperty(db, 'connectionEnabled', { value: true });
    await db.authRole.createMany({
      data: cloneDefaultAuthRoles().map((role) => ({
        code: role.code,
        tenantId: 'default',
        displayName: role.displayName,
        description: role.description,
        permissionsJson: role.permissions,
        isSystem: role.isSystem,
      })),
    });
  });

  afterAll(async () => {
    await db?.$disconnect();
  });

  beforeEach(() => {
    tenantId = `tenant-${randomUUID()}`;
    actor = {
      id: randomUUID(),
      tenantId,
      login: 'actor',
      displayName: 'Actor',
      roles: ['system_admin'],
      permissions: ['admin.write'],
    } as AuthUser;
    afterAdmission = async () => undefined;
    mutationClient = (tx) => tx;
    service = buildService(db);
  });

  afterEach(() => jest.restoreAllMocks());

  describe('writes are fenced by tenant after admission', () => {
    const lateChanges = [
      ['moved to another tenant', moveToAnotherTenant],
      ['removed', removeRow],
    ] as const;

    describe.each(lateChanges)('when the user was %s', (_label, change) => {
      it('leaves the row alone when a role change only adds permissions', async () => {
        const user = await employee();
        await service.reloadFromDb();
        await change(db, user.id);
        const before = await row(user.id);

        await expect(
          service.updateUserRoles(
            user.id,
            { roles: ['sales_manager', 'logistician'] },
            actor,
          ),
        ).rejects.toThrow(USER_NOT_FOUND);

        await expect(row(user.id)).resolves.toEqual(before);
      });

      it('leaves the row alone when a role change revokes permissions', async () => {
        const user = await employee();
        await service.reloadFromDb();
        await change(db, user.id);
        const before = await row(user.id);

        await expect(
          service.updateUserRoles(user.id, { roles: ['logistician'] }, actor),
        ).rejects.toThrow(USER_NOT_FOUND);

        await expect(row(user.id)).resolves.toEqual(before);
      });

      it.each([
        ['adds', ['dashboard.read', 'companies.read']],
        ['revokes', []],
      ])(
        'rolls back the role when a permission change that %s cannot reach the user',
        async (_kind, permissions) => {
          const code = `role-${randomUUID()}`;
          await db.authRole.create({
            data: {
              code,
              tenantId,
              displayName: code,
              description: 'Test',
              permissionsJson: ['dashboard.read'],
              isSystem: false,
            },
          });
          const user = await employee({ rolesJson: [code] });
          await service.reloadFromDb();
          await change(db, user.id);
          const before = await row(user.id);

          await expect(
            service.updateRolePermissions(
              code,
              { permissions } as never,
              actor,
            ),
          ).rejects.toThrow(USER_NOT_FOUND);

          await expect(row(user.id)).resolves.toEqual(before);
          await expect(
            db.authRole.findUnique({ where: { code } }),
          ).resolves.toMatchObject({
            permissionsJson: ['dashboard.read'],
          });
        },
      );

      it('does not deactivate the row', async () => {
        const user = await employee();
        await service.reloadFromDb();
        afterAdmission = (tx) => change(tx, user.id);

        await expect(
          service.setUserActive(user.id, { isActive: false }, actor),
        ).rejects.toThrow(USER_NOT_FOUND);

        // A removal inside this transaction rolls back with the refusal.
        await expect(row(user.id)).resolves.toMatchObject({
          isActive: true,
          authorizationEpoch: 0,
        });
      });

      it('does not delete a row changed after the delete was admitted', async () => {
        const user = await employee();
        await service.reloadFromDb();
        afterAdmission = (tx) => change(tx, user.id);

        await expect(service.deleteUser(user.id, actor)).rejects.toThrow(
          USER_NOT_FOUND,
        );

        // Everything in the refused transaction rolls back, the late change included.
        await expect(
          db.authUser.count({ where: { id: user.id } }),
        ).resolves.toBe(1);
      });
    });

    it('does not touch a user moved after admission when history turns the delete into a deactivation', async () => {
      const user = await employee();
      await service.reloadFromDb();
      afterAdmission = (tx) => moveToAnotherTenant(tx, user.id);
      // A move cascades to a real connector, so the history check sees it as already counted.
      mutationClient = (tx) =>
        new Proxy(tx as object, {
          get: (target, property) =>
            property === 'emailConnector'
              ? { count: async () => 1 }
              : Reflect.get(target, property),
        });

      await expect(service.deleteUser(user.id, actor)).rejects.toThrow(
        USER_NOT_FOUND,
      );

      await expect(row(user.id)).resolves.toMatchObject({
        isActive: true,
        authorizationEpoch: 0,
        passwordHash,
      });
    });

    it('writes through when nothing changed after admission', async () => {
      const added = await employee();
      const revoked = await employee();
      const deactivated = await employee();
      const deleted = await employee();
      await service.reloadFromDb();

      await service.updateUserRoles(
        added.id,
        { roles: ['sales_manager', 'logistician'] },
        actor,
      );
      await service.updateUserRoles(
        revoked.id,
        { roles: ['logistician'] },
        actor,
      );
      await service.setUserActive(deactivated.id, { isActive: false }, actor);
      await service.deleteUser(deleted.id, actor);

      await expect(row(added.id)).resolves.toMatchObject({
        rolesJson: ['sales_manager', 'logistician'],
        authorizationEpoch: 0,
      });
      await expect(row(revoked.id)).resolves.toMatchObject({
        rolesJson: ['logistician'],
        authorizationEpoch: 1,
      });
      await expect(row(deactivated.id)).resolves.toMatchObject({
        isActive: false,
        authorizationEpoch: 1,
      });
      await expect(row(deleted.id)).resolves.toBeNull();
    });
  });

  async function personalConnector(ownerId: string) {
    return db.emailConnector.create({
      data: {
        tenantId,
        provider: 'GOOGLE',
        providerTenantId: 'workspace',
        providerMailboxId: `mailbox-${randomUUID()}`,
        canonicalEmail: `${randomUUID()}@example.test`,
        ownership: 'PERSONAL',
        personalOwnerUserId: ownerId,
      },
    });
  }

  describe('deleting a user with retained history', () => {
    it('keeps the row and its history, without credentials or sessions', async () => {
      const user = await employee({
        inviteToken: randomUUID(),
        inviteExpiresAt: new Date(Date.now() + 60_000),
      });
      const connector = await personalConnector(user.id);
      const issued = await seedRecoveryCredentials(db, tenantId, user.id);
      await service.reloadFromDb();

      await expect(service.deleteUser(user.id, actor)).resolves.toEqual({
        ok: true,
        disposition: 'deactivated',
      });

      await expect(row(user.id)).resolves.toMatchObject({
        isActive: false,
        authorizationEpoch: 1,
        inviteToken: null,
        inviteExpiresAt: null,
        passwordHash: null,
      });
      await expect(
        db.emailConnector.count({ where: { id: connector.id } }),
      ).resolves.toBe(1);
      await issued.expectRevoked(service);
    });
  });

  describe('using a password reset link', () => {
    async function resetLink(userId: string) {
      return db.passwordResetToken.create({
        data: {
          userType: 'auth_user',
          userId,
          token: randomUUID(),
          recoveryTenantId: tenantId,
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
    }

    async function withWriteFailure(
      table: string,
      when: string,
      work: () => Promise<void>,
    ) {
      await db.$executeRawUnsafe(
        `CREATE FUNCTION auth_service_test_reject() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic write failure'; END $$`,
      );
      await db.$executeRawUnsafe(
        `CREATE TRIGGER auth_service_test_reject BEFORE UPDATE ON ${table} FOR EACH ROW ${when} EXECUTE FUNCTION auth_service_test_reject()`,
      );
      try {
        await work();
      } finally {
        await db.$executeRawUnsafe(
          `DROP TRIGGER auth_service_test_reject ON ${table}`,
        );
        await db.$executeRawUnsafe('DROP FUNCTION auth_service_test_reject()');
      }
    }

    it('changes the password and the epoch together and ends the old session', async () => {
      const user = await employee();
      await service.reloadFromDb();
      const { token: session } = await service.login({
        login: user.login,
        password: PASSWORD,
        tenantId,
      });
      const link = await resetLink(user.id);

      await service.resetPassword(link.token, NEW_PASSWORD);

      const current = await db.authUser.findUniqueOrThrow({
        where: { id: user.id },
      });
      expect(current.authorizationEpoch).toBe(1);
      expect(bcrypt.compareSync(NEW_PASSWORD, current.passwordHash!)).toBe(
        true,
      );
      await expect(service.getCurrentUser(session)).rejects.toThrow(
        'Session security state changed',
      );
    });

    it.each([
      ['the user write', 'auth_users', ''],
      [
        'the sweep of older links, after the credential changed',
        'password_reset_tokens',
        `WHEN (NEW."recoveryConsumedAt" IS NOT NULL)`,
      ],
    ])(
      'rolls back credential, epoch and link when %s fails',
      async (_label, table, when) => {
        const user = await employee();
        await service.reloadFromDb();
        const link = await resetLink(user.id);

        await withWriteFailure(table, when, async () => {
          await expect(
            service.resetPassword(link.token, NEW_PASSWORD),
          ).rejects.toThrow();
        });

        const current = await db.authUser.findUniqueOrThrow({
          where: { id: user.id },
        });
        expect(current.passwordHash).toBe(passwordHash);
        expect(current.authorizationEpoch).toBe(0);
        await expect(
          db.passwordResetToken.findUniqueOrThrow({ where: { id: link.id } }),
        ).resolves.toMatchObject({ usedAt: null });
        await expect(
          service.resetPassword(link.token, NEW_PASSWORD),
        ).resolves.toEqual({ ok: true });
      },
    );

    it('does not restore a user deactivated while the link waits for the user lock', async () => {
      const user = await employee();
      await service.reloadFromDb();
      const link = await resetLink(user.id);
      let reset!: Promise<unknown>;

      await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "auth_users" WHERE id = ${user.id}::uuid FOR UPDATE`;
        reset = service
          .resetPassword(link.token, NEW_PASSWORD)
          .catch((error: Error) => error.message);
        await untilAQueryWaitsForALock();
        await tx.authUser.update({
          where: { id: user.id },
          data: { isActive: false },
        });
      });

      await expect(reset).resolves.toBe(INVALID_LINK);
      await expect(row(user.id)).resolves.toMatchObject({
        isActive: false,
        passwordHash,
        authorizationEpoch: 0,
      });
      await expect(
        db.passwordResetToken.findUniqueOrThrow({ where: { id: link.id } }),
      ).resolves.toMatchObject({ usedAt: null });
    });

    async function untilAQueryWaitsForALock() {
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        const [{ waiting }] = await db.$queryRaw<Array<{ waiting: number }>>`
          SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`;
        if (waiting > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error('The reset never reached the user lock');
    }
  });

  describe('a failed login', () => {
    it('leaves a legacy credential and the sign-in history unchanged', async () => {
      const legacy = 'c'.repeat(64);
      const user = await employee({ passwordHash: legacy });
      const before = await credentialsOf(user.id);
      const hashing = jest.spyOn(bcrypt, 'hashSync');

      await expect(
        service.login({ login: user.login, password: 'wrong', tenantId }),
      ).rejects.toThrow('Invalid login or password');

      await expect(credentialsOf(user.id)).resolves.toEqual(before);
      expect(hashing).not.toHaveBeenCalled();
    });

    it('leaves a bcrypt credential unchanged, while the correct password does record the sign-in', async () => {
      const user = await employee();
      const before = await credentialsOf(user.id);

      await expect(
        service.login({ login: user.login, password: 'wrong', tenantId }),
      ).rejects.toThrow('Invalid login or password');
      await expect(credentialsOf(user.id)).resolves.toEqual(before);

      await service.login({ login: user.login, password: PASSWORD, tenantId });
      await expect(credentialsOf(user.id)).resolves.toMatchObject({
        passwordHash,
        lastLoginAt: expect.any(Date),
      });
    });

    it.each([
      [
        'matching neither account, with no tenant named',
        { password: 'matches-neither' },
      ],
      ['of the other tenant', { password: PASSWORD, namesTenant: true }],
    ])(
      'leaves both accounts of a shared identifier unchanged for a password %s',
      async (_label, attempt: { password: string; namesTenant?: boolean }) => {
        const shared = `${randomUUID()}@example.test`;
        const otherTenant = `tenant-${randomUUID()}`;
        const mine = await employee({
          login: shared,
          email: shared,
          passwordHash: 'a'.repeat(64),
        });
        const other = await employee({
          tenantId: otherTenant,
          login: shared,
          email: shared,
        });
        const before = [
          await credentialsOf(mine.id),
          await credentialsOf(other.id),
        ];
        const hashing = jest.spyOn(bcrypt, 'hashSync');

        await expect(
          service.login({
            login: shared,
            password: attempt.password,
            ...(attempt.namesTenant ? { tenantId } : {}),
          }),
        ).rejects.toThrow('Invalid login or password');

        await expect(credentialsOf(mine.id)).resolves.toEqual(before[0]);
        await expect(credentialsOf(other.id)).resolves.toEqual(before[1]);
        expect(hashing).not.toHaveBeenCalled();
      },
    );
  });

  describe('personal API token last use', () => {
    const raw = 'tpl_pat_pg-last-use';

    async function token(userId: string) {
      const tokenHash = createHash('sha256')
        .update(`${raw}-${userId}`, 'utf8')
        .digest('hex');
      return db.apiToken.create({
        data: {
          tenantId,
          userId,
          name: 'Agent',
          tokenHash,
          prefix: 'tpl_pat_pg',
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
    }

    /** The real client, with a revocation committed right after the token is read. */
    function revokingAfterRead(tokenId: string) {
      return new Proxy(db, {
        get(target, property) {
          if (property === 'apiToken') {
            return {
              findUnique: async (args: never) => {
                const found = await target.apiToken.findUnique(args);
                await target.apiToken.update({
                  where: { id: tokenId },
                  data: { revokedAt: new Date() },
                });
                return found;
              },
              updateMany: (args: never) => target.apiToken.updateMany(args),
            };
          }
          const value = Reflect.get(target, property, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    }

    it('stamps a live token', async () => {
      const user = await employee();
      const created = await token(user.id);

      await service.authenticateBearerToken(`${raw}-${user.id}`);

      await expect(
        db.apiToken.findUniqueOrThrow({ where: { id: created.id } }),
      ).resolves.toMatchObject({
        lastUsedAt: expect.any(Date),
      });
    });

    it('does not stamp a token revoked after it was read', async () => {
      const user = await employee();
      const created = await token(user.id);

      await buildService(revokingAfterRead(created.id)).authenticateBearerToken(
        `${raw}-${user.id}`,
      );

      await expect(
        db.apiToken.findUniqueOrThrow({ where: { id: created.id } }),
      ).resolves.toMatchObject({
        lastUsedAt: null,
        revokedAt: expect.any(Date),
      });
    });
  });

  describe('personal API tokens and AI connections after account recovery (#34)', () => {
    const credentials = (userId: string, kind: 'human' | 'service' = 'human') =>
      seedRecoveryCredentials(db, tenantId, userId, kind === 'human');

    it('revokes them when the password is reset through a link', async () => {
      const user = await employee();
      await service.reloadFromDb();
      const issued = await credentials(user.id);
      const { pat, mcp } = issued;
      await expect(service.authenticateBearerToken(pat)).resolves.toBeDefined();
      const link = await db.passwordResetToken.create({
        data: { userType: 'auth_user', userId: user.id, token: randomUUID(), recoveryTenantId: tenantId, expiresAt: new Date(Date.now() + 60_000) },
      });

      await service.resetPassword(link.token, NEW_PASSWORD);

      await expect(service.authenticateBearerToken(pat)).rejects.toThrow('Invalid or expired API token');
      await expect(service.authenticateBearerToken(mcp!)).rejects.toThrow('Invalid or expired AI connection token');
      await issued.expectRevoked(service);
    });

    it('does not bring them back when a deactivated user is reactivated', async () => {
      const user = await employee();
      await service.reloadFromDb();
      const issued = await credentials(user.id);
      const { pat, mcp } = issued;

      await service.setUserActive(user.id, { isActive: false }, actor);
      await service.setUserActive(user.id, { isActive: true }, actor);

      await expect(row(user.id)).resolves.toMatchObject({ isActive: true });
      await expect(service.authenticateBearerToken(pat)).rejects.toThrow('Invalid or expired API token');
      await expect(service.authenticateBearerToken(mcp!)).rejects.toThrow('Invalid or expired AI connection token');
      await issued.expectRevoked(service);
    });

    it('leaves the credentials of other people and service accounts untouched', async () => {
      const user = await employee();
      const colleague = await employee();
      const agent = await employee({ principalType: 'service', passwordHash: null, rolesJson: ['service_agent'] });
      await service.reloadFromDb();
      await credentials(user.id);
      const theirs = await credentials(colleague.id);
      const agentToken = await credentials(agent.id, 'service');

      await service.setUserActive(user.id, { isActive: false }, actor);

      await expect(service.authenticateBearerToken(theirs.pat)).resolves.toBeDefined();
      await expect(service.authenticateBearerToken(theirs.mcp!)).resolves.toBeDefined();
      await expect(service.authenticateBearerToken(agentToken.pat)).resolves.toMatchObject({
        user: { id: agent.id },
      });
    });
  });
});
