import { Body, Controller, Get, Headers, Param, Post, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { RequirePermissions } from '../auth/permissions.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { HideDirectTradeCost } from './direct-trade-cost-visibility';
import { DirectTradePaymentService, type TradePaymentRequest } from './direct-trade-payment';

@Controller('direct-trade-records')
@UseGuards(AuthGuard, PermissionsGuard)
export class DirectTradePaymentController {
  constructor(private readonly payments: DirectTradePaymentService) {}

  @HideDirectTradeCost()
  @Get(':id/payments')
  @RequirePermissions('purchase_order.read', 'balances.read')
  getTradePayments(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.payments.workspace(id, actor);
  }

  @HideDirectTradeCost()
  @Post(':id/payments')
  @RequirePermissions('purchase_order.read', 'purchase_order.write', 'balances.read', 'balances.write')
  recordTradePayment(@Param('id') id: string, @Body() body: TradePaymentRequest, @CurrentUser() actor: AuthUser, @Headers('idempotency-key') key?: string) {
    return this.payments.record(id, body, actor, key);
  }

  @HideDirectTradeCost()
  @Post(':id/payments/:paymentId/allocation')
  @RequirePermissions('purchase_order.read', 'purchase_order.write', 'balances.read', 'balances.write')
  allocateTradePayment(@Param('id') id: string, @Param('paymentId') paymentId: string, @Body() body: NonNullable<TradePaymentRequest['allocation']>, @CurrentUser() actor: AuthUser) {
    return this.payments.allocate(id, paymentId, body, actor);
  }
}
