import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PermissionsGuard } from './permissions.guard';
import { REQUIRED_PERMISSIONS_KEY } from './permissions.decorator';
import { AuthUser, PermissionCode } from './auth.types';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeContext(
  user: AuthUser | undefined,
  handler: object = {},
  cls: object = {},
): ExecutionContext {
  const request = { user, method: 'GET', url: '/test' };
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => handler,
    getClass: () => cls,
  } as unknown as ExecutionContext;
}

function makeUser(permissions: PermissionCode[]): AuthUser {
  return {
    id: 'user-1',
    tenantId: 'tenant-A',
    login: 'tester',
    displayName: 'Tester',
    roles: ['sales_manager'],
    permissions,
  };
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('PermissionsGuard', () => {
  let reflector: Reflector;
  let guard: PermissionsGuard;

  beforeEach(() => {
    reflector = new Reflector();
    guard = new PermissionsGuard(reflector);
  });

  it('returns true when no @RequirePermissions decorator is present', () => {
    // No metadata set → reflector returns undefined
    const ctx = makeContext(undefined);
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it('returns true when required permissions are empty array', () => {
    const handler = {};
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([]);
    const ctx = makeContext(undefined, handler);
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it('returns true when user has all required permissions', () => {
    const handler = {};
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([
      'users.read',
      'dashboard.read',
    ] as PermissionCode[]);

    const user = makeUser(['users.read', 'dashboard.read', 'products.read']);
    const ctx = makeContext(user, handler);
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it('returns true when user has exactly the single required permission', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(['rfq.read'] as PermissionCode[]);
    const user = makeUser(['rfq.read']);
    const ctx = makeContext(user);
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it('throws ForbiddenException with the specific missing permission', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([
      'users.read',
      'admin.write',
    ] as PermissionCode[]);

    const user = makeUser(['users.read']); // missing admin.write
    const ctx = makeContext(user);
    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
    try {
      guard.canActivate(ctx);
    } catch (err) {
      const response = (err as ForbiddenException).getResponse() as {
        missingPermissions: string[];
        code: string;
      };
      expect(response.missingPermissions).toEqual(['admin.write']);
      expect(response.code).toBe('MISSING_PERMISSION');
    }
  });

  it('throws ForbiddenException when user has only part of required permissions', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([
      'quotation.read',
      'quotation.manage',
      'sales_order.approve',
    ] as PermissionCode[]);

    const user = makeUser(['quotation.read', 'quotation.manage']); // missing sales_order.approve
    const ctx = makeContext(user);
    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
  });

  it('throws ForbiddenException when user has no permissions at all but permissions are required', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(['users.manage'] as PermissionCode[]);
    const user = makeUser([]);
    const ctx = makeContext(user);
    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
  });

  it('throws ForbiddenException when request.user is absent (unauthenticated)', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(['users.read'] as PermissionCode[]);
    const ctx = makeContext(undefined); // no user
    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
  });

  it('uses REQUIRED_PERMISSIONS_KEY as metadata key', () => {
    const spy = jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(undefined);
    const handler = {};
    const cls = {};
    const ctx = makeContext(undefined, handler, cls);

    guard.canActivate(ctx);

    expect(spy).toHaveBeenCalledWith(REQUIRED_PERMISSIONS_KEY, [handler, cls]);
  });
});
