import {
  BadRequestException,
  HttpException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import bcrypt from 'bcryptjs';
import { createHash } from 'node:crypto';
import request from 'supertest';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { CaptchaGuard } from '../security/captcha.guard';
import { SingleCompanyBootstrapService } from '../tenants/single-company-bootstrap.service';
import { TenantsService } from '../tenants/tenants.service';
import { AuditService } from '../users/audit.service';
import { AuthController } from './auth.controller';
import { AuthGuard } from './auth.guard';
import { cloneDefaultAuthRoles, hashPassword } from './auth.seed';
import { AuthService } from './auth.service';
import type { AuthUser } from './auth.types';
import { ClaimCodeService } from './claim-code.service';
import { LoginLockoutService } from './login-lockout.service';
import { USER_OFFBOARDING_PORT } from './user-offboarding.port';
import { ServiceAccountsService } from './service-accounts.service';
import { ServiceAccountsController } from './service-accounts.controller';
import type { AuthenticatedRequest } from './auth.guard';

type Row = Record<string, any>;

const ADMIN_PASSWORD = 'admin123';
const ADMIN_HASH = hashPassword(ADMIN_PASSWORD);
const STRONG_PASSWORD = 'New-password-for-reset-123';
const INVALID_LOGIN = new UnauthorizedException('Invalid login or password');
// Everything a provider or a thrown error could carry back into our logs.
const LOG_BAIT =
  'synthetic-secret synthetic-token https://example.test/reset-password?token=synthetic-token <p>synthetic-html</p>';
const LEAKED = /synthetic-|reset-password\?token=|<p>/;
const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');
const inFuture = (ms = 60_000) => new Date(Date.now() + ms);

function userRow(overrides: Row = {}): Row {
  const id = overrides.id ?? `user-${overrides.login ?? 'employee'}`;
  return {
    id,
    tenantId: 'default',
    login: `${id}-login`,
    email: null,
    displayName: 'Employee',
    passwordHash: 'not-a-usable-hash',
    rolesJson: ['sales_manager'],
    permissionsJson: [],
    principalType: 'human',
    authorizationEpoch: 0,
    isActive: true,
    lastLoginAt: null,
    inviteToken: null,
    ...overrides,
  };
}

const adminRow = (overrides: Row = {}) =>
  userRow({
    id: 'admin-id',
    login: 'admin',
    rolesJson: ['system_admin'],
    passwordHash: ADMIN_HASH,
    ...overrides,
  });

function actorIn(tenantId = 'default'): AuthUser {
  return {
    id: 'actor-id',
    tenantId,
    login: 'actor',
    displayName: 'Actor',
    roles: ['system_admin'],
    permissions: ['admin.write'],
  } as AuthUser;
}

/** Equality, `OR`, `{ gt }` and `{ in }`: every where clause the service sends. */
function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([field, expected]) => {
    if (field === 'OR')
      return (expected as Row[]).some((branch) => matches(row, branch));
    if (
      expected &&
      typeof expected === 'object' &&
      !(expected instanceof Date)
    ) {
      if ('gt' in expected) return row[field] > expected.gt;
      if ('in' in expected) return expected.in.includes(row[field]);
    }
    return row[field] === expected;
  });
}

function applyPatch(row: Row, data: Row) {
  for (const [field, value] of Object.entries(data)) {
    row[field] =
      value && typeof value === 'object' && 'increment' in value
        ? row[field] + (value as { increment: number }).increment
        : value;
  }
}

function tableOf(rows: Row[], columnDefaults: Row = {}) {
  const first = ({ where }: { where: Row }) =>
    rows.find((row) => matches(row, where)) ?? null;
  return {
    findUnique: jest.fn(async (args: { where: Row }) => first(args)),
    findFirst: jest.fn(async (args: { where: Row }) => first(args)),
    findUniqueOrThrow: jest.fn(async (args: { where: Row }) => first(args)!),
    findMany: jest.fn(async (args?: { where?: Row }) =>
      rows.filter((row) => matches(row, args?.where ?? {})),
    ),
    create: jest.fn(async ({ data }: { data: Row }) => {
      const row = {
        id: `row-${rows.length + 1}`,
        createdAt: new Date(),
        ...columnDefaults,
        ...data,
      };
      rows.push(row);
      return row;
    }),
    update: jest.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const row = first({ where })!;
      applyPatch(row, data);
      return row;
    }),
    updateMany: jest.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const hit = rows.filter((row) => matches(row, where));
      hit.forEach((row) => applyPatch(row, data));
      return { count: hit.length };
    }),
    deleteMany: jest.fn(async ({ where }: { where: Row }) => {
      const before = rows.length;
      rows.splice(
        0,
        rows.length,
        ...rows.filter((row) => !matches(row, where)),
      );
      return { count: before - rows.length };
    }),
  };
}

/**
 * A small relational stand-in, so tests read the resulting rows instead of the
 * calls that produced them. Identifier normalization and the lookup and locking
 * SQL are proved on PostgreSQL in `auth-identity-boundary.pg.spec.ts` and
 * `login-lockout-availability.pg.spec.ts`.
 */
function createDatabase() {
  const users: Row[] = [adminRow()];
  const roles: Row[] = [];
  const apiTokens: Row[] = [];
  const resetTokens: Row[] = [];
  const mcpGrants: Row[] = [];
  const mcpCodes: Row[] = [];
  const erasureLog: Row[] = [];
  const lockedUserIds: string[] = [];

  const prisma = {
    connectionEnabled: false,
    connectIfConfigured: jest.fn().mockResolvedValue(false),
    authUser: tableOf(users),
    authRole: tableOf(roles),
    apiToken: tableOf(apiTokens, { revokedAt: null, lastUsedAt: null }),
    passwordResetToken: tableOf(resetTokens, { usedAt: null }),
    // Revoked alongside API tokens on recovery and deactivation (#34).
    mcpOAuthGrant: tableOf(mcpGrants, { revokedAt: null }),
    mcpOAuthAuthorizationCode: tableOf(mcpCodes, { consumedAt: null }),
    piiAnonymizationLog: tableOf(erasureLog),
    authAuditEvent: { count: jest.fn().mockResolvedValue(0) },
    emailConnector: { count: jest.fn().mockResolvedValue(0) },
    emailConnectorGrant: { count: jest.fn().mockResolvedValue(0) },
    $transaction: jest.fn(async (work: (tx: unknown) => Promise<unknown>) =>
      work(prisma),
    ),
    $queryRaw: jest.fn(
      async ({ sql, values }: { sql: string; values: unknown[] }) => {
        if (sql.includes('AS value'))
          return [{ value: String(values[0]).trim().toLowerCase() }];
        if (sql.includes('SELECT u.*')) {
          const identifier = String(values.at(-1)).trim().toLowerCase();
          const tenantId = sql.includes('u."tenantId" =')
            ? values[0]
            : undefined;
          return users.filter(
            (row) =>
              row.isActive &&
              row.principalType === 'human' &&
              (tenantId === undefined || row.tenantId === tenantId) &&
              [row.login, row.email].some(
                (value) => value?.trim().toLowerCase() === identifier,
              ),
          );
        }
        if (sql.includes('FOR UPDATE')) {
          const row = users.find(
            (user) => user.id === values[0] && user.tenantId === values[1],
          );
          if (!row) return [];
          lockedUserIds.push(row.id);
          return [{ id: row.id }];
        }
        throw new Error(`Unexpected SQL in the auth stand-in: ${sql}`);
      },
    ),
  };
  prisma.apiToken.findUnique.mockImplementation(
    async ({ where }: { where: Row }) => {
      const row = apiTokens.find((token) => matches(token, where));
      return row
        ? { ...row, user: users.find((user) => user.id === row.userId) }
        : null;
    },
  );
  return {
    prisma,
    users,
    roles,
    apiTokens,
    resetTokens,
    erasureLog,
    lockedUserIds,
  };
}

function singleCompanyProfile(tenantId: string) {
  const profile = new DeploymentProfileService({
    DEPLOYMENT_PROFILE: 'single_company',
    SINGLE_COMPANY_TENANT_NAME: 'Timing Fixture',
    SINGLE_COMPANY_TENANT_SLUG: 'timing-fixture',
  });
  profile.selectTenant(tenantId);
  return profile;
}

function observeBcrypt() {
  const hashes: string[] = [];
  const results: boolean[] = [];
  const realCompare = bcrypt.compareSync.bind(bcrypt);
  jest.spyOn(bcrypt, 'compareSync').mockImplementation((password, hash) => {
    const result = realCompare(password, hash);
    hashes.push(hash);
    results.push(result);
    return result;
  });
  return { hashes, results, hashing: jest.spyOn(bcrypt, 'hashSync') };
}

function captureLogs() {
  const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
  const warn = jest
    .spyOn(Logger.prototype, 'warn')
    .mockImplementation(() => {});
  const error = jest
    .spyOn(Logger.prototype, 'error')
    .mockImplementation(() => {});
  return {
    log,
    warn,
    error,
    all: () =>
      JSON.stringify([log.mock.calls, warn.mock.calls, error.mock.calls]),
  };
}

const flushDelivery = () =>
  new Promise<void>((resolve) => setImmediate(resolve));

