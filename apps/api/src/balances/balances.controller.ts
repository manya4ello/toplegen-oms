import { Body, Controller, Get, Headers, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthUser } from '../auth/auth.types';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { BalanceAdjustmentService } from './balance-adjustment.service';
import { BalancesService } from './balances.service';
import { FinanceSnapshotService } from './finance-snapshot.service';
import type {
  CreateBalanceAdjustmentRequest,
  VoidBalanceAdjustmentRequest,
} from './balance-adjustment.types';
import type {
  ConfirmBalanceMatchRequest,
  OpenBalanceDiscrepancyRequest,
  RecordLiquiditySnapshotRequest,
  RescheduleBalanceEntryRequest,
  ResolveBalanceDiscrepancyRequest,
  SettleBalanceEntryRequest,
  UpdateBalanceFollowUpRequest,
  UpdateBalanceEntryStatusRequest,
} from './balances.types';

@Controller('balances')
@UseGuards(AuthGuard, PermissionsGuard)
export class BalancesController {
  constructor(
    private readonly balancesService: BalancesService,
    private readonly financeSnapshotService: FinanceSnapshotService,
    private readonly balanceAdjustmentService: BalanceAdjustmentService,
  ) {}

  // FEAT-135 step 1: reconciliation-act corrections are listed beside the
  // balance and never enter the AR/AP roll-up.
  @Get('adjustments')
  @RequirePermissions('balances.read')
  listBalanceAdjustments(@Query('companyId') companyId?: string) {
    return this.balanceAdjustmentService.list(companyId);
  }

  @Post('adjustments')
  @RequirePermissions('balances.write')
  createBalanceAdjustment(
    @Body() body: CreateBalanceAdjustmentRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.balanceAdjustmentService.create(body, actor, idempotencyKey);
  }

  @Patch('adjustments/:id/void')
  @RequirePermissions('balances.write')
  voidBalanceAdjustment(
    @Param('id') id: string,
    @Body() body: VoidBalanceAdjustmentRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.balanceAdjustmentService.void(id, body, actor, idempotencyKey);
  }

  @Get('liquidity')
  @RequirePermissions('balances.read')
  getLiquidityPicture() {
    return this.financeSnapshotService.getLiquidityPicture();
  }

  @Post('liquidity/snapshots')
  @RequirePermissions('balances.write')
  recordLiquiditySnapshot(
    @Body() body: RecordLiquiditySnapshotRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') operationKey?: string,
  ) {
    return this.financeSnapshotService.recordLiquiditySnapshot(
      body,
      actor,
      operationKey,
    );
  }

  @Get('workspace')
  @RequirePermissions('balances.read')
  getBalancesWorkspace(
    @CurrentUser() actor: AuthUser,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.balancesService.getBalancesWorkspace({
      limit: limit ? parseInt(limit, 10) : 100,
      offset: offset ? parseInt(offset, 10) : 0,
    });
  }

  @Get('company/:companyId')
  @RequirePermissions('balances.read')
  getCompanyBalances(@Param('companyId') companyId: string) {
    return this.balancesService.getCompanyBalances(companyId);
  }

  @Post(':id/status')
  @RequirePermissions('balances.write')
  updateBalanceEntryStatus(
    @Param('id') id: string,
    @Body() body: UpdateBalanceEntryStatusRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') operationKey?: string,
  ) {
    return this.balancesService.updateBalanceEntryStatus(id, body, actor, operationKey);
  }

  @Post(':id/reschedule')
  @RequirePermissions('balances.write')
  rescheduleBalanceEntry(
    @Param('id') id: string,
    @Body() body: RescheduleBalanceEntryRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') operationKey?: string,
  ) {
    return this.balancesService.rescheduleBalanceEntry(id, body, actor, operationKey);
  }

  @Post(':id/settle')
  @RequirePermissions('balances.write')
  settleBalanceEntry(
    @Param('id') id: string,
    @Body() body: SettleBalanceEntryRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') operationKey?: string,
  ) {
    return this.balancesService.settleBalanceEntry(id, body, actor, operationKey);
  }

  @Post(':id/confirm-match')
  @RequirePermissions('balances.write')
  confirmBalanceMatch(
    @Param('id') id: string,
    @Body() body: ConfirmBalanceMatchRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') operationKey?: string,
  ) {
    return this.balancesService.confirmBalanceMatch(id, body, actor, operationKey);
  }

  @Post(':id/follow-up')
  @RequirePermissions('balances.write')
  updateBalanceFollowUp(
    @Param('id') id: string,
    @Body() body: UpdateBalanceFollowUpRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') operationKey?: string,
  ) {
    return this.balancesService.updateBalanceFollowUp(id, body, actor, operationKey);
  }

  @Post(':id/discrepancies')
  @RequirePermissions('balances.write')
  openBalanceDiscrepancy(
    @Param('id') id: string,
    @Body() body: OpenBalanceDiscrepancyRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') operationKey?: string,
  ) {
    return this.balancesService.openBalanceDiscrepancy(
      id,
      body,
      actor,
      operationKey,
    );
  }

  @Post(':id/discrepancies/:discrepancyId/resolve')
  @RequirePermissions('balances.write')
  resolveBalanceDiscrepancy(
    @Param('id') id: string,
    @Param('discrepancyId') discrepancyId: string,
    @Body() body: ResolveBalanceDiscrepancyRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') operationKey?: string,
  ) {
    return this.balancesService.resolveBalanceDiscrepancy(
      id,
      discrepancyId,
      body,
      actor,
      operationKey,
    );
  }
}
