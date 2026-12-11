import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { lockQualityShipment } from '../logistics/delivery-quality-controls';
import { lockDirectTrade } from './direct-trade-lock';
import { isHumanPrincipal, type AuthUser } from '../auth/auth.types';
import { stableStringify } from '../common/idempotency.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import type { DirectTradeRecordMode } from './direct-trade-record.types';

export const DIRECT_TRADE_MODE_CHANGED = 'procurement.direct_trade_mode_changed';
export interface ChangeTradeMode {
  toMode: DirectTradeRecordMode;
  previewHash: string;
  reason: string;
}

type Trade = { id: string; tenantId: string; recordNo: string; mode: string; status: string; updatedAt: Date };
type Receipt = {
  recordId: string;
  fromMode: string;
  toMode: DirectTradeRecordMode;
  status: string;
  updatedAt: string;
};
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const invalidated = () =>
  new ConflictException({ code: 'DIRECT_TRADE_CHANGED', message: 'The trade changed. Review a fresh preview.' });

@Injectable()
export class DirectTradeModeService {
  constructor(
    private readonly db: PrismaService,
    private readonly context: TenantContextService,
    private readonly audit: AuditService,
  ) {}

  private identity(id: string, actor: AuthUser) {
    if (!this.db.connectionEnabled) throw new ServiceUnavailableException('Direct trades require PostgreSQL');
    const tenantId = this.context.getTenantId();
    if (
      !isHumanPrincipal(actor.principalType) ||
      actor.portalCompanyId ||
      actor.portalRole ||
      actor.tenantId !== tenantId ||
      !actor.permissions.includes('purchase_order.write') ||
      !actor.permissions.includes('purchase_order.read')
    ) {
      throw new ForbiddenException('Changing direct trade mode requires a procurement employee.');
    }
    if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id)) throw new BadRequestException('Invalid trade id');
    return tenantId;
  }

  private async trade(tx: Prisma.TransactionClient, tenantId: string, id: string) {
    const row = await tx.procDirectTradeRecord.findFirst({
      where: { tenantId, id },
      select: { id: true, tenantId: true, recordNo: true, mode: true, status: true, updatedAt: true },
    });
    if (!row) throw new NotFoundException('Direct trade record not found');
    return row;
  }

  private async plan(tx: Prisma.TransactionClient, row: Trade, actor: AuthUser, confirming = false) {
    const historical = row.mode === 'historical_completed' && row.status === 'recorded';
    if (!historical && !(row.mode === 'direct_active' && row.status === 'needs_follow_up')) {
      throw new ConflictException({ code: 'DIRECT_TRADE_READ_ONLY', message: 'This trade cannot change mode.' });
    }
    const toMode: DirectTradeRecordMode = historical ? 'direct_active' : 'historical_completed';
    const { tenantId, recordNo } = row;
    // Follow-up is explicit. An invoice or a tracking stage alone proves neither receipt
    // of the goods nor an open debt. Only authoritative links can block the reverse.
    const shipments = historical
      ? []
      : await tx.directTradeShipmentLink.findMany({
          where: { tenantId, tradeId: row.id },
          select: { shipmentId: true },
          orderBy: { shipmentId: 'asc' },
        });
    // Shipment postings share this lock. A receipt committed after the preview is
    // visible before deciding whether the change is still legal.
    if (confirming) for (const { shipmentId } of shipments) await lockQualityShipment(tx, tenantId, shipmentId);
    const movements = historical
      ? []
      : await Promise.all([
          tx.logInventoryMovement.findFirst({
            where: {
              tenantId,
              OR: [
                { sourceDirectTradeNo: recordNo },
                { shipmentId: { in: shipments.map((link) => link.shipmentId) } },
                ...shipments.map((link) => ({ linkedShipmentJson: { path: ['id'], equals: link.shipmentId } })),
              ],
            },
            select: { id: true },
          }),
          tx.procDirectTradePayment.findFirst({ where: { tenantId, recordId: row.id }, select: { id: true } }),
          tx.finBalanceEntry.findFirst({
            where: { tenantId, referenceType: 'direct_trade_record', referenceNo: recordNo },
            select: { id: true },
          }),
          tx.finBalanceEvent.findFirst({
            where: { tenantId, sourceType: 'direct_trade_record', sourceId: row.id },
            select: { id: true },
          }),
        ]);
    const plan = {
      fromMode: row.mode,
      toMode,
      statusAfter: historical ? 'needs_follow_up' : 'recorded',
      expectedUpdatedAt: row.updatedAt.toISOString(),
      inventoryMovementsToCreate: 0,
      balanceEntriesToCreate: 0,
      blockedByMovements: movements.some(Boolean),
    };
    return { ...plan, previewHash: digest(stableStringify({ tenantId, id: row.id, actorId: actor.id, plan })) };
  }

  preview(id: string, actor: AuthUser) {
    const tenantId = this.identity(id, actor);
    return this.db.$transaction(async (tx) => this.plan(tx, await this.trade(tx, tenantId, id), actor), {
      isolationLevel: 'RepeatableRead',
    });
  }

  async confirm(id: string, input: ChangeTradeMode, actor: AuthUser, key?: string) {
    const tenantId = this.identity(id, actor);
    if (
      !input ||
      typeof input !== 'object' ||
      Object.keys(input).some((k) => !['toMode', 'previewHash', 'reason'].includes(k)) ||
      !['historical_completed', 'direct_active'].includes(input.toMode) ||
      typeof input.previewHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(input.previewHash) ||
      typeof input.reason !== 'string' ||
      !input.reason.trim() ||
      input.reason.trim().length > 1000
    )
      throw new BadRequestException(
        'A reviewed preview, target mode and reason (up to 1000 characters) are required.',
      );
    if (typeof key !== 'string' || !key.trim() || key.length > 160)
      throw new BadRequestException('Idempotency-Key is required (max 160 characters).');
    const reason = input.reason.trim();
    const operationKeyHash = digest(key.trim());
    const requestHash = digest(stableStringify({ ...input, reason }));
    const outcome = await this.db.$transaction(async (tx) => {
      await lockDirectTrade(tx, tenantId, id);
      const row = await this.trade(tx, tenantId, id);
      const previous = await tx.authAuditEvent.findFirst({
        where: {
          tenantId,
          entityType: 'direct_trade_record',
          entityId: row.id,
          actorUserId: actor.id,
          action: DIRECT_TRADE_MODE_CHANGED,
          detailJson: { path: ['operationKeyHash'], equals: operationKeyHash },
        },
        select: { detailJson: true },
      });
      if (previous) {
        const detail = previous.detailJson as unknown as { requestHash: string; receipt: Receipt };
        if (requestHash !== detail.requestHash)
          throw new ConflictException({
            code: 'DIRECT_TRADE_OPERATION_CONFLICT',
            message: 'This key belongs to a different mode change.',
          });
        return { receipt: detail.receipt, event: null };
      }
      const plan = await this.plan(tx, row, actor, true);
      if (input.toMode !== plan.toMode) throw invalidated();
      if (plan.blockedByMovements)
        throw new ConflictException({
          code: 'DIRECT_TRADE_HAS_MOVEMENTS',
          message: 'A linked stock or financial movement prevents returning this record to Historical.',
        });
      if (input.previewHash !== plan.previewHash) throw invalidated();
      const updatedAt = new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1));
      const updated = await tx.procDirectTradeRecord.updateMany({
        where: { tenantId, id: row.id, updatedAt: row.updatedAt, mode: row.mode, status: row.status },
        data: { mode: plan.toMode, status: plan.statusAfter, updatedAt },
      });
      if (updated.count !== 1) throw invalidated();
      const receipt: Receipt = {
        recordId: row.id,
        fromMode: row.mode,
        toMode: plan.toMode,
        status: plan.statusAfter,
        updatedAt: updatedAt.toISOString(),
      };
      const event = await this.audit.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: DIRECT_TRADE_MODE_CHANGED,
          entityType: 'direct_trade_record',
          entityId: row.id,
          entityLabel: row.recordNo,
          detail: { operationKeyHash, requestHash, reason, receipt, plan },
        },
        randomUUID(),
        tx,
      );
      return { receipt, event };
    });
    if (outcome.event) this.audit.rememberEvent(outcome.event);
    return outcome.receipt;
  }
}
