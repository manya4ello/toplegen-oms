import { BadRequestException } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { PrismaService } from '../database/prisma.service';

describe('internal staff invite password policy', () => {
  it('rejects weak invite-acceptance passwords before activating staff', async () => {
    const prisma = {
      internalStaff: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'staff-1',
          inviteExpiresAt: new Date(Date.now() + 60_000),
          passwordHash: null,
        }),
        update: jest.fn(),
      },
    };
    const controller = new AdminController(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      prisma as unknown as PrismaService,
      {} as never,
    );

    await expect(
      controller.acceptInvite('invite-token', { password: 'short' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.internalStaff.update).not.toHaveBeenCalled();
  });
});
