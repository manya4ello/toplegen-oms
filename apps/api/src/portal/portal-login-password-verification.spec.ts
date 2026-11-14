import { createHash } from 'node:crypto';
import { Logger, UnauthorizedException } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { hashPassword } from '../auth/auth.seed';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { PrismaService } from '../database/prisma.service';
import { PortalAuthService } from './portal-auth.service';

// The password-check rules themselves (legacy hashes, low-cost hashes, synthetic work) are
// covered in auth/login-password-verification.spec.ts. This file pins how portal login uses
// them: which candidates count, what is recorded, which supplier access the token carries.

const currentPassword = 'portal-current-fixture-password';
const currentHash = hashPassword(currentPassword);
const legacyPassword = '  short ';
const legacyHash = createHash('sha256').update(legacyPassword).digest('hex');
const dummyPassword = 'tenant-login-dummy-work-only';
const dummyHash =
  '$2b$12$7wx39d.6QH9pwj2x0xj3dupMTymcxENqD0LunsGiVrM9o6yCD9WYq';
const email = 'client@example.com';
const identifier = `portal:${email}`;
const retryAt = new Date('2030-01-01T00:00:00.000Z');
const refusal = {
  message: 'Invalid email or password',
  error: 'Unauthorized',
  statusCode: 401,
};

function membership(tenant: string, overrides: Record<string, unknown> = {}) {
  return {
    tenantId: tenant,
    companyId: `company-${tenant}`,
    companyName: `Supplier ${tenant}`,
    canPlaceOrders: true,
    lang: 'he',
    status: 'active',
    ...overrides,
  };
}

type PortalUserRow = ReturnType<typeof portalUser>;
function portalUser(
  overrides: { passwordHash?: string | null; tenants?: unknown[] } = {},
) {
  return {
    id: 'portal-user-1',
    email,
    name: 'Portal Fixture',
    passwordHash: currentHash as string | null,
    authorizationEpoch: 7,
    tenants: [membership('tenant-a')] as ReturnType<typeof membership>[],
    ...overrides,
  };
}

function fixture(
  user: PortalUserRow | null,
  options: {
    locked?: boolean;
    connectionEnabled?: boolean;
    selectedTenant?: string;
  } = {},
) {
  const prisma = {
    connectionEnabled: options.connectionEnabled ?? true,
    portalUser: {
      findUnique: jest.fn(async () => user),
      update: jest.fn(async () => user),
    },
  };
  const lockout = {
    check: jest.fn(async () =>
      options.locked
        ? { locked: true, failures: 5, retryAt }
        : { locked: false, failures: 0 },
    ),
    record: jest.fn(async () => undefined),
  };
  let profile: DeploymentProfileService;
  if (options.selectedTenant) {
    profile = new DeploymentProfileService({
      NODE_ENV: 'test',
      DEPLOYMENT_PROFILE: 'single_company',
      SINGLE_COMPANY_TENANT_NAME: 'Selected Supplier',
      SINGLE_COMPANY_TENANT_SLUG: 'selected-supplier',
    });
    profile.selectTenant(options.selectedTenant);
  } else {
    profile = new DeploymentProfileService({
      NODE_ENV: 'test',
      DEPLOYMENT_PROFILE: 'legacy_saas',
    });
  }
  const service = new PortalAuthService(
    prisma as unknown as PrismaService,
    lockout as never,
    profile,
  );
  // Completed bcrypt comparisons are the observable "password work" of a login attempt.
  const work: Array<{ password: string; hash: string; matched: boolean }> = [];
  const realCompare = bcrypt.compareSync.bind(bcrypt);
  jest.spyOn(bcrypt, 'compareSync').mockImplementation((password, hash) => {
    const matched = realCompare(password, hash);
    work.push({ password, hash, matched });
    return matched;
  });
  return { service, prisma, lockout, work };
}

async function refused(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(UnauthorizedException);
  return (error as UnauthorizedException).getResponse();
}

function tokenClaims(token: string) {
  return JSON.parse(
    Buffer.from(token.split('.')[0]!, 'base64url').toString('utf8'),
  );
}

