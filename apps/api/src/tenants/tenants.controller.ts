import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { TenantsService } from './tenants.service';
import type { UpdateTenantRequest } from './tenants.types';
import { SkipTenantGuard } from '../common/tenant.guard';
import { DeploymentProfileService } from '../common/deployment-profile.service';

@Controller('tenants')
export class TenantsController {
  constructor(
    private readonly tenantsService: TenantsService,
    private readonly prisma: PrismaService,
    private readonly deploymentProfile: DeploymentProfileService,
  ) {}

  @Get('check-slug')
  @SkipTenantGuard()
  async checkSlug(@Query('slug') slug: string) {
    this.deploymentProfile.assertPublicRegistrationAvailable();
    return this.tenantsService.checkSlugAvailability(slug ?? '');
  }

  @Get('me')
  @UseGuards(AuthGuard)
  async getMyTenant(@CurrentUser() user: AuthUser) {
    const tenantId = (user as AuthUser & { tenantId?: string }).tenantId ?? 'default';
    const tenant = await this.tenantsService.getTenant(tenantId);
    return { tenant };
  }

  @Patch('me')
  @UseGuards(AuthGuard)
  async updateMyTenant(
    @CurrentUser() user: AuthUser,
    @Body() body: UpdateTenantRequest,
  ) {
    const tenantId = (user as AuthUser & { tenantId?: string }).tenantId ?? 'default';
    const tenant = await this.tenantsService.updateTenant(tenantId, body);
    return { tenant };
  }

  @Post('me/freeze')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('settings.manage')
  async freezeMyTenant(@CurrentUser() user: AuthUser) {
    const tenantId = (user as AuthUser & { tenantId?: string }).tenantId;
    if (!tenantId || tenantId === 'default') throw new BadRequestException('Cannot freeze default tenant');

    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) throw new BadRequestException('Tenant not found');
    if (tenant.frozenAt) throw new BadRequestException('Tenant is already deactivated');

    const updated = await this.prisma.tenant.update({
      where: { id: tenantId },
      data: { frozenAt: new Date(), frozenById: user.id },
    });

    await this.prisma.tenantLifecycleLog.create({
      data: {
        tenantId,
        tenantName: tenant.name,
        event: 'frozen',
        actorId: user.id,
        actorType: 'tenant_admin',
        actorEmail: user.login,
        metadata: { reason: 'self_deactivation' },
      },
    });

    return { tenant: { ...updated, storageQuotaBytes: Number(updated.storageQuotaBytes), storageUsedBytes: Number(updated.storageUsedBytes) } };
  }

  @Post('me/reactivate')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('settings.manage')
  async reactivateMyTenant(@CurrentUser() user: AuthUser) {
    const tenantId = (user as AuthUser & { tenantId?: string }).tenantId;
    if (!tenantId || tenantId === 'default') throw new BadRequestException('Cannot reactivate default tenant');

    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) throw new BadRequestException('Tenant not found');
    if (!tenant.frozenAt) throw new BadRequestException('Tenant is not deactivated');

    const updated = await this.prisma.tenant.update({
      where: { id: tenantId },
      data: { frozenAt: null, frozenById: null },
    });

    await this.prisma.tenantLifecycleLog.create({
      data: {
        tenantId,
        tenantName: tenant.name,
        event: 'reactivated',
        actorId: user.id,
        actorType: 'tenant_admin',
        actorEmail: user.login,
        metadata: { previouslyFrozenAt: tenant.frozenAt?.toISOString() },
      },
    });

    return { tenant: { ...updated, storageQuotaBytes: Number(updated.storageQuotaBytes), storageUsedBytes: Number(updated.storageUsedBytes) } };
  }
}
