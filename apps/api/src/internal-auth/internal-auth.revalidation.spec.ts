/**
 * Internal-staff session DB revalidation (BUG-140) regression gate.
 *
 * getCurrentStaff only decoded the token, so a deactivated/deleted (fired) staff
 * member kept access for up to 8h and the role came from the (stale) token. It
 * now re-reads the staff record on every request.
 */

import { UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { InternalAuthService } from './internal-auth.service';

function makeService(staff: any) {
  const prisma = {
    connectionEnabled: true,
    internalStaff: { findUnique: jest.fn().mockResolvedValue(staff) },
  };
  const lockout = {} as any;
  const service = new InternalAuthService(prisma as unknown as PrismaService, lockout);
  // Mint a valid token via the private signer.
  const token = (service as any).signToken({
    id: 'staff-1',
    login: 'boss',
    displayName: 'Boss',
    role: 'super_admin', // token claims super_admin …
  });
  return { service, token, prisma };
}

describe('Internal-staff session revalidation (BUG-140)', () => {
  beforeEach(() => {
    process.env.INTERNAL_SESSION_SECRET = 'test-internal-secret-32-chars-long!!!!';
  });

  it('rejects a token for a deactivated staff member', async () => {
    const { service, token } = makeService({
      id: 'staff-1', login: 'boss', displayName: 'Boss', role: 'staff', isActive: false,
    });
    await expect(service.getCurrentStaff(token)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects a token for a deleted (missing) staff member', async () => {
    const { service, token } = makeService(null);
    await expect(service.getCurrentStaff(token)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('takes the role from the DB, not the token', async () => {
    const { service, token } = makeService({
      id: 'staff-1', login: 'boss', displayName: 'Boss', role: 'staff', isActive: true,
    });
    const user = await service.getCurrentStaff(token);
    expect(user.role).toBe('staff'); // demoted in DB, token still says super_admin
  });
});
