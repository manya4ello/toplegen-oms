import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { TenantContextService } from './tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { DeploymentProfileService } from './deployment-profile.service';

export const SKIP_TENANT_GUARD = 'SKIP_TENANT_GUARD';
export const SkipTenantGuard = () => SetMetadata(SKIP_TENANT_GUARD, true);

@Injectable()
export class TenantGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tenantContext: TenantContextService,
    private readonly prisma: PrismaService,
    private readonly deploymentProfile: DeploymentProfileService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const skip = this.reflector.getAllAndOverride<boolean>(SKIP_TENANT_GUARD, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (skip) return true;
    if (this.deploymentProfile.isSingleCompany) return true;

    const tenantId = this.tenantContext.getTenantId();
    if (tenantId === 'default' || !this.prisma.connectionEnabled) return true;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tenant = await (this.prisma.tenant as any).findUnique({
      where: { id: tenantId },
      select: { status: true },
    }) as { status: string } | null;
    if (!tenant) return true;

    if (tenant.status === 'trial_expired' || tenant.status === 'blocked') {
      throw new HttpException(
        { message: 'Subscription expired', code: 'TENANT_BLOCKED' },
        HttpStatus.PAYMENT_REQUIRED,
      );
    }

    return true;
  }
}
