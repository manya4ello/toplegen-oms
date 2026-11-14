// pg-contract-database: toplegen_login_recovery (owned; a per-run suffix is allowed)
import { PrismaClient } from '@prisma/client';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { AuthService } from './auth.service';
import { ClaimCodeService } from './claim-code.service';
import {
  LoginLockoutService,
  DEFAULT_MAX_FAILURES,
} from './login-lockout.service';
import { hashPassword } from './auth.seed';
import { lockAuthUserActorFence } from './auth-user-fence';
import { burnLoginRecoveryGrant } from './login-recovery';
import { PortalAuthService } from '../portal/portal-auth.service';
import { PortalService } from '../portal/portal.service';
import { lockPortalUserFence } from '../portal/portal-user-fence';
import { DeploymentProfileService } from '../common/deployment-profile.service';

const enabled = process.env.LOGIN_RECOVERY_PG_TESTS === 'true';
const password = 'synthetic-reset-password-123';
const oldPassword = 'synthetic-original-password-123';
const describePg = enabled ? describe : describe.skip;

function barrier() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

describePg('BUG-167 real PostgreSQL login recovery contract', () => {
  let db: PrismaClient;
  let lockout: LoginLockoutService;
  beforeAll(async () => {
    const url = new URL(process.env.TEST_POSTGRES_URL ?? '');
    if (
      !['127.0.0.1', 'localhost'].includes(url.hostname) ||
      !/^\/toplegen_login_recovery(?:_[a-z0-9_]+)?$/.test(url.pathname)
    ) {
      throw new Error(
        'This suite requires the owned disposable login-recovery runner database',
      );
    }
    process.env.AUTH_SESSION_SECRET =
      'synthetic-pg-login-recovery-session-secret';
    // Recovery transactions hash bcrypt(12) synchronously inside interactive
    // transactions; Prisma's 5 s wall-clock default then races host CPU load
    // rather than proving anything. Nothing here relies on that expiry.
    db = new PrismaClient({
      datasources: { db: { url: url.toString() } },
      transactionOptions: { maxWait: 30_000, timeout: 30_000 },
    });
    await db.$connect();
    Object.defineProperty(db, 'connectionEnabled', { value: true });
    lockout = new LoginLockoutService(db as never);
  });
  afterAll(async () => {
    await db?.$disconnect();
  });
  afterEach(() => jest.restoreAllMocks());

  function profile(tenantId?: string) {
    const p = new DeploymentProfileService({
      NODE_ENV: 'test',
      DEPLOYMENT_PROFILE: tenantId ? 'single_company' : 'legacy_saas',
      SINGLE_COMPANY_TENANT_NAME: 'Fixture',
      SINGLE_COMPANY_TENANT_SLUG: 'fixture',
    });
    if (tenantId) p.selectTenant(tenantId);
    return p;
  }
  function portal(tenantId?: string) {
    return new PortalAuthService(db as never, lockout, profile(tenantId));
  }
  async function staff() {
    const service = new AuthService(
      db as never,
      { recordEvent: async () => undefined } as never,
      {
        getTenant: async () => {
          throw new Error('no fixture slug');
        },
      } as never,
      { getTenantId: () => 'unused' } as never,
      lockout,
      new ClaimCodeService(),
      undefined,
      profile(),
    );
    await service.reloadFromDb();
    return service;
  }
  async function fixture(realm: 'auth_user' | 'portal_user' = 'portal_user') {
    const tenantId = randomUUID();
    const email = `${randomUUID()}@example.test`;
    const user =
      realm === 'portal_user'
        ? await db.portalUser.create({
            data: {
              email,
              name: 'PG Fixture',
              passwordHash: hashPassword(oldPassword),
              tenants: {
                create: { tenantId, status: 'active', companyName: 'Fixture' },
              },
            },
          })
        : await db.authUser.create({
            data: {
              tenantId,
              email,
              login: email,
              displayName: 'PG Fixture',
              passwordHash: hashPassword(oldPassword),
              rolesJson: [],
              permissionsJson: [],
            },
          });
    const reset = await db.passwordResetToken.create({
      data: {
        userId: user.id,
        userType: realm,
        token: randomBytes(32).toString('hex'),
        expiresAt: new Date(Date.now() + 3600_000),
        recoveryTenantId: tenantId,
      },
    });
    return { user, reset, tenantId, email, realm };
  }
  async function locked(f: Awaited<ReturnType<typeof fixture>>) {
    const identifier =
      f.realm === 'portal_user' ? `portal:${f.email}` : f.email;
    await db.authLoginAttempt.createMany({
      data: Array.from({ length: DEFAULT_MAX_FAILURES }, (_, i) => ({
        identifier,
        userId: f.user.id,
        success: false,
        ip: `192.0.2.${i + 1}`,
      })),
    });
    expect((await lockout.check(identifier)).locked).toBe(true);
  }
  async function waitForBurn(id: string) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const token = await db.passwordResetToken.findUniqueOrThrow({
        where: { id },
      });
      if (token.recoveryConsumedAt) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(
      'Grant did not commit its burn while the principal was fenced',
    );
  }

  it.each(['auth_user', 'portal_user'] as const)(
    '%s resets, preserves distributed history and permits one credential attempt',
    async (realm) => {
      const f = await fixture(realm);
      const service = realm === 'auth_user' ? await staff() : portal();
      await locked(f);
      const result = await service.resetPassword(f.reset.token, password, true);
      const row = await db.passwordResetToken.findUniqueOrThrow({
        where: { id: f.reset.id },
      });
      expect(row.recoveryGrantHash).toBe(
        createHash('sha256').update(result.loginRecoveryGrant!).digest('hex'),
      );
      expect(JSON.stringify(row)).not.toContain(result.loginRecoveryGrant);
      await locked(f); // Renewed distributed failures cannot remove ownership proof.
      const login = () =>
        realm === 'auth_user'
          ? (service as AuthService).login({
              login: f.email,
              password,
              recoveryGrant: result.loginRecoveryGrant,
            })
          : (service as PortalAuthService).login(
              f.email,
              password,
              undefined,
              result.loginRecoveryGrant,
            );
      expect((await login()).token).toBeTruthy();
      await locked(f);
      await expect(login()).rejects.toThrow();
    },
  );

  it.each(['auth_user', 'portal_user'] as const)(
    '%s concurrent same-token resets have exactly one winner',
    async (realm) => {
      const f = await fixture(realm);
      const service = realm === 'auth_user' ? await staff() : portal();
      const outcomes = await Promise.allSettled([
        service.resetPassword(f.reset.token, password, true),
        service.resetPassword(f.reset.token, password, true),
      ]);
      expect(outcomes.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const row =
        realm === 'auth_user'
          ? await db.authUser.findUniqueOrThrow({ where: { id: f.user.id } })
          : await db.portalUser.findUniqueOrThrow({ where: { id: f.user.id } });
      expect(row.authorizationEpoch).toBe(1);
    },
  );

  it('concurrent grant redemption has exactly one committed winner', async () => {
    const f = await fixture();
    const result = await portal().resetPassword(f.reset.token, password, true);
    const outcomes = await Promise.all(
      Array.from({ length: 8 }, () =>
        burnLoginRecoveryGrant(db as never, result.loginRecoveryGrant),
      ),
    );
    expect(outcomes.filter(Boolean)).toHaveLength(1);
  });

  it.each(['bound-principal', 'wrong-tenant'] as const)('staff recovery handles duplicate identifiers by %s without password guessing', async (mode) => {
    const f = await fixture('auth_user');
    const other = await db.authUser.create({ data: {
      tenantId: randomUUID(), email: f.email, login: f.email, displayName: 'Other fixture',
      passwordHash: hashPassword(password), rolesJson: [], permissionsJson: [],
    } });
    const service = await staff();
    const { loginRecoveryGrant } = await service.resetPassword(f.reset.token, password, true);
    await locked(f);
    const login = service.login({ login: f.email, password, recoveryGrant: loginRecoveryGrant,
      ...(mode === 'wrong-tenant' ? { tenantId: other.tenantId } : {}) });
    if (mode === 'wrong-tenant') await expect(login).rejects.toThrow();
    else expect((await login).user.id).toBe(f.user.id);
    expect((await db.passwordResetToken.findUniqueOrThrow({ where: { id: f.reset.id } })).recoveryConsumedAt).not.toBeNull();
  });

  it('upgrades a legacy staff hash on the fenced transaction client without a nested-client deadlock', async () => {
    const f = await fixture('auth_user');
    const service = await staff();
    const { loginRecoveryGrant } = await service.resetPassword(
      f.reset.token,
      password,
      true,
    );
    await db.authUser.update({
      where: { id: f.user.id },
      data: {
        passwordHash: createHash('sha256').update(password).digest('hex'),
      },
    });
    await locked(f);
    const login = await service.login({
      login: f.email,
      password,
      recoveryGrant: loginRecoveryGrant,
    });
    expect(login.token).toBeTruthy();
    expect(
      (await db.authUser.findUniqueOrThrow({ where: { id: f.user.id } }))
        .passwordHash,
    ).toMatch(/^\$2[ab]\$/);
  });

  it.each(['inactive', 'ai'] as const)(
    'never grants staff reset authority to an %s principal',
    async (state) => {
      const f = await fixture('auth_user');
      const service = await staff();
      await db.authUser.update({
        where: { id: f.user.id },
        data:
          state === 'inactive' ? { isActive: false } : { principalType: 'ai' },
      });
      await expect(
        service.resetPassword(f.reset.token, password, true),
      ).rejects.toThrow('Invalid or expired');
      expect(
        (
          await db.passwordResetToken.findUniqueOrThrow({
            where: { id: f.reset.id },
          })
        ).usedAt,
      ).toBeNull();
    },
  );

  it.each(['auth_user', 'portal_user'] as const)(
    '%s email issuance preserves existing tokens and grants',
    async (realm) => {
      const f = await fixture(realm);
      const service = realm === 'auth_user' ? await staff() : portal();
      const { loginRecoveryGrant } = await service.resetPassword(
        f.reset.token,
        password,
        true,
      );
      jest
        .spyOn(service as any, 'sendTransactionalEmail')
        .mockResolvedValue(true);
      await service.requestPasswordReset(f.email);
      const deadline = Date.now() + 5000;
      let outstanding = await db.passwordResetToken.count({
        where: { userId: f.user.id, userType: realm, usedAt: null },
      });
      while (!outstanding && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        outstanding = await db.passwordResetToken.count({
          where: { userId: f.user.id, userType: realm, usedAt: null },
        });
      }
      expect(outstanding).toBe(1);
      await service.requestPasswordReset(f.email);
      while (Date.now() < deadline && outstanding < 2) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        outstanding = await db.passwordResetToken.count({
          where: { userId: f.user.id, userType: realm, usedAt: null },
        });
      }
      expect(outstanding).toBe(2);
      expect(
        await burnLoginRecoveryGrant(db as never, loginRecoveryGrant),
      ).not.toBeNull();
    },
  );

  it.each(['auth_user', 'portal_user'] as const)(
    '%s wrong password burns permanently outside the failed login transaction',
    async (realm) => {
      const f = await fixture(realm);
      const service = realm === 'auth_user' ? await staff() : portal();
      const { loginRecoveryGrant } = await service.resetPassword(
        f.reset.token,
        password,
        true,
      );
      await locked(f);
      const login = (value: string) =>
        realm === 'auth_user'
          ? (service as AuthService).login({
              login: f.email,
              password: value,
              recoveryGrant: loginRecoveryGrant,
            })
          : (service as PortalAuthService).login(
              f.email,
              value,
              undefined,
              loginRecoveryGrant,
            );
      await expect(login('wrong-password')).rejects.toThrow('Invalid');
      expect(
        (
          await db.passwordResetToken.findUniqueOrThrow({
            where: { id: f.reset.id },
          })
        ).recoveryConsumedAt,
      ).not.toBeNull();
      await expect(login(password)).rejects.toThrow();
    },
  );

  it.each(['expired', 'epoch', 'tenant', 'principal', 'realm'] as const)(
    'burns a matching grant with invalid %s',
    async (invalid) => {
      const f = await fixture();
      const service = portal(invalid === 'tenant' ? randomUUID() : undefined);
      const { loginRecoveryGrant } = await portal().resetPassword(
        f.reset.token,
        password,
        true,
      );
      if (invalid === 'expired')
        await db.passwordResetToken.update({
          where: { id: f.reset.id },
          data: { recoveryExpiresAt: new Date(0) },
        });
      if (invalid === 'epoch')
        await db.portalUser.update({
          where: { id: f.user.id },
          data: { authorizationEpoch: { increment: 1 } },
        });
      await locked(f);
      if (invalid === 'realm') {
        await expect(
          (await staff()).login({
            login: f.email,
            password,
            recoveryGrant: loginRecoveryGrant,
          }),
        ).rejects.toThrow();
      } else {
        await expect(
          service.login(
            invalid === 'principal' ? 'other@example.test' : f.email,
            password,
            undefined,
            loginRecoveryGrant,
          ),
        ).rejects.toThrow();
      }
      expect(
        (
          await db.passwordResetToken.findUniqueOrThrow({
            where: { id: f.reset.id },
          })
        ).recoveryConsumedAt,
      ).not.toBeNull();
      await expect(
        portal().login(f.email, password, undefined, loginRecoveryGrant),
      ).rejects.toThrow();
    },
  );

  it.each(['auth_user', 'portal_user'] as const)(
    '%s invalidates older reset tokens and grants only on successful reset',
    async (realm) => {
      const f = await fixture(realm);
      const service = realm === 'auth_user' ? await staff() : portal();
      const old = await db.passwordResetToken.create({
        data: {
          userId: f.user.id,
          userType: realm,
          token: randomBytes(32).toString('hex'),
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
      const first = await service.resetPassword(f.reset.token, password, true);
      await expect(
        service.resetPassword(old.token, password),
      ).rejects.toThrow();
      const next = await db.passwordResetToken.create({
        data: {
          userId: f.user.id,
          userType: realm,
          token: randomBytes(32).toString('hex'),
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
      // A newly issued email never consumes the outstanding recovery grant.
      expect(
        (
          await db.passwordResetToken.findUniqueOrThrow({
            where: { id: f.reset.id },
          })
        ).recoveryConsumedAt,
      ).toBeNull();
      expect(await service.resetPassword(next.token, password)).toEqual({
        ok: true,
      });
      expect(
        await burnLoginRecoveryGrant(db as never, first.loginRecoveryGrant),
      ).toBeNull();
    },
  );

  it.each(['auth_user', 'portal_user'] as const)(
    '%s reset/revocation fence wins before recovery reads credentials',
    async (realm) => {
      const f = await fixture(realm);
      const service = realm === 'auth_user' ? await staff() : portal();
      const { loginRecoveryGrant } = await service.resetPassword(
        f.reset.token,
        password,
        true,
      );
      await locked(f);
      const entered = barrier();
      const release = barrier();
      const revoke = db.$transaction(
        async (tx) => {
          if (realm === 'auth_user') {
            await lockAuthUserActorFence(tx, f.tenantId, f.user.id);
            await tx.authUser.update({
              where: { id: f.user.id },
              data: {
                authorizationEpoch: { increment: 1 },
                passwordHash: hashPassword('newer-password'),
              },
            });
          } else {
            await lockPortalUserFence(tx, f.user.id);
            await tx.portalUser.update({
              where: { id: f.user.id },
              data: {
                authorizationEpoch: { increment: 1 },
                passwordHash: hashPassword('newer-password'),
              },
            });
          }
          entered.release();
          await release.promise;
        },
        { timeout: 15000 },
      );
      await entered.promise;
      const login =
        realm === 'auth_user'
          ? (service as AuthService).login({
              login: f.email,
              password,
              recoveryGrant: loginRecoveryGrant,
            })
          : (service as PortalAuthService).login(
              f.email,
              password,
              undefined,
              loginRecoveryGrant,
            );
      const observed = login.then(
        () => 'issued',
        () => 'refused',
      );
      try {
        await waitForBurn(f.reset.id);
      } finally {
        release.release();
      }
      await revoke;
      expect(await observed).toBe('refused');
    },
  );

  it('direct membership revocation serializes with the recovery fence', async () => {
    const f = await fixture();
    const service = portal();
    const { loginRecoveryGrant } = await service.resetPassword(
      f.reset.token,
      password,
      true,
    );
    await locked(f);
    const entered = barrier();
    const release = barrier();
    const revoke = db.$transaction(
      async (tx) => {
        await tx.portalUserTenant.updateMany({
          where: { portalUserId: f.user.id },
          data: { status: 'suspended' },
        });
        entered.release();
        await release.promise;
      },
      { timeout: 15000 },
    );
    await entered.promise;
    const login = service
      .login(f.email, password, undefined, loginRecoveryGrant)
      .then(
        () => 'issued',
        () => 'refused',
      );
    try {
      await waitForBurn(f.reset.id);
    } finally {
      release.release();
    }
    await revoke;
    expect(await login).toBe('refused');
  });

  it('password change uses a row-locking CAS and revokes the recovered session', async () => {
    const f = await fixture();
    const auth = portal();
    const { loginRecoveryGrant } = await auth.resetPassword(
      f.reset.token,
      password,
      true,
    );
    const { token } = await auth.login(
      f.email,
      password,
      undefined,
      loginRecoveryGrant,
    );
    const principal = auth.verifyToken(token);
    const service = new PortalService(
      db as never,
      auth,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await service.changePassword(
      principal,
      password,
      'newest-password-fixture',
    );
    await expect(auth.authenticateBearerToken(token)).rejects.toThrow(
      'Session security state changed',
    );
  });

  it('a real concurrent password change waits for recovery session issuance, then revokes that session', async () => {
    const f = await fixture();
    const auth = portal();
    const { loginRecoveryGrant } = await auth.resetPassword(
      f.reset.token,
      password,
      true,
    );
    const entered = barrier();
    const release = barrier();
    const record = lockout.record.bind(lockout);
    jest.spyOn(lockout, 'record').mockImplementationOnce(async (input) => {
      await record(input);
      entered.release();
      await release.promise;
    });
    const login = auth.login(f.email, password, undefined, loginRecoveryGrant);
    await entered.promise;
    const service = new PortalService(
      db as never,
      auth,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    // Password change admits only an active membership of the principal's
    // active tenant (953a0557), so the principal carries that tenant.
    const changing = service.changePassword(
      { portalUserId: f.user.id, activeTenantId: f.tenantId } as never,
      password,
      'concurrent-new-password',
    );
    // Observe PostgreSQL waiting on the real principal row, not a timer-based
    // assumption that the password update happened to remain unfinished. The
    // change first takes the principal fence (SELECT ... FROM portal_users ...
    // FOR UPDATE) before its CAS UPDATE, so either statement may be the waiter.
    let waiting = false;
    try {
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        const rows = await db.$queryRaw<Array<{ waiting: boolean }>>`
          SELECT EXISTS (SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'
              AND pid <> pg_backend_pid()
              AND (query LIKE '%UPDATE%portal_users%'
                OR query LIKE '%FROM "portal_users"%FOR UPDATE%')) AS waiting
        `;
        if (rows[0]?.waiting) {
          waiting = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    } finally {
      release.release();
    }
    const session = await login;
    await changing;
    expect(waiting).toBe(true);
    await expect(auth.authenticateBearerToken(session.token)).rejects.toThrow(
      'Session security state changed',
    );
  });

  it('rolls back reset-token consumption, password, epoch and grant together on database failure', async () => {
    const f = await fixture();
    await db.$executeRawUnsafe(
      `CREATE FUNCTION login_recovery_test_reject() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic reset write failure'; END $$`,
    );
    await db.$executeRawUnsafe(
      `CREATE TRIGGER login_recovery_test_reject BEFORE UPDATE ON portal_users FOR EACH ROW EXECUTE FUNCTION login_recovery_test_reject()`,
    );
    try {
      await expect(
        portal().resetPassword(f.reset.token, password, true),
      ).rejects.toThrow();
    } finally {
      await db.$executeRawUnsafe(
        'DROP TRIGGER login_recovery_test_reject ON portal_users',
      );
      await db.$executeRawUnsafe('DROP FUNCTION login_recovery_test_reject()');
    }
    const row = await db.passwordResetToken.findUniqueOrThrow({
      where: { id: f.reset.id },
    });
    expect(row.usedAt).toBeNull();
    expect(row.recoveryGrantHash).toBeNull();
    const user = await db.portalUser.findUniqueOrThrow({
      where: { id: f.user.id },
    });
    expect(user.authorizationEpoch).toBe(0);
    expect(user.passwordHash).toBe(f.user.passwordHash);
  });
});
