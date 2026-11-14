import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { PortalAuthService, PortalPrincipal } from './portal-auth.service';
import { PortalApiTokensController } from './portal.controller';
import { DeploymentProfileService } from '../common/deployment-profile.service';

const principal: PortalPrincipal = {
  portalUserId: 'portal-user-1',
  activeTenantId: 'tenant-1',
  allTenantIds: ['tenant-1'],
  companyId: 'company-1',
  companyName: 'Kestrel Technology',
  canPlaceOrders: true,
  name: 'Portal User',
  email: 'portal@example.com',
  lang: 'en',
};

describe('PortalAuthService API tokens', () => {
  let service: PortalAuthService;
  let prisma: {
    $transaction: jest.Mock;
    $queryRaw: jest.Mock;
    connectionEnabled: boolean;
    portalApiToken: {
      create: jest.Mock;
      findMany: jest.Mock;
      findFirst: jest.Mock;
      findUnique: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
    };
    portalUserTenant: {
      findUnique: jest.Mock;
    };
  };
  let tokens: Array<Record<string, unknown>>;

  beforeEach(() => {
    process.env.AUTH_SESSION_SECRET =
      'test-secret-for-portal-api-tokens-32-chars';
    tokens = [];
    prisma = {
      $transaction: jest.fn(async (fn) => fn(prisma)),
      $queryRaw: jest.fn().mockResolvedValue([{ id: principal.portalUserId }]),
      connectionEnabled: true,
      portalApiToken: {
        create: jest.fn(async ({ data }) => {
          const record = {
            id: `token-${tokens.length + 1}`,
            ...data,
            createdAt: new Date('2026-05-25T10:00:00.000Z'),
            updatedAt: new Date('2026-05-25T10:00:00.000Z'),
            lastUsedAt: null,
            revokedAt: null,
          };
          tokens.push(record);
          return record;
        }),
        findMany: jest.fn(async () => tokens),
        findFirst: jest.fn(async ({ where }) =>
          tokens.find(
            (token) =>
              token.id === where.id &&
              token.tenantId === where.tenantId &&
              token.portalUserId === where.portalUserId,
          ),
        ),
        findUnique: jest.fn(async ({ where }) => {
          if (where.tokenHash) {
            const token = tokens.find(
              (item) => item.tokenHash === where.tokenHash,
            );
            return token
              ? {
                  ...token,
                  portalUser: {
                    id: principal.portalUserId,
                    email: principal.email,
                    name: principal.name,
                  },
                }
              : null;
          }
          return null;
        }),
        update: jest.fn(async ({ where, data }) => {
          const token = tokens.find((item) => item.id === where.id);
          if (!token) throw new Error('token not found');
          Object.assign(token, data);
          return token;
        }),
        updateMany: jest.fn(async ({ where, data }) => {
          for (const token of tokens) {
            if (token.id === where.id && token.revokedAt === where.revokedAt) {
              Object.assign(token, data);
            }
          }
          return { count: 1 };
        }),
      },
      portalUserTenant: {
        findUnique: jest.fn(async () => ({
          tenantId: principal.activeTenantId,
          portalUserId: principal.portalUserId,
          companyId: principal.companyId,
          companyName: principal.companyName,
          canPlaceOrders: principal.canPlaceOrders,
          lang: principal.lang,
          status: 'active',
          portalUser: { authorizationEpoch: 0 },
        })),
      },
    };
    service = new PortalAuthService(
      prisma as unknown as PrismaService,
      { check: jest.fn().mockResolvedValue({ locked: false, failures: 0 }), record: jest.fn().mockResolvedValue(undefined) } as never,
    );
  });

  it('creates a portal PAT, returns raw token once, and stores only its hash', async () => {
    const result = await service.createApiToken(principal, {
      name: 'Claude desktop',
      expiresInDays: 90,
    });

    expect(result.token).toMatch(/^tpl_portal_pat_/);
    expect(result.item.prefix).toBe(result.token.slice(0, 23));
    expect(prisma.portalApiToken.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: principal.activeTenantId,
        portalUserId: principal.portalUserId,
        name: 'Claude desktop',
        prefix: result.token.slice(0, 23),
        tokenHash: expect.not.stringContaining(result.token),
      }),
    });
  });

  it('authenticates an active portal PAT as a single-tenant portal principal', async () => {
    const created = await service.createApiToken(principal, { name: 'Codex' });

    const result = await service.authenticateBearerToken(created.token);

    expect(result.principal).toEqual({
      ...principal,
      allTenantIds: [principal.activeTenantId],
    });
    expect(result.auth).toEqual({
      source: 'portal_api_token',
      tokenId: 'token-1',
      tokenName: 'Codex',
      tokenPrefix: created.item.prefix,
    });
    expect(prisma.portalApiToken.updateMany).toHaveBeenCalledWith({
      where: { id: 'token-1', revokedAt: null },
      data: { lastUsedAt: expect.any(Date) },
    });
  });

  it('keeps independent portal API tokens separate from browser-session epochs', async () => {
    const created = await service.createApiToken(principal, { name: 'OpenClaw' });
    (prisma.portalUserTenant.findUnique as jest.Mock).mockResolvedValueOnce({
      tenantId: principal.activeTenantId,
      portalUserId: principal.portalUserId,
      companyId: principal.companyId,
      companyName: principal.companyName,
      canPlaceOrders: principal.canPlaceOrders,
      lang: principal.lang,
      status: 'active',
      portalUser: { authorizationEpoch: 1 },
    });

    await expect(service.authenticateBearerToken(created.token)).resolves.toMatchObject({
      auth: { source: 'portal_api_token' },
      principal: { portalUserId: principal.portalUserId },
    });
  });

  it('rejects a portal PAT that belongs to another single-company runtime', async () => {
    const created = await service.createApiToken(principal, { name: 'Foreign' });
    const singleCompanyBoundary = {
      assertTenantAllowed: jest.fn(() => {
        throw new UnauthorizedException(
          'Credentials do not belong to this deployment',
        );
      }),
    };
    const boundedService = new PortalAuthService(
      prisma as unknown as PrismaService,
      {
        check: jest.fn().mockResolvedValue({ locked: false, failures: 0 }),
        record: jest.fn().mockResolvedValue(undefined),
      } as never,
      singleCompanyBoundary as never,
    );

    await expect(
      boundedService.authenticateBearerToken(created.token),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(singleCompanyBoundary.assertTenantAllowed).toHaveBeenCalledWith(
      principal.activeTenantId,
    );
  });

  it('removes foreign memberships from an existing portal session token', async () => {
    const profile = new DeploymentProfileService({
      NODE_ENV: 'production',
      SINGLE_COMPANY_TENANT_NAME: 'Acme',
      SINGLE_COMPANY_TENANT_SLUG: 'acme-company',
    });
    profile.selectTenant(principal.activeTenantId);
    const boundedService = new PortalAuthService(
      prisma as unknown as PrismaService,
      {
        check: jest.fn().mockResolvedValue({ locked: false, failures: 0 }),
        record: jest.fn().mockResolvedValue(undefined),
      } as never,
      profile,
    );
    const token = boundedService.signToken(
      { id: principal.portalUserId, email: principal.email, name: principal.name },
      {
        tenantId: principal.activeTenantId,
        companyId: principal.companyId,
        companyName: principal.companyName,
        canPlaceOrders: principal.canPlaceOrders,
        lang: principal.lang,
      },
      [principal.activeTenantId, 'tenant-foreign'],
    );

    const result = await boundedService.authenticateBearerToken(token);
    expect(result.principal.allTenantIds).toEqual([principal.activeTenantId]);
  });

  it('rejects revoked portal PATs', async () => {
    const created = await service.createApiToken(principal, {
      name: 'Revoked',
    });
    await service.revokeApiToken(principal, created.item.id);

    await expect(
      service.authenticateBearerToken(created.token),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('does not allow a portal PAT to create another portal PAT through the controller', async () => {
    const controller = new PortalApiTokensController(service);

    expect(() =>
      controller.create(principal, { name: 'Nested token' }, {
        portalUser: principal,
        portalAuthContext: { source: 'portal_api_token', tokenId: 'token-1' },
      } as never),
    ).toThrow(ForbiddenException);
  });
});
