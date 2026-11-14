/**
 * Portal cookie-session DB revalidation (BUG-140) regression gate.
 *
 * The cookie session was only decoded, so a revoked customer kept access for
 * ~24h and canPlaceOrders/company came from the (stale) token. authenticateBearerToken
 * now re-reads the active membership from the DB on every request.
 */

import { UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { PortalAuthService } from './portal-auth.service';

function makeToken(service: PortalAuthService) {
  return service.signToken(
    { id: 'pu-1', email: 'c@example.com', name: 'Cust', authorizationEpoch: 0 },
    {
      tenantId: 'tenant-1',
      companyId: 'company-1',
      companyName: 'Acme',
      canPlaceOrders: true, // token says true …
      lang: 'en',
    },
    ['tenant-1'],
  );
}

function makeService(membership: any) {
  const prisma = {
    connectionEnabled: true,
    portalUserTenant: { findUnique: jest.fn().mockResolvedValue(membership) },
  };
  return new PortalAuthService(
    prisma as unknown as PrismaService,
    { check: jest.fn().mockResolvedValue({ locked: false, failures: 0 }), record: jest.fn().mockResolvedValue(undefined) } as never,
  );
}

describe('Portal cookie-session revalidation (BUG-140)', () => {
  beforeEach(() => {
    process.env.AUTH_SESSION_SECRET = 'test-secret-portal-revalidation-32chars!!';
  });

  it('rejects a session whose membership is no longer active (revoked customer)', async () => {
    const service = makeService({ status: 'revoked', canPlaceOrders: true, companyId: 'company-1', companyName: 'Acme' });
    const token = makeToken(service);

    await expect(service.authenticateBearerToken(token)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects a session whose membership no longer exists', async () => {
    const service = makeService(null);
    const token = makeToken(service);

    await expect(service.authenticateBearerToken(token)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('takes canPlaceOrders/company from the DB, not the token', async () => {
    const service = makeService({
      status: 'active',
      canPlaceOrders: false, // … DB says false → authoritative
      companyId: 'company-1',
      companyName: 'Acme Renamed',
      portalUser: { authorizationEpoch: 0 },
    });
    const token = makeToken(service);

    const { principal, auth } = await service.authenticateBearerToken(token);
    expect(auth.source).toBe('portal_session');
    expect(principal.canPlaceOrders).toBe(false);
    expect(principal.companyName).toBe('Acme Renamed');
  });

  it('rejects an old portal session after the account authorization epoch advances', async () => {
    const service = makeService({
      status: 'active',
      canPlaceOrders: true,
      companyId: 'company-1',
      companyName: 'Acme',
      portalUser: { authorizationEpoch: 1 },
    });
    const token = makeToken(service);

    await expect(service.authenticateBearerToken(token)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
});
