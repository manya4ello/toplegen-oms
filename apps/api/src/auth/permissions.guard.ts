import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { REQUIRED_PERMISSIONS_KEY } from './permissions.decorator';
import { AuthenticatedRequest } from './auth.guard';
import { PermissionCode } from './auth.types';

@Injectable()
export class PermissionsGuard implements CanActivate {
  private readonly logger = new Logger(PermissionsGuard.name);

  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext) {
    const requiredPermissions = this.reflector.getAllAndOverride<
      PermissionCode[]
    >(REQUIRED_PERMISSIONS_KEY, [context.getHandler(), context.getClass()]);

    if (!requiredPermissions?.length) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request.user;
    const grantedPermissions = new Set(user?.permissions ?? []);
    const missing = requiredPermissions.filter(
      (permission) => !grantedPermissions.has(permission),
    );

    if (missing.length === 0) {
      return true;
    }

    // Log the specific permission failure so server-side diagnostics are clear.
    this.logger.warn(
      `Forbidden: ${request.method} ${request.url} — user=${user?.login ?? 'anon'} ` +
        `missing=[${missing.join(',')}] ` +
        `has=[${Array.from(grantedPermissions).join(',')}] ` +
        `roles=[${(user?.roles ?? []).join(',')}]`,
    );

    throw new ForbiddenException({
      message: `Missing permission: ${missing.join(', ')}`,
      code: 'MISSING_PERMISSION',
      missingPermissions: missing,
      userRoles: user?.roles ?? [],
    });
  }
}
