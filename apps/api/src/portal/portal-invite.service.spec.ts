/**
 * Portal invite security (BUG-141) regression gate.
 *
 * A PortalUser is GLOBAL (one row per email, shared across every supplier/tenant).
 * Two vectors let a tenant owner seize a victim's account:
 *  (1) acceptInvite unconditionally overwrote the global passwordHash;
 *  (2) createInvite returned the invite token/link in the response when email
 *      delivery failed, so the inviter could read it and accept as the invitee.
 */

import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { PortalAuthService } from './portal-auth.service';
import { hashPassword } from '../auth/auth.seed';
import { DeploymentProfileService } from '../common/deployment-profile.service';

function singleCompanyProfile(tenantId: string) {
  const profile = new DeploymentProfileService({
    NODE_ENV: 'production',
    SINGLE_COMPANY_TENANT_NAME: 'Acme',
    SINGLE_COMPANY_TENANT_SLUG: 'acme-company',
  });
  profile.selectTenant(tenantId);
  return profile;
}

function makePrisma(overrides: Record<string, any> = {}) {
  const prisma = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'pu-1' }]),
    connectionEnabled: true,
    portalUser: {
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest.fn(),
      update: jest.fn(async ({ data }: any) => data),
      findUniqueOrThrow: jest.fn(),
    },
    portalUserTenant: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    passwordResetToken: { findUnique: jest.fn() },
    piiAnonymizationLog: { findFirst: jest.fn().mockResolvedValue(null) },
    ...overrides,
  };
  return Object.assign(prisma, { $transaction: jest.fn(async (fn: (tx: typeof prisma) => Promise<unknown>) => fn(prisma)) });
}

