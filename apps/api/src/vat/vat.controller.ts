import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { TenantContextService } from '../common/tenant-context.service';
import { VatService } from './vat.service';
import type { UpsertVatRecoveryDto, UpsertVatRuleDto } from './vat.types';

@Controller('vat-rules')
@UseGuards(AuthGuard, PermissionsGuard)
export class VatController {
  constructor(
    private readonly vatService: VatService,
    private readonly tenantContext: TenantContextService,
  ) {}

  @Get('recoveries')
  @RequirePermissions('balances.read')
  listRecoveries() {
    return this.vatService.listRecoveries();
  }

  @Post('recoveries')
  @RequirePermissions('balances.write')
  upsertRecovery(
    @Body() body: UpsertVatRecoveryDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.vatService.upsertRecovery(body, actor);
  }

  @Get()
  @RequirePermissions('settings.read')
  async list() {
    const tenantId = this.tenantContext.getTenantId();
    const rules = await this.vatService.list(tenantId);
    return { rules };
  }

  @Get('country/:code')
  @RequirePermissions('settings.read')
  async getForCountry(@Param('code') code: string) {
    const tenantId = this.tenantContext.getTenantId();
    const rule = await this.vatService.getDefaultForCountry(tenantId, code.toUpperCase());
    return { rule };
  }

  @Post()
  @RequirePermissions('settings.manage')
  async upsert(@Body() body: UpsertVatRuleDto) {
    const tenantId = this.tenantContext.getTenantId();
    const rule = await this.vatService.upsert(tenantId, body);
    return { rule };
  }

  @Delete(':id')
  @RequirePermissions('settings.manage')
  async delete(@Param('id') id: string) {
    const tenantId = this.tenantContext.getTenantId();
    await this.vatService.delete(tenantId, id);
    return { ok: true };
  }
}
