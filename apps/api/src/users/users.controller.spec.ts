import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { AuthGuard } from '../auth/auth.guard';
import { REQUIRED_PERMISSIONS_KEY } from '../auth/permissions.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import type { AuthUser } from '../auth/auth.types';
import { UsersController } from './users.controller';

describe('UsersController admin password reset', () => {
  it('exposes a guarded users.manage endpoint and returns no reset secret', async () => {
    const authService = {
      requestPasswordResetForUser: jest.fn().mockResolvedValue({ ok: true }),
    };
    const controller = new UsersController(authService as never);
    const actor = {
      id: 'actor-a',
      tenantId: 'tenant-a',
      login: 'admin-a',
      displayName: 'Admin A',
      roles: ['system_admin'],
      permissions: ['users.manage'],
    } as unknown as AuthUser;
    const handler = UsersController.prototype.resetUserPassword;

    const response = await controller.resetUserPassword('target-a', actor);

    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(
      ':id/reset-password',
    );
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
      AuthGuard,
      PermissionsGuard,
    ]);
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler)).toEqual([
      'users.manage',
    ]);
    expect(authService.requestPasswordResetForUser).toHaveBeenCalledWith(
      'target-a',
      actor,
    );
    expect(response).toEqual({ ok: true });
    expect(response).not.toHaveProperty('resetLink');
    expect(response).not.toHaveProperty('password');
    expect(response).not.toHaveProperty('emailSent');
  });
});

describe('UsersController workspace', () => {
  it('is guarded by dashboard.read, so a read-only companies role is refused', () => {
    const handler = UsersController.prototype.getMyWorkspace;
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler)).toEqual(['dashboard.read']);
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([AuthGuard, PermissionsGuard]);
  });
});
