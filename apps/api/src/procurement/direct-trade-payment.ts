import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma, type ProcDirectTradePayment, type ProcDirectTradeRecord } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { isHumanPrincipal, type AuthUser } from '../auth/auth.types';
import { FinanceLedgerService } from '../balances/finance-ledger.service';
import { lockFinanceEntry } from '../balances/finance-entry-lock';
import { lockDirectTrade } from './direct-trade-lock';
import { stableStringify } from '../common/idempotency.service';
import { normalizeMoneyInput } from '../common/money-input';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';

type Tx = Prisma.TransactionClient;
type Audit = Awaited<ReturnType<AuditService['recordEventDurably']>>;
type Direction = 'incoming' | 'outgoing';
type Allocation = { entryId: string; eventId: string } | { entryId: string; expectedRevision: number };
export type TradePaymentRequest = {
  direction: Direction; paymentDate: string; amount: string; currencyCode: string; payer: string; payee: string;
  bank: string; reference: string; attachmentId?: string; allocation?: Allocation;
};

function text(value: unknown, field: string, max = 300): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new BadRequestException(`Invalid ${field}`);
  return value.trim();
}
function uuid(value: unknown, field: string) {
  const id = text(value, field, 36).toLowerCase();
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) throw new BadRequestException(`Invalid ${field}`);
  return id;
}
function allocation(raw: Allocation): Allocation {
  if (!raw || typeof raw !== 'object') throw new BadRequestException('Invalid balance allocation');
  const entryId = uuid(raw.entryId, 'entryId');
  if ('eventId' in raw && !('expectedRevision' in raw)) return { entryId, eventId: uuid(raw.eventId, 'eventId') };
  if ('expectedRevision' in raw && !('eventId' in raw) && Number.isSafeInteger(raw.expectedRevision) && raw.expectedRevision >= 0) {
    return { entryId, expectedRevision: raw.expectedRevision };
  }
  throw new BadRequestException('Select one settlement or supply the balance revision.');
}
function normalize(raw: TradePaymentRequest): TradePaymentRequest {
  if (!raw || !['incoming', 'outgoing'].includes(raw.direction)) throw new BadRequestException('Invalid payment direction');
  const paymentDate = text(raw.paymentDate, 'paymentDate', 10);
  const date = new Date(paymentDate + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate) || !Number.isFinite(+date) || date.toISOString().slice(0, 10) !== paymentDate) throw new BadRequestException('Invalid payment date');
  const amount = new Prisma.Decimal(normalizeMoneyInput(raw.amount, 'amount'));
  if (!amount.isPositive() || amount.isZero() || amount.gte('10000000000000000')) throw new BadRequestException('Invalid payment amount');
  const currencyCode = text(raw.currencyCode, 'currency', 3).toUpperCase();
  if (!/^[A-Z]{3}$/.test(currencyCode)) throw new BadRequestException('Invalid currency');
  return {
    paymentDate, direction: raw.direction, amount: amount.toFixed(2), currencyCode,
    payer: text(raw.payer, 'payer'), payee: text(raw.payee, 'payee'), bank: text(raw.bank, 'bank'), reference: text(raw.reference, 'reference'),
    ...(raw.attachmentId != null && { attachmentId: uuid(raw.attachmentId, 'attachmentId') }),
    ...(raw.allocation != null && { allocation: allocation(raw.allocation) }),
  };
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const proofWhere = (tenantId: string, recordId: string) => ({
  tenantId, entityType: 'direct_trade_record', entityId: recordId, uploadState: 'ready', piiErasureOperationId: null, retentionDeletionDigest: null,
  storageKey: { not: null },
});
function paidEvent(direction: string): Prisma.FinBalanceEventWhereInput {
  const reason = direction === 'incoming' ? 'customer_payment_received' : 'supplier_payment_sent';
  return { eventType: 'settled', signedAmount: { lt: 0 }, OR: [
    { sourceType: 'balance_operation', AND: [
      { detailJson: { path: ['outcome'], equals: 'paid' } }, { detailJson: { path: ['reason'], equals: reason } },
    ] },
    ...(direction === 'incoming' ? [{ sourceType: 'fiscal_document', sourceFiscalDocumentId: { not: null } }] : []),
  ] };
}

