import { BadRequestException } from '@nestjs/common';
import { AuthService } from './auth.service';
import { hashPassword } from './auth.seed';

function makeAuthService() {
  const prisma = {
    connectionEnabled: true,
    $queryRaw: jest.fn(),
    $transaction: jest.fn(async (work: (tx: unknown) => Promise<unknown>) => work(prisma)),
    authUser: {
      create: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    passwordResetToken: { findUnique: jest.fn() },
  };
  const tenants = { createTenant: jest.fn().mockResolvedValue({ id: 'tenant-1' }) };
  const service = new AuthService(
    prisma as never,
    { recordEvent: jest.fn().mockResolvedValue(undefined) } as never,
    tenants as never,
    { getTenantId: jest.fn().mockReturnValue('tenant-1') } as never,
    { check: jest.fn().mockResolvedValue({ locked: false }), record: jest.fn() } as never,
    {} as never,
    undefined,
    { assertPublicRegistrationAvailable: jest.fn() } as never,
    { offboardAuthorizedUser: jest.fn() } as never,
  );
  return { service, prisma, tenants };
}

const weakPassword = 'short';

describe('tenant new-password policy entry points', () => {
  it('rejects a weak registration password before creating the tenant', async () => {
    const { service, tenants } = makeAuthService();

    await expect(
      service.register({
        email: 'owner@example.test',
        password: weakPassword,
        companyName: 'Acme',
        slug: 'acme',
        country: 'US',
        locale: 'en',
        defaultCurrency: 'USD',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(tenants.createTenant).not.toHaveBeenCalled();
  });

  it('rejects weak tenant-user creation passwords before persistence', async () => {
    const { service, prisma } = makeAuthService();

    await expect(
      service.createUser(
        {
          login: 'new-user',
          password: weakPassword,
          displayName: 'New User',
          roles: ['sales_manager'],
        },
        {
          id: 'actor',
          tenantId: 'tenant-1',
          login: 'admin',
          displayName: 'Admin',
          roles: ['system_admin'],
          permissions: ['admin.write'],
        } as never,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(prisma.authUser.create).not.toHaveBeenCalled();
  });

  it('rejects weak tenant invite-acceptance passwords before activation', async () => {
    const { service, prisma } = makeAuthService();
    prisma.authUser.findUnique.mockResolvedValue({
      id: 'invited-user',
      tenantId: 'tenant-1',
      principalType: 'human',
      inviteExpiresAt: new Date(Date.now() + 60_000),
      displayName: 'Invited User',
      rolesJson: ['sales_manager'],
    });

    await expect(
      service.acceptInvite('invite-token', {
        login: 'invited-user',
        password: weakPassword,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(prisma.authUser.findFirst).not.toHaveBeenCalled();
  });

  it('rejects weak tenant reset passwords before token consumption', async () => {
    const { service, prisma } = makeAuthService();

    await expect(
      service.resetPassword('reset-token', weakPassword),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(prisma.passwordResetToken.findUnique).not.toHaveBeenCalled();
  });

  it('keeps existing short-password hashes verifiable for login', async () => {
    process.env.AUTH_SESSION_SECRET = 'test-password-policy-session-secret-32';
    const { service, prisma } = makeAuthService();
    const persistedUser = {
        id: 'legacy-user',
        tenantId: 'tenant-1',
        login: 'legacy-user',
        displayName: 'Legacy User',
        passwordHash: hashPassword('old-pass'),
        rolesJson: ['system_admin'],
        permissionsJson: ['admin.write'],
        email: null,
        principalType: 'human',
        lastLoginAt: null,
        isActive: true,
        authorizationEpoch: 0,
      };
    prisma.$queryRaw.mockImplementation(async (query: { sql: string; values: unknown[] }) => {
      if (query.sql.includes('AS value')) {
        expect(query.values).toEqual(['legacy-user']);
        return [{ value: 'legacy-user' }];
      }
      if (query.sql.includes('SELECT u.*')) {
        expect(query.values).toEqual(query.sql.includes('AND u."tenantId" =')
          ? ['tenant-1', 'legacy-user', 'legacy-user', 'legacy-user']
          : ['legacy-user', 'legacy-user', 'legacy-user']);
        return [persistedUser];
      }
      if (query.sql.includes('FOR UPDATE')) return [{ id: persistedUser.id }];
      throw new Error('Unexpected SQL in legacy-password fixture');
    });

    await expect(
      service.login({ login: 'legacy-user', password: 'old-pass' }),
    ).resolves.toMatchObject({ user: { login: 'legacy-user' } });
  });
});