describe('portal login', () => {
  let previousSecret: string | undefined;
  let logs: jest.SpyInstance[];

  beforeEach(() => {
    previousSecret = process.env.AUTH_SESSION_SECRET;
    process.env.AUTH_SESSION_SECRET =
      'portal-login-work-test-secret-32-characters';
    logs = ['log', 'warn', 'error', 'debug', 'verbose'].map((method) =>
      jest
        .spyOn(Logger.prototype, method as 'log')
        .mockImplementation(() => undefined),
    );
  });

  afterEach(() => {
    try {
      const logged = JSON.stringify(logs.map((log) => log.mock.calls));
      for (const secret of [
        currentPassword,
        currentHash,
        legacyPassword,
        legacyHash,
        dummyPassword,
      ]) {
        expect(logged).not.toContain(secret);
      }
    } finally {
      jest.restoreAllMocks();
      if (previousSecret === undefined) delete process.env.AUTH_SESSION_SECRET;
      else process.env.AUTH_SESSION_SECRET = previousSecret;
    }
  });

  describe('refusals look identical and still cost one cost-12 comparison', () => {
    it.each([
      ['an unknown email', null, 'wrong-request-password'],
      [
        'a user without a password hash',
        portalUser({ passwordHash: null }),
        'wrong-request-password',
      ],
      [
        'a user with a blank password hash',
        portalUser({ passwordHash: '' }),
        'wrong-request-password',
      ],
      [
        'an unknown email with the public synthetic password',
        null,
        dummyPassword,
      ],
      [
        'a user without a password hash with the public synthetic password',
        portalUser({ passwordHash: null }),
        dummyPassword,
      ],
    ])('for %s', async (_name, user, password) => {
      const f = fixture(user);
      const response = await refused(
        f.service.login('  CLIENT@EXAMPLE.COM ', password),
      );

      expect(response).toEqual(refusal);
      expect(f.work).toEqual([
        { password, hash: dummyHash, matched: password === dummyPassword },
      ]);
      expect(f.prisma.portalUser.update).not.toHaveBeenCalled();
      expect(f.lockout.record).toHaveBeenCalledWith({
        identifier,
        success: false,
      });
    });

    it('for a wrong password: only the real credential is compared', async () => {
      const f = fixture(portalUser());
      const response = await refused(
        f.service.login(email, 'wrong-request-password'),
      );
      expect(response).toEqual(refusal);
      expect(f.work).toEqual([
        {
          password: 'wrong-request-password',
          hash: currentHash,
          matched: false,
        },
      ]);
      expect(f.prisma.portalUser.update).not.toHaveBeenCalled();
      expect(f.lockout.record).toHaveBeenCalledWith({
        identifier,
        userId: 'portal-user-1',
        success: false,
      });
    });

    it.each([
      ['a missing password', undefined],
      [
        'an object password',
        { toString: jest.fn(() => legacyPassword), password: currentPassword },
      ],
    ])(
      'for %s, which is never coerced to a string',
      async (_name, password) => {
        const f = fixture(portalUser());
        const response = await refused(
          f.service.login(email, password as unknown as string),
        );
        expect(response).toEqual(refusal);
        expect(f.work).toEqual([
          { password: '', hash: dummyHash, matched: false },
        ]);
        if (typeof password === 'object')
          expect(password.toString).not.toHaveBeenCalled();
      },
    );

    it.each(['missing', 'wrong-password', 'success'])(
      'records the optional audit context for %s attempts',
      async (scenario) => {
        const f = fixture(scenario === 'missing' ? null : portalUser());
        const context = { ip: '192.0.2.7', userAgent: 'identity-fixture' };
        const attempt = f.service.login(
          email,
          scenario === 'success' ? currentPassword : 'wrong',
          context,
        );
        if (scenario === 'success') await attempt;
        else await refused(attempt);
        expect(f.lockout.record).toHaveBeenCalledWith(
          expect.objectContaining(context),
        );
      },
    );
  });

  describe('before any password work', () => {
    it('a locked identifier gets a 401 with the retry time and no lookup, comparison or history', async () => {
      const f = fixture(portalUser(), { locked: true });
      const response = await refused(
        f.service.login('  CLIENT@EXAMPLE.COM ', currentPassword),
      );

      expect(response).toEqual({
        message: `Too many failed attempts. Try again after ${retryAt.toISOString()}.`,
        error: 'Unauthorized',
        statusCode: 401,
      });
      expect(f.lockout.check).toHaveBeenCalledWith(identifier);
      expect(f.prisma.portalUser.findUnique).not.toHaveBeenCalled();
      expect(f.lockout.record).not.toHaveBeenCalled();
      expect(f.work).toEqual([]);
    });

    it('an unavailable database gets a 401 without touching lockout history', async () => {
      const f = fixture(portalUser(), { connectionEnabled: false });
      const response = await refused(f.service.login(email, currentPassword));
      expect(response).toMatchObject({ message: 'Database not available' });
      expect(f.lockout.check).not.toHaveBeenCalled();
      expect(f.lockout.record).not.toHaveBeenCalled();
      expect(f.work).toEqual([]);
    });
  });

  describe('a successful login', () => {
    it.each([
      [
        'a current bcrypt password',
        currentHash,
        currentPassword,
        [{ password: currentPassword, hash: currentHash, matched: true }],
      ],
      ['an untrimmed short legacy password', legacyHash, legacyPassword, []],
    ])(
      'with %s records the success and leaves the stored credential unchanged',
      async (_name, hash, password, expectedWork) => {
        const user = portalUser({ passwordHash: hash });
        const f = fixture(user);
        const result = await f.service.login('  CLIENT@EXAMPLE.COM ', password);

        expect(f.work).toEqual(expectedWork);
        expect(f.lockout.record).toHaveBeenCalledWith({
          identifier,
          userId: user.id,
          success: true,
        });
        expect(f.prisma.portalUser.update).toHaveBeenCalledWith({
          where: { id: user.id },
          data: { lastLoginAt: expect.any(Date) },
        });
        expect(result.tenants).toEqual([
          {
            tenantId: 'tenant-a',
            companyName: 'Supplier tenant-a',
            active: true,
          },
        ]);
        expect(tokenClaims(result.token)).toMatchObject({
          type: 'portal',
          sub: user.id,
          activeTenantId: 'tenant-a',
          allTenantIds: ['tenant-a'],
          companyId: 'company-tenant-a',
          canPlaceOrders: true,
          lang: 'he',
          authorizationEpoch: 7,
        });
        expect(user.passwordHash).toBe(hash);
      },
    );

    it('opens the first active supplier and lists every supplier with only that one marked active', async () => {
      const user = portalUser({
        tenants: [membership('tenant-a'), membership('tenant-b')],
      });
      const f = fixture(user);
      const result = await f.service.login(email, currentPassword);

      expect(result.tenants).toEqual([
        {
          tenantId: 'tenant-a',
          companyName: 'Supplier tenant-a',
          active: true,
        },
        {
          tenantId: 'tenant-b',
          companyName: 'Supplier tenant-b',
          active: false,
        },
      ]);
      expect(tokenClaims(result.token)).toMatchObject({
        activeTenantId: 'tenant-a',
        allTenantIds: ['tenant-a', 'tenant-b'],
      });
    });

    it('asks only for active memberships', async () => {
      const f = fixture(portalUser());
      await f.service.login(email, currentPassword);
      expect(f.prisma.portalUser.findUnique).toHaveBeenCalledWith({
        where: { email },
        include: { tenants: { where: { status: 'active' } } },
      });
    });
  });

  describe('a correct password without usable supplier access', () => {
    it.each([
      ['no active memberships', []],
      [
        'only a membership of another company in a single-company deployment',
        [membership('tenant-foreign')],
      ],
    ])(
      'is refused with %s, after the success is recorded and without a last-login update',
      async (_name, tenants) => {
        const user = portalUser({ tenants });
        const f = fixture(user, { selectedTenant: 'tenant-selected' });
        const response = await refused(f.service.login(email, currentPassword));

        expect(response).toMatchObject({
          message: 'No active supplier access. Contact your supplier.',
        });
        expect(f.lockout.record).toHaveBeenCalledWith({
          identifier,
          userId: user.id,
          success: true,
        });
        expect(f.prisma.portalUser.update).not.toHaveBeenCalled();
      },
    );

    it('in a single-company deployment only the selected company appears in the summary and token', async () => {
      const user = portalUser({
        tenants: [membership('tenant-foreign'), membership('tenant-selected')],
      });
      const f = fixture(user, { selectedTenant: 'tenant-selected' });
      const result = await f.service.login(email, currentPassword);

      expect(result.tenants).toEqual([
        {
          tenantId: 'tenant-selected',
          companyName: 'Supplier tenant-selected',
          active: true,
        },
      ]);
      expect(tokenClaims(result.token)).toMatchObject({
        activeTenantId: 'tenant-selected',
        allTenantIds: ['tenant-selected'],
        companyId: 'company-tenant-selected',
      });
    });
  });
});
