import { Body, Controller, Get, Headers, Param, Patch, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { RequirePermissions } from '../auth/permissions.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { HideDirectTradeCost } from './direct-trade-cost-visibility';
import { DirectTradeModeService, type ChangeTradeMode } from './direct-trade-mode.service';

@Controller('direct-trade-records')
@UseGuards(AuthGuard, PermissionsGuard)
export class DirectTradeModeController {
  constructor(private readonly modes: DirectTradeModeService) {}

  @HideDirectTradeCost()
  @Get(':id/mode-preview')
  @RequirePermissions('purchase_order.read', 'purchase_order.write')
  previewDirectTradeMode(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.modes.preview(id, actor);
  }

  @HideDirectTradeCost()
  @Patch(':id/mode')
  @RequirePermissions('purchase_order.read', 'purchase_order.write')
  changeDirectTradeMode(
    @Param('id') id: string,
    @Body() body: ChangeTradeMode,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.modes.confirm(id, body, actor, key);
  }
}
