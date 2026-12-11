import { HideDirectTradeCost } from './direct-trade-cost-visibility';
import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, Patch, Query, UseGuards } from '@nestjs/common';
import { lockDirectTrade } from './direct-trade-lock';
import { randomUUID } from 'node:crypto';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { RequirePermissions } from '../auth/permissions.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import type { AuthUser } from '../auth/auth.types';
import { parsePaginationParams } from '../common/pagination';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { contractSelect, eligibleContracts, eligibleShipments, insertTradeShipmentLinks, linkUuid, normalizeTradeContract,
  shipmentSelect, validateTradeContract, visibleContract, type TradeContractChange } from './direct-trade-contract';

function page<T>(rows: T[], limit: number, offset: number) {
  return { items: rows.slice(0, limit), nextOffset: rows.length > limit ? offset + limit : null };
}

@Controller(['trade-contracts', 'api/v1/trade-contracts'])
@UseGuards(AuthGuard, PermissionsGuard)
export class DirectTradeContractController {
  constructor(private readonly db: PrismaService, private readonly audit: AuditService) {}

  @HideDirectTradeCost()
  @Get('eligible')
  @RequirePermissions('companies.read', 'purchase_order.write')
  async eligible(@CurrentUser() actor: AuthUser, @Query('supplierCompanyId') supplierId?: string,
    @Query('customerCompanyId') customerId?: string, @Query('limit') size?: string, @Query('offset') start?: string) {
    const { limit, offset } = parsePaginationParams(size, start);
    const rows = await this.db.crmContract.findMany({ where: eligibleContracts(actor, {
      supplierCompanyId: supplierId === undefined ? undefined : linkUuid(supplierId, 'supplierCompanyId'),
      customerCompanyId: customerId === undefined ? undefined : linkUuid(customerId, 'customerCompanyId'),
    }), orderBy: [{ number: 'asc' }, { id: 'asc' }], select: contractSelect, take: limit + 1, skip: offset });
    return page(rows, limit, offset);
  }

  private async contract(actor: AuthUser, id: string) {
    const contract = await this.db.crmContract.findFirst({ where: { ...visibleContract(actor), id: linkUuid(id, 'contractId') }, select: contractSelect });
    if (!contract) throw new NotFoundException('Contract not found');
    return contract;
  }

  @HideDirectTradeCost()
  @Get(':id/eligible-shipments')
  @RequirePermissions('companies.read', 'purchase_order.write', 'shipment.read')
  async shipmentOptions(@CurrentUser() actor: AuthUser, @Param('id') id: string,
    @Query('limit') size?: string, @Query('offset') start?: string) {
    const contract = await this.contract(actor, id);
    const { limit, offset } = parsePaginationParams(size, start);
    const rows = await eligibleShipments(this.db, actor.tenantId, contract, { limit: limit + 1, offset });
    return page(rows, limit, offset);
  }

  @HideDirectTradeCost()
  @Get(':id/trades')
  @RequirePermissions('companies.read', 'purchase_order.read')
  async trades(@CurrentUser() actor: AuthUser, @Param('id') id: string, @Query('limit') size?: string, @Query('offset') start?: string) {
    const contract = await this.contract(actor, id);
    const { limit, offset } = parsePaginationParams(size, start);
    const rows = await this.db.procDirectTradeRecord.findMany({ where: { tenantId: actor.tenantId, contractId: contract.id },
      orderBy: [{ recordNo: 'asc' }, { id: 'asc' }], select: { id: true, recordNo: true, status: true, carrierName: true, trackingRef: true },
      take: limit + 1, skip: offset });
    return page(rows, limit, offset);
  }

  @HideDirectTradeCost()
  @Get(':id/shipments')
  @RequirePermissions('companies.read', 'shipment.read')
  async shipments(@CurrentUser() actor: AuthUser, @Param('id') id: string, @Query('limit') size?: string, @Query('offset') start?: string) {
    const contract = await this.contract(actor, id);
    const { limit, offset } = parsePaginationParams(size, start);
    const rows = await this.db.logShipment.findMany({ where: { tenantId: actor.tenantId,
      tradeLinks: { some: { tenantId: actor.tenantId, trade: { tenantId: actor.tenantId, contractId: contract.id } } },
    }, orderBy: [{ shipmentNo: 'asc' }, { id: 'asc' }], select: shipmentSelect, take: limit + 1, skip: offset });
    return page(rows, limit, offset);
  }

  @HideDirectTradeCost()
  @Patch('trades/:id/link')
  @RequirePermissions('companies.read', 'purchase_order.write')
  async link(@CurrentUser() actor: AuthUser, @Param('id') rawId: string, @Body() body: TradeContractChange) {
    const id = linkUuid(rawId, 'tradeId');
    const input = body && normalizeTradeContract(body);
    if (!input || Object.keys(body).some(k => !['contractId', 'shipmentIds', 'expectedUpdatedAt'].includes(k)) ||
      typeof body.expectedUpdatedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(body.expectedUpdatedAt)) {
      throw new BadRequestException('Send contractId, optional shipmentIds and the exact trade expectedUpdatedAt');
    }
    const tenantId = actor.tenantId;
    let audit: Awaited<ReturnType<AuditService['recordEventDurably']>> | undefined;
    const result = await this.db.$transaction(async tx => {
      await lockDirectTrade(tx, tenantId, id);
      const trade = await tx.procDirectTradeRecord.findFirst({ where: { tenantId, id } });
      if (!trade) throw new NotFoundException('Direct trade not found');
      if (trade.status === 'cancelled' || trade.status === 'voided') throw new ConflictException('This trade is read-only');
      if (trade.contractId && trade.contractId !== input.contractId) throw new ConflictException('A different contract is already linked');
      await validateTradeContract(tx, actor, trade, input);
      const shipmentIds = input.shipmentIds ?? [];
      const existingCount = shipmentIds.length ? await tx.directTradeShipmentLink.count({ where: { tenantId, tradeId: id, shipmentId: { in: shipmentIds } } }) : 0;
      if (trade.contractId && shipmentIds.length === existingCount) return { id, contractId: input.contractId, updatedAt: trade.updatedAt };
      if (trade.updatedAt.toISOString() !== body.expectedUpdatedAt) throw new ConflictException('Trade changed. Reload before linking.');
      const updatedAt = new Date(Math.max(Date.now(), trade.updatedAt.getTime() + 1));
      const changed = await tx.procDirectTradeRecord.updateMany({ where: { tenantId, id, updatedAt: trade.updatedAt },
        data: { contractId: input.contractId, updatedAt } });
      if (!changed.count) throw new ConflictException('Trade changed. Reload before linking.');
      await insertTradeShipmentLinks(tx, tenantId, id, shipmentIds);
      audit = await this.audit.recordEventDurably({ actorUserId: actor.id, actorLogin: actor.login,
        action: 'procurement.direct_trade_contract_linked', entityType: 'direct_trade_record', entityId: id,
        entityLabel: trade.recordNo, detail: { contractId: input.contractId, shipmentIds } }, randomUUID(), tx);
      return { id, contractId: input.contractId, updatedAt };
    });
    if (audit) this.audit.rememberEvent(audit);
    return result;
  }
}
