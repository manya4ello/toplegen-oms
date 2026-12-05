import { noIdempotencyEffect } from '../common/idempotency-retention';
import { assertOperationalSalesOrder } from '../sales-orders/sales-order-history';
import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { AlertsService } from '../alerts/alerts.service';
import { TenantContextService } from '../common/tenant-context.service';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import { parseFinancialAmount } from '../common/money-input';
import type { AuthUser } from '../auth/auth.types';
import { FinanceLedgerService } from '../balances/finance-ledger.service';
import {
  cloneDefaultReturns,
  type ReturnRecord,
} from './returns.seed';
import type {
  CreateReturnRequest,
  ReturnLine,
  ReturnListItem,
  ReturnStatus,
  ReturnWorkspace,
} from './returns.types';

@Injectable()
export class ReturnsService implements OnModuleInit {
  private readonly logger = new Logger(ReturnsService.name);
  // Per-tenant in-memory store (BUG-135 Phase B): one bucket per tenantId so a
  // tenant's return lookups only ever see its own records — fixing the
  // cross-tenant read leak that the single shared array + cachedTenantId allowed
  // (a concurrent tenant switch could reload the array under a request mid-flight).
  // Stores the load PROMISE (not the array) so concurrent cold loads for the same
  // tenant share one load instead of a later load overwriting a bucket a
  // just-created return was already unshifted into. Mirrors ClaimsService.
  private returnsByTenant = new Map<string, Promise<ReturnRecord[]>>();

  constructor(
    private readonly prismaService: PrismaService,
    private readonly auditService: AuditService,
    private readonly alertsService: AlertsService,
    private readonly tenantContext: TenantContextService,
    private readonly salesOrdersService: SalesOrdersService,
    @Optional()
    private readonly financeLedger?: FinanceLedgerService,
  ) {}

  async onModuleInit(): Promise<void> {
    // Buckets load lazily per tenant via getReturns(); just open the connection.
    await this.prismaService.connectIfConfigured();
  }

  /**
   * The current tenant's return bucket, loaded from the DB on first access. Every
   * read AND write goes through this, so all access is scoped to the requesting
   * tenant and never sees/mutates another tenant's return (BUG-135 Phase B).
   */
  private getReturns(): Promise<ReturnRecord[]> {
    const tid = this.tenantContext.getTenantId();
    return this.returnsByTenant.get(tid) ?? this.loadBucket(tid);
  }

  /**
   * Loads a tenant's bucket and caches the load PROMISE — set synchronously
   * before any await so concurrent cold callers share one load, and dropped on
   * failure so a rejected load is never left cached (the next call retries).
   */
  private loadBucket(tid: string): Promise<ReturnRecord[]> {
    const bucket = (this.prismaService.connectionEnabled
      ? this.loadFromPrisma()
      : Promise.resolve(cloneDefaultReturns())
    ).catch((err) => {
      this.returnsByTenant.delete(tid);
      throw err;
    });
    this.returnsByTenant.set(tid, bucket);
    return bucket;
  }

  async listReturns(query?: string): Promise<ReturnListItem[]> {
    const returns = await this.getReturns();
    const q = query?.trim().toLowerCase();
    return returns
      .filter((r) => {
        if (!q) return true;
        return [r.returnRequest.returnNo, r.returnRequest.customerCompanyName, r.returnRequest.linkedOrderNo]
          .join(' ')
          .toLowerCase()
          .includes(q);
      })
      .map((r) => r.returnRequest);
  }

  async getReturnWorkspace(returnId: string): Promise<ReturnWorkspace> {
    const returns = await this.getReturns();
    const record = returns.find((r) => r.returnRequest.id === returnId);
    if (!record) throw new NotFoundException('Return request not found');
    return record;
  }

