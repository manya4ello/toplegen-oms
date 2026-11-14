import {
  BadRequestException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { hashPassword, verifyPassword } from '../auth/auth.seed';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { PrismaService } from '../database/prisma.service';
import { InternalAuthService } from './internal-auth.service';

const strongPassword = 'a-long-enough-new-password';

function serviceWith(prisma: Record<string, unknown>) {
  return new InternalAuthService(
    {
      connectIfConfigured: jest.fn().mockResolvedValue(true),
      ...prisma,
    } as unknown as PrismaService,
    {} as never,
    new DeploymentProfileService({
      NODE_ENV: 'test',
      DEPLOYMENT_PROFILE: 'legacy_saas',
    }),
  );
}

function emptyStaffTable() {
  return {
    internalStaff: { count: jest.fn().mockResolvedValue(0), create: jest.fn() },
  };
}

describe('internal staff new-password policy', () => {
  const env = { ...process.env };

  beforeEach(() => {
    process.env.INTERNAL_SESSION_SECRET =
      'internal-policy-test-secret-32-characters';
  });

  afterEach(() => {
    jest.restoreAllMocks();
    for (const key of [
      'INTERNAL_ADMIN_PASSWORD',
      'INTERNAL_SESSION_SECRET',
    ] as const) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
  });

  describe('changing a password', () => {
    function staffTable(updateCount = 1) {
      return {
        internalStaff: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'staff-1',
            passwordHash: hashPassword('old-password-for-staff'),
          }),
          updateMany: jest.fn().mockResolvedValue({ count: updateCount }),
        },
      };
    }

    it('refuses a weak new password and leaves the credentials unchanged', async () => {
      const prisma = staffTable();
      await expect(
        serviceWith(prisma).changePassword('staff-1', {
          currentPassword: 'old-password-for-staff',
          newPassword: 'short',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.internalStaff.updateMany).not.toHaveBeenCalled();
    });

    it('refuses a wrong current password even when the new one is strong', async () => {
      const prisma = staffTable();
      await expect(
        serviceWith(prisma).changePassword('staff-1', {
          currentPassword: 'not-the-old-password',
          newPassword: strongPassword,
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(prisma.internalStaff.updateMany).not.toHaveBeenCalled();
    });

    it('stores a strong new password and revokes earlier sessions', async () => {
      const prisma = staffTable();
      await expect(
        serviceWith(prisma).changePassword('staff-1', {
          currentPassword: 'old-password-for-staff',
          newPassword: strongPassword,
        }),
      ).resolves.toEqual({ ok: true });
      const { data } = prisma.internalStaff.updateMany.mock.calls[0][0];
      expect(verifyPassword(strongPassword, data.passwordHash)).toBe(true);
      expect(data.authorizationEpoch).toEqual({ increment: 1 });
    });

    it('treats a concurrent credential change as a wrong current password', async () => {
      await expect(
        serviceWith(staffTable(0)).changePassword('staff-1', {
          currentPassword: 'old-password-for-staff',
          newPassword: strongPassword,
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });
  });

  it('refuses a weak password on a reset link before reading the token', async () => {
    const prisma = { passwordResetToken: { findUnique: jest.fn() } };
    await expect(
      serviceWith(prisma).resetPassword('reset-token', 'short'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.passwordResetToken.findUnique).not.toHaveBeenCalled();
  });

  describe('first administrator bootstrap at startup', () => {
    it('refuses to start with a weak configured administrator password', async () => {
      process.env.INTERNAL_ADMIN_PASSWORD = 'short';
      const prisma = emptyStaffTable();
      await expect(serviceWith(prisma).onModuleInit()).rejects.toThrow(
        'INTERNAL_ADMIN_PASSWORD',
      );
      expect(prisma.internalStaff.create).not.toHaveBeenCalled();
    });

    it('refuses to start without a configured password and never invents or logs one', async () => {
      delete process.env.INTERNAL_ADMIN_PASSWORD;
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const prisma = emptyStaffTable();
      await expect(serviceWith(prisma).onModuleInit()).rejects.toThrow(
        'INTERNAL_ADMIN_PASSWORD',
      );
      expect(prisma.internalStaff.create).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });

    it('creates the administrator from the configured password without logging the secret', async () => {
      const secret = 'a-unique-internal-bootstrap-secret-2026';
      process.env.INTERNAL_ADMIN_PASSWORD = secret;
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
      const prisma = emptyStaffTable();
      await serviceWith(prisma).onModuleInit();
      expect(prisma.internalStaff.create).toHaveBeenCalledTimes(1);
      const { data } = prisma.internalStaff.create.mock.calls[0][0];
      expect(verifyPassword(secret, data.passwordHash)).toBe(true);
      expect(data.passwordHash).not.toContain(secret);
      expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
    });

    it('does not touch existing staff or require the bootstrap password once staff exist', async () => {
      delete process.env.INTERNAL_ADMIN_PASSWORD;
      const prisma = {
        internalStaff: {
          count: jest.fn().mockResolvedValue(1),
          create: jest.fn(),
        },
      };
      await expect(serviceWith(prisma).onModuleInit()).resolves.toBeUndefined();
      expect(prisma.internalStaff.create).not.toHaveBeenCalled();
    });
  });
});
