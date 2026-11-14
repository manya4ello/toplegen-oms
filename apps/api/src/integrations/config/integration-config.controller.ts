import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../../auth/auth.guard';
import { PermissionsGuard } from '../../auth/permissions.guard';
import { RequirePermissions } from '../../auth/permissions.decorator';
import { CurrentUser } from '../../auth/current-user.decorator';
import type { AuthUser } from '../../auth/auth.types';
import { TenantContextService } from '../../common/tenant-context.service';
import { IntegrationConfigService } from './integration-config.service';
import type {
  IntegrationProvider,
  QuickBooksAccountMapping,
  UpsertIntegrationConfigRequest,
} from './integration-config.types';

@Controller('integrations/config')
@UseGuards(AuthGuard, PermissionsGuard)
@RequirePermissions('settings.manage')
export class IntegrationConfigController {
  constructor(
    private readonly service: IntegrationConfigService,
    private readonly tenantContext: TenantContextService,
  ) {}

  @Get()
  async list(@CurrentUser() user: AuthUser) {
    // Web clients expect the standard `{ items: [...] }` envelope. Returning
    // the bare array made both /settings/integrations and /settings/icount
    // believe iCount was unconfigured even right after a successful save.
    const items = await this.service.listConfigs(this.tenantContext.getTenantId());
    return { items };
  }

  @Put()
  upsert(
    @CurrentUser() user: AuthUser,
    @Body() body: UpsertIntegrationConfigRequest,
  ) {
    return this.service.upsert(this.tenantContext.getTenantId(), body);
  }

  @Post(':provider/test')
  testConnection(
    @CurrentUser() user: AuthUser,
    @Param('provider') provider: IntegrationProvider,
  ) {
    return this.service.testConnection(this.tenantContext.getTenantId(), provider);
  }

  @Get('quickbooks/account-mapping')
  async getQbMapping(@CurrentUser() user: AuthUser) {
    const mapping = await this.service.getQbMapping(this.tenantContext.getTenantId());
    return { mapping };
  }

  @Put('quickbooks/account-mapping')
  async saveQbMapping(
    @CurrentUser() user: AuthUser,
    @Body() body: QuickBooksAccountMapping,
  ) {
    const mapping = await this.service.saveQbMapping(this.tenantContext.getTenantId(), body);
    return { mapping };
  }
}