  async createReturn(
    input: CreateReturnRequest,
    actor: AuthUser,
  ): Promise<ReturnWorkspace> {
    if (!input.linkedOrderId?.trim()) {
      throw noIdempotencyEffect(new BadRequestException('Linked order ID is required'));
    }
    if (!input.lines?.length) {
      throw noIdempotencyEffect(new BadRequestException('At least one return line is required'));
    }

    const returns = await this.getReturns();

    // BUG-156: validate the return against its linked sales order — previously a
    // return for 10000 units against 5 delivered (or a non-existent order) was
    // accepted, producing a credit note for an arbitrary amount.
    let order: Awaited<ReturnType<SalesOrdersService['getSalesOrderWorkspace']>>;
    try {
      order = await this.salesOrdersService.getSalesOrderWorkspace(input.linkedOrderId.trim());
    } catch {
      throw noIdempotencyEffect(new BadRequestException('Linked sales order not found'));
    }

    assertOperationalSalesOrder(order.order);

    // Delivered quantity + authoritative unit price per product on the order.
    const deliveredByProduct = new Map<string, number>();
    const priceByProduct = new Map<string, string>();
    for (const ol of order.lines) {
      const key = (ol.productName ?? ol.requestedText ?? '').trim().toLowerCase();
      if (!key) continue;
      deliveredByProduct.set(key, (deliveredByProduct.get(key) ?? 0) + ol.deliveredQty);
      if (!priceByProduct.has(key)) priceByProduct.set(key, ol.unitPrice);
    }

    // Already-returned quantity per product across prior (non-rejected) returns
    // for the same order, so cumulative returns can't exceed what was delivered.
    const alreadyReturnedByProduct = new Map<string, number>();
    for (const r of returns) {
      if (r.returnRequest.linkedOrderId !== input.linkedOrderId.trim()) continue;
      if (r.returnRequest.status === 'rejected') continue;
      for (const rl of r.lines) {
        const key = rl.productName.trim().toLowerCase();
        alreadyReturnedByProduct.set(key, (alreadyReturnedByProduct.get(key) ?? 0) + rl.quantity);
      }
    }

    const id = randomUUID();
    const returnNo = this.nextReturnNo(returns);
    const createdAt = new Date().toISOString();
    // Use the order's currency so the credit note can't be denominated off a
    // client-supplied currency.
    const currency = order.order.currencyCode?.trim().toUpperCase()
      || input.currencyCode?.trim().toUpperCase()
      || 'ILS';

    // Track consumption within THIS request so two lines for the same product
    // share the available headroom.
    const consumedThisRequest = new Map<string, number>();

    const lines: ReturnLine[] = input.lines.map((line, i) => {
      if (!line.productName?.trim()) {
        throw noIdempotencyEffect(new BadRequestException(`Line ${i + 1}: product name is required`));
      }
      if (!line.quantity || line.quantity <= 0) {
        throw noIdempotencyEffect(new BadRequestException(`Line ${i + 1}: quantity must be positive`));
      }
      const key = line.productName.trim().toLowerCase();
      const delivered = deliveredByProduct.get(key) ?? 0;
      if (delivered <= 0) {
        throw noIdempotencyEffect(new BadRequestException(
          `Line ${i + 1}: "${line.productName.trim()}" was not delivered on order ${order.order.orderNo}`,
        ));
      }
      const available =
        delivered
        - (alreadyReturnedByProduct.get(key) ?? 0)
        - (consumedThisRequest.get(key) ?? 0);
      if (line.quantity > available) {
        throw noIdempotencyEffect(new BadRequestException(
          `Line ${i + 1}: cannot return ${line.quantity} of "${line.productName.trim()}" — only ${Math.max(0, available)} available (delivered minus already returned)`,
        ));
      }
      consumedThisRequest.set(key, (consumedThisRequest.get(key) ?? 0) + line.quantity);

      return {
        id: `${id}-line-${i + 1}`,
        productName: line.productName.trim(),
        quantity: line.quantity,
        uom: line.uom || 'pcs',
        // Authoritative price from the order line (not client-supplied) so the
        // credit-note total can't be inflated.
        unitPrice: priceByProduct.get(key) ?? line.unitPrice ?? null,
        reason: line.reason || 'other',
        notes: line.notes?.trim() || null,
      };
    });

    const totalAmount = this.calculateTotal(lines, currency);

    const record: ReturnRecord = {
      returnRequest: {
        id,
        returnNo,
        status: 'requested',
        customerCompanyName: input.customerCompanyName.trim(),
        responsibleUser: input.responsibleUser?.trim() || actor.displayName,
        linkedOrderNo: input.linkedOrderNo.trim(),
        linkedOrderId: input.linkedOrderId.trim(),
        totalAmount,
        currencyCode: currency,
        linesCount: lines.length,
        createdAt,
      },
      lines,
      creditNote: { issued: false, amount: null, issuedAt: null },
      timeline: [
        { at: createdAt, label: 'Return request created', actor: actor.displayName },
      ],
    };

    await this.persistReturn(record);
    returns.unshift(record);
    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'return.created',
      entityType: 'return',
      entityId: id,
      entityLabel: returnNo,
      detail: { linkedOrderNo: input.linkedOrderNo, linesCount: lines.length },
    });

    void this.alertsService.createAlert({
      severity: 'attention',
      category: 'return',
      title: `New return request ${returnNo}`,
      detail: `${record.returnRequest.customerCompanyName} — ${lines.length} line(s)`,
      entityType: 'return',
      entityId: id,
      entityLabel: returnNo,
    });

    return record;
  }

  async updateReturnStatus(
    returnId: string,
    newStatus: ReturnStatus,
    actor: AuthUser,
    notes?: string,
    operationKey?: string,
  ): Promise<ReturnWorkspace> {
    const ALLOWED_TRANSITIONS: Record<ReturnStatus, ReturnStatus[]> = {
      requested: ['approved', 'rejected'],
      approved: ['in_transit', 'rejected'],
      in_transit: ['received'],
      received: ['credited', 'rejected'],
      credited: [],
      rejected: [],
    };

    const returns = await this.getReturns();
    const record = returns.find((r) => r.returnRequest.id === returnId);
    if (!record) throw new NotFoundException('Return request not found');

    const source = await this.salesOrdersService.getSalesOrderWorkspace(record.returnRequest.linkedOrderId);
    assertOperationalSalesOrder(source.order);
    const oldStatus = record.returnRequest.status;
    const allowed = ALLOWED_TRANSITIONS[oldStatus] ?? [];
    if (!allowed.includes(newStatus)) {
      throw new BadRequestException(`Cannot transition from ${oldStatus} to ${newStatus}. Allowed: ${allowed.join(', ') || 'none'}`);
    }

    if (
      newStatus === 'credited' &&
      this.prismaService.connectionEnabled &&
      this.financeLedger
    ) {
      await this.financeLedger.applyReturnCredit(
        returnId,
        actor,
        operationKey,
        notes,
      );
      this.returnsByTenant.delete(this.tenantContext.getTenantId());
      return this.getReturnWorkspace(returnId);
    }

    const nextRecord: ReturnRecord = {
      returnRequest: { ...record.returnRequest, status: newStatus },
      lines: record.lines.map((line) => ({ ...line })),
      creditNote: { ...record.creditNote },
      timeline: [{
      at: new Date().toISOString(),
      label: `Status: ${oldStatus} → ${newStatus}${notes ? ` (${notes})` : ''}`,
      actor: actor.displayName,
      }, ...record.timeline.map((event) => ({ ...event }))],
    };

    // Issue credit note when status changes to 'credited'
    if (newStatus === 'credited' && !nextRecord.creditNote.issued) {
      nextRecord.creditNote = {
        issued: true,
        amount: nextRecord.returnRequest.totalAmount,
        issuedAt: new Date().toISOString(),
      };
      nextRecord.timeline.unshift({
        at: new Date().toISOString(),
        label: `Credit note issued: ${nextRecord.returnRequest.totalAmount}`,
        actor: actor.displayName,
      });
    }

    await this.persistReturn(nextRecord);
    const index = returns.findIndex(
      (item) => item.returnRequest.id === returnId,
    );
    if (index >= 0) returns[index] = nextRecord;
    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'return.status_changed',
      entityType: 'return',
      entityId: returnId,
      entityLabel: record.returnRequest.returnNo,
      detail: { oldStatus, newStatus },
    });

    return nextRecord;
  }

  private nextReturnNo(returns: ReturnRecord[]): string {
    const maxNo = returns.reduce((max, r) => {
      const match = r.returnRequest.returnNo.match(/RMA-\d+-(\d+)/);
      return match ? Math.max(max, parseInt(match[1]!, 10)) : max;
    }, 0);
    const year = new Date().getFullYear();
    return `RMA-${year}-${String(maxNo + 1).padStart(4, '0')}`;
  }

  private calculateTotal(lines: ReturnLine[], currency: string): string | null {
    const total = lines.reduce((sum, line) => {
      if (!line.unitPrice) return sum;
      const price = parseFinancialAmount(line.unitPrice); // BUG-153/156: locale-aware
      return sum + price * line.quantity;
    }, 0);
    return total > 0 ? `${currency} ${total.toFixed(2)}` : null;
  }

  private async loadFromPrisma(): Promise<ReturnRecord[]> {
    // No connectionEnabled guard / try-catch here: loadBucket() gates on
    // connectionEnabled and drops+rethrows a failed load so it is never cached
    // (BUG-135 Phase B, mirrors ClaimsService).
    const rows = await this.prismaService.returnRequest.findMany({
      where: { tenantId: this.tenantContext.getTenantId() },
      orderBy: { createdAt: 'desc' },
    });

    return rows.map((row) => ({
        returnRequest: {
          id: row.id,
          returnNo: row.returnNo,
          status: row.status as ReturnStatus,
          customerCompanyName: row.customerCompanyName,
          responsibleUser: row.responsibleUser,
          linkedOrderNo: row.linkedOrderNo,
          linkedOrderId: row.linkedOrderId,
          totalAmount: row.totalAmount,
          currencyCode: row.currencyCode,
          linesCount: (row.linesJson as unknown as ReturnLine[])?.length ?? 0,
          createdAt: row.createdAt.toISOString(),
        },
        lines: (row.linesJson as unknown as ReturnLine[]) ?? [],
        creditNote: (row.creditNoteJson as ReturnWorkspace['creditNote']) ?? {
          issued: false,
          amount: null,
          issuedAt: null,
        },
        timeline: (row.timelineJson as ReturnWorkspace['timeline']) ?? [],
      }));
  }

  private async persistReturn(record: ReturnRecord): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;

    const commonFields = {
        status: record.returnRequest.status,
        totalAmount: record.returnRequest.totalAmount,
        linesJson: record.lines as unknown as Prisma.InputJsonValue,
        creditNoteJson: record.creditNote as Prisma.InputJsonValue,
        timelineJson: record.timeline as Prisma.InputJsonValue,
      };

    const tenantId = this.tenantContext.getTenantId();
    const existing = await this.prismaService.returnRequest.findFirst({
        where: { id: record.returnRequest.id, tenantId },
        select: { id: true },
      });
    if (existing) {
        // UPDATE path scoped by tenantId (BUG-131/U1): foreign-id write = 0 rows.
        const updated = await this.prismaService.returnRequest.updateMany({
          where: { id: record.returnRequest.id, tenantId },
          data: commonFields,
        });
        if (updated.count !== 1) {
          throw new NotFoundException('Return request not found');
        }
    } else {
      await this.prismaService.returnRequest.create({
          data: {
            id: record.returnRequest.id,
            tenantId,
            returnNo: record.returnRequest.returnNo,
            customerCompanyName: record.returnRequest.customerCompanyName,
            responsibleUser: record.returnRequest.responsibleUser,
            linkedOrderNo: record.returnRequest.linkedOrderNo,
            linkedOrderId: record.returnRequest.linkedOrderId,
            currencyCode: record.returnRequest.currencyCode ?? 'ILS',
            ...commonFields,
          },
        });
    }
  }
}
