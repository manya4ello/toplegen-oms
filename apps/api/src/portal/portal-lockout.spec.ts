/**
 * Portal login brute-force lockout (BUG-142(б)) regression gate.
 */

import { UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { PortalAuthService } from './portal-auth.service';
import { hashPassword } from '../auth/auth.seed';

function makeService(opts: {
  locked?: boolean;
  user?: unknown;
}) {
  const prisma = {
    connectionEnabled: true,
    portalUser: {
      findUnique: jest.fn().mockResolvedValue(opts.user ?? null),
      update: jest.fn().mockResolvedValue(undefined),
    },
  };
  const lockout = {
    check: jest.fn().mockResolvedValue(
      opts.locked
        ? { locked: true, failures: 5, retryAt: new Date('2026-01-01T00:00:00Z') }
        : { locked: false, failures: 0 },
    ),
    record: jest.fn().mockResolvedValue(undefined),
  };
  const service = new PortalAuthService(prisma as unknown as PrismaService, lockout as never);
  return { service, prisma, lockout };
}

const activeUser = {
  id: 'pu-1',
  email: 'c@example.com',
  name: 'Cust',
  passwordHash: hashPassword('correct-password'),
  tenants: [
    { tenantId: 't1', companyId: 'c1', companyName: 'Acme', canPlaceOrders: true, lang: 'en', status: 'active' },
  ],
};

describe('Portal login lockout (BUG-142)', () => {
  beforeEach(() => {
    process.env.AUTH_SESSION_SECRET = 'test-secret-portal-lockout-32-chars!!!';
  });

  it('rejects login while locked, without checking the password', async () => {
    const { service, prisma, lockout } = makeService({ locked: true });
    await expect(service.login('c@example.com', 'whatever')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(prisma.portalUser.findUnique).not.toHaveBeenCalled();
    expect(lockout.record).not.toHaveBeenCalled();
  });

  it('records a failure on wrong password', async () => {
    const { service, lockout } = makeService({ user: activeUser });
    await expect(service.login('c@example.com', 'wrong')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(lockout.record).toHaveBeenCalledWith(
      expect.objectContaining({ identifier: 'portal:c@example.com', success: false }),
    );
  });

  it('records a success on correct password', async () => {
    const { service, lockout } = makeService({ user: activeUser });
    const result = await service.login('c@example.com', 'correct-password');
    expect(result.token).toBeTruthy();
    expect(lockout.record).toHaveBeenCalledWith(
      expect.objectContaining({ identifier: 'portal:c@example.com', success: true }),
    );
  });
});
