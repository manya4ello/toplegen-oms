import { PrismaService } from '../database/prisma.service';
import { PortalAuthService } from './portal-auth.service';

describe('Portal password reset session revocation', () => {
  it('consumes the reset token and advances the account epoch atomically', async () => {
    process.env.AUTH_SESSION_SECRET =
      'test-secret-for-portal-password-revocation';
    const resetToken = {
      id: 'reset-1',
      userId: 'portal-user-1',
      userType: 'portal_user',
      token: 'reset-token',
      expiresAt: new Date(Date.now() + 60_000),
      usedAt: null,
    };
    const transaction = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'portal-user-1' }]),
      passwordResetToken: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      portalUser: {
        findUnique: jest.fn().mockResolvedValue({ passwordHash: 'old-hash', tenants: [{ tenantId: 'tenant-1' }] }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ authorizationEpoch: 1 }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const prisma = {
      connectionEnabled: true,
      passwordResetToken: {
        findUnique: jest.fn().mockResolvedValue(resetToken),
      },
      $transaction: jest.fn(
        async (callback: (tx: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    };
    const service = new PortalAuthService(
      prisma as unknown as PrismaService,
      { check: jest.fn(), record: jest.fn() } as never,
    );

    await service.resetPassword('reset-token', 'a-new-password-for-test');

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(transaction.passwordResetToken.updateMany).toHaveBeenCalledWith({
      where: {
        id: resetToken.id,
        userId: resetToken.userId,
        userType: 'portal_user',
        usedAt: null,
        expiresAt: { gt: expect.any(Date) },
      },
      data: { usedAt: expect.any(Date) },
    });
    expect(transaction.portalUser.updateMany).toHaveBeenCalledWith({
      where: { id: resetToken.userId },
      data: {
        passwordHash: expect.any(String),
        authorizationEpoch: { increment: 1 },
      },
    });
  });
});
