import {
  Body,
  Controller,
  Get,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../../auth/auth.guard';
import { PermissionsGuard } from '../../auth/permissions.guard';
import { RequirePermissions } from '../../auth/permissions.decorator';
import { CurrentUser } from '../../auth/current-user.decorator';
import type { AuthUser } from '../../auth/auth.types';
import { TenantContextService } from '../../common/tenant-context.service';
import { SyncService } from './sync.service';
import type { RunSyncRequest } from './sync.types';
import { icountSyncSchedule } from './icount-sync-scheduler.service';

@Controller('integrations/sync')
@UseGuards(AuthGuard, PermissionsGuard)
@RequirePermissions('settings.manage')
export class SyncController {
  constructor(
    private readonly service: SyncService,
    private readonly tenantContext: TenantContextService,
  ) {}

  /** POST /integrations/sync/run — trigger sync */
  @Post('run')
  run(
    @CurrentUser() user: AuthUser,
    @Body() body: RunSyncRequest,
  ) {
    const tenantId = this.tenantContext.getTenantId();
    return this.service.runSync(tenantId, body.entities, body.fromDate);
  }

  /** GET /integrations/sync/logs — recent sync logs */
  @Get('logs')
  logs(
    @CurrentUser() user: AuthUser,
    @Query('limit') limit?: string,
  ) {
    const tenantId = this.tenantContext.getTenantId();
    return this.service.getLogs(tenantId, limit ? parseInt(limit) : 50);
  }

  @Get('status')
  async status() {
    const tenantId = this.tenantContext.getTenantId();
    return { schedule: icountSyncSchedule(), lastRun: await this.service.getLatestDocumentRun(tenantId) };
  }
}
