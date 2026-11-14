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
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { SecurityComplianceService } from './security-compliance.service';
import type {
  CreateIncidentDto,
  UpdateIncidentDto,
  IncidentStatus,
} from './security-compliance.types';

@Controller('security')
@UseGuards(AuthGuard, PermissionsGuard)
@RequirePermissions('compliance.manage')
export class SecurityComplianceController {
  constructor(private readonly securityComplianceService: SecurityComplianceService) {}

  @Post('incidents')
  createIncident(
    @Body() body: CreateIncidentDto,
    @CurrentUser() actor: AuthUser,
  ) {
    const tenantId = actor.tenantId ?? 'default';
    return this.securityComplianceService.createIncident(tenantId, body, actor);
  }

  @Get('incidents')
  async listIncidents(
    @CurrentUser() actor: AuthUser,
    @Query('status') status?: IncidentStatus,
  ) {
    const tenantId = actor.tenantId ?? 'default';
    return { items: await this.securityComplianceService.listIncidents(tenantId, status) };
  }

  @Get('incidents/:id')
  getIncident(
    @Param('id') id: string,
    @CurrentUser() actor: AuthUser,
  ) {
    const tenantId = actor.tenantId ?? 'default';
    return this.securityComplianceService.getIncident(tenantId, id);
  }

  @Patch('incidents/:id')
  updateIncident(
    @Param('id') id: string,
    @Body() body: UpdateIncidentDto,
    @CurrentUser() actor: AuthUser,
  ) {
    const tenantId = actor.tenantId ?? 'default';
    return this.securityComplianceService.updateIncident(tenantId, id, body, actor);
  }
}