@Injectable()
export class DirectTradePaymentService {
  constructor(private readonly prisma: PrismaService, private readonly tenant: TenantContextService,
    private readonly ledger: FinanceLedgerService, private readonly audit: AuditService) {}

  private scope(id: string, actor: AuthUser, write = false) {
    if (!this.prisma.connectionEnabled) throw new ServiceUnavailableException('Trade payments require PostgreSQL.');
    const tenantId = this.tenant.getTenantId();
    if (actor.tenantId !== tenantId || !isHumanPrincipal(actor.principalType) || actor.portalRole || actor.portalCompanyId ||
      !actor.permissions.includes('purchase_order.read') || !actor.permissions.includes('balances.read') ||
      (write && (!actor.permissions.includes('purchase_order.write') || !actor.permissions.includes('balances.write')))) {
      throw new ForbiddenException('Trade payment access denied.');
    }
    return { tenantId, id: uuid(id, 'recordId') };
  }

  async workspace(id: string, actor: AuthUser) {
    const where = this.scope(id, actor);
    const cost = actor.permissions.includes('pricing.cost.read');
    return this.prisma.$transaction(async tx => {
      const record = await tx.procDirectTradeRecord.findFirst({ where });
      if (!record) throw new NotFoundException('Direct trade record not found');
      const partyEntries = async (companyId: string | null, direction: Direction) => companyId ? tx.finBalanceEntry.findMany({
        where: { tenantId: where.tenantId, companyId, kind: direction === 'incoming' ? 'receivable' : 'payable', status: { not: 'cancelled' } },
        select: { id: true, referenceNo: true, currencyCode: true, openAmount: true, revision: true,
          events: { where: { tenantId: where.tenantId, tradePayment: null, ...paidEvent(direction) },
            select: { id: true, occurredAt: true, signedAmount: true, evidenceDocumentNo: true, sourceNo: true }, orderBy: { occurredAt: 'desc' } } },
        orderBy: [{ referenceNo: 'asc' }, { id: 'asc' }],
      }) : [];
      const payments = await tx.procDirectTradePayment.findMany({
        where: { tenantId: where.tenantId, recordId: where.id, ...(!cost && { direction: 'incoming' }) },
        select: { id: true, direction: true, paymentDate: true, currencyCode: true, amount: true, payer: true, payee: true, bank: true, reference: true,
          attachmentId: true, balanceEvent: { select: { id: true, balanceEntry: { select: { referenceNo: true, id: true } } } } },
        orderBy: [{ paymentDate: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      });
      const attachments = await tx.attachment.findMany({ where: proofWhere(where.tenantId, where.id), select: { id: true, fileName: true } });
      return { payments, attachments, incoming: await partyEntries(record.customerCompanyId, 'incoming'),
        outgoing: cost ? await partyEntries(record.supplierCompanyId, 'outgoing') : [] };
    }, { isolationLevel: 'RepeatableRead' });
  }

  async record(id: string, raw: TradePaymentRequest, actor: AuthUser, key?: string) {
    const where = this.scope(id, actor, true);
    const input = normalize(raw);
    this.allowDirection(input.direction, actor);
    const operationHash = hash(text(key, 'Idempotency-Key', 160));
    const requestHash = hash(stableStringify(input));
    const result = await this.prisma.$transaction(async tx => {
      const trade = await this.lockTrade(tx, where);
      const existing = await tx.procDirectTradePayment.findFirst({ where: { tenantId: where.tenantId, recordId: where.id, createdBy: actor.id, operationHash } });
      if (existing) {
        if (existing.requestHash !== requestHash) throw new ConflictException('This key belongs to a different payment.');
        return { id: existing.id, audits: [] };
      }
      this.assertLive(trade);
      if (input.attachmentId && !await tx.attachment.findFirst({ where: { ...proofWhere(where.tenantId, where.id), id: input.attachmentId }, select: { id: true } })) {
        throw new BadRequestException('Select a ready attachment on this trade.');
      }
      const { allocation: target, ...facts } = input;
      const payment = await tx.procDirectTradePayment.create({ data: {
        ...facts, paymentDate: new Date(input.paymentDate), tenantId: where.tenantId, recordId: where.id, createdBy: actor.id, operationHash, requestHash,
      } });
      const audits = target ? await this.apply(tx, trade, payment, target, actor) : [];
      audits.push(await this.auditPayment(tx, trade, payment.id, actor, 'recorded'));
      return { id: payment.id, audits };
    });
    result.audits.forEach(event => this.audit.rememberEvent(event));
    return { id: result.id };
  }

  async allocate(id: string, paymentId: string, raw: Allocation, actor: AuthUser) {
    const where = this.scope(id, actor, true);
    const target = allocation(raw);
    const audits = await this.prisma.$transaction(async tx => {
      const trade = await this.lockTrade(tx, where);
      const payment = await tx.procDirectTradePayment.findFirst({ where: { tenantId: where.tenantId, recordId: where.id, id: uuid(paymentId, 'paymentId') },
        include: { balanceEvent: { select: { id: true, balanceEntryId: true, sourceType: true, sourceId: true } } } });
      if (!payment) throw new NotFoundException('Trade payment not found');
      this.allowDirection(payment.direction, actor);
      if (payment.balanceEvent) {
        const event = payment.balanceEvent;
        if (event.balanceEntryId === target.entryId && ('eventId' in target ? event.id === target.eventId : event.sourceType === 'direct_trade_payment' && event.sourceId === payment.id)) return [];
        throw new ConflictException('This payment is already allocated.');
      }
      this.assertLive(trade);
      return this.apply(tx, trade, payment, target, actor);
    });
    audits.forEach(event => this.audit.rememberEvent(event));
    return { id: paymentId };
  }

  private async apply(tx: Tx, trade: ProcDirectTradeRecord, payment: ProcDirectTradePayment, target: Allocation, actor: AuthUser) {
    const { tenantId } = trade;
    const incoming = payment.direction === 'incoming';
    const companyId = incoming ? trade.customerCompanyId : trade.supplierCompanyId;
    if (!companyId) throw new ConflictException('Link the trade counterparty to a CRM company before allocation.');
    const audits: Audit[] = [];
    let eventId: string;
    if ('eventId' in target) {
      await lockFinanceEntry(tx, tenantId, target.entryId);
      const event = await tx.finBalanceEvent.findFirst({ where: {
        ...paidEvent(payment.direction), tenantId, id: target.eventId, balanceEntryId: target.entryId,
        balanceEntry: { tenantId, companyId, kind: incoming ? 'receivable' : 'payable', status: { not: 'cancelled' } },
        tradePayment: null, currencyCode: payment.currencyCode, signedAmount: payment.amount.negated(),
      } });
      if (!event) throw new ConflictException('Select an unlinked payment settlement with the same party, direction, currency and amount.');
      eventId = event.id;
    } else {
      if (trade.mode !== 'direct_active') throw new ConflictException('Convert the historical trade to Current before posting a new settlement.');
      const result = await this.ledger.settleTradePayment(tx, target.entryId, target.expectedRevision, actor, { ...payment, companyId, date: payment.paymentDate });
      eventId = result.response.eventId;
      audits.push(...result.audits);
    }
    await tx.procDirectTradePayment.update({ where: { id: payment.id, tenantId }, data: { balanceEventId: eventId } });
    audits.push(await this.auditPayment(tx, trade, payment.id, actor, 'allocated', { entryId: target.entryId, eventId }));
    return audits;
  }

  private allowDirection(direction: string, actor: AuthUser) {
    if (direction === 'outgoing' && !actor.permissions.includes('pricing.cost.read')) throw new ForbiddenException('Outgoing payments require cost access.');
  }
  private assertLive(trade: ProcDirectTradeRecord) {
    if (trade.status === 'voided' || trade.status === 'cancelled') throw new ConflictException('This trade is read-only.');
  }
  private async lockTrade(tx: Tx, where: { tenantId: string; id: string }) {
    await lockDirectTrade(tx, where.tenantId, where.id);
    const trade = await tx.procDirectTradeRecord.findFirst({ where });
    if (!trade) throw new NotFoundException('Direct trade record not found');
    return trade;
  }
  private auditPayment(tx: Tx, trade: ProcDirectTradeRecord, paymentId: string, actor: AuthUser, action: string, detail = {}) {
    return this.audit.recordEventDurably({ actorUserId: actor.id, actorLogin: actor.login, action: 'procurement.direct_trade_payment_' + action,
      entityType: 'direct_trade_record', entityId: trade.id, entityLabel: trade.recordNo, detail: { paymentId, ...detail } }, randomUUID(), tx);
  }
}
