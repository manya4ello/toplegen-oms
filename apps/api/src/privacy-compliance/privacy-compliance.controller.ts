import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import type { AuthUser } from '../auth/auth.types';
import { PrivacyComplianceService } from './privacy-compliance.service';
import type {
  CreateDsarDto,
  DsarStatus,
  UpdateDsarDto,
} from './privacy-compliance.types';

@Controller('privacy')
@UseGuards(AuthGuard, PermissionsGuard)
export class PrivacyComplianceController {
  constructor(
    private readonly privacyComplianceService: PrivacyComplianceService,
  ) {}

  @Post('dsar')
  @RequirePermissions('compliance.manage')
  createRequest(
    @Body() body: CreateDsarDto,
    @CurrentUser() actor: AuthUser,
  ) {
    const tenantId = actor.tenantId ?? 'default';
    return this.privacyComplianceService.createRequest(tenantId, body, actor);
  }

  @Get('dsar')
  @RequirePermissions('compliance.manage')
  async listRequests(
    @CurrentUser() actor: AuthUser,
    @Query('status') status?: DsarStatus,
  ) {
    const tenantId = actor.tenantId ?? 'default';
    return { items: await this.privacyComplianceService.listRequests(tenantId, status) };
  }

  @Get('dsar/:id')
  @RequirePermissions('compliance.manage')
  getRequest(
    @Param('id') id: string,
    @CurrentUser() actor: AuthUser,
  ) {
    const tenantId = actor.tenantId ?? 'default';
    return this.privacyComplianceService.getRequest(tenantId, id);
  }

  @Patch('dsar/:id')
  @RequirePermissions('compliance.manage')
  updateRequest(
    @Param('id') id: string,
    @Body() body: UpdateDsarDto,
    @CurrentUser() actor: AuthUser,
  ) {
    const tenantId = actor.tenantId ?? 'default';
    return this.privacyComplianceService.updateRequest(tenantId, id, body, actor);
  }
}