describe('AuthService', () => {
  let db: ReturnType<typeof createDatabase>;
  let audit: { recordEvent: jest.Mock; listEntityEvents: jest.Mock };
  let lockout: { check: jest.Mock; record: jest.Mock };
  let tenants: { getTenant: jest.Mock };
  let offboarding: { offboardAuthorizedUser: jest.Mock };
  let service: AuthService;

  async function buildService(profile?: DeploymentProfileService) {
    const module = await Test.createTestingModule({
      providers: [
        AuthService,
        ClaimCodeService,
        { provide: PrismaService, useValue: db.prisma },
        { provide: AuditService, useValue: audit },
        {
          provide: TenantContextService,
          useValue: { getTenantId: () => 'default' },
        },
        { provide: TenantsService, useValue: tenants },
        { provide: LoginLockoutService, useValue: lockout },
        { provide: USER_OFFBOARDING_PORT, useValue: offboarding },
        { provide: SingleCompanyBootstrapService, useValue: {} },
        ...(profile
          ? [{ provide: DeploymentProfileService, useValue: profile }]
          : []),
      ],
    }).compile();
    const built = module.get(AuthService);
    await built.onModuleInit();
    await built.reloadFromDb();
    return built;
  }

  /** Puts rows in the table and refreshes the service's cache through its public reload. */
  async function addUsers(...rows: Row[]) {
    db.users.push(...rows);
    await service.reloadFromDb();
    return rows[0]!;
  }

  async function addRole(
    code: string,
    permissions: string[],
    tenantId = 'default',
  ) {
    if (db.roles.length === 0) {
      db.roles.push(
        ...cloneDefaultAuthRoles().map((role) => ({
          ...role,
          permissionsJson: role.permissions,
          tenantId: 'default',
        })),
      );
    }
    db.roles.push({
      code,
      tenantId,
      displayName: code,
      description: 'Test role',
      permissionsJson: permissions,
      isSystem: false,
    });
    await service.reloadFromDb();
  }

  const connectDatabase = () => {
    db.prisma.connectionEnabled = true;
  };
  const summaryOf = (userId: string, tenantId = 'default') =>
    service.listUsers(tenantId).find((user) => user.id === userId);

  beforeEach(async () => {
    process.env.AUTH_SESSION_SECRET =
      'test-secret-for-unit-tests-min-32-chars!!';
    db = createDatabase();
    audit = {
      recordEvent: jest.fn().mockResolvedValue(undefined),
      listEntityEvents: jest.fn().mockReturnValue([]),
    };
    lockout = {
      check: jest.fn().mockResolvedValue({ locked: false, failures: 0 }),
      record: jest.fn().mockResolvedValue(undefined),
    };
    tenants = {
      getTenant: jest
        .fn()
        .mockRejectedValue(new Error('no tenant in this fixture')),
    };
    offboarding = {
      offboardAuthorizedUser: jest.fn(
        async (
          _actor: unknown,
          _userId: string,
          mutation?: (tx: unknown) => Promise<void>,
        ) => {
          await mutation?.(db.prisma);
          return { personalConnectors: 0, revokedGrants: 0 };
        },
      ),
    };
    service = await buildService();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    delete process.env.RESEND_API_KEY;
    delete process.env.EMAIL_FROM;
  });

  describe('signing in', () => {
    const failedAttempt = (identifier: string, userId: string | null) =>
      expect.objectContaining({ identifier, userId, success: false });

    it('resolves permissions from the current role definitions, not the stale copy on the user', async () => {
      db.roles.push({
        code: 'viewer_tenant-a',
        tenantId: 'tenant-a',
        displayName: 'Viewer',
        description: 'Read only',
        permissionsJson: ['dashboard.read', 'companies.read'],
        isSystem: false,
      });
      await addUsers(
        userRow({
          tenantId: 'tenant-a',
          login: 'viewer@example.test',
          passwordHash: ADMIN_HASH,
          rolesJson: ['viewer_tenant-a'],
          permissionsJson: ['admin.write'],
        }),
      );

      const { user } = await service.login({
        login: 'viewer@example.test',
        password: ADMIN_PASSWORD,
        tenantId: 'tenant-a',
      });

      expect(user.roles).toEqual(['viewer_tenant-a']);
      expect(user.permissions).toEqual(['dashboard.read', 'companies.read']);
    });

    it.each(['unknown', 'inactive', 'ai', 'other-tenant'])(
      'completes cost-12 work and records the failure before refusing a selected-tenant %s login',
      async (scenario) => {
        if (scenario !== 'unknown') {
          await addUsers(
            userRow({
              login: 'timing-fixture',
              passwordHash: ADMIN_HASH,
              isActive: scenario !== 'inactive',
              principalType: scenario === 'ai' ? 'ai' : 'human',
              tenantId: scenario === 'other-tenant' ? 'other' : 'default',
            }),
          );
        }
        const work = observeBcrypt();
        const workDoneWhenRecorded: number[] = [];
        lockout.record.mockImplementation(async () => {
          workDoneWhenRecorded.push(work.hashes.length);
        });

        await expect(
          service.login({
            login: 'timing-fixture',
            password: 'wrong',
            tenantId: 'default',
          }),
        ).rejects.toEqual(INVALID_LOGIN);

        expect(work.hashes).toEqual([expect.stringMatching(/^\$2[ab]\$12\$/)]);
        expect(workDoneWhenRecorded).toEqual([1]);
        expect(lockout.record).toHaveBeenCalledWith(
          failedAttempt('timing-fixture', null),
        );
        expect(audit.recordEvent).not.toHaveBeenCalled();
      },
    );

    it('never authenticates an AI principal, even with its correct password', async () => {
      await addUsers(
        userRow({
          login: 'ai.rfq.12345678',
          principalType: 'ai',
          passwordHash: hashPassword('unexpected-password'),
        }),
      );

      await expect(
        service.login({
          login: 'ai.rfq.12345678',
          password: 'unexpected-password',
        }),
      ).rejects.toEqual(INVALID_LOGIN);
    });

    it('does not let the dummy password of the timing work sign anyone in', async () => {
      const work = observeBcrypt();

      await expect(
        service.login({
          login: 'nobody',
          password: 'tenant-login-dummy-work-only',
          tenantId: 'default',
        }),
      ).rejects.toEqual(INVALID_LOGIN);

      expect(work.results).toEqual([true]);
      expect(lockout.record).toHaveBeenCalledWith(
        failedAttempt('nobody', null),
      );
    });

    it('refuses a wrong password with exactly one real comparison and records it against the user', async () => {
      const work = observeBcrypt();

      await expect(
        service.login({
          login: 'admin',
          password: 'wrong',
          tenantId: 'default',
        }),
      ).rejects.toEqual(INVALID_LOGIN);

      expect(work.hashes).toEqual([ADMIN_HASH]);
      expect(work.results).toEqual([false]);
      expect(lockout.record).toHaveBeenCalledWith(
        failedAttempt('admin', 'admin-id'),
      );
    });

    it('pads a wrong legacy password with cost-12 work and leaves the credential alone', async () => {
      await addUsers(
        userRow({ login: 'legacy', passwordHash: sha256('short') }),
      );
      const work = observeBcrypt();

      await expect(
        service.login({
          login: 'legacy',
          password: 'wrong',
          tenantId: 'default',
        }),
      ).rejects.toEqual(INVALID_LOGIN);

      expect(work.hashes).toEqual([expect.stringMatching(/^\$2b\$12\$/)]);
      expect(work.hashing).not.toHaveBeenCalled();
    });

    it('accepts a short untrimmed legacy password and upgrades it once to bcrypt', async () => {
      const password = '  short ';
      await addUsers(
        userRow({
          id: 'legacy-id',
          login: 'legacy',
          passwordHash: sha256(password),
        }),
      );
      const work = observeBcrypt();

      const first = await service.login({
        login: 'legacy',
        password,
        tenantId: 'default',
      });
      expect(first.user.id).toBe('legacy-id');
      expect(first.token).toBeTruthy();
      expect(work.hashing).toHaveBeenCalledTimes(1);
      expect(work.hashing).toHaveBeenCalledWith(password, 12);
      expect(work.hashes).toEqual([]);

      await service.login({ login: 'legacy', password, tenantId: 'default' });
      expect(work.hashing).toHaveBeenCalledTimes(1);
      expect(work.hashes).toEqual([expect.stringMatching(/^\$2b\$12\$/)]);

      await expect(
        service.login({
          login: 'legacy',
          password: password.trim(),
          tenantId: 'default',
        }),
      ).rejects.toEqual(INVALID_LOGIN);
    });

    it('signs in with a current bcrypt password, records success and audit, and does not rehash', async () => {
      const work = observeBcrypt();

      const result = await service.login(
        { login: 'admin', password: ADMIN_PASSWORD, tenantId: 'default' },
        { ip: '192.0.2.10', userAgent: 'fixture' },
      );

      expect(result.user.id).toBe('admin-id');
      expect(result.token).toBeTruthy();
      expect(work.hashes).toEqual([ADMIN_HASH]);
      expect(work.results).toEqual([true]);
      expect(work.hashing).not.toHaveBeenCalled();
      expect(lockout.record).toHaveBeenCalledWith({
        identifier: 'admin',
        userId: 'admin-id',
        tenantId: 'default',
        ip: '192.0.2.10',
        userAgent: 'fixture',
        success: true,
      });
      expect(audit.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'auth.login', entityId: 'admin-id' }),
      );
    });

    it('refuses a locked identifier with 423 and retry time, audits it, and does no password work', async () => {
      lockout.check.mockResolvedValueOnce({
        locked: true,
        failures: 5,
        retryAt: inFuture(120_000),
      });
      const work = observeBcrypt();

      const refusal = await service
        .login({
          login: 'admin',
          password: ADMIN_PASSWORD,
          tenantId: 'default',
        })
        .catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(HttpException);
      expect((refusal as HttpException).getStatus()).toBe(423);
      expect((refusal as HttpException).getResponse()).toEqual({
        message:
          'Account temporarily locked due to too many failed login attempts. Try again later.',
        code: 'ACCOUNT_LOCKED',
        retryAfterSeconds: 120,
      });
      expect(work.hashes).toEqual([]);
      expect(lockout.record).not.toHaveBeenCalled();
      expect(audit.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'auth.login_blocked',
          detail: expect.objectContaining({
            reason: 'account_lockout',
            failures: 5,
          }),
        }),
      );
    });

    it('refuses another tenant on a single-company deployment before touching credentials', async () => {
      service = await buildService(singleCompanyProfile('default'));
      const work = observeBcrypt();

      await expect(
        service.login({
          login: 'admin',
          password: ADMIN_PASSWORD,
          tenantId: 'foreign',
        }),
      ).rejects.toThrow(
        'Credentials do not belong to this single-company deployment.',
      );

      expect(work.hashes).toEqual([]);
      expect(lockout.check).not.toHaveBeenCalled();
    });

    it('answers every failed login body over HTTP with the same 401 and no session, after equal work', async () => {
      const originalProof = process.env.AUTH_CLIENT_IP_SECRET;
      process.env.AUTH_CLIENT_IP_SECRET = 'a'.repeat(64);
      service = await buildService(singleCompanyProfile('default'));
      const module = await Test.createTestingModule({
        controllers: [AuthController],
        providers: [
          { provide: AuthService, useValue: service },
          ClaimCodeService,
        ],
      })
        // These guards belong to other controller routes; login has no route guard.
        .overrideGuard(AuthGuard)
        .useValue({ canActivate: () => true })
        .overrideGuard(CaptchaGuard)
        .useValue({ canActivate: () => true })
        .compile();
      const app = module.createNestApplication();
      try {
        await app.init();
        await app.listen(0, '127.0.0.1');
        const work = observeBcrypt();
        const bodies = [
          { login: 'admin', password: 'wrong' },
          { login: 'nobody', password: 'wrong' },
          { login: 'nobody' },
          { login: 'nobody', password: { value: ADMIN_PASSWORD } },
        ];

        for (const [index, body] of bodies.entries()) {
          const response = await request(app.getHttpServer())
            .post('/auth/login')
            .set('X-Auth-Client-IP', '192.0.2.1')
            .set('X-Auth-Client-Proof', 'a'.repeat(64))
            .send(body);

          expect(response.status).toBe(401);
          expect(response.body).toEqual({
            message: 'Invalid login or password',
            error: 'Unauthorized',
            statusCode: 401,
          });
          expect(response.headers['set-cookie']).toBeUndefined();
          expect(work.hashes).toHaveLength(index + 1);
          expect(work.hashes[index]).toMatch(/^\$2b\$12\$/);
        }
        expect(
          lockout.record.mock.calls.map(([attempt]) => attempt.success),
        ).toEqual([false, false, false, false]);
      } finally {
        await app.close();
        if (originalProof === undefined)
          delete process.env.AUTH_CLIENT_IP_SECRET;
        else process.env.AUTH_CLIENT_IP_SECRET = originalProof;
      }
    });

    it('still signs in when the tenant slug lookup fails, and offers a claim code when it works', async () => {
      await expect(
        service.login({ login: 'admin', password: ADMIN_PASSWORD }),
      ).resolves.not.toHaveProperty('tenantSlug');

      tenants.getTenant.mockResolvedValueOnce({ slug: 'acme' });
      await expect(
        service.login({ login: 'admin', password: ADMIN_PASSWORD }),
      ).resolves.toMatchObject({
        tenantSlug: 'acme',
        claimCode: expect.any(String),
      });
    });

    describe('an identifier shared by two tenants', () => {
      const shared = 'shared@example.com';
      const sharedUser = (suffix: string, passwordHash: string) =>
        userRow({
          id: `user-${suffix}`,
          tenantId: `tenant-${suffix}`,
          login: shared,
          email: shared,
          passwordHash,
        });

      it('finds the account by password when no tenant is named', async () => {
        await addUsers(
          sharedUser('a', hashPassword('password-a')),
          sharedUser('b', hashPassword('password-b')),
        );

        await expect(
          service.login({ login: shared, password: 'password-a' }),
        ).resolves.toMatchObject({ user: { id: 'user-a' } });
        await expect(
          service.login({ login: shared, password: 'password-b' }),
        ).resolves.toMatchObject({ user: { id: 'user-b' } });
      });

      it('refuses to guess when the password matches both tenants', async () => {
        const hash = hashPassword('same-password');
        await addUsers(sharedUser('a', hash), sharedUser('b', hash));

        await expect(
          service.login({ login: shared, password: 'same-password' }),
        ).rejects.toThrow('Multiple workspaces match these credentials');
      });

      it('refuses a password matching neither, as a failure tied to no user', async () => {
        await addUsers(
          sharedUser('a', sha256('legacy-a')),
          sharedUser('b', sha256('legacy-b')),
        );
        const work = observeBcrypt();

        await expect(
          service.login({ login: shared, password: 'matches-neither' }),
        ).rejects.toEqual(INVALID_LOGIN);

        expect(lockout.record).toHaveBeenCalledTimes(1);
        expect(lockout.record).toHaveBeenCalledWith(
          failedAttempt(shared, null),
        );
        expect(work.hashing).not.toHaveBeenCalled();
        expect(audit.recordEvent).not.toHaveBeenCalled();
        expect(summaryOf('user-a', 'tenant-a')?.lastLoginAt).toBeNull();
        expect(summaryOf('user-b', 'tenant-b')?.lastLoginAt).toBeNull();
      });

      it('does not accept one tenant password for the other tenant, but does for its own', async () => {
        await addUsers(
          sharedUser('a', sha256('legacy-a')),
          sharedUser('b', sha256('legacy-b')),
        );
        const work = observeBcrypt();

        await expect(
          service.login({
            login: shared,
            password: 'legacy-b',
            tenantId: 'tenant-a',
          }),
        ).rejects.toEqual(INVALID_LOGIN);

        expect(lockout.record).toHaveBeenCalledWith(
          failedAttempt(shared, 'user-a'),
        );
        expect(work.hashing).not.toHaveBeenCalled();
        expect(summaryOf('user-a', 'tenant-a')?.lastLoginAt).toBeNull();

        const result = await service.login({
          login: shared,
          password: 'legacy-b',
          tenantId: 'tenant-b',
        });

        expect(result.user).toMatchObject({
          id: 'user-b',
          tenantId: 'tenant-b',
        });
        expect(lockout.record).toHaveBeenLastCalledWith(
          expect.objectContaining({ userId: 'user-b', success: true }),
        );
        expect(work.hashing).toHaveBeenCalledTimes(1);
        expect(summaryOf('user-a', 'tenant-a')?.lastLoginAt).toBeNull();
      });
    });
  });

  describe('session tokens', () => {
    const signIn = async () =>
      (await service.login({ login: 'admin', password: ADMIN_PASSWORD })).token;

    it('returns the signed-in user for a valid token', async () => {
      const user = await service.getCurrentUser(await signIn());

      expect(user.login).toBe('admin');
      expect(user.roles).toContain('system_admin');
    });

    it.each([
      ['tampered', (token: string) => `${token.slice(0, -5)}XXXXX`],
      ['malformed', () => 'notavalidtoken'],
      ['empty', () => ''],
    ])('refuses a %s token', async (_label, corrupt) => {
      await expect(
        service.getCurrentUser(corrupt(await signIn())),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it.each([
      ['deactivated', { isActive: false }],
      ['converted to an AI principal', { principalType: 'ai' }],
      ['moved to another tenant', { tenantId: 'other' }],
    ])(
      'refuses at once a session whose user was %s',
      async (_label, change) => {
        const token = await signIn();
        connectDatabase();
        await expect(service.getCurrentUser(token)).resolves.toMatchObject({
          id: 'admin-id',
        });

        Object.assign(db.users[0]!, change);

        await expect(service.getCurrentUser(token)).rejects.toThrow(
          'User not found or inactive',
        );
      },
    );

    it('refuses a session issued before the stored authorization epoch moved', async () => {
      const token = await signIn();
      connectDatabase();
      db.users[0]!.authorizationEpoch = 1;

      await expect(service.getCurrentUser(token)).rejects.toThrow(
        'Session security state changed',
      );
    });
  });

  describe('administrator-issued service API tokens', () => {
    const issuer = () => actorIn();
    const proof = (authorizationEpoch = 0, actorUserId = 'actor-id') => ({
      source: 'session' as const, sessionId: 'synthetic-issuer-session', authorizationEpoch, actorUserId,
    });
    const robotId = 'robot-id';
    const original = () => ({ id: 'service-token', tenantId: 'default', userId: robotId,
      name: 'Existing service token', tokenHash: sha256('tpl_pat_service-original'), prefix: 'tpl_pat_service',
      expiresAt: inFuture(), revokedAt: null, lastUsedAt: null, createdAt: new Date(), updatedAt: new Date() });
    const controller = () => new ServiceAccountsController(new ServiceAccountsService(db.prisma as never, service, audit as never));
    const run = (mode: 'issue' | 'rotate', session = proof()) => {
      const request = { authContext: session } as AuthenticatedRequest;
      return mode === 'issue'
        ? controller().issueToken(issuer(), robotId, { name: 'New service token' }, request)
        : controller().rotateToken(issuer(), robotId, 'service-token', request);
    };

    beforeEach(async () => {
      await addUsers(userRow({ id: 'actor-id', login: 'actor' }),
        userRow({ id: robotId, login: 'robot', principalType: 'service', passwordHash: null }));
      connectDatabase();
    });

    for (const mode of ['issue', 'rotate'] as const) {
      it.each(['reset', 'login', 'email', 'deactivate', 'reactivate'])(
        `${mode}: rejects an admitted administrator after %s commits during account lookup without token writes`, async transition => {
          if (mode === 'rotate') db.apiTokens.push(original());
          const snapshot = db.apiTokens.map(row => ({ ...row }));
          let entered!: () => void, release!: () => void;
          const ready = new Promise<void>(resolve => entered = resolve);
          const resume = new Promise<void>(resolve => release = resolve);
          const lookup = db.prisma.authUser.findFirst.getMockImplementation()!;
          db.prisma.authUser.findFirst.mockImplementationOnce(async args => {
            const row = await lookup(args); entered(); await resume; return row;
          });
          const result = run(mode).then(() => null, (error: unknown) => error);
          await ready;
          const current = db.users.find(row => row.id === issuer().id)!;
          current.authorizationEpoch += 1;
          if (transition === 'login') current.login = 'changed-login';
          if (transition === 'email') current.email = 'changed@example.test';
          if (transition === 'deactivate') current.isActive = false;
          release();
          expect(await result).toBeInstanceOf(UnauthorizedException);
          expect(db.apiTokens).toEqual(snapshot);
          expect(db.prisma.apiToken.create).not.toHaveBeenCalled();
          expect(db.prisma.apiToken.update).not.toHaveBeenCalled();
        });

      it.each(['moved', 'removed', 'inactive'])(`${mode}: rechecks the service owner after lookup when %s`, async transition => {
        if (mode === 'rotate') db.apiTokens.push(original());
        const lookup = db.prisma.authUser.findFirst.getMockImplementation()!;
        db.prisma.authUser.findFirst.mockImplementationOnce(async args => {
          const row = { ...await lookup(args) };
          const index = db.users.findIndex(user => user.id === robotId);
          if (transition === 'moved') db.users[index]!.tenantId = 'other-tenant';
          if (transition === 'removed') db.users.splice(index, 1);
          if (transition === 'inactive') db.users[index]!.isActive = false;
          return row;
        });
        await expect(run(mode)).rejects.toBeInstanceOf(UnauthorizedException);
        expect(db.prisma.apiToken.create).not.toHaveBeenCalled();
        expect(db.prisma.apiToken.update).not.toHaveBeenCalled();
      });

      it.each(['actor-id', 'zz-issuer'])(`${mode}: locks all principals in sorted order for issuer %s`, async id => {
        const human = db.users.find(row => row.id === 'actor-id')!;
        human.id = id;
        if (mode === 'rotate') db.apiTokens.push(original());
        const actor = { ...issuer(), id };
        const accounts = new ServiceAccountsService(db.prisma as never, service, audit as never);
        const call = mode === 'issue' ? accounts.issueToken.bind(accounts) : accounts.rotateToken.bind(accounts);
        // Cast permits the RED run against the old three-argument signature.
        await (call as (...args: unknown[]) => Promise<unknown>)(actor, robotId,
          mode === 'issue' ? { name: 'Ordered' } : 'service-token', proof(0, id));
        expect(db.lockedUserIds).toEqual([id, robotId].sort());
      });
    }

    it('binds the proof to the issuer, requires it on the administrator path, and accepts the fresh epoch', async () => {
      const robot = { ...issuer(), id: robotId, principalType: 'service' as const };
      await expect(service.createApiToken(robot, { name: 'Missing proof' }, issuer())).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(run('issue', proof(0, 'other-human'))).rejects.toBeInstanceOf(UnauthorizedException);
      db.users.find(row => row.id === issuer().id)!.authorizationEpoch = 1;
      await expect(run('issue', proof(1))).resolves.toBeDefined();
      expect(db.apiTokens).toHaveLength(1);
    });

    it('deduplicates the row lock and refuses a human issuer whose identity is now the service owner', async () => {
      const robot = { ...issuer(), id: robotId, principalType: 'service' as const };
      await expect(service.createApiToken(robot, { name: 'Changed principal' },
        { ...issuer(), id: robotId }, proof(0, robotId))).rejects.toBeInstanceOf(UnauthorizedException);
      expect(db.lockedUserIds).toEqual([robotId]);
      expect(db.apiTokens).toEqual([]);
    });

    it('retains an issued service credential after unrelated human security changes and permits internal service-only setup', async () => {
      const issued = await run('issue');
      db.users.find(row => row.id === issuer().id)!.authorizationEpoch = 1;
      await expect(service.authenticateBearerToken(issued.token)).resolves.toMatchObject({ user: { id: robotId } });
      await expect(service.createApiToken({ ...issuer(), id: robotId, principalType: 'service' },
        { name: 'Trusted internal service fixture' })).resolves.toBeDefined();
    });
  });

  describe('personal API tokens', () => {
    const session = (authorizationEpoch = 0, actorUserId = 'actor-id') => ({
      source: 'session' as const, sessionId: 'admitted-browser-session', authorizationEpoch, actorUserId,
    });
    const issueWithSession = (proof = session()) => service.createApiToken(actorIn(),
      { name: 'Admitted request' }, actorIn(), proof);
    const owner = () =>
      userRow({ id: 'actor-id', login: 'actor', rolesJson: ['sales_manager'] });
    const tokenRow = (overrides: Row = {}): Row => ({
      id: 'token-id',
      tenantId: 'default',
      userId: 'actor-id',
      name: 'Agent',
      tokenHash: sha256('tpl_pat_test-token'),
      prefix: 'tpl_pat_abcdef',
      lastUsedAt: null,
      expiresAt: inFuture(),
      revokedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...overrides,
    });

    beforeEach(async () => {
      await addUsers(owner());
      connectDatabase();
    });

    it.each(['password reset', 'login change', 'confirmed email change', 'deactivate and reactivate'])(
      'refuses an admitted old-session issuance when %s commits before its principal lock', async () => {
        let entered!: () => void, release!: () => void;
        const waiting = new Promise<void>(resolve => entered = resolve);
        const resume = new Promise<void>(resolve => release = resolve);
        const query = db.prisma.$queryRaw.getMockImplementation()!;
        db.prisma.$queryRaw.mockImplementationOnce(async (args: { sql: string; values: unknown[] }) => { entered(); await resume; return query(args); });
        const result = issueWithSession().then(() => 'issued', () => 'denied');
        await waiting;
        const current = db.users.find(user => user.id === 'actor-id')!;
        current.authorizationEpoch += 1;
        release();
        expect(await result).toBe('denied');
        expect(db.apiTokens).toEqual([]);
      });

    it('binds issuance to the admitted person and accepts a fresh session after recovery', async () => {
      db.users.find(user => user.id === 'actor-id')!.authorizationEpoch = 1;
      await expect(issueWithSession(session(1, 'another-person'))).rejects.toThrow();
      await expect(issueWithSession(session(1))).resolves.toBeDefined();
      expect(db.apiTokens).toHaveLength(1);
    });

    it('does not revoke the old token when a stale browser session attempts rotation', async () => {
      db.apiTokens.push(tokenRow());
      db.users.find(user => user.id === 'actor-id')!.authorizationEpoch = 1;
      const result = service.rotateApiToken(actorIn(), 'token-id', actorIn(), session());
      await expect(result).rejects.toThrow();
      expect(db.apiTokens).toHaveLength(1);
      expect(db.apiTokens[0]!.revokedAt).toBeNull();
    });

    it('shows the raw token once, stores only its hash, and that token then authenticates', async () => {
      const created = await service.createApiToken(actorIn(), {
        name: 'AI assistant',
        expiresInDays: 90,
      }, undefined, { source: 'session', actorUserId: (actorIn()).id, sessionId: 'synthetic-fixture-session', authorizationEpoch: 0 });

      expect(created.token).toMatch(/^tpl_pat_/);
      expect(created.item.prefix).toBe(created.token.slice(0, 16));
      expect(db.apiTokens[0]).toMatchObject({
        name: 'AI assistant',
        tenantId: 'default',
        userId: 'actor-id',
      });
      expect(db.apiTokens[0]!.tokenHash).toBe(sha256(created.token));
      expect(JSON.stringify(db.apiTokens)).not.toContain(created.token);
      expect(audit.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'auth.api_token_created' }),
      );

      await expect(
        service.authenticateBearerToken(created.token),
      ).resolves.toMatchObject({
        user: { id: 'actor-id' },
        auth: {
          source: 'api_token',
          tokenId: created.item.id,
          tokenName: 'AI assistant',
        },
      });
    });

    it.each([
      ['the default', undefined, 180],
      ['the maximum for a longer request', 1000, 365],
      ['the minimum for a shorter request', 0, 1],
    ])('gives a new token %s lifetime', async (_label, expiresInDays, days) => {
      const before = Date.now();

      const { item } = await service.createApiToken(actorIn(), {
        name: 'Agent',
        expiresInDays,
      }, undefined, { source: 'session', actorUserId: (actorIn()).id, sessionId: 'synthetic-fixture-session', authorizationEpoch: 0 });

      const lifetime = new Date(item.expiresAt).getTime() - before;
      expect(Math.round(lifetime / 86_400_000)).toBe(days);
    });

    it.each([
      ['no name', '   ', 'Token name is required'],
      [
        'a name over 80 characters',
        'x'.repeat(81),
        'Token name must be 80 characters or less',
      ],
    ])('refuses a token with %s', async (_label, name, message) => {
      await expect(service.createApiToken(actorIn(), { name }, undefined, { source: 'session', actorUserId: (actorIn()).id, sessionId: 'synthetic-fixture-session', authorizationEpoch: 0 })).rejects.toThrow(
        message,
      );
      expect(db.apiTokens).toEqual([]);
    });

    it('does not issue a token to a user deactivated in the meantime', async () => {
      db.users.find((user) => user.id === 'actor-id')!.isActive = false;

      await expect(
        service.createApiToken(actorIn(), { name: 'Agent' }, undefined, { source: 'session', actorUserId: (actorIn()).id, sessionId: 'synthetic-fixture-session', authorizationEpoch: 0 }),
      ).rejects.toThrow('User not found or inactive');
      expect(db.apiTokens).toEqual([]);
    });

    it('authenticates as the owner with the permissions of the owner current roles', async () => {
      db.apiTokens.push(tokenRow());

      const result =
        await service.authenticateBearerToken('tpl_pat_test-token');

      expect(result.user).toMatchObject({
        id: 'actor-id',
        tenantId: 'default',
      });
      expect(result.user.permissions).toContain('rfq.read');
      expect(result.auth).toEqual({
        source: 'api_token',
        tokenId: 'token-id',
        tokenName: 'Agent',
        tokenPrefix: 'tpl_pat_abcdef',
      });
      expect(db.apiTokens[0]!.lastUsedAt).toBeInstanceOf(Date);
    });

    it('stamps last use at most once a minute', async () => {
      db.apiTokens.push(tokenRow());

      await service.authenticateBearerToken('tpl_pat_test-token');
      const stamped = db.apiTokens[0]!.lastUsedAt;
      db.apiTokens[0]!.lastUsedAt = null;
      await service.authenticateBearerToken('tpl_pat_test-token');

      expect(stamped).toBeInstanceOf(Date);
      expect(db.apiTokens[0]!.lastUsedAt).toBeNull();
    });

    it.each([
      ['revoked', { revokedAt: new Date() }],
      ['expired', { expiresAt: new Date(Date.now() - 60_000) }],
    ])('refuses a %s token at once', async (_label, state) => {
      db.apiTokens.push(tokenRow(state));

      await expect(
        service.authenticateBearerToken('tpl_pat_test-token'),
      ).rejects.toThrow('Invalid or expired API token');
    });

    it.each([
      ['a deactivated human', { isActive: false }],
      ['an AI principal', { principalType: 'ai' }],
    ])('refuses a token owned by %s', async (_label, ownerState) => {
      Object.assign(
        db.users.find((user) => user.id === 'actor-id')!,
        ownerState,
      );
      db.apiTokens.push(tokenRow());

      await expect(
        service.authenticateBearerToken('tpl_pat_test-token'),
      ).rejects.toThrow('User not found or inactive');
    });

    it('limits one token to 600 requests a minute and says when to retry', async () => {
      db.apiTokens.push(tokenRow());
      for (let call = 0; call < 600; call += 1) {
        await service.authenticateBearerToken('tpl_pat_test-token');
      }

      const refusal = await service
        .authenticateBearerToken('tpl_pat_test-token')
        .catch((error: unknown) => error);

      expect((refusal as HttpException).getStatus()).toBe(429);
      expect((refusal as HttpException).getResponse()).toMatchObject({
        code: 'API_TOKEN_RATE_LIMIT_EXCEEDED',
        retryAfterSeconds: expect.any(Number),
      });
    });

    it('stops accepting a token once its owner revokes it, and audits that once', async () => {
      db.apiTokens.push(tokenRow());

      await service.revokeApiToken(actorIn(), 'token-id');
      await service.revokeApiToken(actorIn(), 'token-id');

      await expect(
        service.authenticateBearerToken('tpl_pat_test-token'),
      ).rejects.toThrow('Invalid or expired API token');
      expect(
        audit.recordEvent.mock.calls.filter(
          ([event]) => event.action === 'auth.api_token_revoked',
        ),
      ).toHaveLength(1);
    });

    it.each([
      ['another user', { userId: 'someone-else' }],
      ['another tenant', { tenantId: 'other' }],
    ])(
      'does not let a user revoke or rotate a token of %s',
      async (_label, ownership) => {
        db.apiTokens.push(tokenRow(ownership));

        await expect(
          service.revokeApiToken(actorIn(), 'token-id'),
        ).rejects.toThrow('API token not found');
        await expect(
          service.rotateApiToken(actorIn(), 'token-id', undefined, { source: 'session', actorUserId: (actorIn()).id, sessionId: 'synthetic-fixture-session', authorizationEpoch: 0 }),
        ).rejects.toThrow('API token not found');
        expect(db.apiTokens[0]!.revokedAt).toBeNull();
      },
    );

    it('rotation revokes the old token and issues a new one for the remaining lifetime only', async () => {
      db.apiTokens.push(tokenRow({ expiresAt: inFuture(10 * 86_400_000) }));

      const rotated = await service.rotateApiToken(actorIn(), 'token-id', undefined, { source: 'session', actorUserId: (actorIn()).id, sessionId: 'synthetic-fixture-session', authorizationEpoch: 0 });

      await expect(
        service.authenticateBearerToken('tpl_pat_test-token'),
      ).rejects.toThrow('Invalid or expired API token');
      await expect(
        service.authenticateBearerToken(rotated.token),
      ).resolves.toMatchObject({ user: { id: 'actor-id' } });
      expect(rotated.item.name).toBe('Agent (rotated)');
      const lifetime = new Date(rotated.item.expiresAt).getTime() - Date.now();
      expect(Math.round(lifetime / 86_400_000)).toBe(10);
    });

    it('lists only the tokens of the actor in the actor tenant', async () => {
      db.apiTokens.push(
        tokenRow(),
        tokenRow({ id: 'foreign-user', userId: 'someone-else' }),
        tokenRow({ id: 'foreign-tenant', tenantId: 'other' }),
      );

      const { items } = await service.listApiTokens(actorIn());

      expect(items.map((item) => item.id)).toEqual(['token-id']);
    });
  });

  describe('creating users', () => {
    const newUser = (overrides: Row = {}) => ({
      login: 'newuser',
      password: 'Test-password-fixture-123',
      displayName: 'New User',
      roles: ['sales_manager'],
      ...overrides,
    });

    it('creates a user with the requested roles and audits it', async () => {
      const { user } = await service.createUser(newUser(), actorIn());

      expect(user).toMatchObject({
        login: 'newuser',
        roles: ['sales_manager'],
      });
      expect(summaryOf(user.id)).toBeDefined();
      expect(audit.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'auth.user_created',
          entityId: user.id,
        }),
      );
    });

    it('refuses a login that already exists in the tenant', async () => {
      await service.createUser(newUser(), actorIn());

      await expect(
        service.createUser(newUser({ displayName: 'Duplicate' }), actorIn()),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it.each([
      [
        'an empty login',
        { login: '  ' },
        'Login, password, and display name are required',
      ],
      ['no roles', { roles: [] }, 'At least one role is required'],
      ['an unknown role', { roles: ['no_such_role'] }, 'Unknown role supplied'],
    ])('refuses a user with %s', async (_label, change, message) => {
      await expect(
        service.createUser(newUser(change), actorIn()),
      ).rejects.toThrow(message);
    });
  });

  describe('changing roles', () => {
    it('applies the new roles', async () => {
      const user = await addUsers(userRow({ rolesJson: ['sales_manager'] }));

      const result = await service.updateUserRoles(
        user.id,
        { roles: ['purchaser'] },
        actorIn(),
      );

      expect(result.user.roles).toEqual(['purchaser']);
    });

    it('refuses to remove system_admin from the last active administrator', async () => {
      await expect(
        service.updateUserRoles('admin-id', { roles: ['director'] }, actorIn()),
      ).rejects.toThrow(
        'Cannot remove system_admin from the last active administrator',
      );
    });

    it.each([
      ['inactive', { isActive: false }],
      ['in another tenant', { tenantId: 'other' }],
    ])(
      'does not count an administrator who is %s as the remaining one',
      async (_label, state) => {
        await addUsers(
          adminRow({ id: 'other-admin', login: 'other-admin', ...state }),
        );

        await expect(
          service.updateUserRoles(
            'admin-id',
            { roles: ['director'] },
            actorIn(),
          ),
        ).rejects.toThrow('Cannot remove system_admin');
      },
    );

    it('allows removing system_admin while another active administrator remains', async () => {
      await addUsers(adminRow({ id: 'other-admin', login: 'other-admin' }));

      const result = await service.updateUserRoles(
        'admin-id',
        { roles: ['director'] },
        actorIn(),
      );

      expect(result.user.roles).toEqual(['director']);
    });

    it('takes the user lock and ends sessions when the change removes a permission', async () => {
      const user = await addUsers(userRow({ rolesJson: ['sales_manager'] }));
      connectDatabase();

      await service.updateUserRoles(
        user.id,
        { roles: ['logistician'] },
        actorIn(),
      );

      expect(db.lockedUserIds).toEqual([user.id]);
      expect(user.rolesJson).toEqual(['logistician']);
      expect(user.authorizationEpoch).toBe(1);
      expect(user.permissionsJson.length).toBeGreaterThan(0);
    });

    it('keeps sessions when the change only adds permissions', async () => {
      const user = await addUsers(userRow({ rolesJson: ['sales_manager'] }));
      connectDatabase();

      await service.updateUserRoles(
        user.id,
        { roles: ['sales_manager', 'logistician'] },
        actorIn(),
      );

      expect(user.rolesJson).toEqual(['sales_manager', 'logistician']);
      expect(user.authorizationEpoch).toBe(0);
      expect(db.lockedUserIds).toEqual([]);
    });

    it('keeps AI principals out of human user administration and shows only this tenant', async () => {
      await addUsers(
        userRow({
          id: 'ai-id',
          login: 'ai.rfq.12345678',
          principalType: 'ai',
          rolesJson: ['ai_employee'],
        }),
        userRow({ id: 'foreign-id', login: 'foreign', tenantId: 'other' }),
      );

      expect(service.listUsers('default').map((user) => user.id)).toEqual([
        'admin-id',
      ]);
      await expect(
        service.updateUserRoles(
          'ai-id',
          { roles: ['system_admin'] },
          actorIn(),
        ),
      ).rejects.toThrow('User not found');
      await expect(
        service.updateUserRoles(
          'foreign-id',
          { roles: ['system_admin'] },
          actorIn(),
        ),
      ).rejects.toThrow('User not found');
    });
  });

  describe('changing role permissions', () => {
    it('locks affected users and ends their sessions when a permission is revoked', async () => {
      await addRole('oauth-manager', [
        'dashboard.read',
        'email.connections.personal.manage',
      ]);
      const user = await addUsers(userRow({ rolesJson: ['oauth-manager'] }));
      connectDatabase();

      await service.updateRolePermissions(
        'oauth-manager',
        { permissions: ['dashboard.read'] } as never,
        actorIn(),
      );

      expect(db.lockedUserIds).toEqual([user.id]);
      expect(user.permissionsJson).toEqual(['dashboard.read']);
      expect(user.authorizationEpoch).toBe(1);
      expect(
        db.roles.find((role) => role.code === 'oauth-manager')!.permissionsJson,
      ).toEqual(['dashboard.read']);
    });

    it('does not touch a user of another tenant sharing the role code', async () => {
      await addRole('oauth-manager', [
        'dashboard.read',
        'email.connections.personal.manage',
      ]);
      const foreign = await addUsers(
        userRow({
          id: 'foreign-id',
          login: 'foreign',
          tenantId: 'other',
          rolesJson: ['oauth-manager'],
        }),
      );
      connectDatabase();

      await service.updateRolePermissions(
        'oauth-manager',
        { permissions: ['dashboard.read'] } as never,
        actorIn(),
      );

      expect(foreign.authorizationEpoch).toBe(0);
      expect(foreign.permissionsJson).toEqual([]);
    });

    it('refuses to change a role of another tenant', async () => {
      await addRole('foreign-role', ['dashboard.read'], 'other');

      await expect(
        service.updateRolePermissions(
          'foreign-role',
          { permissions: [] } as never,
          actorIn(),
        ),
      ).rejects.toThrow('Cannot modify roles belonging to another tenant');
    });

    it('refuses an unknown permission', async () => {
      await addRole('oauth-manager', ['dashboard.read']);

      await expect(
        service.updateRolePermissions(
          'oauth-manager',
          { permissions: ['no.such.permission'] } as never,
          actorIn(),
        ),
      ).rejects.toThrow('Unknown permission supplied');
    });
  });

  describe('activating and deactivating users', () => {
    it('deactivates a user, runs offboarding and audits it', async () => {
      const user = await addUsers(userRow());
      const actor = actorIn();

      const result = await service.setUserActive(
        user.id,
        { isActive: false },
        actor,
      );

      expect(result.user.isActive).toBe(false);
      expect(offboarding.offboardAuthorizedUser).toHaveBeenCalledWith(
        actor,
        user.id,
      );
      expect(audit.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'auth.user_deactivated',
          entityId: user.id,
        }),
      );
    });

    it('does not run offboarding when reactivating', async () => {
      const user = await addUsers(userRow({ isActive: false }));

      const result = await service.setUserActive(
        user.id,
        { isActive: true },
        actorIn(),
      );

      expect(result.user.isActive).toBe(true);
      expect(offboarding.offboardAuthorizedUser).not.toHaveBeenCalled();
      expect(audit.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'auth.user_activated',
          entityId: user.id,
        }),
      );
    });

    it('runs offboarding again when an inactive user is deactivated again', async () => {
      const user = await addUsers(userRow({ isActive: false }));
      const actor = actorIn();

      await expect(
        service.setUserActive(user.id, { isActive: false }, actor),
      ).resolves.toMatchObject({
        user: { isActive: false },
      });

      expect(offboarding.offboardAuthorizedUser).toHaveBeenCalledWith(
        actor,
        user.id,
      );
    });

    it('does not offboard a user from another tenant', async () => {
      const user = await addUsers(userRow());

      await expect(
        service.setUserActive(
          user.id,
          { isActive: false },
          actorIn('another-tenant'),
        ),
      ).rejects.toThrow('User not found');

      expect(offboarding.offboardAuthorizedUser).not.toHaveBeenCalled();
    });

    it('keeps the user active when offboarding fails', async () => {
      const user = await addUsers(userRow());
      offboarding.offboardAuthorizedUser.mockRejectedValueOnce(
        new Error('offboarding failed'),
      );

      await expect(
        service.setUserActive(user.id, { isActive: false }, actorIn()),
      ).rejects.toThrow('offboarding failed');

      expect(summaryOf(user.id)?.isActive).toBe(true);
    });

    it('commits the deactivation inside the offboarding transaction and ends sessions', async () => {
      const user = await addUsers(userRow());
      connectDatabase();

      await service.setUserActive(user.id, { isActive: false }, actorIn());

      expect(offboarding.offboardAuthorizedUser).toHaveBeenCalledWith(
        expect.anything(),
        user.id,
        expect.any(Function),
      );
      expect(user).toMatchObject({
        isActive: false,
        authorizationEpoch: 1,
        disabledAt: expect.any(Date),
      });
    });

    it('does not reset the disable date when deactivating an already inactive user', async () => {
      const disabledAt = new Date('2026-01-01T00:00:00.000Z');
      const user = await addUsers(userRow({ isActive: false, disabledAt }));
      connectDatabase();

      await service.setUserActive(user.id, { isActive: false }, actorIn());

      expect(user.disabledAt).toBe(disabledAt);
    });

    it('reactivates in the database and clears the disable date', async () => {
      const user = await addUsers(
        userRow({ isActive: false, disabledAt: new Date() }),
      );
      connectDatabase();

      await service.setUserActive(user.id, { isActive: true }, actorIn());

      expect(user).toMatchObject({ isActive: true, disabledAt: null });
      expect(db.lockedUserIds).toEqual([user.id]);
    });

    it('refuses to reactivate an identity whose credentials were erased', async () => {
      const user = await addUsers(userRow({ isActive: false }));
      db.prisma.piiAnonymizationLog.findFirst.mockResolvedValueOnce({
        id: 'erasure',
      });
      connectDatabase();

      await expect(
        service.setUserActive(user.id, { isActive: true }, actorIn()),
      ).rejects.toThrow('Erased identity cannot be reactivated');

      expect(user.isActive).toBe(false);
    });

    it('refuses to deactivate the last active administrator', async () => {
      await expect(
        service.setUserActive('admin-id', { isActive: false }, actorIn()),
      ).rejects.toThrow('Cannot deactivate the last active administrator');
    });

    it('allows deactivating an administrator while another active one remains', async () => {
      await addUsers(adminRow({ id: 'other-admin', login: 'other-admin' }));

      const result = await service.setUserActive(
        'admin-id',
        { isActive: false },
        actorIn(),
      );

      expect(result.user.isActive).toBe(false);
    });
  });

  describe('deleting users', () => {
    it('offboards and removes the employee, and audits it', async () => {
      const user = await addUsers(userRow());
      const actor = actorIn();

      await expect(service.deleteUser(user.id, actor)).resolves.toEqual({
        ok: true,
        disposition: 'deleted',
      });

      expect(offboarding.offboardAuthorizedUser).toHaveBeenCalledWith(
        actor,
        user.id,
      );
      expect(summaryOf(user.id)).toBeUndefined();
      expect(audit.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'auth.user_deleted',
          entityId: user.id,
        }),
      );
    });

    it('keeps the employee when offboarding fails', async () => {
      const user = await addUsers(userRow());
      offboarding.offboardAuthorizedUser.mockRejectedValueOnce(
        new Error('offboarding failed'),
      );

      await expect(service.deleteUser(user.id, actorIn())).rejects.toThrow(
        'offboarding failed',
      );

      expect(summaryOf(user.id)).toBeDefined();
    });

    it('deletes the row inside the offboarding transaction', async () => {
      const user = await addUsers(userRow());
      connectDatabase();

      await expect(service.deleteUser(user.id, actorIn())).resolves.toEqual({
        ok: true,
        disposition: 'deleted',
      });

      expect(offboarding.offboardAuthorizedUser).toHaveBeenCalledWith(
        expect.anything(),
        user.id,
        expect.any(Function),
      );
      expect(db.users.map((row) => row.id)).not.toContain(user.id);
    });

    it.each([
      ['grant', 'emailConnectorGrant'],
      ['personal connector', 'emailConnector'],
    ] as const)(
      'deactivates instead of deleting a user with retained email %s history',
      async (_label, model) => {
        const user = await addUsers(
          userRow({
            inviteToken: 'invite',
            inviteExpiresAt: inFuture(),
            passwordHash: 'hash',
          }),
        );
        connectDatabase();
        db.prisma[model].count.mockResolvedValueOnce(1);

        await expect(service.deleteUser(user.id, actorIn())).resolves.toEqual({
          ok: true,
          disposition: 'deactivated',
        });

        expect(user).toMatchObject({
          isActive: false,
          authorizationEpoch: 1,
          inviteToken: null,
          inviteExpiresAt: null,
          passwordHash: null,
        });
        expect(db.users).toContain(user);
        expect(summaryOf(user.id)?.isActive).toBe(false);
        expect(audit.recordEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'auth.user_deactivated',
            entityId: user.id,
            detail: expect.objectContaining({
              source: 'delete_request',
              reason: 'retained_email_history',
            }),
          }),
        );
      },
    );

    it('refuses to delete the acting user', async () => {
      await expect(service.deleteUser('actor-id', actorIn())).rejects.toThrow(
        'You cannot delete your own account',
      );
    });

    it.each([
      ['of another tenant', { tenantId: 'other' }, 'User not found'],
      ['that is an AI principal', { principalType: 'ai' }, 'User not found'],
      [
        'who has already signed in',
        { lastLoginAt: new Date() },
        'Cannot delete a user who has already logged in',
      ],
    ])('refuses to delete a user %s', async (_label, state, message) => {
      const user = await addUsers(userRow(state));
      connectDatabase();

      await expect(service.deleteUser(user.id, actorIn())).rejects.toThrow(
        message,
      );

      expect(db.users).toContain(user);
      expect(offboarding.offboardAuthorizedUser).not.toHaveBeenCalled();
    });

    it('refuses to delete a user with audit history', async () => {
      const user = await addUsers(userRow());
      connectDatabase();
      db.prisma.authAuditEvent.count.mockResolvedValueOnce(1);

      await expect(service.deleteUser(user.id, actorIn())).rejects.toThrow(
        'audit history',
      );

      expect(db.users).toContain(user);
    });
  });

  describe('roles catalog', () => {
    it('lists staff roles and hides portal roles', () => {
      const codes = service.listRoles().map((role) => role.code);

      expect(codes).toEqual(
        expect.arrayContaining(['system_admin', 'director', 'sales_manager']),
      );
      expect(codes).not.toContain('customer_viewer');
      expect(codes).not.toContain('customer_manager');
    });
  });

  describe('requesting a password reset by email', () => {
    const sentMail = (fetchSpy: jest.SpyInstance, call = 0) =>
      JSON.parse(String(fetchSpy.mock.calls[call]![1]!.body)) as {
        to: string[];
        subject: string;
        html: string;
      };
    const accepted = () =>
      new Response(JSON.stringify({ id: 'email-accepted' }), { status: 200 });

    let owner: Row;

    beforeEach(async () => {
      owner = await addUsers(
        userRow({
          id: 'owner-id',
          login: 'owner',
          email: 'owner@example.test',
          lastLoginAt: new Date(),
        }),
      );
      connectDatabase();
      process.env.RESEND_API_KEY = 're_test_abcdefghijklmnopqrstuvwxyz123456';
      process.env.EMAIL_FROM = 'Toplegen <noreply@example.test>';
    });

    it('stores one short-lived token and mails its link to the normalized address', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(accepted());
      const logs = captureLogs();
      const before = Date.now();

      await service.requestPasswordReset(' OWNER@EXAMPLE.TEST ');
      await flushDelivery();

      expect(db.resetTokens).toHaveLength(1);
      const [issued] = db.resetTokens;
      expect(issued).toMatchObject({
        userId: 'owner-id',
        userType: 'auth_user',
        recoveryTenantId: 'default',
      });
      expect(issued!.expiresAt.getTime() - before).toBeGreaterThanOrEqual(
        60 * 60 * 1000,
      );
      expect(issued!.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(
        60 * 60 * 1000,
      );
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.resend.com/emails',
        expect.objectContaining({ method: 'POST' }),
      );
      const mail = sentMail(fetchSpy);
      expect(mail.to).toEqual(['owner@example.test']);
      expect(mail.html).toContain(`reset-password?token=${issued!.token}`);
      expect(logs.log).toHaveBeenCalledWith(
        expect.stringContaining('accepted by Resend'),
      );
      expect(logs.all()).not.toContain(issued!.token);
    });

    it('does not claim delivery when the provider rejects, and neither reads nor logs its body', async () => {
      const cancelBody = jest.fn();
      const response = new Response(
        new ReadableStream({
          start: (controller) =>
            controller.enqueue(new TextEncoder().encode(LOG_BAIT)),
          cancel: cancelBody,
        }),
        { status: 403 },
      );
      const readBody = jest.spyOn(response, 'text');
      jest.spyOn(global, 'fetch').mockResolvedValue(response);
      const logs = captureLogs();

      await service.requestPasswordReset('owner@example.test');
      await flushDelivery();

      expect(logs.error).toHaveBeenCalledWith(
        'Resend email failed (403): provider rejection.',
      );
      expect(logs.warn).toHaveBeenCalledWith(
        expect.stringContaining('was not accepted'),
      );
      expect(logs.log).not.toHaveBeenCalled();
      expect(readBody).not.toHaveBeenCalled();
      expect(cancelBody).toHaveBeenCalledTimes(1);
      expect(logs.all()).not.toMatch(LEAKED);
    });

    it('aborts the request when discarding a rejected body fails, without leaking that error', async () => {
      const response = new Response(
        new ReadableStream({
          cancel: jest.fn().mockRejectedValue(new Error(LOG_BAIT)),
        }),
        { status: 503 },
      );
      let signal: AbortSignal | null | undefined;
      jest.spyOn(global, 'fetch').mockImplementation((_url, init) => {
        signal = init?.signal;
        return Promise.resolve(response);
      });
      const logs = captureLogs();

      await expect(
        service.requestPasswordReset('owner@example.test'),
      ).resolves.toBeUndefined();
      await flushDelivery();

      expect(signal?.aborted).toBe(true);
      expect(logs.error).toHaveBeenCalledWith(
        'Resend email failed (503): provider rejection.',
      );
      expect(logs.log).not.toHaveBeenCalled();
      expect(logs.all()).not.toMatch(LEAKED);
    });

    it('answers the public request without waiting for the provider', async () => {
      let resolveFetch!: (response: Response) => void;
      const fetchSpy = jest.spyOn(global, 'fetch').mockReturnValue(
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
      );

      await service.requestPasswordReset('owner@example.test');
      await flushDelivery();

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      resolveFetch(accepted());
      await flushDelivery();
    });

    it('answers the public request without waiting for the token to be stored', async () => {
      let finishStoring!: (value: object) => void;
      db.prisma.passwordResetToken.create.mockReturnValueOnce(
        new Promise<object>((resolve) => {
          finishStoring = resolve;
        }) as never,
      );
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(accepted());

      await service.requestPasswordReset('owner@example.test');
      await flushDelivery();
      expect(fetchSpy).not.toHaveBeenCalled();

      finishStoring({});
      await flushDelivery();
    });

    it('reports missing provider configuration without sending or claiming acceptance', async () => {
      delete process.env.RESEND_API_KEY;
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(accepted());
      const logs = captureLogs();

      await expect(
        service.requestPasswordReset('owner@example.test'),
      ).resolves.toBeUndefined();
      await flushDelivery();

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(logs.warn).toHaveBeenCalledWith(
        'RESEND_API_KEY not configured — transactional email was not sent.',
      );
      expect(logs.warn).toHaveBeenCalledWith(
        expect.stringContaining('was not accepted'),
      );
      expect(logs.log).not.toHaveBeenCalled();
    });

    it.each([
      ['an error', new Error(LOG_BAIT)],
      ['a thrown string', LOG_BAIT],
    ])(
      'reports a network failure without leaking %s',
      async (_kind, failure) => {
        jest.spyOn(global, 'fetch').mockRejectedValue(failure);
        const logs = captureLogs();

        await expect(
          service.requestPasswordReset('owner@example.test'),
        ).resolves.toBeUndefined();
        await flushDelivery();

        expect(logs.error).toHaveBeenCalledWith(
          'Resend email failed: network failure.',
        );
        expect(logs.warn).toHaveBeenCalledWith(
          expect.stringContaining('was not accepted'),
        );
        expect(logs.log).not.toHaveBeenCalled();
        expect(logs.all()).not.toMatch(LEAKED);
      },
    );

    it('survives a token storage failure without sending or leaking the exception', async () => {
      db.prisma.passwordResetToken.create.mockRejectedValueOnce(
        new Error(LOG_BAIT),
      );
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(accepted());
      const logs = captureLogs();

      await expect(
        service.requestPasswordReset('owner@example.test'),
      ).resolves.toBeUndefined();
      await flushDelivery();

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(logs.error).toHaveBeenCalledWith(
        expect.stringContaining('persistence failure'),
      );
      expect(logs.log).not.toHaveBeenCalled();
      expect(logs.all()).not.toMatch(LEAKED);
    });

    it('aborts a stalled provider request after the time limit and reports a timeout', async () => {
      jest.useFakeTimers();
      let signal: AbortSignal | null | undefined;
      jest.spyOn(global, 'fetch').mockImplementation((_url, init) => {
        signal = init?.signal;
        return new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () => reject(new DOMException(LOG_BAIT, 'AbortError')),
            { once: true },
          );
        });
      });
      const logs = captureLogs();

      await expect(
        service.requestPasswordReset('owner@example.test'),
      ).resolves.toBeUndefined();
      await jest.advanceTimersByTimeAsync(2_499);
      expect(signal?.aborted).toBe(false);
      expect(logs.error).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);

      expect(signal?.aborted).toBe(true);
      expect(logs.error).toHaveBeenCalledWith('Resend email failed: timeout.');
      expect(logs.log).not.toHaveBeenCalled();
      expect(logs.all()).not.toMatch(LEAKED);
    });

    it.each([
      ['an unknown address', 'unknown@example.test', {}],
      ['an inactive account', 'owner@example.test', { isActive: false }],
      ['an AI principal', 'owner@example.test', { principalType: 'ai' }],
      [
        'an account with a pending invitation',
        'owner@example.test',
        { inviteToken: 'pending', lastLoginAt: null },
      ],
    ])(
      'gives the same empty answer and sends nothing for %s',
      async (_kind, email, change) => {
        Object.assign(owner, change);
        const fetchSpy = jest
          .spyOn(global, 'fetch')
          .mockResolvedValue(accepted());

        await expect(
          service.requestPasswordReset(email),
        ).resolves.toBeUndefined();
        await flushDelivery();

        expect(db.resetTokens).toEqual([]);
        expect(fetchSpy).not.toHaveBeenCalled();
      },
    );

    it('sends nothing when the address belongs to accounts in two tenants', async () => {
      await addUsers(
        userRow({
          id: 'twin-id',
          login: 'twin',
          tenantId: 'other',
          email: 'owner@example.test',
        }),
      );
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(accepted());

      await service.requestPasswordReset('owner@example.test');
      await flushDelivery();

      expect(db.resetTokens).toEqual([]);
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('an administrator requesting a reset for a user', () => {
    const accepted = () =>
      new Response(JSON.stringify({ id: 'email-accepted' }), { status: 200 });
    const managedUser = (overrides: Row = {}) =>
      userRow({
        id: 'managed-a',
        tenantId: 'tenant-a',
        login: 'login-name-not-email',
        email: 'shared.custom@example.test',
        passwordHash: 'existing-password-hash',
        authorizationEpoch: 7,
        lastLoginAt: new Date(),
        ...overrides,
      });
    const sentTo = (fetchSpy: jest.SpyInstance) =>
      fetchSpy.mock.calls.map(
        ([, init]) => JSON.parse(String(init.body)).to[0],
      );

    let fetchSpy: jest.SpyInstance;

    beforeEach(() => {
      connectDatabase();
      process.env.RESEND_API_KEY = 're_test_abcdefghijklmnopqrstuvwxyz123456';
      fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockImplementation(async () => accepted());
    });

    it('targets the exact user despite an email duplicated in another tenant, and revokes only when the link is used', async () => {
      const target = await addUsers(
        managedUser(),
        managedUser({
          id: 'managed-b',
          tenantId: 'tenant-b',
          login: 'another-login',
        }),
      );
      const actor = actorIn('tenant-a');
      const before = Date.now();

      await expect(
        service.requestPasswordResetForUser(target.id, actor),
      ).resolves.toEqual({ ok: true });
      await flushDelivery();

      expect(db.resetTokens).toHaveLength(1);
      const [issued] = db.resetTokens;
      expect(issued).toMatchObject({
        userId: target.id,
        userType: 'auth_user',
        recoveryTenantId: 'tenant-a',
      });
      expect(issued!.expiresAt.getTime() - before).toBeGreaterThanOrEqual(
        60 * 60 * 1000,
      );
      expect(issued!.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(
        60 * 60 * 1000,
      );
      expect(sentTo(fetchSpy)).toEqual(['shared.custom@example.test']);
      expect(audit.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'auth.user_password_reset_requested',
          entityType: 'auth_user',
          entityId: target.id,
        }),
      );
      expect(target.passwordHash).toBe('existing-password-hash');
      expect(target.authorizationEpoch).toBe(7);

      await service.resetPassword(issued!.token, STRONG_PASSWORD);

      expect(target.authorizationEpoch).toBe(8);
      expect(target.passwordHash).not.toBe('existing-password-hash');
      expect(db.users.find((row) => row.id === 'managed-b')).toMatchObject({
        authorizationEpoch: 7,
        passwordHash: 'existing-password-hash',
      });
    });

    it('does not resolve a user in another tenant, even with the same email', async () => {
      await addUsers(managedUser({ id: 'managed-b', tenantId: 'tenant-b' }));

      await expect(
        service.requestPasswordResetForUser('managed-b', actorIn('tenant-a')),
      ).rejects.toThrow('User not found');

      expect(db.resetTokens).toEqual([]);
      expect(audit.recordEvent).not.toHaveBeenCalled();
    });

    it('does not mail an erased user whose cached copy is stale', async () => {
      const target = await addUsers(managedUser());
      db.users.splice(db.users.indexOf(target), 1);

      await expect(
        service.requestPasswordResetForUser(target.id, actorIn('tenant-a')),
      ).rejects.toThrow('Password reset is unavailable for this user');

      expect(db.resetTokens).toEqual([]);
      expect(audit.recordEvent).not.toHaveBeenCalled();
    });

    it('mails the current database address rather than a stale cached one', async () => {
      const target = await addUsers(managedUser());
      target.email = ' Current@Example.Test ';

      await service.requestPasswordResetForUser(target.id, actorIn('tenant-a'));
      await flushDelivery();

      expect(sentTo(fetchSpy)).toEqual(['current@example.test']);
    });

    it('does not send if the account is disabled after the token is issued, before delivery', async () => {
      const target = await addUsers(managedUser());
      const store =
        db.prisma.passwordResetToken.create.getMockImplementation()!;
      db.prisma.passwordResetToken.create.mockImplementationOnce(
        async (args) => {
          target.isActive = false;
          return store(args);
        },
      );

      await expect(
        service.requestPasswordResetForUser(target.id, actorIn('tenant-a')),
      ).resolves.toEqual({ ok: true });
      await flushDelivery();

      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('fails closed when the actor has no tenant', async () => {
      const target = await addUsers(managedUser());

      await expect(
        service.requestPasswordResetForUser(target.id, {
          ...actorIn(),
          tenantId: undefined,
        } as unknown as AuthUser),
      ).rejects.toThrow('User not found');

      expect(db.resetTokens).toEqual([]);
      expect(audit.recordEvent).not.toHaveBeenCalled();
    });

    it('is unavailable without a database', async () => {
      const target = await addUsers(managedUser());
      db.prisma.connectionEnabled = false;

      await expect(
        service.requestPasswordResetForUser(target.id, actorIn('tenant-a')),
      ).rejects.toThrow('Password reset is currently unavailable');
    });

    it.each([
      ['inactive', { isActive: false }, 'Password reset is unavailable'],
      [
        'with a pending invitation',
        { inviteToken: 'pending', lastLoginAt: null },
        'Password reset is unavailable',
      ],
      ['without an email', { email: '' }, 'Password reset is unavailable'],
      ['an AI principal', { principalType: 'ai' }, 'User not found'],
    ])('refuses a target that is %s', async (_label, state, message) => {
      const target = await addUsers(managedUser(state));

      await expect(
        service.requestPasswordResetForUser(target.id, actorIn('tenant-a')),
      ).rejects.toThrow(message);

      expect(db.resetTokens).toEqual([]);
      expect(audit.recordEvent).not.toHaveBeenCalled();
    });
  });

  describe('using a password reset link', () => {
    const resetToken = (overrides: Row = {}): Row => ({
      id: 'reset-id',
      userType: 'auth_user',
      userId: 'admin-id',
      token: 'reset-token',
      expiresAt: inFuture(),
      usedAt: null,
      recoveryTenantId: 'default',
      ...overrides,
    });
    const admin = () => db.users.find((row) => row.id === 'admin-id')!;

    it('changes the password, ends existing sessions in the database and the cache, and is single use', async () => {
      const { token: session } = await service.login({
        login: 'admin',
        password: ADMIN_PASSWORD,
      });
      connectDatabase();
      db.resetTokens.push(
        resetToken(),
        resetToken({ id: 'older-reset', token: 'older-token' }),
      );

      await expect(
        service.resetPassword('reset-token', STRONG_PASSWORD),
      ).resolves.toEqual({ ok: true });

      expect(db.lockedUserIds).toEqual(['admin-id']);
      expect(admin().authorizationEpoch).toBe(1);
      expect(bcrypt.compareSync(STRONG_PASSWORD, admin().passwordHash)).toBe(
        true,
      );
      expect(
        db.resetTokens.every((token) => token.usedAt instanceof Date),
      ).toBe(true);
      await expect(service.getCurrentUser(session)).rejects.toThrow(
        'Session security state changed',
      );
      await expect(
        service.resetPassword('reset-token', STRONG_PASSWORD),
      ).rejects.toThrow('Invalid or expired reset link');
      await expect(
        service.resetPassword('older-token', STRONG_PASSWORD),
      ).rejects.toThrow('Invalid or expired reset link');

      db.prisma.connectionEnabled = false;
      await expect(service.getCurrentUser(session)).rejects.toThrow(
        'Session security state changed',
      );
    });

    it('returns a login recovery grant only when asked for one', async () => {
      connectDatabase();
      db.resetTokens.push(resetToken());

      const result = await service.resetPassword(
        'reset-token',
        STRONG_PASSWORD,
        true,
      );

      expect(result.loginRecoveryGrant).toEqual(expect.any(String));
    });

    it.each([
      ['unknown', 'other-token', {}, {}],
      ['already used', 'reset-token', { usedAt: new Date() }, {}],
      [
        'expired',
        'reset-token',
        { expiresAt: new Date(Date.now() - 1000) },
        {},
      ],
      [
        'issued for a portal user',
        'reset-token',
        { userType: 'portal_user' },
        {},
      ],
      [
        'bound to another tenant',
        'reset-token',
        { recoveryTenantId: 'other' },
        {},
      ],
      ['for an inactive user', 'reset-token', {}, { isActive: false }],
      ['for an AI principal', 'reset-token', {}, { principalType: 'ai' }],
    ])(
      'refuses a link that is %s and changes nothing',
      async (_label, presented, tokenState, ownerState) => {
        connectDatabase();
        Object.assign(admin(), ownerState);
        db.resetTokens.push(resetToken(tokenState));

        await expect(
          service.resetPassword(presented, STRONG_PASSWORD),
        ).rejects.toThrow('Invalid or expired reset link');

        expect(admin()).toMatchObject({
          passwordHash: ADMIN_HASH,
          authorizationEpoch: 0,
        });
      },
    );

    it('refuses a link for a user outside the single-company tenant', async () => {
      service = await buildService(singleCompanyProfile('selected'));
      connectDatabase();
      db.resetTokens.push(resetToken());

      await expect(
        service.resetPassword('reset-token', STRONG_PASSWORD),
      ).rejects.toThrow('Invalid or expired reset link');
    });

    it('lets only one of two concurrent uses of a link win', async () => {
      connectDatabase();
      db.resetTokens.push(resetToken());
      const read =
        db.prisma.passwordResetToken.findUnique.getMockImplementation()!;
      db.prisma.passwordResetToken.findUnique.mockImplementationOnce(
        async (args) => {
          const snapshot = { ...(await read(args))! };
          db.resetTokens[0]!.usedAt = new Date();
          return snapshot;
        },
      );

      await expect(
        service.resetPassword('reset-token', STRONG_PASSWORD),
      ).rejects.toThrow('Invalid or expired reset link');

      expect(admin()).toMatchObject({
        passwordHash: ADMIN_HASH,
        authorizationEpoch: 0,
      });
    });

    it('does not restore a user deactivated while the link was being used', async () => {
      connectDatabase();
      db.resetTokens.push(resetToken());
      const consume =
        db.prisma.passwordResetToken.updateMany.getMockImplementation()!;
      db.prisma.passwordResetToken.updateMany.mockImplementationOnce(
        async (args) => {
          admin().isActive = false;
          return consume(args);
        },
      );

      await expect(
        service.resetPassword('reset-token', STRONG_PASSWORD),
      ).rejects.toThrow('Invalid or expired reset link');

      expect(admin()).toMatchObject({
        isActive: false,
        passwordHash: ADMIN_HASH,
        authorizationEpoch: 0,
      });
    });
  });
});
