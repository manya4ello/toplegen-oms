import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthUser } from '../auth/auth.types';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { AlertsService } from './alerts.service';
import type { AcknowledgeAlertRequest } from './alerts.types';
import { parsePaginationParams, paginateArray } from '../common/pagination';

@Controller('alerts')
@UseGuards(AuthGuard, PermissionsGuard)
export class AlertsController {
  constructor(private readonly alertsService: AlertsService) {}

  @Get('count')
  @RequirePermissions('dashboard.read')
  async getAlertsCount() {
    const workspace = await this.alertsService.getAlertsWorkspace();
    return { count: workspace.summary.open };
  }

  @Get()
  @RequirePermissions('dashboard.read')
  async listAlerts(
    @Query('assignedToMe') assignedToMe?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
  ) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    const workspace = await this.alertsService.getAlertsWorkspace();
    const items =
      assignedToMe === 'true'
        ? workspace.items.filter((a) => a.status === 'open')
        : workspace.items;
    return paginateArray(items, offset, limit);
  }

  @Get('workspace')
  @RequirePermissions('dashboard.read')
  getAlertsWorkspace() {
    return this.alertsService.getAlertsWorkspace();
  }

  @Get('entity/:type/:id')
  @RequirePermissions('dashboard.read')
  async getEntityAlerts(@Param('type') type: string, @Param('id') id: string) {
    return { items: await this.alertsService.listEntityAlerts(type, id) };
  }

  @Post(':id/acknowledge')
  @RequirePermissions('tasks.write')
  acknowledgeAlert(
    @Param('id') id: string,
    @Body() body: AcknowledgeAlertRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.alertsService.acknowledgeAlert(id, body, actor);
  }
}
