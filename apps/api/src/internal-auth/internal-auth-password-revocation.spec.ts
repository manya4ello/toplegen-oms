import { UnauthorizedException } from '@nestjs/common';
import { hashPassword } from '../auth/auth.seed';
import { PrismaService } from '../database/prisma.service';
import { InternalAuthService } from './internal-auth.service';

describe('Internal staff password session revocation', () => {
  let staff: Record<string, any>;
  let resetToken: Record<string, any>;
  let prisma: Record<string, any>;
  let service: InternalAuthService;

  const applyUpdate = (
    target: Record<string, any>,
    data: Record<string, any>,
  ) => {
    for (const [key, value] of Object.entries(data)) {
      target[key] =
        value && typeof value === 'object' && 'increment' in value
          ? (target[key] ?? 0) + value.increment
          : value;
    }
    return target;
  };

  beforeEach(() => {
    process.env.INTERNAL_SESSION_SECRET =
      'test-internal-session-revocation-secret';
    staff = {
      id: 'staff-1',
      login: 'staff@example.test',
      displayName: 'Staff',
      role: 'staff',
      isActive: true,
      passwordHash: hashPassword('old-password'),
      authorizationEpoch: 0,
    };
    resetToken = {
      id: 'reset-1',
      userId: staff.id,
      userType: 'internal_staff',
      token: 'reset-token',
      expiresAt: new Date(Date.now() + 60_000),
      usedAt: null,
    };

    prisma = {
      connectionEnabled: true,
      internalStaff: {
        findUnique: jest.fn(async () => ({ ...staff })),
        update: jest.fn(async ({ data }) => applyUpdate(staff, data)),
        updateMany: jest.fn(async ({ where, data }) => {
          if (where.id !== staff.id) return { count: 0 };
          applyUpdate(staff, data);
          return { count: 1 };
        }),
      },
      passwordResetToken: {
        findUnique: jest.fn(async () => ({ ...resetToken })),
        updateMany: jest.fn(async ({ where, data }) => {
          if (where.id !== resetToken.id || resetToken.usedAt)
            return { count: 0 };
          applyUpdate(resetToken, data);
          return { count: 1 };
        }),
      },
      $transaction: jest.fn(async (callback: (tx: any) => Promise<unknown>) =>
        callback(prisma),
      ),
    };

    service = new InternalAuthService(
      prisma as unknown as PrismaService,
      {
        check: jest.fn().mockResolvedValue({ locked: false }),
        record: jest.fn(),
      } as never,
    );
  });

  it('revokes every existing browser session after an authenticated password change', async () => {
    const { token } = await service.login({
      login: staff.login,
      password: 'old-password',
    });

    await service.changePassword(staff.id, {
      currentPassword: 'old-password',
      newPassword: 'New-password-fixture-123',
    });

    expect(prisma.internalStaff.updateMany).toHaveBeenCalledWith({
      where: { id: staff.id, passwordHash: expect.any(String) },
      data: {
        passwordHash: expect.any(String),
        authorizationEpoch: { increment: 1 },
      },
    });
    await expect(service.getCurrentStaff(token)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('revokes every existing browser session after a password reset', async () => {
    const { token } = await service.login({
      login: staff.login,
      password: 'old-password',
    });

    await service.resetPassword(resetToken.token, 'New-password-fixture-123');

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.internalStaff.updateMany).toHaveBeenCalledWith({
      where: { id: staff.id, isActive: true },
      data: {
        passwordHash: expect.any(String),
        authorizationEpoch: { increment: 1 },
      },
    });
    await expect(service.getCurrentStaff(token)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
});