describe('PortalAuthService invite security (BUG-141)', () => {
  beforeEach(() => {
    process.env.AUTH_SESSION_SECRET = 'test-secret-for-portal-invite-32-chars!!';
    delete process.env.RESEND_API_KEY; // force email delivery to fail
  });

  // ── acceptInvite: never overwrite an existing global password ────────────────

  function membershipWith(passwordHash: string | null) {
    return {
      id: 'membership-1',
      portalUserId: 'pu-1',
      tenantId: 'tenant-attacker',
      companyId: 'company-1',
      companyName: 'Attacker Co',
      canPlaceOrders: true,
      lang: 'en',
      status: 'invited',
      inviteExpiresAt: null,
      portalUser: {
        id: 'pu-1',
        email: 'victim@example.com',
        name: 'Victim',
        passwordHash,
      },
    };
  }

  it('rejects accept with a wrong password when the user already has one — password unchanged', async () => {
    const existingHash = hashPassword('old-pass');
    const prisma = makePrisma();
    prisma.portalUserTenant.findUnique.mockResolvedValue(membershipWith(existingHash));

    const service = new PortalAuthService(
      prisma as unknown as PrismaService,
      { check: jest.fn().mockResolvedValue({ locked: false, failures: 0 }), record: jest.fn().mockResolvedValue(undefined) } as never,
    );

    await expect(
      service.acceptInvite('the-token', 'attacker-chosen-password'),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    // The global password must NOT have been overwritten.
    const overwrote = prisma.portalUser.update.mock.calls.some(
      ([arg]: any) => arg?.data?.passwordHash !== undefined,
    );
    expect(overwrote).toBe(false);
    expect(prisma.portalUserTenant.update).not.toHaveBeenCalled();
  });

  it('accepts a returning user with the correct existing password without changing it', async () => {
    const existingHash = hashPassword('old-pass');
    const prisma = makePrisma();
    prisma.portalUserTenant.findUnique.mockResolvedValue(membershipWith(existingHash));
    prisma.portalUser.findUniqueOrThrow.mockResolvedValue({
      id: 'pu-1',
      email: 'victim@example.com',
      name: 'Victim',
      tenants: [
        {
          tenantId: 'tenant-attacker',
          companyId: 'company-1',
          companyName: 'Attacker Co',
          canPlaceOrders: true,
          lang: 'en',
          status: 'active',
        },
      ],
    });

    const service = new PortalAuthService(
      prisma as unknown as PrismaService,
      { check: jest.fn().mockResolvedValue({ locked: false, failures: 0 }), record: jest.fn().mockResolvedValue(undefined) } as never,
    );
    const result = await service.acceptInvite('the-token', 'old-pass');

    expect(result.token).toBeTruthy();
    // membership activated, but password never rewritten
    expect(prisma.portalUserTenant.update).toHaveBeenCalled();
    const overwrote = prisma.portalUser.update.mock.calls.some(
      ([arg]: any) => arg?.data?.passwordHash !== undefined,
    );
    expect(overwrote).toBe(false);
  });

  it('sets the password on first-time accept (no existing passwordHash)', async () => {
    const prisma = makePrisma();
    prisma.portalUserTenant.findUnique.mockResolvedValue(membershipWith(null));
    prisma.portalUser.findUniqueOrThrow.mockResolvedValue({
      id: 'pu-1',
      email: 'new@example.com',
      name: 'New User',
      tenants: [
        {
          tenantId: 'tenant-attacker',
          companyId: 'company-1',
          companyName: 'Attacker Co',
          canPlaceOrders: true,
          lang: 'en',
          status: 'active',
        },
      ],
    });

    const service = new PortalAuthService(
      prisma as unknown as PrismaService,
      { check: jest.fn().mockResolvedValue({ locked: false, failures: 0 }), record: jest.fn().mockResolvedValue(undefined) } as never,
    );
    const result = await service.acceptInvite('the-token', 'Fresh-password-fixture-123');

    expect(result.token).toBeTruthy();
    const setPassword = prisma.portalUser.update.mock.calls.some(
      ([arg]: any) => typeof arg?.data?.passwordHash === 'string',
    );
    expect(setPassword).toBe(true);
  });

  it('rejects a weak first-time portal invite password before setting it', async () => {
    const prisma = makePrisma();
    prisma.portalUserTenant.findUnique.mockResolvedValue(membershipWith(null));
    const service = new PortalAuthService(
      prisma as unknown as PrismaService,
      { check: jest.fn().mockResolvedValue({ locked: false, failures: 0 }), record: jest.fn().mockResolvedValue(undefined) } as never,
    );

    await expect(service.acceptInvite('the-token', 'short')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.portalUser.update).not.toHaveBeenCalled();
    expect(prisma.portalUserTenant.update).not.toHaveBeenCalled();
  });

  it('rejects a weak portal reset password before looking up or consuming its token', async () => {
    const prisma = makePrisma();
    const service = new PortalAuthService(
      prisma as unknown as PrismaService,
      { check: jest.fn().mockResolvedValue({ locked: false, failures: 0 }), record: jest.fn().mockResolvedValue(undefined) } as never,
    );

    await expect(
      service.resetPassword('reset-token', 'short'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.passwordResetToken.findUnique).not.toHaveBeenCalled();
  });

  // ── createInvite: never leak the token/link in the response ──────────────────

  it('does not return the invite token or link when email delivery fails', async () => {
    const prisma = makePrisma();
    prisma.portalUser.upsert.mockResolvedValue({
      id: 'pu-1',
      email: 'invitee@example.com',
      name: 'Invitee',
      passwordHash: null,
    });
    prisma.portalUserTenant.findUnique.mockResolvedValue(null);
    prisma.portalUser.findUniqueOrThrow.mockResolvedValue({ id: 'pu-1', email: 'invitee@example.com', name: 'Invitee', passwordHash: null });
    prisma.portalUserTenant.create.mockResolvedValue({ id: 'm-1' });

    const service = new PortalAuthService(
      prisma as unknown as PrismaService,
      { check: jest.fn().mockResolvedValue({ locked: false, failures: 0 }), record: jest.fn().mockResolvedValue(undefined) } as never,
    );
    const result = await service.createInvite(
      'tenant-1',
      'company-1',
      'Acme',
      'invitee@example.com',
      'Invitee',
      true,
      'https://portal.example.com',
    );

    expect(result.ok).toBe(true);
    // The token created internally must not appear anywhere in the message.
    const createdToken = prisma.portalUserTenant.create.mock.calls[0][0].data.inviteToken;
    expect(result.message).not.toContain(createdToken);
    expect(result.message).not.toContain('/portal/invite/');
  });

  it('rejects an invite that belongs to another installation before mutating portal data', async () => {
    const prisma = makePrisma();
    prisma.portalUserTenant.findUnique.mockResolvedValue(membershipWith(null));
    const service = new PortalAuthService(
      prisma as unknown as PrismaService,
      {
        check: jest.fn().mockResolvedValue({ locked: false, failures: 0 }),
        record: jest.fn().mockResolvedValue(undefined),
      } as never,
      singleCompanyProfile('tenant-selected'),
    );

    await expect(service.acceptInvite('the-token', 'fresh-password')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(prisma.portalUser.update).not.toHaveBeenCalled();
    expect(prisma.portalUserTenant.update).not.toHaveBeenCalled();
  });

  it('issues an accepted-invite token with only the selected installation membership', async () => {
    const prisma = makePrisma();
    prisma.portalUserTenant.findUnique.mockResolvedValue(membershipWith(null));
    prisma.portalUser.findUniqueOrThrow.mockResolvedValue({
      id: 'pu-1',
      email: 'new@example.com',
      name: 'New User',
      tenants: [
        {
          tenantId: 'tenant-attacker',
          companyId: 'company-1',
          companyName: 'Selected Company',
          canPlaceOrders: true,
          lang: 'en',
          status: 'active',
        },
        {
          tenantId: 'tenant-foreign',
          companyId: 'company-2',
          companyName: 'Foreign Company',
          canPlaceOrders: true,
          lang: 'en',
          status: 'active',
        },
      ],
    });
    const service = new PortalAuthService(
      prisma as unknown as PrismaService,
      {
        check: jest.fn().mockResolvedValue({ locked: false, failures: 0 }),
        record: jest.fn().mockResolvedValue(undefined),
      } as never,
      singleCompanyProfile('tenant-attacker'),
    );

    const result = await service.acceptInvite('the-token', 'Fresh-password-fixture-123');
    expect(service.verifyToken(result.token).allTenantIds).toEqual([
      'tenant-attacker',
    ]);
  });
});
