import { assertQuotationReadyForIssue } from '../quotations/quotation-quantity';
import type { TransactionParticipants } from '../common/transaction-participants';
import { matchesOrderStatus } from './sales-order-working-state';
import { quotationRevisionSnapshotHash } from '../quotations/quotation-revision-snapshot';
import { randomUUID } from 'node:crypto';
import { assertSalesOrderCustomerResolved, assertOperationalSalesOrder, assertHistoricalSalesOrderPair, isHistoricalSalesOrder } from './sales-order-history';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  forwardRef,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma, type SalesOrder } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { parseFinancialAmount } from '../common/money-input';
import { TenantContextService } from '../common/tenant-context.service';
import type { AuthUser } from '../auth/auth.types';
import {
  assertOperationKey,
  classifyDirectOrderAttempt,
  directOrderLegacyRequestHash,
  directOrderLockKey,
  directOrderRequestHash,
  retryDirectOrderTransaction,
  salesOrderOperationHash,
} from './sales-order-direct-operation';
import {
  normalizeSourceReference,
  parseSourceReference,
  sourceReferenceNormalizationCandidates,
} from './sales-order-source-reference';
import { normalizeSalesOrderSourceIssuedAt } from './sales-order-source-date';
import { effectivePromisedDate, normalizePromisedDate } from './sales-order-promise';
import { normalizeSalesOrderNotes, salesOrderNotesUpdate, type UpdateSalesOrderNotesRequest } from './sales-order-notes';
import { withScrubbedPricing } from '../auth/sensitive-pricing';
import { AlertsService } from '../alerts/alerts.service';
import { HandoffsService } from '../handoffs/handoffs.service';
import { LandedCostService } from '../landed-cost/landed-cost.service';
import { QuotationsService } from '../quotations/quotations.service';
import { AuditService } from '../users/audit.service';
import { PortalNotificationService } from '../portal/portal-notification.service';
import {
  cloneDefaultSalesOrders,
  DEFAULT_SALES_ORDERS,
  type SalesOrderRecord,
} from './sales-orders.seed';
import type {
  ReviewedSalesOrderCommand,
  SalesOrderCommitmentAuthorizationScope,
  DealerClientSummary,
  DealerClientsWorkspace,
  CreateDirectSalesOrderInput,
  DirectSalesOrderSourceType,
  DocumentLegalStatusInfo,
  SalesOrderLine,
  SalesOrderListItem,
  SalesOrderWorkspace,
  UpdateDocumentLegalStatusDto,
  UpdateSalesOrderPromisedDateRequest,
} from './sales-orders.types';

function savedApprovalReason(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const reason = (value as { reason?: unknown }).reason;
  return typeof reason === 'string' ? reason.trim() || null : null;
}

export interface PortalQuotationAcceptance {
  companyId?: string;
  revisionId?: string;
  revisionNo?: number;
  revisionSnapshotHash?: string;
  acceptedAt: string;
  acceptedBy: string;
  acceptanceMethod: 'portal_click';
}

@Injectable()
export class SalesOrdersService implements OnModuleInit {
  private readonly logger = new Logger(SalesOrdersService.name);
  // Per-tenant in-memory store (BUG-135 Phase B): one bucket per tenantId so a
  // tenant's sales-order lookups only ever see its own records — fixing the
  // cross-tenant read leak that the single shared array + cachedTenantId allowed.
  // Stores the load PROMISE so concurrent cold loads for the same tenant share
  // one load and a rejected load is never left cached. Mirrors ClaimsService.
  private salesOrdersByTenant = new Map<string, Promise<SalesOrderRecord[]>>();
  // The detached candidate retains the version it actually read. Metadata is
  // private to the service and cannot be serialized into a workspace DTO.
  private readonly persistedBases = new WeakMap<SalesOrderRecord, {
    updatedAt: Date; hash: string;
  }>();

  private persistedAggregateHash(row: unknown): string {
    const canonical = (value: unknown): unknown => {
      if (value instanceof Date) return value.toISOString();
      if (Array.isArray(value)) return value.map(canonical);
      if (value && typeof value === 'object') return Object.fromEntries(
        Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
          .map(([key, child]) => [key, canonical(child)]),
      );
      return value;
    };
    return salesOrderOperationHash(JSON.stringify(canonical(row)));
  }

  constructor(
    private readonly prismaService: PrismaService,
    @Inject(forwardRef(() => QuotationsService))
    private readonly quotationsService: QuotationsService,
    private readonly auditService: AuditService,
    private readonly landedCostService: LandedCostService,
    @Inject(forwardRef(() => AlertsService))
    private readonly alertsService: AlertsService,
    private readonly tenantContext: TenantContextService,
    @Inject(forwardRef(() => PortalNotificationService))
    private readonly portalNotification: PortalNotificationService,
    private readonly handoffsService: HandoffsService,
  ) {}

  async onModuleInit(): Promise<void> {
    const isConnected = await this.prismaService.connectIfConfigured();

    if (!isConnected) {
      return;
    }

    // Buckets load lazily per tenant via getSalesOrders(); only seed at startup.
    await this.seedIfNeeded();
  }

  /**
   * The current tenant's sales-order bucket, loaded from the DB on first access.
   * Every read AND write goes through this, so all access is scoped to the
   * requesting tenant and never sees/mutates another tenant's order.
   */
  private getSalesOrders(): Promise<SalesOrderRecord[]> {
    // Read-through also recovers after a failed post-commit cache publication.
    if (this.prismaService.connectionEnabled) return this.loadFromPrisma();
    const tid = this.tenantContext.getTenantId();
    return this.salesOrdersByTenant.get(tid) ?? this.loadBucket(tid);
  }

  /**
   * Loads a tenant's bucket and caches the load PROMISE — set synchronously
   * before any await so concurrent cold callers share one load, and dropped on
   * failure so a rejected load is never left cached (the next call retries).
   */
  private loadBucket(tid: string): Promise<SalesOrderRecord[]> {
    const bucket = (this.prismaService.connectionEnabled
      ? this.loadFromPrisma()
      : Promise.resolve(cloneDefaultSalesOrders())
    ).catch((err) => {
      this.salesOrdersByTenant.delete(tid);
      throw err;
    });
    this.salesOrdersByTenant.set(tid, bucket);
    return bucket;
  }

  async listSalesOrders(
    query?: string,
    status?: string,
    companyId?: string,
  ): Promise<SalesOrderListItem[]> {
    const salesOrders = await this.getSalesOrders();
    const normalizedQuery = query?.trim().toLowerCase();

    return salesOrders
      .filter(({ order, lines }) => {
        if (companyId && order.companyId !== companyId) {
          return false;
        }

        if (!normalizedQuery) {
          return true;
        }

        return [
          order.orderNo,
          order.sourceReference ?? '',
          order.customerCompanyName,
          order.linkedQuotationNo,
          ...lines.map((line) => line.requestedText),
          ...lines.map((line) => line.productName ?? ''),
        ]
          .join(' ')
          .toLowerCase()
          .includes(normalizedQuery);
      })
      .map(({ order, timeline }) => {
        const { sourceDocumentHash: _sourceDocumentHash, notes: _notes, notesUpdatedAt: _notesUpdatedAt, ...publicOrder } = order;
        const promisedDate = effectivePromisedDate({ ...order, timelineJson: timeline });
        return { ...publicOrder, promisedDate, promisedDateConfirmed: Boolean(promisedDate) };
      })
      .filter(order => matchesOrderStatus(order, status))
      .map(order => structuredClone(order));
  }

  async getSalesOrderWorkspace(
    orderId: string,
    actor?: AuthUser,
  ): Promise<SalesOrderWorkspace> {
    const record = await this.getSalesOrderRecord(orderId);
    const publicRecord = structuredClone(record);
    delete publicRecord.order.sourceDocumentHash;
    publicRecord.order.promisedDate = effectivePromisedDate({ ...record.order, timelineJson: record.timeline });
    publicRecord.order.promisedDateConfirmed = Boolean(publicRecord.order.promisedDate);
    if (!actor || actor.principalType === 'service') {
      delete publicRecord.order.notes;
      delete publicRecord.order.notesUpdatedAt;
    } else {
      publicRecord.order.notes ??= '';
      publicRecord.order.notesUpdatedAt ??= record.timeline[0]?.at;
      publicRecord.order.canEditNotes = actor.permissions.includes('sales_order.manage');
    }
    // Default-deny scrub of cost/margin fields per FEAT-069 / brief §5.5.
    return actor ? withScrubbedPricing(publicRecord, actor) : publicRecord;
  }

  /** Returns the customer companyId for an order (or null if order/companyId missing). */
  async getCompanyIdForOrder(orderId: string): Promise<string | null> {
    const salesOrders = await this.getSalesOrders();
    const found = salesOrders.find((entry) => entry.order.id === orderId);
    return found?.order.companyId ?? null;
  }

  async getMyClientsForDealer(companyId: string): Promise<DealerClientsWorkspace> {
    const salesOrders = await this.getSalesOrders();
    const relevant = salesOrders.filter(
      ({ order }) =>
        order.companyId === companyId && order.endCustomerName,
    );

    const grouped = new Map<string, DealerClientSummary>();

    for (const { order } of relevant) {
      const name = order.endCustomerName!;
      const existing = grouped.get(name);
      const orderCreatedAt = String(order.createdAt ?? '').slice(0, 10);
      const orderEntry = {
        orderNo: order.orderNo,
        status: order.status,
        totalAmount: order.totalAmount,
        currencyCode: order.currencyCode,
        createdAt: orderCreatedAt,
      };

      if (existing) {
        existing.orders.push(orderEntry);
        existing.ordersCount += 1;
        if (orderCreatedAt > existing.lastOrderDate) {
          existing.lastOrderDate = orderCreatedAt;
        }
      } else {
        grouped.set(name, {
          endCustomerName: name,
          ordersCount: 1,
          lastOrderDate: orderCreatedAt,
          orders: [orderEntry],
        });
      }
    }

    return { clients: Array.from(grouped.values()) };
  }

  // BUG-138: in-flight guard keyed by quotationId. The find-existing idempotency
  // check below and the eventual unshift are separated by awaits, so two
  // concurrent "Convert" clicks both pass the check before either inserts →
  // two sales orders from one quotation. Sharing a single promise per quotation
  // (set synchronously, before any await) collapses concurrent conversions into
  // one; the find-existing check still covers the sequential (already-done) retry.
  private readonly conversionsInFlight = new Map<
    string,
    Promise<SalesOrderWorkspace>
  >();

  async createFromQuotation(
    quotationId: string,
    actor: AuthUser,
    portalAcceptance?: PortalQuotationAcceptance,
    target?: { revisionId: string; revisionNo: number; revisionSnapshotHash: string },
  ): Promise<SalesOrderWorkspace> {
    if (actor.tenantId !== this.tenantContext.getTenantId()) throw new ForbiddenException('Tenant mismatch');
    const conversionKey = JSON.stringify([actor.tenantId, actor.id, quotationId, target ?? portalAcceptance ?? null]);
    const inFlight = this.conversionsInFlight.get(conversionKey);
    if (inFlight) return inFlight;

    const promise = this.createFromQuotationImpl(
      quotationId,
      actor,
      portalAcceptance,
      target,
    ).finally(() => {
      this.conversionsInFlight.delete(conversionKey);
    });
    this.conversionsInFlight.set(conversionKey, promise);
    return promise;
  }

  private async createFromQuotationImpl(
    quotationId: string,
    actor: AuthUser,
    portalAcceptance?: PortalQuotationAcceptance,
    target?: { revisionId: string; revisionNo: number; revisionSnapshotHash: string },
  ): Promise<SalesOrderWorkspace> {
    // Idempotency: if there's an active SO already linked to this quotation,
    // return it instead of creating a duplicate. EXCEPT when the existing SO
    // was cancelled — that's the user explicitly saying "this conversion
    // didn't work, let me retry". Returning a cancelled SO surfaces as
    // "Convert created a Cancelled order" which is BUG-111 symptom 5.
    const quotation = await this.quotationsService.getConversionSource(quotationId, Boolean(portalAcceptance));
    const selected = quotation.currentRevision;
    const snapshotHash = quotation.currentRevisionSnapshotHash ?? quotationRevisionSnapshotHash(selected);
    const expected = target ?? portalAcceptance;
    if ((selected.participants || portalAcceptance) && (!expected || expected.revisionId !== selected.revisionId || expected.revisionNo !== selected.revisionNo || expected.revisionSnapshotHash !== snapshotHash)) throw new ConflictException('Confirm the exact accepted revision before conversion');
    const salesOrders = await this.getSalesOrders();
    const existing = salesOrders.find(
      (entry) => entry.order.linkedQuotationId === quotationId
        && entry.order.status !== 'cancelled',
    );

    if (existing) {
      if ((selected.participants || existing.order.participants || portalAcceptance) && (existing.order.sourceQuotationRevisionId !== selected.revisionId || existing.order.sourceQuotationRevisionNo !== selected.revisionNo || existing.order.sourceQuotationSnapshotHash !== snapshotHash)) throw new ConflictException('Quotation was converted from a different accepted revision');
      return this.getSalesOrderWorkspace(existing.order.id);
    }


    assertQuotationReadyForIssue(selected.lines);
    const customerAcceptance = portalAcceptance
      ? {
          ...(quotation.quotation.documentLegalStatus ?? {
            documentStatusLegal: 'draft' as const,
          }),
          documentStatusLegal: 'accepted' as const,
          documentAcceptedAt: portalAcceptance.acceptedAt,
          documentAcceptedBy: portalAcceptance.acceptedBy,
          documentAcceptanceMethod: portalAcceptance.acceptanceMethod,
        }
      : quotation.quotation.documentLegalStatus;
    const hasCustomerAcceptance =
      Boolean(portalAcceptance) ||
      quotation.quotation.status === 'accepted' ||
      customerAcceptance?.documentStatusLegal === 'accepted';
    if (!hasCustomerAcceptance) {
      throw new BadRequestException(
        'Quotation must be accepted by the customer before conversion',
      );
    }
    if (!this.isUuid(quotation.quotation.requesterCompanyId)) {
      throw new BadRequestException(
        'Accepted quotation must identify a tenant customer before conversion',
      );
    }

    // Block conversion if quotation has expired
    if (quotation.currentRevision.validUntil) {
      const validDate = new Date(quotation.currentRevision.validUntil);
      if (!isNaN(validDate.getTime()) && validDate < new Date()) {
        throw new BadRequestException(
          `Quotation ${quotation.quotation.quotationNo} expired on ${quotation.currentRevision.validUntil}. Update prices before creating a sales order.`,
        );
      }
    }

    const orderId = randomUUID();
    // In-memory fallback numbering (BUG-138). Database-backed creation replaces
    // this candidate with the transaction-scoped allocator before persistence.
    let orderNo = `SO-${new Date().getFullYear()}-${this.nextOrderNo(salesOrders)}`;
    const lines = this.buildLinesFromQuotation(selected.lines);
    const fulfillment = this.buildFulfillment(lines);
    const createdAt = new Date().toISOString();
    // BUG-147: promised date must be a future, derived date — not a hardcoded
    // past date. Default = +14 days from creation.
    const promisedDate = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);

    const orderRecord: SalesOrderRecord = {
      order: {
        id: orderId,
        orderNo,
        status: 'draft',
        participants: selected.participants ? structuredClone(selected.participants) : null,
        sourceQuotationSnapshotHash: selected.participants || portalAcceptance ? snapshotHash : null,
        endCustomerName: selected.participants?.endCustomer.name,
        companyId: selected.participants?.buyerPayer.companyId ?? quotation.quotation.requesterCompanyId,
        customerCompanyName: selected.participants?.buyerPayer.name ?? quotation.quotation.requesterCompanyName,
        responsibleUser: quotation.quotation.responsibleUser,
        responsibleUserId: actor.id,
        origin: 'quotation',
        sourceType: 'accepted_quotation',
        sourceReference: quotation.quotation.quotationNo,
        sourceQuotationRevisionId: quotation.currentRevision.revisionId,
        sourceQuotationRevisionNo: quotation.currentRevision.revisionNo,
        approvalContext: {
          decision: 'approved',
          reason: 'Customer accepted quotation',
          acceptedBy: customerAcceptance?.documentAcceptedBy ?? null,
          acceptanceMethod:
            customerAcceptance?.documentAcceptanceMethod ?? null,
        },
        currencyCode: quotation.currentRevision.currencyCode,
        totalAmount: quotation.currentRevision.totalAmount,
        promisedDate,
        linkedQuotationNo: quotation.quotation.quotationNo,
        linkedQuotationId: quotation.quotation.id,
        linkedRfqNo: quotation.linkedRfq?.rfqNo ?? '',
        paymentTerms: quotation.currentRevision.paymentTerms,
        incoterm: quotation.currentRevision.incoterm,
        balanceSummary: 'No customer payment recorded yet.',
        nextAction: 'Confirm order and allocate stock/procurement per line.',
      },
      lines,
      fulfillment,
      linkedQuotation: {
        id: quotation.quotation.id,
        quotationNo: quotation.quotation.quotationNo,
        status: quotation.quotation.status,
        currentRevisionNo: quotation.quotation.currentRevisionNo,
      },
      linkedShipments: [],
      timeline: [
        {
          at: createdAt,
          label: 'Sales order created from quotation',
          actor: quotation.quotation.responsibleUser,
        },
      ],
    };
    orderRecord.order.commitmentSnapshot = {
      quotationId: quotation.quotation.id,
      quotationNo: quotation.quotation.quotationNo,
      revisionId: quotation.currentRevision.revisionId,
      revisionNo: quotation.currentRevision.revisionNo,
      currencyCode: quotation.currentRevision.currencyCode,
      totalAmount: quotation.currentRevision.totalAmount,
      paymentTerms: quotation.currentRevision.paymentTerms,
      incoterm: quotation.currentRevision.incoterm,
      lines: structuredClone(lines),
      acceptedAt: customerAcceptance?.documentAcceptedAt ?? null,
      acceptedBy: customerAcceptance?.documentAcceptedBy ?? null,
      acceptanceMethod:
        customerAcceptance?.documentAcceptanceMethod ?? null,
    };

    // BUG-168: persist the new sales order AND the "converted to sales order"
    // link on the source quotation in ONE database transaction. A failure of the
    // second write rolls back the first, so we can never leave an orphaned order
    // or a quotation that doesn't reflect its order. Caches are mutated only
    // AFTER the tx commits, so a rollback never leaves a cache ahead of the DB
    // (the write-before-cache invariant from BUG-137 still holds). When the DB is
    // disabled (unit tests) the tx is skipped and only the caches are updated.
    const linkSummary = { id: orderId, orderNo, status: 'draft' as const };
    const linkAt = new Date().toISOString();
    let concurrentExistingId: string | null = null;
    if (this.prismaService.connectionEnabled) {
      await this.prismaService.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM sales_quotations WHERE "tenantId"=${actor.tenantId} AND id=${quotationId}::uuid FOR UPDATE`;
        const fresh = await this.quotationsService.getConversionSource(quotationId, Boolean(portalAcceptance), tx);
        if (portalAcceptance?.companyId && (fresh.currentRevision.participants?.quoteRecipient.companyId ?? fresh.quotation.requesterCompanyId) !== portalAcceptance.companyId) throw new ConflictException('Portal recipient changed');
        if (portalAcceptance && (fresh.currentRevision.revisionId !== portalAcceptance.revisionId || fresh.currentRevision.revisionNo !== portalAcceptance.revisionNo || fresh.currentRevisionSnapshotHash !== portalAcceptance.revisionSnapshotHash)) throw new ConflictException('Portal quotation revision changed before acceptance');
        if (selected.participants && (fresh.currentRevision.revisionId !== selected.revisionId || fresh.currentRevisionSnapshotHash !== snapshotHash)) throw new ConflictException('Accepted revision changed before conversion');
        const already = await tx.salesOrder.findFirst({ where: { tenantId: actor.tenantId, linkedQuotationId: quotationId, status: { not: 'cancelled' } } });
        if (already) {
          if ((selected.participants || already.participantsJson || portalAcceptance) && (already.sourceQuotationRevisionId !== selected.revisionId || already.sourceQuotationRevisionNo !== selected.revisionNo || already.sourceQuotationSnapshotHash !== snapshotHash)) throw new ConflictException('Quotation already converted from another revision');
          concurrentExistingId = already.id;
          return;
        }
        if (portalAcceptance && selected.participants) await tx.salesQuotation.updateMany({ where: { id: quotationId, tenantId: actor.tenantId }, data: { acceptedRevisionJson: { revision: selected, hash: snapshotHash, acceptance: customerAcceptance } as unknown as Prisma.InputJsonValue } });
        orderNo = await this.allocateSalesOrderNoTx(tx);
        orderRecord.order.orderNo = orderNo;
        linkSummary.orderNo = orderNo;
        await this.writeSalesOrderWith(tx, orderRecord);
        if (portalAcceptance) {
          await this.quotationsService.persistSalesOrderLinkTx(
            tx,
            quotationId,
            linkSummary,
            linkAt,
            portalAcceptance,
          );
        } else {
          await this.quotationsService.persistSalesOrderLinkTx(
            tx,
            quotationId,
            linkSummary,
            linkAt,
          );
        }
      });
    }

    if (concurrentExistingId) {
      this.salesOrdersByTenant.delete(actor.tenantId);
      return this.getSalesOrderWorkspace(concurrentExistingId);
    }
    salesOrders.unshift(orderRecord);
    if (this.prismaService.connectionEnabled) {
      this.quotationsService.publishCommittedQuotation();
    } else if (portalAcceptance) {
      await this.quotationsService.applySalesOrderLinkToCache(
        quotationId,
        linkSummary,
        linkAt,
        portalAcceptance,
      );
    } else {
      await this.quotationsService.applySalesOrderLinkToCache(
        quotationId,
        linkSummary,
        linkAt,
      );
    }
    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'sales_order.created_from_quotation',
      entityType: 'sales_order',
      entityId: orderRecord.order.id,
      entityLabel: orderRecord.order.orderNo,
      detail: {
        quotationId,
        quotationNo: quotation.quotation.quotationNo,
      },
    });

    void this.handoffsService.createHandoff({
      entityType: 'sales_order',
      entityId: orderRecord.order.id,
      entityLabel: orderRecord.order.orderNo,
      fromUserId: actor.id,
      fromUserName: actor.displayName || actor.login,
      toUserName: orderRecord.order.responsibleUser,
    });

    return this.getSalesOrderWorkspace(orderId);
  }

  async createDirect(
    input: CreateDirectSalesOrderInput,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<SalesOrderWorkspace & { replayed?: true }> {
    return this.createDirectInternal(input, actor, idempotencyKey, false);
  }

  /**
   * Internal entrypoint used only by the multipart customer-PO import flow.
   * The public generic POST cannot set this trusted flag or persist a source
   * document digest; the import controller first requires and fingerprints
   * the original file before reaching this method.
   */
  async createCustomerPoImportDraft(
    input: CreateDirectSalesOrderInput,
    actor: AuthUser,
    idempotencyKey?: string,
    validateReviewedSource?: (tx: Prisma.TransactionClient) => Promise<void>,
    checkpointReviewedSource?: (
      tx: Prisma.TransactionClient,
      salesOrderId: string,
    ) => Promise<void>,
  ): Promise<SalesOrderWorkspace & { replayed?: true }> {
    return this.createDirectInternal(
      input,
      actor,
      idempotencyKey,
      true,
      validateReviewedSource,
      checkpointReviewedSource,
    );
  }

  private async createDirectInternal(
    input: CreateDirectSalesOrderInput,
    actor: AuthUser,
    idempotencyKey: string | undefined,
    trustedCustomerPoImport: boolean,
    validateReviewedSource?: (tx: Prisma.TransactionClient) => Promise<void>,
    checkpointReviewedSource?: (
      tx: Prisma.TransactionClient,
      salesOrderId: string,
    ) => Promise<void>,
  ): Promise<SalesOrderWorkspace & { replayed?: true }> {
    if (input.historicalFacts && (!trustedCustomerPoImport || !validateReviewedSource || !checkpointReviewedSource || !this.prismaService.connectionEnabled)) {
      throw new BadRequestException('History requires durable reviewed customer intake');
    }
    const historical = Boolean(input.historicalFacts);
    if (
      input.sourceType === 'customer_purchase_order' &&
      !trustedCustomerPoImport
    ) {
      throw new BadRequestException(
        'Customer purchase orders must use the file-backed customer PO import flow',
      );
    }
    if (!trustedCustomerPoImport && (input.sourceDocumentHash != null || input.poBuyer !== undefined)) {
      throw new BadRequestException(
        'sourceDocumentHash can only be set by the file-backed customer PO import flow',
      );
    }
    if (
      trustedCustomerPoImport &&
      (input.sourceType !== 'customer_purchase_order' ||
        !normalizeSalesOrderSourceIssuedAt(input.sourceIssuedAt) ||
        !/^[0-9a-f]{64}$/i.test(input.sourceDocumentHash?.trim() ?? ''))
    ) {
      throw new BadRequestException(
        'Customer PO imports require the original issue date and verified file digest',
      );
    }

    const operationKey = assertOperationKey(idempotencyKey);
    const salesOrders = await this.getSalesOrders();
    const { orderRecord, normalizedReference, requestedProductIds } = this.buildDirectOrder(input, actor, historical, salesOrders);
    const orderId = orderRecord.order.id;
    // Persist FIRST (await + throws) so a failed insert surfaces to the user
    // instead of leaving a phantom in-memory order that vanishes on restart
    // (BUG-137), and inside one transaction that also decides whether this
    // attempt is a replay, a key conflict or a duplicate document (BUG-205).
    const existingId = await this.commitDirectOrder({
      order: orderRecord,
      actorId: actor.id,
      operationKeyHash: salesOrderOperationHash(operationKey),
      requestHash: directOrderRequestHash(input),
      legacyRequestHash: directOrderLegacyRequestHash(input),
      approvalReason: input.approvalContext?.reason?.trim() ?? null,
      companyId: input.customerCompanyId,
      normalizedReference,
      normalizedReferenceCandidates:
        sourceReferenceNormalizationCandidates(normalizedReference),
      requestedProductIds,
      salesOrders,
      validateReviewedSource,
      checkpointReviewedSource,
    });
    if (existingId) {
      // A replay: the first attempt already created this order.
      return {
        ...(await this.getSalesOrderWorkspace(existingId)),
        replayed: true,
      };
    }

    this.cacheSalesOrderRecord(salesOrders, orderRecord);
    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'sales_order.created_direct',
      entityType: 'sales_order',
      entityId: orderId,
      entityLabel: orderRecord.order.orderNo,
    });

    if (!historical) void this.handoffsService.createHandoff({
      entityType: 'sales_order',
      entityId: orderId,
      entityLabel: orderRecord.order.orderNo,
      fromUserId: actor.id,
      fromUserName: actor.displayName || actor.login,
      toUserName: orderRecord.order.responsibleUser,
    });

    return this.getSalesOrderWorkspace(orderId);
  }

  /** Replay records for the no-database mode. Mirrors the operation table. */
  /** Shared normalization and detached construction; no transaction or publication. */
  private buildDirectOrder(input: CreateDirectSalesOrderInput, actor: AuthUser, historical: boolean,
    salesOrders: SalesOrderRecord[], identity?: { id: string; at: string; lineIds: string[] }) {
    const customerCompanyName = input.customerCompanyName?.trim();
    if (!customerCompanyName) {
      throw new BadRequestException('customerCompanyName is required');
    }
    if (!this.isUuid(input.customerCompanyId) && !(input.customerCompanyId === null && input.poBuyer && !historical)) {
      throw new BadRequestException('customerCompanyId must be a valid UUID');
    }
    if (!this.isUuid(input.responsibleUserId)) {
      throw new BadRequestException('responsibleUserId must be a valid UUID');
    }
    const responsibleUser = input.responsibleUser?.trim();
    if (!responsibleUser) {
      throw new BadRequestException('responsibleUser is required');
    }
    const sourceTypes: ReadonlySet<DirectSalesOrderSourceType> = new Set([
      'customer_purchase_order',
      'contract',
      'repeat_order',
      'manual_commitment',
      'import',
    ]);
    if (!sourceTypes.has(input.sourceType)) {
      throw new BadRequestException('sourceType is invalid');
    }
    const parsedReference = parseSourceReference(input.sourceReference);
    if (!parsedReference.ok) {
      throw new BadRequestException(parsedReference.reason);
    }
    // Stored as the operator typed it; compared in canonical form (BUG-205).
    const sourceReference = input.sourceReference!.trim();
    const normalizedReference = parsedReference.value;
    const sourceIssuedAt = normalizeSalesOrderSourceIssuedAt(
      input.sourceIssuedAt,
    );
    const sourceDocumentHash =
      input.sourceDocumentHash?.trim().toLowerCase() || null;
    if (sourceDocumentHash && !/^[0-9a-f]{64}$/.test(sourceDocumentHash)) {
      throw new BadRequestException(
        'sourceDocumentHash must be a SHA-256 hex digest',
      );
    }
    const approvalContext = input.approvalContext;
    if (
      !approvalContext ||
      !['approved', 'not_required'].includes(approvalContext.decision) ||
      !approvalContext.reason?.trim()
    ) {
      throw new BadRequestException(
        'approvalContext with decision and reason is required',
      );
    }
    const currencyCode = input.currencyCode?.trim().toUpperCase();
    const paymentTerms = input.paymentTerms?.trim();
    const incoterm = input.incoterm?.trim();
    if (!currencyCode || !paymentTerms || !incoterm) {
      throw new BadRequestException(
        'currencyCode, paymentTerms and incoterm are required',
      );
    }
    if (!Array.isArray(input.lines) || input.lines.length === 0) {
      throw new BadRequestException('At least one sales-order line is required');
    }
    for (const line of input.lines) {
      if (
        !line.requestedText?.trim() ||
        !Number.isFinite(line.quantity) ||
        line.quantity <= 0 ||
        !Number.isFinite(line.unitPrice) ||
        line.unitPrice <= 0
      ) {
        throw new BadRequestException(
          'Every line requires text, positive quantity and positive unitPrice',
        );
      }
      if (line.productId && !this.isUuid(line.productId)) {
        throw new BadRequestException('productId must be a valid UUID');
      }
    }
    const requestedProductIds = [
      ...new Set(
        input.lines.flatMap((line) => (line.productId ? [line.productId] : [])),
      ),
    ];
    const orderId = identity?.id ?? randomUUID();
    const nextNumber = this.nextOrderNo(salesOrders);
    let orderNo = `SO-${new Date().getFullYear()}-${nextNumber}`;
    const createdAt = identity?.at ?? new Date().toISOString();
    const lines: SalesOrderLine[] = input.lines.map((line, index) => {
      const up = line.unitPrice;
      const lt = up * line.quantity;
      return {
        id: identity?.lineIds[index] ?? randomUUID(),
        productId: line.productId ?? null,
        requestedText: line.requestedText.trim(),
        productName: line.productName ?? line.requestedText,
        quantity: line.quantity,
        uom: line.uom ?? 'pcs',
        unitPrice: `${currencyCode} ${up.toFixed(2)}`,
        lineTotal: `${currencyCode} ${lt.toFixed(2)}`,
        reservedQty: 0,
        procuredQty: 0,
        shippedQty: 0,
        deliveredQty: 0,
        openQty: historical ? 0 : line.quantity,
        backOrderQty: 0,
      };
    });

    const totalAmount = lines.reduce((sum, l) => {
      const match = l.lineTotal.match(/([\d.]+)/);
      return sum + (match?.[1] ? parseFloat(match[1]) : 0);
    }, 0);
    const fulfillment = this.buildFulfillment(lines);

    const orderRecord: SalesOrderRecord = {
      order: {
        id: orderId,
        orderNo,
        status: historical ? 'historical_executed' : 'draft',
        companyId: input.customerCompanyId ?? undefined,
        ...(input.poBuyer ? { poBuyer: input.poBuyer } : {}),
        customerCompanyName,
        responsibleUser,
        responsibleUserId: input.responsibleUserId,
        origin: historical ? 'external_history' : 'direct',
        historicalFacts: input.historicalFacts ? structuredClone(input.historicalFacts) : null,
        sourceType: input.sourceType,
        sourceReference,
        sourceIssuedAt,
        sourceDocumentHash,
        approvalContext: {
          decision: approvalContext.decision,
          reason: approvalContext.reason.trim(),
          ...(approvalContext.decision === 'approved'
            ? {
                approvedByUserId: actor.id,
                approvedByName: actor.displayName || actor.login,
              }
            : {
                approvedByUserId: null,
                approvedByName: null,
              }),
        },
        currencyCode,
        totalAmount: `${currencyCode} ${totalAmount.toFixed(2)}`,
        promisedDate: historical ? '' : input.sourceType === 'customer_purchase_order'
          ? normalizePromisedDate(input.promisedDate) ?? '' : input.promisedDate || createdAt.slice(0, 10),
        ...(input.sourceType === 'customer_purchase_order' && { promisedDateConfirmed: !historical && Boolean(input.promisedDate) }),
        linkedQuotationNo: '',
        linkedQuotationId: '',
        linkedRfqNo: '',
        paymentTerms,
        incoterm,
        balanceSummary: historical ? 'Historical source evidence; no current settlement.' : 'No customer payment recorded yet.',
        nextAction: historical ? 'Read-only historical source evidence.' : 'Confirm order and allocate stock/procurement per line.',
        notes: input.notes === undefined ? undefined : normalizeSalesOrderNotes(input.notes),
      },
      lines,
      fulfillment,
      linkedQuotation: null,
      linkedShipments: [],
      timeline: [{ at: createdAt, label: 'Sales order created directly', actor: responsibleUser }],
    };

    if (!historical) orderRecord.order.commitmentSnapshot = {
      currencyCode,
      totalAmount: orderRecord.order.totalAmount,
      paymentTerms,
      incoterm,
      lines: structuredClone(lines),
    };

    return { orderRecord, normalizedReference, requestedProductIds };
  }

  private commitmentBasis(order: SalesOrderRecord, lines = order.lines) {
    return { currencyCode: order.order.currencyCode, paymentTerms: order.order.paymentTerms,
      incoterm: order.order.incoterm,
      totalAmount: `${order.order.currencyCode} ${lines.reduce((sum, line) => sum + parseFinancialAmount(line.lineTotal), 0).toFixed(2)}`,
      lines: lines.map(line => ({ id: line.id, productId: line.productId ?? null,
        requestedText: line.requestedText, productName: line.productName, quantity: line.quantity,
        uom: line.uom, unitPrice: line.unitPrice, lineTotal: line.lineTotal })) };
  }

  private commitmentHash(order: SalesOrderRecord, lines = order.lines): string {
    return salesOrderOperationHash(JSON.stringify(this.commitmentBasis(order, lines)));
  }

  private initialAuthorizationScope(order: SalesOrderRecord): SalesOrderCommitmentAuthorizationScope {
    const saved = order.order.approvalContext;
    if (!saved || !['approved', 'not_required'].includes(saved.decision) || !saved.reason?.trim())
      throw new ConflictException('Direct order has no saved approval decision');
    return { kind: 'initial', decision: saved.decision, reason: saved.reason,
      actorUserId: saved.approvedByUserId ?? null, actorName: saved.approvedByName ?? null,
      at: null, source: { sourceType: order.order.sourceType, sourceReference: order.order.sourceReference },
      lineIds: order.lines.map(line => line.id), amount: this.commitmentBasis(order).totalAmount,
      currencyCode: order.order.currencyCode, beforeSnapshotHash: null, afterSnapshotHash: this.commitmentHash(order) };
  }

  private assertAuthorizationCoverage(order: SalesOrderRecord): void {
    const scopes = order.order.commitmentSnapshot?.authorizationScopes;
    if (!scopes) return; // Orders never appended retain their native confirmation path.
    let offset = 0;
    let previous: string | null = null;
    const initialScope = scopes[0];
    if (!initialScope) throw new ConflictException('Missing commitment authorization');
    for (const [index, scope] of scopes.entries()) {
      const subset = order.lines.slice(offset, offset + scope.lineIds.length);
      offset += scope.lineIds.length;
      const expectedHash = this.commitmentHash(order, order.lines.slice(0, offset));
      if (!scope.lineIds.length || scope.kind !== (index === 0 ? 'initial' : 'append') ||
          !['approved', 'not_required'].includes(scope.decision) || !scope.reason?.trim() ||
          scope.currencyCode !== order.order.currencyCode || scope.beforeSnapshotHash !== previous ||
          scope.afterSnapshotHash !== expectedHash ||
          JSON.stringify(scope.lineIds) !== JSON.stringify(subset.map(line => line.id)) ||
          scope.amount !== this.commitmentBasis(order, subset).totalAmount ||
          (index > 0 && (!scope.actorUserId || !scope.source || !scope.at)))
        throw new ConflictException('Sales order approval does not cover the current commitment');
      previous = expectedHash;
    }
    if (offset !== order.lines.length || order.order.approvalContext?.initialScopeHash !== initialScope.afterSnapshotHash ||
        order.order.totalAmount !== this.commitmentBasis(order).totalAmount)
      throw new ConflictException('Sales order approval coverage changed');
  }

  /** Caller already holds Inbox authority/source/review/action fences. */
  async prepareReviewedSalesOrderInTransaction(command: ReviewedSalesOrderCommand, actor: AuthUser, tx: Prisma.TransactionClient) {
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId || !actor.permissions.includes('sales_order.manage'))
      throw new ForbiddenException('Sales order manage permission required');
    const company = await tx.crmCompany.findFirst({ where: { tenantId, id: command.customerCompanyId, isActive: true } });
    if (!company) throw new NotFoundException('Customer not found');
    let existing: SalesOrderRecord | null = null;
    let target: { id: string; updatedAt: string; snapshotHash: string } | null = null;
    if (command.kind === 'sales_order.add') {
      if (!command.target) throw new BadRequestException('Exact sales order target required');
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`sales-order-confirm:${tenantId}:${command.target.id}`}, 0::bigint))`);
      await tx.$queryRaw`SELECT id FROM sales_orders WHERE "tenantId"=${tenantId} AND id=${command.target.id}::uuid FOR UPDATE`;
      const row = await tx.salesOrder.findFirst({ where: { tenantId, id: command.target.id, companyId: company.id } });
      if (!row) throw new NotFoundException('Sales order not found');
      existing = this.mapPersistedOrder(row);
      target = { id: row.id, updatedAt: row.updatedAt.toISOString(), snapshotHash: this.persistedAggregateHash(row) };
      if (target.updatedAt !== command.target.updatedAt || target.snapshotHash !== command.target.snapshotHash) throw new ConflictException('Sales order target changed');
      if (row.status !== 'draft' || row.origin !== 'direct' || row.historicalFactsJson != null ||
          row.sourceType === 'customer_purchase_order' || row.linkedQuotationId || row.sourceQuotationRevisionId ||
          row.lockedPricesJson != null || row.pricesLockedAt || row.documentStatusLegal !== 'draft' ||
          row.currencyCode !== command.currencyCode || existing.linkedShipments.length || existing.linkedQuotation ||
          existing.lines.some(line => [line.reservedQty, line.procuredQty, line.shippedQty, line.deliveredQty, line.backOrderQty].some(qty => qty !== 0)))
        throw new ConflictException('Only an uncommitted direct draft can receive reviewed lines');
      const [demand, balance, shipment] = await Promise.all([
        tx.procDemandGroup.count({ where: { tenantId, sourceSalesOrderId: row.id } }),
        tx.finBalanceEntry.count({ where: { tenantId, sourceSalesOrderId: row.id } }),
        tx.logShipment.count({ where: { tenantId, sourceSalesOrderId: row.id } }),
      ]);
      if (demand || balance || shipment) throw new ConflictException('Sales order already has downstream commitments');
      this.assertAuthorizationCoverage(existing);
      if (!existing.order.commitmentSnapshot?.authorizationScopes) {
        const saved = existing.order.commitmentSnapshot;
        if (!saved || saved.currencyCode !== existing.order.currencyCode || saved.paymentTerms !== existing.order.paymentTerms ||
            saved.incoterm !== existing.order.incoterm || saved.totalAmount !== existing.order.totalAmount ||
            this.commitmentHash(existing, saved.lines) !== this.commitmentHash(existing))
          throw new ConflictException('Saved initial commitment differs from current draft');
      }
    }
    const responsibleId = existing?.order.responsibleUserId ?? command.responsibleUserId;
    if (!responsibleId) throw new BadRequestException('Responsible user required');
    await tx.$queryRaw`SELECT id FROM auth_users WHERE "tenantId"=${tenantId} AND id=${responsibleId}::uuid FOR SHARE`;
    const responsible = await tx.authUser.findFirst({ where: { tenantId, id: responsibleId, isActive: true, principalType: 'human' } });
    if (!responsible) throw new BadRequestException('Active responsible user required');
    const input: CreateDirectSalesOrderInput = { customerCompanyId: company.id,
      customerCompanyName: company.displayName, responsibleUserId: responsible.id,
      responsibleUser: responsible.displayName || responsible.login,
      currencyCode: command.currencyCode, paymentTerms: existing?.order.paymentTerms ?? command.paymentTerms!,
      incoterm: existing?.order.incoterm ?? command.incoterm!,
      sourceType: (existing?.order.sourceType ?? command.sourceType) as CreateDirectSalesOrderInput['sourceType'],
      sourceReference: existing?.order.sourceReference ?? command.sourceReference!,
      sourceIssuedAt: existing?.order.sourceIssuedAt ?? command.sourceIssuedAt,
      approvalContext: command.approvalContext,
      promisedDate: existing?.order.promisedDate ?? command.promisedDate, notes: command.notes,
      lines: command.lines.map(line => ({ ...line })) };
    if (input.sourceType === 'customer_purchase_order' || !['contract', 'repeat_order', 'manual_commitment', 'import'].includes(input.sourceType))
      throw new BadRequestException('Reviewed actions require an ordinary direct source');
    const firstLine = command.lines[0];
    if (!firstLine) throw new BadRequestException('At least one reviewed line required');
    const candidate = this.buildDirectOrder(input, actor, false, [], {
      id: firstLine.originalItemId, at: '2000-01-01T00:00:00.000Z', lineIds: command.lines.map(line => line.originalItemId),
    }).orderRecord;
    await this.validateDirectOrderProducts(tx, candidate, [...new Set(command.lines.map(line => line.productId))], tenantId);
    const combinedTotal = new Prisma.Decimal(existing ? parseFinancialAmount(existing.order.totalAmount) : 0).plus(parseFinancialAmount(candidate.order.totalAmount));
    if (!combinedTotal.isFinite() || combinedTotal.times(100).greaterThan(Number.MAX_SAFE_INTEGER))
      throw new BadRequestException('Native sales order money overflow');
    if (command.kind === 'sales_order.create') {
      const reference = parseSourceReference(input.sourceReference);
      if (!reference.ok) throw new BadRequestException(reference.reason);
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${directOrderLockKey(tenantId, company.id, reference.value)}))`);
      const duplicate = await tx.salesOrder.findFirst({ where: { tenantId, companyId: company.id,
        origin: { in: ['direct', 'external_history'] }, sourceType: input.sourceType,
        sourceReferenceNormalized: { in: sourceReferenceNormalizationCandidates(reference.value) } }, select: { id: true } });
      if (duplicate) throw new ConflictException('Customer source already has a sales order');
    }
    if (existing && existing.lines.length + candidate.lines.length > 500) throw new BadRequestException('Too many sales order lines');
    const initialScopes = existing?.order.commitmentSnapshot?.authorizationScopes ??
      (existing ? [this.initialAuthorizationScope(existing)] : []);
    return { target, input, effects: { status: 'draft', currencyCode: input.currencyCode,
      before: existing ? this.commitmentBasis(existing) : null,
      added: this.commitmentBasis(candidate),
      totalAmount: `${input.currencyCode} ${((existing ? parseFinancialAmount(existing.order.totalAmount) : 0) + parseFinancialAmount(candidate.order.totalAmount)).toFixed(2)}`,
      initialAuthorizationScopes: initialScopes, approvalDecision: command.approvalContext,
      approvalActor: { id: actor.id, name: actor.displayName || actor.login },
      demandCreated: false, receivableCreated: false, stockMoved: false } };
  }

  async applyReviewedSalesOrderInTransaction(command: ReviewedSalesOrderCommand,
    expected: Awaited<ReturnType<SalesOrdersService['prepareReviewedSalesOrderInTransaction']>>,
    actor: AuthUser, tx: Prisma.TransactionClient, source: Record<string, unknown>) {
    const current = await this.prepareReviewedSalesOrderInTransaction(command, actor, tx);
    if (this.persistedAggregateHash(current) !== this.persistedAggregateHash(expected)) throw new ConflictException('Sales order preview changed');
    const tenantId = actor.tenantId;
    const at = new Date().toISOString();
    const built = this.buildDirectOrder(current.input, actor, false, []);
    const added = built.orderRecord;
    await this.validateDirectOrderProducts(tx, added, built.requestedProductIds, tenantId);
    let order = added;
    let beforeVersion: string | null = null;
    const addedLineIds = added.lines.map(line => line.id);
    if (command.kind === 'sales_order.add') {
      const row = await tx.salesOrder.findFirst({ where: { tenantId, id: command.target!.id } });
      if (!row) throw new NotFoundException('Sales order not found');
      order = this.mapPersistedOrder(row);
      beforeVersion = row.updatedAt.toISOString();
      const scopes = structuredClone(order.order.commitmentSnapshot?.authorizationScopes ?? [this.initialAuthorizationScope(order)]);
      const initialScope = scopes[0];
      if (!initialScope) throw new ConflictException('Missing initial commitment authorization');
      const beforeHash = this.commitmentHash(order);
      order.lines.push(...added.lines);
      order.order.totalAmount = this.commitmentBasis(order).totalAmount;
      order.fulfillment = this.buildFulfillment(order.lines);
      scopes.push({ kind: 'append', decision: command.approvalContext.decision, reason: command.approvalContext.reason,
        actorUserId: actor.id, actorName: actor.displayName || actor.login, at, source,
        lineIds: addedLineIds, amount: added.order.totalAmount, currencyCode: order.order.currencyCode,
        beforeSnapshotHash: beforeHash, afterSnapshotHash: this.commitmentHash(order) });
      order.order.commitmentSnapshot = { currencyCode: order.order.currencyCode, totalAmount: order.order.totalAmount,
        paymentTerms: order.order.paymentTerms, incoterm: order.order.incoterm,
        lines: structuredClone(order.lines), authorizationScopes: scopes };
      order.order.approvalContext = { ...order.order.approvalContext!, initialScopeHash: initialScope.afterSnapshotHash };
      order.timeline.unshift({ at, label: 'Reviewed email lines appended to draft', actor: actor.displayName || actor.login });
      this.assertAuthorizationCoverage(order);
      await this.writeSalesOrderWith(tx, order);
    } else {
      const scope = this.initialAuthorizationScope(order);
      scope.actorUserId = actor.id; scope.actorName = actor.displayName || actor.login; scope.at = at; scope.source = source;
      order.order.commitmentSnapshot!.authorizationScopes = [scope];
      order.order.approvalContext!.initialScopeHash = scope.afterSnapshotHash;
      const replayed = await this.commitDirectOrder({ tx, order, actorId: actor.id,
        operationKeyHash: salesOrderOperationHash(String(source.actionId)),
        requestHash: directOrderRequestHash(current.input), legacyRequestHash: directOrderLegacyRequestHash(current.input),
        approvalReason: current.input.approvalContext.reason, companyId: command.customerCompanyId,
        normalizedReference: built.normalizedReference,
        normalizedReferenceCandidates: sourceReferenceNormalizationCandidates(built.normalizedReference),
        requestedProductIds: built.requestedProductIds, salesOrders: [] });
      if (replayed) throw new ConflictException('Customer source already has a sales order');
    }
    const persisted = await tx.salesOrder.findFirstOrThrow({ where: { tenantId, id: order.order.id } });
    const event = await this.auditService.recordEventDurably({ actorUserId: actor.id, actorLogin: actor.login,
      action: command.kind === 'sales_order.create' ? 'sales_order.created_direct' : 'sales_order.reviewed_lines_added',
      entityType: 'sales_order', entityId: order.order.id, entityLabel: order.order.orderNo,
      detail: { ...source, beforeVersion, afterVersion: persisted.updatedAt.toISOString(),
        authorizationScopes: order.order.commitmentSnapshot!.authorizationScopes } }, randomUUID(), tx);
    return { workspace: order as SalesOrderWorkspace, addedLineIds, beforeVersion,
      afterVersion: persisted.updatedAt.toISOString(), event };
  }

  publishCommittedReviewedSalesOrder(): void {
    // Ordinary reads are DB read-through; this is invalidation, never an old snapshot overwrite.
    this.salesOrdersByTenant.delete(this.tenantContext.getTenantId());
  }

  private readonly directOrderOperations = new Map<
    string,
    { requestHash: string; salesOrderId: string | null }
  >();

  /**
   * Decides and writes in one transaction (BUG-205).
   *
   * Returns the id of an order created by an earlier attempt when this one is a
   * replay, and null when this attempt did the creating. Refuses with a
   * conflict when a key was reused for a different request, when a known
   * source payload differs, or when an un-fingerprinted legacy order cannot
   * safely be matched. Exact known source payloads replay the canonical order.
   *
   * The advisory lock is what makes two simultaneous attempts serialize; the
   * lookups inside it are what make the decision. A single API instance keeps
   * in-memory state, so the guarantee cannot live in application memory — it
   * has to be taken in the same transaction as the write.
   */
  private async commitDirectOrder(args: {
    tx?: Prisma.TransactionClient;
    order: SalesOrderRecord;
    actorId: string;
    operationKeyHash: string;
    requestHash: string;
    legacyRequestHash: string;
    approvalReason: string | null;
    companyId: string | null;
    normalizedReference: string;
    normalizedReferenceCandidates: string[];
    requestedProductIds: string[];
    salesOrders: SalesOrderRecord[];
    validateReviewedSource?: (tx: Prisma.TransactionClient) => Promise<void>;
    checkpointReviewedSource?: (
      tx: Prisma.TransactionClient,
      salesOrderId: string,
    ) => Promise<void>;
  }): Promise<string | null> {
    const tenantId = this.tenantContext.getTenantId();

    if (!this.prismaService.connectionEnabled) {
      // No database in this mode. Apply the same rules against the in-memory
      // records so behaviour does not diverge between the two paths.
      const existingOrder =
        args.salesOrders.find(
          (entry) =>
            ['direct', 'external_history'].includes(entry.order.origin ?? '') &&
            entry.order.companyId === args.companyId &&
            entry.order.sourceType === args.order.order.sourceType &&
            normalizeSourceReference(entry.order.sourceReference) ===
              args.normalizedReference,
        ) ?? null;
      const existingOperation =
        this.directOrderOperations.get(args.operationKeyHash) ?? null;
      const existingOperationOrder = existingOperation?.salesOrderId
        ? args.salesOrders.find(
            (entry) => entry.order.id === existingOperation.salesOrderId,
          ) ?? null
        : null;
      const existingOrderRequestHash = existingOrder
        ? [...this.directOrderOperations.values()].find(
            (operation) => operation.salesOrderId === existingOrder.order.id,
          )?.requestHash ?? null
        : null;
      const decision = classifyDirectOrderAttempt({
        requestHash: args.requestHash,
        legacyRequestHash: args.legacyRequestHash,
        approvalReason: args.approvalReason,
        existingOperation: existingOperation
          ? {
              ...existingOperation,
              savedApprovalReason:
                existingOperationOrder?.order.approvalContext?.reason ?? null,
            }
          : null,
        existingOrder: existingOrder
          ? {
              id: existingOrder.order.id,
              orderNo: existingOrder.order.orderNo,
              requestHash: existingOrderRequestHash,
              savedApprovalReason:
                existingOrder.order.approvalContext?.reason ?? null,
            }
          : null,
      });
      const replayed = this.applyDirectOrderDecision(decision);
      if (replayed) {
        if (!existingOperation) {
          this.directOrderOperations.set(args.operationKeyHash, {
            requestHash: args.requestHash,
            salesOrderId: replayed,
          });
        }
        return replayed;
      }
      await this.writeSalesOrder(args.order);
      this.directOrderOperations.set(args.operationKeyHash, {
        requestHash: args.requestHash,
        salesOrderId: args.order.order.id,
      });
      return null;
    }

    const write = async (tx: Prisma.TransactionClient) => {
          await tx.$executeRaw(
            Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${directOrderLockKey(
              tenantId,
              args.companyId ?? args.order.order.poBuyer!.key,
              args.normalizedReference,
            )}))`,
          );

          // The company ID is supplied by the caller (including the PO import).
          // Import revalidates its immutable review under this existing source
          // fence, on the same connection, before either replay or create.
          await args.validateReviewedSource?.(tx);
          // A globally valid FK is not proof that it belongs to this tenant.
          const customer = args.companyId && await tx.crmCompany.findFirst({
            where: { id: args.companyId, tenantId },
            select: { id: true },
          });
          if (args.companyId && !customer) {
            throw new BadRequestException(
              'customerCompanyId must belong to this organization',
            );
          }

          const existingOperation =
            await tx.salesOrderDirectOperation.findUnique({
              where: {
                tenantId_actorUserId_operationKeyHash: {
                  tenantId,
                  actorUserId: args.actorId,
                  operationKeyHash: args.operationKeyHash,
                },
              },
              select: { requestHash: true, salesOrderId: true },
            });

          const existingOperationOrder = existingOperation?.salesOrderId
            ? await tx.salesOrder.findFirst({
                where: {
                  tenantId,
                  id: existingOperation.salesOrderId,
                },
                select: { approvalContextJson: true },
              })
            : null;

          const existingOrder = await tx.salesOrder.findFirst({
            where: {
              tenantId,
              origin: { in: ['direct', 'external_history'] },
              ...(args.order.order.poBuyer ? { OR: [
                { poBuyerKey: args.order.order.poBuyer.key },
                { sourceDocumentHash: args.order.order.sourceDocumentHash },
                ...(args.companyId ? [{ companyId: args.companyId }] : []),
              ] } : { companyId: args.companyId }),
              sourceType: args.order.order.sourceType,
              sourceReferenceNormalized: {
                in: args.normalizedReferenceCandidates,
              },
            },
            select: { id: true, orderNo: true, approvalContextJson: true },
          });

          const existingOrderOperation = existingOrder
            ? await tx.salesOrderDirectOperation.findFirst({
                where: { tenantId, salesOrderId: existingOrder.id },
                select: { requestHash: true },
              })
            : null;

          const decision = classifyDirectOrderAttempt({
            requestHash: args.requestHash,
            legacyRequestHash: args.legacyRequestHash,
            approvalReason: args.approvalReason,
            existingOperation: existingOperation
              ? {
                  ...existingOperation,
                  savedApprovalReason: savedApprovalReason(
                    existingOperationOrder?.approvalContextJson,
                  ),
                }
              : null,
            existingOrder: existingOrder
              ? {
                  ...existingOrder,
                  requestHash: existingOrderOperation?.requestHash ?? null,
                  savedApprovalReason: savedApprovalReason(
                    existingOrder.approvalContextJson,
                  ),
                }
              : null,
          });
          const replayed = this.applyDirectOrderDecision(decision);
          if (replayed) {
            if (!existingOperation && existingOrder) {
              await tx.salesOrderDirectOperation.create({
                data: {
                  id: randomUUID(),
                  tenantId,
                  actorUserId: args.actorId,
                  operationKeyHash: args.operationKeyHash,
                  requestHash: args.requestHash,
                  salesOrderId: replayed,
                  responseJson: {
                    salesOrderId: replayed,
                    orderNo: existingOrder.orderNo,
                  } as unknown as Prisma.InputJsonValue,
                },
              });
            }
            // Bind the reviewed source before returning the native commit,
            // including a replay whose originals are still recoverable.
            await args.checkpointReviewedSource?.(tx, replayed);
            return replayed;
          }

          await this.validateDirectOrderProducts(
            tx,
            args.order,
            args.requestedProductIds,
            tenantId,
          );
          args.order.order.orderNo = await this.allocateSalesOrderNoTx(tx);
          await this.writeSalesOrderWith(tx, args.order);
          await tx.salesOrderDirectOperation.upsert({
            where: {
              tenantId_actorUserId_operationKeyHash: {
                tenantId,
                actorUserId: args.actorId,
                operationKeyHash: args.operationKeyHash,
              },
            },
            create: {
              id: randomUUID(),
              tenantId,
              actorUserId: args.actorId,
              operationKeyHash: args.operationKeyHash,
              requestHash: args.requestHash,
              salesOrderId: args.order.order.id,
              responseJson: {
                salesOrderId: args.order.order.id,
                orderNo: args.order.order.orderNo,
              } as unknown as Prisma.InputJsonValue,
            },
            update: { salesOrderId: args.order.order.id },
          });
          await args.checkpointReviewedSource?.(tx, args.order.order.id);
          return null;
    };
    return args.tx ? write(args.tx) : retryDirectOrderTransaction(() =>
      this.prismaService.$transaction(write, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }));
  }

  private async validateDirectOrderProducts(
    tx: Prisma.TransactionClient,
    order: SalesOrderRecord,
    productIds: string[],
    tenantId: string,
  ): Promise<void> {
    if (productIds.length === 0) return;

    const products = await tx.catalogProduct.findMany({
      where: { tenantId, id: { in: productIds }, isActive: true },
      select: { id: true, defaultName: true },
    });
    if (products.length !== productIds.length) {
      throw new BadRequestException(
        'Every productId must identify an active product in the current organization',
      );
    }

    const productNameById = new Map(
      products.map((product) => [product.id, product.defaultName]),
    );
    for (const line of order.lines) {
      if (line.productId) {
        const productName = productNameById.get(line.productId);
        if (productName) line.productName = productName;
      }
    }
    if (order.order.commitmentSnapshot) {
      order.order.commitmentSnapshot.lines = structuredClone(order.lines);
    }
  }

  /**
   * Turns a decision into either a replayed order id, null to proceed, or the
   * refusal the caller sees. Shared by both paths so the errors cannot drift.
   */
  private applyDirectOrderDecision(
    decision: ReturnType<typeof classifyDirectOrderAttempt>,
  ): string | null {
    if (decision.kind === 'replay') return decision.salesOrderId;
    if (decision.kind === 'key_conflict') {
      throw new ConflictException({
        code: 'IDEMPOTENCY_CONFLICT',
        message: 'Idempotency-Key was already used with a different request',
      });
    }
    if (decision.kind === 'source_conflict') {
      throw new ConflictException({
        code: 'SALES_ORDER_SOURCE_CONFLICT',
        message: `This customer document is already recorded as ${decision.orderNo} with a different request`,
        salesOrderId: decision.salesOrderId,
        orderNo: decision.orderNo,
      });
    }
    if (decision.kind === 'duplicate') {
      throw new ConflictException({
        code: 'SALES_ORDER_SOURCE_DUPLICATE',
        message: `This customer document is already recorded as ${decision.orderNo}`,
        salesOrderId: decision.salesOrderId,
        orderNo: decision.orderNo,
      });
    }
    return null;
  }

  private nextOrderNo(salesOrders: SalesOrderRecord[]): string {
    const year = new Date().getFullYear();
    const prefix = `SO-${year}-`;
    let maxSeq = 0;
    for (const entry of salesOrders) {
      const no = entry.order.orderNo;
      if (!no.startsWith(prefix)) continue;
      const tail = parseInt(no.slice(prefix.length), 10);
      if (Number.isFinite(tail) && tail > maxSeq) maxSeq = tail;
    }
    return String(maxSeq + 1).padStart(4, '0');
  }

  /**
   * Allocates the next tenant/year SO number inside the caller's write
   * transaction. Every database-backed creation route takes the same narrowly
   * scoped lock and inserts before commit, so the next allocation sees the
   * preceding committed number. Rolling back the caller transaction also rolls
   * back the order; no detached counter can drift or consume a number.
   */
  async allocateSalesOrderNoTx(tx: Prisma.TransactionClient): Promise<string> {
    const tenantId = this.tenantContext.getTenantId();
    const year = new Date().getFullYear();
    const prefix = `SO-${year}-`;

    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`sales-order-number:${tenantId}:${year}`}, 0::bigint))`,
    );

    const rows = await tx.salesOrder.findMany({
      where: { tenantId, orderNo: { startsWith: prefix } },
      select: { orderNo: true },
    });
    let maxSequence = 0n;
    const pattern = new RegExp(`^SO-${year}-(\\d+)$`);
    for (const { orderNo } of rows) {
      const match = pattern.exec(orderNo);
      if (!match?.[1]) continue;
      const sequence = BigInt(match[1]);
      if (sequence > maxSequence) {
        maxSequence = sequence;
      }
    }

    return `SO-${year}-${String(maxSequence + 1n).padStart(4, '0')}`;
  }

  private isUuid(value: string | null | undefined): value is string {
    return Boolean(
      value &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          value,
        ),
    );
  }

  // BUG-168: pure builder for a trial-sourced sales order. The trial→SO
  // conversion (TrialsService.convertToSale) builds the record, then persists it
  // and the trial-case mutation in ONE transaction via writeSalesOrderTx +
  // addTrialOrderToCache, so the two cross-service writes are atomic (no orphaned
  // order, no compensation needed).
  buildTrialOrderRecord(input: {
    orderId: string;
    orderNo: string;
    caseNo: string;
    caseId: string;
    clientCompanyName: string;
    responsibleUser: string;
    currencyCode: string;
    totalAmount: string;
    lines: SalesOrderLine[];
    actorDisplayName: string;
  }): SalesOrderRecord {
    const now = new Date().toISOString();
    const fulfillment = this.buildFulfillment(input.lines);

    const orderRecord: SalesOrderRecord = {
      order: {
        id: input.orderId,
        orderNo: input.orderNo,
        status: 'draft',
        customerCompanyName: input.clientCompanyName,
        responsibleUser: input.responsibleUser,
        currencyCode: input.currencyCode,
        totalAmount: input.totalAmount,
        promisedDate: now.slice(0, 10),
        linkedQuotationNo: input.caseNo,
        linkedQuotationId: input.caseId,
        linkedRfqNo: '-',
        paymentTerms: 'Net 30',
        incoterm: 'EXW',
        balanceSummary: 'No payment recorded yet.',
        nextAction: 'Confirm converted trial order. Source items or pull from stock.',
      },
      lines: input.lines,
      fulfillment,
      linkedQuotation: {
        id: input.caseId,
        quotationNo: input.caseNo,
        status: 'converted_from_trial',
        currentRevisionNo: 1,
      },
      linkedShipments: [],
      timeline: [
        {
          at: now,
          label: `Sales order created from trial case ${input.caseNo}`,
          actor: input.actorDisplayName,
        },
      ],
    };

    return orderRecord;
  }

  // BUG-168: public tx-aware wrapper so TrialsService.convertToSale can persist a
  // trial-sourced sales order inside its own interactive transaction (shared
  // PrismaService client), committing atomically with the trial-case write. Does
  // NOT touch the in-memory cache — the caller calls addTrialOrderToCache after
  // the tx commits.
  async writeSalesOrderTx(
    tx: Prisma.TransactionClient,
    record: SalesOrderRecord,
  ): Promise<void> {
    await this.writeSalesOrderWith(tx, record);
  }

  // BUG-168: in-memory half — add the trial-sourced order to the cache after the
  // conversion transaction commits (idempotent: a no-op if it's already present).
  async addTrialOrderToCache(record: SalesOrderRecord): Promise<void> {
    const salesOrders = await this.getSalesOrders();
    if (!salesOrders.find((e) => e.order.id === record.order.id)) {
      salesOrders.unshift(record);
    }
  }

  async confirmOrder(orderId: string, actor: AuthUser): Promise<SalesOrderWorkspace> {
    const order = await this.getSalesOrderRecord(orderId);
    assertOperationalSalesOrder(order.order);
    assertSalesOrderCustomerResolved(order.order);

    if (this.prismaService.connectionEnabled) {
      return this.confirmOrderDurably(order, actor);
    }

    // BUG-149: only a draft order can be confirmed — previously confirm set
    // 'confirmed' from ANY status, including resurrecting a cancelled order.
    if (order.order.status !== 'draft') {
      throw new BadRequestException(
        `Only a draft order can be confirmed (current status: '${order.order.status}').`,
      );
    }

    order.order.status = 'confirmed';
    order.order.nextAction =
      'Reserve available stock and launch procurement for open quantities.';

    if (!order.order.lockedPricesJson) {
      order.order.lockedPricesJson = JSON.parse(JSON.stringify(order.lines));
      order.order.pricesLockedAt = new Date().toISOString();
    }

    order.timeline.unshift({
      at: new Date().toISOString(),
      label: 'Sales order confirmed',
      actor: actor.displayName,
    });

    await this.persistSalesOrder(order);
    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'sales_order.confirmed',
      entityType: 'sales_order',
      entityId: order.order.id,
      entityLabel: order.order.orderNo,
      detail: { promisedDate: effectivePromisedDate({ ...order.order, timelineJson: order.timeline }) },
    });
    // Record plannedMarginPct on confirmation (fire-and-forget)
    void this.landedCostService.refreshOrderMargins(order.order.orderNo);

    return this.getSalesOrderWorkspace(orderId);
  }

  private async confirmOrderDurably(
    cachedOrder: SalesOrderRecord,
    actor: AuthUser,
  ): Promise<SalesOrderWorkspace> {
    const tenantId = this.tenantContext.getTenantId();
    const confirmedAt = new Date();
    const result = await this.prismaService.$transaction(async (tx) => {
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`sales-order-confirm:${tenantId}:${cachedOrder.order.id}`}, 0::bigint))`,
      );
      const persisted = await tx.salesOrder.findFirst({
        where: { id: cachedOrder.order.id, tenantId },
      });
      if (!persisted) throw new NotFoundException('Sales order not found');
      assertOperationalSalesOrder(persisted);
      assertSalesOrderCustomerResolved(persisted);

      if (persisted.status === 'confirmed') {
        const [demand, receivable, controlledTask] = await Promise.all([
          tx.procDemandGroup.findUnique({
            where: { sourceSalesOrderId: persisted.id },
            select: { id: true },
          }),
          tx.finBalanceEntry.findUnique({
            where: { sourceSalesOrderId: persisted.id },
            select: { id: true },
          }),
          tx.task.findFirst({
            where: {
              tenantId,
              sourceType: 'sales_order',
              sourceId: persisted.id,
            },
            select: { id: true },
          }),
        ]);
        if (!demand || !receivable || !controlledTask) {
          throw new ConflictException(
            'Confirmed sales order has an incomplete commitment projection',
          );
        }
        return {
          order: this.mapPersistedOrder(persisted),
          audit: null,
        };
      }

      if (persisted.status !== 'draft') {
        throw new BadRequestException(
          `Only a draft order can be confirmed (current status: '${persisted.status}').`,
        );
      }

      const nextOrder = this.mapPersistedOrder(persisted);
      const promisedDate = effectivePromisedDate(persisted);
      this.assertConfirmableOrder(nextOrder);
      const owner = await this.resolveCommitmentOwner(tx, nextOrder, actor);
      nextOrder.order.responsibleUserId = owner.id;
      nextOrder.order.status = 'confirmed';
      nextOrder.order.nextAction =
        'Reserve available stock and launch procurement for open quantities.';
      nextOrder.order.lockedPricesJson = structuredClone(nextOrder.lines);
      nextOrder.order.pricesLockedAt = confirmedAt.toISOString();
      nextOrder.timeline.unshift({
        at: confirmedAt.toISOString(),
        label: 'Sales order confirmed',
        actor: actor.displayName,
      });

      const persistedWrite = await this.writeSalesOrderWith(tx, nextOrder);
      if (!persistedWrite.persisted) {
        throw new NotFoundException('Sales order not found');
      }
      await tx.salesOrder.updateMany({
        where: { id: nextOrder.order.id, tenantId, status: 'confirmed' },
        data: {
          confirmedAt,
          confirmedByUserId: actor.id,
        },
      });

      const existingDemand = await tx.procDemandGroup.findUnique({
        where: { sourceSalesOrderId: nextOrder.order.id },
        select: { id: true },
      });
      if (existingDemand) {
        throw new ConflictException(
          'Draft sales order already has a demand projection',
        );
      }
      await tx.procDemandGroup.create({
        data: {
          tenantId,
          label: `Demand for ${nextOrder.order.orderNo}`,
          status: 'open',
          baseCurrency: nextOrder.order.currencyCode,
          deadlineAt: this.parseOptionalDate(promisedDate),
          sourceOrderLineIdsJson: nextOrder.lines.map((line) => line.id),
          sourceSalesOrderId: nextOrder.order.id,
          sourceSalesOrderNoSnapshot: nextOrder.order.orderNo,
          notes: 'Created atomically from confirmed customer commitment.',
          items: {
            create: nextOrder.lines.map((line) => ({
              productId: line.productId ?? null,
              sku: null,
              description: line.productName || line.requestedText,
              needQty: new Prisma.Decimal(line.quantity),
              awardedQty: new Prisma.Decimal(0),
              uom: line.uom,
              dueDate: this.parseOptionalDate(promisedDate),
              sourceType: 'sales_order_line',
              sourceId: line.id,
            })),
          },
        },
      });

      const existingReceivable = await tx.finBalanceEntry.findUnique({
        where: { sourceSalesOrderId: nextOrder.order.id },
        select: { id: true },
      });
      if (existingReceivable) {
        throw new ConflictException(
          'Draft sales order already has a receivable projection',
        );
      }
      const amount = parseFinancialAmount(nextOrder.order.totalAmount);
      const balanceEntryId = randomUUID();
      await tx.finBalanceEntry.create({
        data: {
          id: balanceEntryId,
          tenantId,
          companyId: nextOrder.order.companyId!,
          companyName: nextOrder.order.customerCompanyName,
          kind: 'receivable',
          referenceType: 'sales_order',
          referenceNo: nextOrder.order.orderNo,
          currencyCode: nextOrder.order.currencyCode,
          amount: amount.toFixed(2),
          originalAmount: amount,
          openAmount: amount,
          settledAmount: 0,
          revision: 0,
          dueDate: this.receivableDueDate(
            confirmedAt,
            nextOrder.order.paymentTerms,
          ),
          status: 'current',
          note: 'Receivable intent created from confirmed sales order.',
          followUpOwner: owner.name,
          followUpPriority: 'normal',
          reconciliationState: 'open',
          sourceSalesOrderId: nextOrder.order.id,
        },
      });
      await tx.finBalanceEvent.create({
        data: {
          id: randomUUID(),
          tenantId,
          balanceEntryId,
          eventType: 'obligation_created',
          signedAmount: amount,
          currencyCode: nextOrder.order.currencyCode,
          openAmountAfter: amount,
          sourceType: 'sales_order',
          sourceId: nextOrder.order.id,
          sourceNo: nextOrder.order.orderNo,
          actorUserId: actor.id,
          actorName: actor.displayName || actor.login,
          occurredAt: confirmedAt,
          detailJson: {
            transition: 'sales_order.confirmed',
            authoritative: true,
          },
        },
      });

      const controlledTask = await this.createCommitmentTask(
        tx,
        nextOrder,
        owner,
        actor,
      );
      const audit = await this.auditService.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'sales_order.confirmed',
          entityType: 'sales_order',
          entityId: nextOrder.order.id,
          entityLabel: nextOrder.order.orderNo,
          detail: {
            promisedDate,
            demandProjection: 'created',
            receivableIntent: 'created',
            controlledTaskId: controlledTask.id,
          },
        },
        randomUUID(),
        tx,
      );
      return { order: nextOrder, audit };
    });

    const bucket = await this.getSalesOrders();
    const index = bucket.findIndex(
      (entry) => entry.order.id === result.order.order.id,
    );
    if (index >= 0) bucket[index] = result.order;
    if (result.audit) this.auditService.rememberEvent(result.audit);
    void this.landedCostService.refreshOrderMargins(result.order.order.orderNo);
    return this.getSalesOrderWorkspace(result.order.order.id);
  }

  private assertConfirmableOrder(order: SalesOrderRecord): void {
    this.assertAuthorizationCoverage(order);
    if (!this.isUuid(order.order.companyId)) {
      throw new BadRequestException(
        'Sales order must identify a tenant customer before confirmation',
      );
    }
    if (!Array.isArray(order.lines) || order.lines.length === 0) {
      throw new BadRequestException(
        'Sales order must contain lines before confirmation',
      );
    }
    if (parseFinancialAmount(order.order.totalAmount) <= 0) {
      throw new BadRequestException(
        'Sales order total must be positive before confirmation',
      );
    }
    for (const line of order.lines) {
      if (!this.isUuid(line.id) || line.quantity <= 0) {
        throw new BadRequestException(
          'Sales order lines require durable UUIDs and positive quantities',
        );
      }
    }
  }

  private async resolveCommitmentOwner(
    tx: Prisma.TransactionClient,
    order: SalesOrderRecord,
    actor: AuthUser,
  ): Promise<{ id: string; name: string; roleCode: string }> {
    const candidate = await tx.authUser.findFirst({
      where: {
        tenantId: this.tenantContext.getTenantId(),
        isActive: true,
        OR: [
          ...(this.isUuid(order.order.responsibleUserId)
            ? [{ id: order.order.responsibleUserId }]
            : []),
          { displayName: order.order.responsibleUser },
          { login: order.order.responsibleUser },
          ...(this.isUuid(actor.id) ? [{ id: actor.id }] : []),
        ],
      },
      select: { id: true, displayName: true, rolesJson: true },
    });
    if (!candidate) {
      throw new BadRequestException(
        'Sales order owner must identify an active tenant user',
      );
    }
    const roles = Array.isArray(candidate.rolesJson)
      ? candidate.rolesJson.filter((value): value is string => typeof value === 'string')
      : [];
    const roleCode =
      roles.find((role) =>
        ['sales_manager', 'commercial_director', 'director', 'system_admin'].includes(
          role,
        ),
      ) ?? roles[0];
    if (!roleCode) {
      throw new BadRequestException(
        'Sales order owner must have an operational role',
      );
    }
    return { id: candidate.id, name: candidate.displayName, roleCode };
  }

  private async createCommitmentTask(
    tx: Prisma.TransactionClient,
    order: SalesOrderRecord,
    owner: { id: string; name: string; roleCode: string },
    actor: AuthUser,
  ): Promise<{ id: string; taskNo: string }> {
    const tenantId = this.tenantContext.getTenantId();
    const existing = await tx.task.findFirst({
      where: {
        tenantId,
        sourceType: 'sales_order',
        sourceId: order.order.id,
      },
      select: { id: true, taskNo: true },
    });
    if (existing) return existing;
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId}, 0::bigint))`,
    );
    const last = await tx.task.findFirst({
      where: { tenantId },
      orderBy: { taskSeq: 'desc' },
      select: { taskSeq: true },
    });
    const taskSeq = (last?.taskSeq ?? 0) + 1;
    const taskNo = `TASK-${String(taskSeq).padStart(3, '0')}`;
    const task = await tx.task.create({
      data: {
        id: randomUUID(),
        tenantId,
        taskSeq,
        taskNo,
        title: `Fulfil ${order.order.orderNo}`,
        status: 'open',
        priority: 'high',
        dueDate: this.parseOptionalDate(effectivePromisedDate({ ...order.order, timelineJson: order.timeline })),
        notes: 'Controlled demand created from confirmed customer commitment.',
        assigneeId: owner.id,
        assigneeName: owner.name,
        creatorId: actor.id,
        creatorName: actor.displayName,
        controlVersion: 1,
        processKey: 'sales_order_fulfilment',
        responsibleRoleCode: owner.roleCode,
        executorType: 'human',
        executorId: owner.id,
        executorName: owner.name,
        nextAction:
          'Reserve stock and source every open sales-order quantity.',
        sourceType: 'sales_order',
        sourceId: order.order.id,
        sourceLabel: order.order.orderNo,
        activatedAt: new Date(),
        salesOrderId: order.order.id,
        salesOrderNo: order.order.orderNo,
        companyId: order.order.companyId,
        companyName: order.order.customerCompanyName,
      },
      select: { id: true, taskNo: true },
    });
    await tx.taskEvent.create({
      data: {
        id: randomUUID(),
        tenantId,
        taskId: task.id,
        eventType: 'created',
        actorType: 'human',
        actorId: actor.id,
        actorName: actor.displayName,
        actorRoleCode: actor.roles[0] ?? null,
        detailJson: {
          source: 'sales_order_confirmation',
          nextAction:
            'Reserve stock and source every open sales-order quantity.',
        },
      },
    });
    return task;
  }

  private parseOptionalDate(value: string | null | undefined): Date | null {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  private receivableDueDate(confirmedAt: Date, paymentTerms: string): string {
    const netDays = /\bnet\s+(\d{1,3})\b/i.exec(paymentTerms)?.[1];
    const days = netDays ? Number.parseInt(netDays, 10) : 0;
    const due = new Date(confirmedAt);
    due.setUTCDate(due.getUTCDate() + days);
    return due.toISOString().slice(0, 10);
  }

  async updateNotes(orderId: string, body: UpdateSalesOrderNotesRequest, actor: AuthUser) {
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId || actor.principalType === 'service' || !actor.permissions.includes('sales_order.manage')) {
      throw new ForbiddenException('Sales order notes require tenant sales_order.manage');
    }
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(orderId)) throw new NotFoundException('Sales order not found');
    const { notes, expectedUpdatedAt } = salesOrderNotesUpdate(body);
    const stale = () => new ConflictException({ code: 'SALES_ORDER_CHANGED', message: 'Sales order changed; reload before saving' });
    const event = (orderNo: string, before: string) => ({
      actorUserId: actor.id, actorLogin: actor.login, action: 'sales_order.notes_updated',
      entityType: 'sales_order', entityId: orderId, entityLabel: orderNo, detail: { before, after: notes },
    });
    const entry = (at: string) => ({ at, label: 'Sales order notes updated', actor: actor.displayName || actor.login });

    if (!this.prismaService.connectionEnabled) {
      const { order, timeline } = await this.getSalesOrderRecord(orderId);
      assertOperationalSalesOrder(order);
      const version = order.notesUpdatedAt ?? timeline[0]?.at;
      if (!version || new Date(version).toISOString() !== expectedUpdatedAt) throw stale();
      if ((order.notes ?? '') === notes) return { notes, updatedAt: expectedUpdatedAt };
      const at = new Date(Math.max(Date.now(), Date.parse(version) + 1)).toISOString();
      const before = order.notes ?? '';
      order.notes = notes;
      order.notesUpdatedAt = at;
      timeline.unshift(entry(at));
      await this.auditService.recordEvent(event(order.orderNo, before));
      return { notes, updatedAt: at };
    }

    const result = await this.prismaService.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`sales-order-confirm:${tenantId}:${orderId}`}, 0::bigint))`;
      await tx.$queryRaw`SELECT id FROM "sales_orders" WHERE id = ${orderId}::uuid AND "tenantId" = ${tenantId} FOR UPDATE`;
      const row = await tx.salesOrder.findFirst({ where: { id: orderId, tenantId } });
      if (!row) throw new NotFoundException('Sales order not found');
      assertOperationalSalesOrder(row);
      if (row.updatedAt.toISOString() !== expectedUpdatedAt) throw stale();
      if ((row.notes ?? '') === notes) return { updatedAt: expectedUpdatedAt, audit: null };
      const updatedAt = new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1));
      const timeline = Array.isArray(row.timelineJson) ? row.timelineJson : [];
      const written = await tx.salesOrder.updateMany({ where: { id: orderId, tenantId, updatedAt: row.updatedAt },
        data: { notes, updatedAt, timelineJson: [entry(updatedAt.toISOString()), ...timeline] as Prisma.InputJsonValue } });
      if (written.count !== 1) throw stale();
      const audit = await this.auditService.recordEventDurably(event(row.orderNo, row.notes ?? ''), randomUUID(), tx);
      return { updatedAt: updatedAt.toISOString(), audit };
    });
    if (result.audit) this.auditService.rememberEvent(result.audit);
    return { notes, updatedAt: result.updatedAt };
  }

  async updatePromisedDate(
    orderId: string,
    input: UpdateSalesOrderPromisedDateRequest,
    actor: AuthUser,
  ): Promise<SalesOrderWorkspace> {
    const order = await this.getSalesOrderRecord(orderId);
    assertOperationalSalesOrder(order.order);
    const promisedDate = normalizePromisedDate(typeof input?.promisedDate === 'string' ? input.promisedDate.trim() : input?.promisedDate);

    if (!promisedDate) {
      throw new BadRequestException(
        'Promised date must be in YYYY-MM-DD format',
      );
    }

    order.order.promisedDate = promisedDate;
    order.order.promisedDateConfirmed = true;
    order.order.nextAction = `Monitor sourcing and shipment plan toward ${promisedDate}.`;
    order.timeline.unshift({
      at: new Date().toISOString(),
      label: `Promised date updated to ${promisedDate}`,
      actor: actor.displayName,
    });

    await this.persistSalesOrder(order);
    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'sales_order.promised_date_updated',
      entityType: 'sales_order',
      entityId: order.order.id,
      entityLabel: order.order.orderNo,
      detail: { promisedDate },
    });

    return this.getSalesOrderWorkspace(orderId);
  }

  async updateAgreedShipDate(orderId: string, agreedShipDate: string, actor: AuthUser): Promise<SalesOrderWorkspace> {
    const order = await this.getSalesOrderRecord(orderId);
    assertOperationalSalesOrder(order.order);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(agreedShipDate.trim())) {
      throw new BadRequestException('agreedShipDate must be in YYYY-MM-DD format');
    }
    order.order.agreedShipDate = agreedShipDate.trim();
    order.timeline.unshift({
      at: new Date().toISOString(),
      label: `Agreed ship date set to ${agreedShipDate}`,
      actor: actor.displayName,
    });
    await this.persistSalesOrder(order);
    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'sales_order.agreed_ship_date_set',
      entityType: 'sales_order',
      entityId: order.order.id,
      entityLabel: order.order.orderNo,
    });
    return this.getSalesOrderWorkspace(orderId);
  }

  async registerShipmentDelivery(
    orderId: string,
    quantity: number,
    salesOrderLineId: string | null,
    shipmentSummary: {
      id: string;
      shipmentNo: string;
      status: string;
      etaDate: string | null;
      trackingRef: string;
    },
    actor: AuthUser,
    transaction?: { tx: Prisma.TransactionClient; afterCommit: Array<() => void> },
  ): Promise<SalesOrderWorkspace> {
    const order = await this.getSalesOrderRecord(orderId);
    assertOperationalSalesOrder(order.order);
    assertSalesOrderCustomerResolved(order.order);

    // BUG-149: cannot post a customer delivery against a terminal order
    // (cancelled / completed / closed) — that would resurrect/contradict it.
    if (
      order.order.status === 'cancelled' ||
      order.order.status === 'completed' ||
      order.order.status === 'closed'
    ) {
      throw new BadRequestException(
        `Cannot post a delivery against a ${order.order.status} sales order.`,
      );
    }

    const targetLine = salesOrderLineId === null
      ? order.lines.find(line => line.productName && line.openQty > line.deliveredQty) ?? order.lines[0]
      : order.lines.find(line => line.id === salesOrderLineId);

    if (!targetLine) {
      throw new NotFoundException('Sales order line not found');
    }

    if (targetLine.deliveredQty + quantity > targetLine.quantity) throw new ConflictException('Customer delivery exceeds ordered line quantity');
    targetLine.deliveredQty += quantity;
    order.fulfillment = this.buildFulfillment(order.lines);
    order.order.status =
      order.fulfillment.deliveredQty >= order.fulfillment.openQty
        ? 'fulfilled'
        : 'partially_fulfilled';
    order.order.nextAction =
      order.order.status === 'fulfilled'
        ? 'Validate closure, invoicing, and final balance reconciliation.'
        : 'Continue delivery execution for remaining open customer quantity.';

    const linkedShipment = order.linkedShipments.find(
      (entry) => entry.id === shipmentSummary.id,
    );

    if (linkedShipment) {
      linkedShipment.status = shipmentSummary.status;
      linkedShipment.etaDate = shipmentSummary.etaDate;
      linkedShipment.trackingRef = shipmentSummary.trackingRef;
    } else {
      order.linkedShipments.unshift(shipmentSummary);
    }

    order.timeline.unshift({
      at: new Date().toISOString(),
      label: `Customer delivery posted from ${shipmentSummary.shipmentNo} for ${quantity} units`,
      actor: actor.displayName,
    });

    if (transaction) {
      const { persisted, prev } = await this.writeSalesOrderWith(transaction.tx, order);
      if (!persisted) throw new NotFoundException('Sales order not found');
      if (prev && prev.status !== order.order.status) transaction.afterCommit.push(() => {
        void this.portalNotification.notifyOrderStatusChange({ tenantId: prev.tenantId, companyId: prev.companyId,
          orderNo: prev.orderNo, oldStatus: prev.status, newStatus: order.order.status });
      });
      return order;
    }
    await this.persistSalesOrder(order);

    return this.getSalesOrderWorkspace(orderId);
  }

  async syncShipmentSummary(
    orderId: string,
    shipmentSummary: {
      id: string;
      shipmentNo: string;
      status: string;
      etaDate: string | null;
      trackingRef: string;
    },
  ): Promise<void> {
    // Best-effort cross-service sync (BUG-135 Phase B): callers fire-and-forget
    // this (void), so it must NEVER reject — a missing order/link is a silent
    // no-op, and a bucket-load failure is caught+logged rather than surfacing as
    // an unhandled rejection (the prior sync version read an already-loaded array
    // and could not hit the DB).
    try {
      const salesOrders = await this.getSalesOrders();
      const order = salesOrders.find((entry) => entry.order.id === orderId);
      const linkedShipment = order?.linkedShipments.find(
        (entry) => entry.id === shipmentSummary.id,
      );

      if (!order || !linkedShipment || isHistoricalSalesOrder(order.order)) {
        return;
      }

      linkedShipment.status = shipmentSummary.status;
      linkedShipment.etaDate = shipmentSummary.etaDate;
      linkedShipment.trackingRef = shipmentSummary.trackingRef;
      await this.persistSalesOrder(order);
    } catch (err) {
      this.logger.error(
        `syncShipmentSummary failed for order ${orderId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async updateDocumentLegalStatus(
    id: string,
    dto: UpdateDocumentLegalStatusDto,
    actor: AuthUser,
  ): Promise<DocumentLegalStatusInfo> {
    const salesOrders = await this.getSalesOrders();
    const orderRecord = salesOrders.find((entry) => entry.order.id === id);

    if (!orderRecord) {
      throw new NotFoundException('Sales order not found');
    }

    const currentStatus = orderRecord.order.documentLegalStatus?.documentStatusLegal ?? 'draft';
    assertOperationalSalesOrder(orderRecord.order);
    assertSalesOrderCustomerResolved(orderRecord.order);
    const now = new Date().toISOString();

    const existing = orderRecord.order.documentLegalStatus ?? { documentStatusLegal: 'draft' as const };
    const updated: DocumentLegalStatusInfo = {
      ...existing,
      documentStatusLegal: dto.documentStatusLegal,
    };

    if (dto.documentStatusLegal === 'issued' && !updated.documentIssuedAt) {
      updated.documentIssuedAt = now;
    }

    if (dto.documentStatusLegal === 'sent' && !updated.documentSentAt) {
      updated.documentSentAt = now;
    }

    if (dto.documentStatusLegal === 'accepted') {
      updated.documentAcceptedAt = now;
    }

    if (dto.documentAcceptedBy !== undefined) {
      updated.documentAcceptedBy = dto.documentAcceptedBy;
    }

    if (dto.documentAcceptanceMethod !== undefined) {
      updated.documentAcceptanceMethod = dto.documentAcceptanceMethod;
    }

    if (this.prismaService.connectionEnabled) {
      // Tenant-scoped update (BUG-131/U1): foreign-id write affects 0 rows.
      const res = await this.prismaService.salesOrder.updateMany({
        where: { id, tenantId: this.tenantContext.getTenantId() },
        data: {
          documentStatusLegal: updated.documentStatusLegal,
          documentIssuedAt: updated.documentIssuedAt ? new Date(updated.documentIssuedAt) : undefined,
          documentSentAt: updated.documentSentAt ? new Date(updated.documentSentAt) : undefined,
          documentAcceptedAt: updated.documentAcceptedAt ? new Date(updated.documentAcceptedAt) : undefined,
          documentAcceptedBy: updated.documentAcceptedBy ?? null,
          documentAcceptanceMethod: updated.documentAcceptanceMethod ?? null,
        },
      });
      // count 0 = foreign-tenant id or missing row; surface it instead of
      // falsely reporting a legal-status change that never persisted (U1).
      if (res.count === 0) {
        throw new NotFoundException('Sales order not found');
      }
    }

    // Persist confirmed (or no-DB mode): only now mutate the in-memory record,
    // so a count=0 failure above never leaves the cache ahead of the DB (U1).
    orderRecord.order.documentLegalStatus = updated;

    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'sales_order.document_status_updated',
      entityType: 'sales_order',
      entityId: id,
      entityLabel: orderRecord.order.orderNo,
      detail: { from: currentStatus, to: dto.documentStatusLegal },
    });

    return updated;
  }

  private buildLinesFromQuotation(
    quotationLines: Array<{
      id: string;
      productId?: string;
      requestedText: string;
      productName: string | null;
      quantity: number;
      uom: string;
      unitPrice: string;
      lineTotal: string;
    }>,
  ): SalesOrderLine[] {
    return quotationLines.map((line) => ({
      id: randomUUID(),
      sourceQuotationLineId: line.id,
      productId: line.productId ?? null,
      requestedText: line.requestedText,
      productName: line.productName,
      quantity: line.quantity,
      uom: line.uom,
      unitPrice: line.unitPrice,
      lineTotal: line.lineTotal,
      reservedQty: 0,
      procuredQty: 0,
      shippedQty: 0,
      deliveredQty: 0,
      openQty: line.quantity,
      backOrderQty: 0,
    }));
  }

  private buildFulfillment(lines: SalesOrderLine[]) {
    return lines.reduce(
      (acc, line) => ({
        reservedQty: acc.reservedQty + line.reservedQty,
        procuredQty: acc.procuredQty + line.procuredQty,
        deliveredQty: acc.deliveredQty + line.deliveredQty,
        openQty: acc.openQty + line.openQty,
      }),
      { reservedQty: 0, procuredQty: 0, deliveredQty: 0, openQty: 0 },
    );
  }

  private cacheSalesOrderRecord(
    salesOrders: SalesOrderRecord[],
    record: SalesOrderRecord,
  ): void {
    if (salesOrders.some((entry) => entry.order.id === record.order.id)) return;
    salesOrders.unshift(record);
  }

  private async getSalesOrderRecord(orderId: string): Promise<SalesOrderRecord> {
    const orders = this.prismaService.connectionEnabled
      ? await this.loadFromPrisma(orderId)
      : await this.getSalesOrders();
    const order = orders.find((entry) => entry.order.id === orderId);
    if (!order) throw new NotFoundException('Sales order not found');
    return order;
  }

  async seedIfNeeded(force = false): Promise<void> {
    const existingCount = await this.prismaService.salesOrder.count();

    if (!force && process.env.DATABASE_BASELINE_SEED !== 'force' && (existingCount > 0 || process.env.DATABASE_BASELINE_SEED === 'false')) {
      return;
    }

    for (const entry of DEFAULT_SALES_ORDERS) {
      await this.prismaService.salesOrder.upsert({
        where: { id: entry.order.id },
        update: {
          orderNo: entry.order.orderNo,
          status: entry.order.status,
          customerCompanyName: entry.order.customerCompanyName,
          responsibleUserName: entry.order.responsibleUser,
          currencyCode: entry.order.currencyCode,
          totalAmount: entry.order.totalAmount,
          promisedDate: entry.order.promisedDate,
          linkedQuotationNo: entry.order.linkedQuotationNo,
          linkedQuotationId: entry.order.linkedQuotationId,
          linkedRfqNo: entry.order.linkedRfqNo,
          paymentTerms: entry.order.paymentTerms,
          incoterm: entry.order.incoterm,
          balanceSummary: entry.order.balanceSummary,
          nextAction: entry.order.nextAction,
          linesJson: entry.lines as unknown as Prisma.InputJsonValue,
          fulfillmentJson: entry.fulfillment as Prisma.InputJsonValue,
          linkedQuotationJson:
            entry.linkedQuotation as unknown as Prisma.InputJsonValue,
          linkedShipmentsJson:
            entry.linkedShipments as unknown as Prisma.InputJsonValue,
          timelineJson: entry.timeline as Prisma.InputJsonValue,
        },
        create: {
          id: entry.order.id,
          tenantId: this.tenantContext.getTenantId(),
          orderNo: entry.order.orderNo,
          status: entry.order.status,
          customerCompanyName: entry.order.customerCompanyName,
          responsibleUserName: entry.order.responsibleUser,
          currencyCode: entry.order.currencyCode,
          totalAmount: entry.order.totalAmount,
          promisedDate: entry.order.promisedDate,
          linkedQuotationNo: entry.order.linkedQuotationNo,
          linkedQuotationId: entry.order.linkedQuotationId,
          linkedRfqNo: entry.order.linkedRfqNo,
          paymentTerms: entry.order.paymentTerms,
          incoterm: entry.order.incoterm,
          balanceSummary: entry.order.balanceSummary,
          nextAction: entry.order.nextAction,
          linesJson: entry.lines as unknown as Prisma.InputJsonValue,
          fulfillmentJson: entry.fulfillment as Prisma.InputJsonValue,
          linkedQuotationJson:
            entry.linkedQuotation as unknown as Prisma.InputJsonValue,
          linkedShipmentsJson:
            entry.linkedShipments as unknown as Prisma.InputJsonValue,
          timelineJson: entry.timeline as Prisma.InputJsonValue,
        },
      });
    }
  }

  async clearSeedData(): Promise<void> {
    const ids = DEFAULT_SALES_ORDERS.map((e) => e.order.id);
    await this.prismaService.salesOrder.deleteMany({ where: { id: { in: ids } } });
    // Reload the current tenant's bucket via the shared helper (catch-on-failure
    // so a rejected reload is not left cached) and AWAIT it so callers see a fresh
    // cache when clearSeedData resolves.
    await this.loadBucket(this.tenantContext.getTenantId());
  }

  private async loadFromPrisma(
    orderId?: string,
    client: Prisma.TransactionClient = this.prismaService,
  ): Promise<SalesOrderRecord[]> {
    const orders = await client.salesOrder.findMany({
      where: {
        tenantId: this.tenantContext.getTenantId(),
        ...(orderId ? { id: orderId } : {}),
      },
      ...(!orderId ? { orderBy: { orderNo: 'desc' as const } } : {}),
    });

    return orders.map((entry) => this.mapPersistedOrder(entry));
  }

  private mapPersistedOrder(entry: SalesOrder): SalesOrderRecord {
      const documentLegalStatus: DocumentLegalStatusInfo = {
        documentStatusLegal: (entry.documentStatusLegal ?? 'draft') as DocumentLegalStatusInfo['documentStatusLegal'],
        ...(entry.documentIssuedAt ? { documentIssuedAt: entry.documentIssuedAt.toISOString() } : {}),
        ...(entry.documentSentAt ? { documentSentAt: entry.documentSentAt.toISOString() } : {}),
        ...(entry.documentAcceptedAt ? { documentAcceptedAt: entry.documentAcceptedAt.toISOString() } : {}),
        ...(entry.documentAcceptedBy ? { documentAcceptedBy: entry.documentAcceptedBy } : {}),
        ...(entry.documentAcceptanceMethod ? { documentAcceptanceMethod: entry.documentAcceptanceMethod as DocumentLegalStatusInfo['documentAcceptanceMethod'] } : {}),
      };

      const record: SalesOrderRecord = {
        order: {
          id: entry.id,
          reviewedAppendTarget: { id: entry.id, updatedAt: entry.updatedAt.toISOString(), snapshotHash: this.persistedAggregateHash(entry) },
          orderNo: entry.orderNo,
          status: entry.status as SalesOrderWorkspace['order']['status'],
          companyId: entry.companyId ?? undefined,
          ...(entry.poBuyerKey && entry.poBuyerName ? { poBuyer: { key: entry.poBuyerKey, name: entry.poBuyerName, taxId: entry.poBuyerTaxId } } : {}),
          customerCompanyName: entry.customerCompanyName,
          endCustomerName: entry.endCustomerName ?? undefined,
          responsibleUser: entry.responsibleUserName,
          responsibleUserId: entry.responsibleUserId ?? null,
          origin:
            (entry.origin as SalesOrderWorkspace['order']['origin']) ??
            'legacy',
          sourceType:
            (entry.sourceType as SalesOrderWorkspace['order']['sourceType']) ??
            undefined,
          sourceReference: entry.sourceReference ?? null,
          sourceIssuedAt: entry.sourceIssuedAt?.toISOString().slice(0, 10) ?? null,
          sourceDocumentHash: entry.sourceDocumentHash ?? null,
          historicalFacts: entry.historicalFactsJson as unknown as SalesOrderListItem['historicalFacts'],
          approvalContext:
            (entry.approvalContextJson as SalesOrderWorkspace['order']['approvalContext']) ??
            null,
          participants: entry.participantsJson as TransactionParticipants | null,
          sourceQuotationSnapshotHash: entry.sourceQuotationSnapshotHash,
          commitmentSnapshot:
            (entry.commitmentSnapshotJson as SalesOrderWorkspace['order']['commitmentSnapshot']) ??
            null,
          sourceQuotationRevisionId:
            entry.sourceQuotationRevisionId ?? null,
          sourceQuotationRevisionNo:
            entry.sourceQuotationRevisionNo ?? null,
          currencyCode: entry.currencyCode,
          totalAmount: entry.totalAmount,
          promisedDate: entry.promisedDate,
          promisedDateConfirmed: entry.promisedDateConfirmed,
          agreedShipDate: entry.agreedShipDate ?? null,
          createdAt: entry.createdAt.toISOString().slice(0, 10),
          linkedQuotationNo: entry.linkedQuotationNo,
          // DB column is now nullable (BUG-137 createDirect): map NULL back to ''
          // so the in-memory record type stays `string`.
          linkedQuotationId: entry.linkedQuotationId ?? '',
          linkedRfqNo: entry.linkedRfqNo,
          paymentTerms: entry.paymentTerms,
          incoterm: entry.incoterm,
          balanceSummary: entry.balanceSummary,
          nextAction: entry.nextAction,
          notes: entry.notes ?? '',
          notesUpdatedAt: entry.updatedAt.toISOString(),
          lockedPricesJson: entry.lockedPricesJson ?? undefined,
          priceUnlockRequestedBy: entry.priceUnlockRequestedBy ?? null,
          priceUnlockApprovedBy: entry.priceUnlockApprovedBy ?? null,
          pricesLockedAt: entry.pricesLockedAt?.toISOString() ?? null,
          commissionPct: (entry as Record<string, unknown>).commissionPct as number | null ?? null,
          commissionAmount: (entry as Record<string, unknown>).commissionAmount as string | null ?? null,
          commissionSplit: (entry as Record<string, unknown>).commissionSplit as SalesOrderWorkspace['order']['commissionSplit'] ?? undefined,
          documentLegalStatus,
        },
        lines: (entry.linesJson as unknown as SalesOrderWorkspace['lines']).map(l => ({
          ...l,
          shippedQty: l.shippedQty ?? 0,
          backOrderQty: l.backOrderQty ?? 0,
        })),
        fulfillment: entry.fulfillmentJson as SalesOrderWorkspace['fulfillment'],
        linkedQuotation:
          entry.linkedQuotationJson as SalesOrderWorkspace['linkedQuotation'],
        linkedShipments:
          entry.linkedShipmentsJson as unknown as SalesOrderWorkspace['linkedShipments'],
        timeline: entry.timelineJson as SalesOrderWorkspace['timeline'],
      };
      this.persistedBases.set(record, {
        updatedAt: entry.updatedAt, hash: this.persistedAggregateHash(entry),
      });
      return record;
  }

  private async persistSalesOrder(order: SalesOrderRecord): Promise<void> {
    // A failed or stale write is not a successful user mutation.
    await this.writeSalesOrder(order);
  }

  private async writeSalesOrder(order: SalesOrderRecord): Promise<void> {
    const { persisted, prev } = this.prismaService.connectionEnabled
      ? await this.prismaService.$transaction(tx => this.writeSalesOrderWith(tx, order))
      : await this.writeSalesOrderWith(this.prismaService, order);
    if (!persisted) throw new NotFoundException('Sales order not found');

    // Fire portal notification only when the write actually landed for the
    // current tenant — never to a foreign tenant on a no-op (count 0) write.
    if (persisted && prev && prev.status !== order.order.status) {
      void this.portalNotification.notifyOrderStatusChange({
        tenantId: prev.tenantId,
        companyId: prev.companyId,
        orderNo: prev.orderNo,
        oldStatus: prev.status,
        newStatus: order.order.status,
      });
    }
  }

  // BUG-168: transaction-bound core write. Durable callers supply an interactive
  // transaction client, so a conversion can persist the
  // sales order AND its counterpart aggregate (e.g. the source quotation) inside
  // ONE database transaction — a failure of the second write rolls back the
  // first, never leaving an orphaned order. The portal notification is NOT fired
  // here (it must run only after the tx commits); the caller gets back the data
  // it needs to fire it post-commit.
  private async writeSalesOrderWith(
    client: Prisma.TransactionClient,
    order: SalesOrderRecord,
  ): Promise<{
    persisted: boolean;
    prev: {
      status: string;
      tenantId: string;
      companyId: string | null;
      orderNo: string;
    } | null;
  }> {
    assertHistoricalSalesOrderPair(order.order);
    if (isHistoricalSalesOrder(order.order) && (
      order.lines.some(line => [line.reservedQty, line.procuredQty, line.shippedQty, line.deliveredQty, line.openQty, line.backOrderQty].some(value => value !== 0)) ||
      Object.values(order.fulfillment).some(value => value !== 0) || order.linkedShipments.length > 0 ||
      order.linkedQuotation !== null || order.order.promisedDate !== '' || order.order.lockedPricesJson != null ||
      order.order.pricesLockedAt != null || order.order.sourceType !== 'customer_purchase_order'
    )) throw new ConflictException('Historical order cannot carry current operational projections');
    if (!this.prismaService.connectionEnabled) {
      return { persisted: true, prev: null };
    }

    const tenantId = this.tenantContext.getTenantId();
    await client.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`sales-order-confirm:${tenantId}:${order.order.id}`}, 0::bigint))`,
    );
    // Field-specific writers (e.g. legal status) do not use the advisory lock.
    // The row lock prevents their updates between this comparison and the write.
    await client.$queryRaw(Prisma.sql`SELECT id FROM "sales_orders"
      WHERE id = ${order.order.id}::uuid AND "tenantId" = ${tenantId} FOR UPDATE`);
    const prev = await client.salesOrder.findUnique({
      where: { id: order.order.id },
    });
    const base = this.persistedBases.get(order);
    if (prev && prev.tenantId !== tenantId) return { persisted: false, prev: null };
    if (prev) {
      assertOperationalSalesOrder(prev);
      if (!base || base.updatedAt.getTime() !== prev.updatedAt.getTime() ||
          base.hash !== this.persistedAggregateHash(prev)) {
        throw new ConflictException('Sales order changed; reload before saving');
      }
    } else if (base) {
      throw new NotFoundException('Sales order not found');
    }
    const commonFields = {
      status: order.order.status,
      companyId: order.order.companyId ?? null,
      ...(order.order.poBuyer ? { poBuyerKey: order.order.poBuyer.key, poBuyerName: order.order.poBuyer.name, poBuyerTaxId: order.order.poBuyer.taxId } : {}),
      endCustomerName: order.order.endCustomerName ?? null,
      participantsJson: order.order.participants ? order.order.participants as unknown as Prisma.InputJsonValue : Prisma.DbNull,
      sourceQuotationSnapshotHash: order.order.sourceQuotationSnapshotHash ?? null,
      responsibleUserId: order.order.responsibleUserId ?? null,
      origin: order.order.origin ?? 'legacy',
      sourceType: order.order.sourceType ?? null,
      sourceReference: order.order.sourceReference ?? null,
      sourceIssuedAt: order.order.sourceIssuedAt
        ? new Date(`${order.order.sourceIssuedAt.slice(0, 10)}T00:00:00.000Z`)
        : null,
      sourceDocumentHash: order.order.sourceDocumentHash ?? null,
      historicalFactsJson: order.order.historicalFacts ? order.order.historicalFacts as unknown as Prisma.InputJsonValue : Prisma.DbNull,
      // Computed here so the stored canonical form can never drift from the
      // reference it was derived from (BUG-205).
      sourceReferenceNormalized:
        ['direct', 'external_history'].includes(order.order.origin ?? 'legacy')
          ? normalizeSourceReference(order.order.sourceReference)
          : null,
      approvalContextJson:
        order.order.approvalContext !== undefined &&
        order.order.approvalContext !== null
          ? (order.order.approvalContext as unknown as Prisma.InputJsonValue)
          : Prisma.DbNull,
      commitmentSnapshotJson:
        order.order.commitmentSnapshot !== undefined &&
        order.order.commitmentSnapshot !== null
          ? (order.order.commitmentSnapshot as unknown as Prisma.InputJsonValue)
          : Prisma.DbNull,
      sourceQuotationRevisionId:
        order.order.sourceQuotationRevisionId ?? null,
      sourceQuotationRevisionNo:
        order.order.sourceQuotationRevisionNo ?? null,
      totalAmount: order.order.totalAmount,
      promisedDate: order.order.promisedDate,
      promisedDateConfirmed: order.order.promisedDateConfirmed ?? null,
      agreedShipDate: order.order.agreedShipDate ?? null,
      paymentTerms: order.order.paymentTerms,
      incoterm: order.order.incoterm,
      balanceSummary: order.order.balanceSummary,
      nextAction: order.order.nextAction,
      notes: order.order.notes ?? null,
      linesJson: order.lines as unknown as Prisma.InputJsonValue,
      fulfillmentJson: order.fulfillment as Prisma.InputJsonValue,
      linkedQuotationJson:
        order.linkedQuotation as unknown as Prisma.InputJsonValue,
      linkedShipmentsJson:
        order.linkedShipments as unknown as Prisma.InputJsonValue,
      timelineJson: order.timeline as Prisma.InputJsonValue,
      lockedPricesJson:
        order.order.lockedPricesJson !== undefined
          ? (order.order.lockedPricesJson as unknown as Prisma.InputJsonValue)
          : Prisma.JsonNull,
      priceUnlockRequestedBy: order.order.priceUnlockRequestedBy ?? null,
      priceUnlockApprovedBy: order.order.priceUnlockApprovedBy ?? null,
      pricesLockedAt: order.order.pricesLockedAt
        ? new Date(order.order.pricesLockedAt)
        : null,
      // Legal status fields: included so persistSalesOrder never silently discards
      // values set by updateDocumentLegalStatus.
      ...(order.order.documentLegalStatus && {
        documentStatusLegal: order.order.documentLegalStatus.documentStatusLegal,
        documentIssuedAt: order.order.documentLegalStatus.documentIssuedAt
          ? new Date(order.order.documentLegalStatus.documentIssuedAt) : undefined,
        documentSentAt: order.order.documentLegalStatus.documentSentAt
          ? new Date(order.order.documentLegalStatus.documentSentAt) : undefined,
        documentAcceptedAt: order.order.documentLegalStatus.documentAcceptedAt
          ? new Date(order.order.documentLegalStatus.documentAcceptedAt) : undefined,
        documentAcceptedBy: order.order.documentLegalStatus.documentAcceptedBy ?? null,
        documentAcceptanceMethod: order.order.documentLegalStatus.documentAcceptanceMethod ?? null,
      }),
    };

    // Whether the DB write actually landed for the CURRENT tenant. A foreign-id
    // update is count 0 (a cross-tenant no-op), so downstream side effects (the
    // portal notification below) must NOT fire to the victim tenant
    // (BUG-131/U1 — side-effect isolation, not just DB-row isolation).
    let persisted = true;
    if (prev) {
      // UPDATE path scoped by tenantId (BUG-131/U1): updateMany affects 0 rows
      // for a foreign id, so a tenant can never persist onto another tenant's
      // row even while the in-memory read cache is still shared (Phase A).
      const res = await client.salesOrder.updateMany({
        where: { id: order.order.id, tenantId, updatedAt: base!.updatedAt },
        data: commonFields,
      });
      persisted = res.count > 0;
      if (!persisted) throw new ConflictException('Sales order changed; reload before saving');
    } else {
      await client.salesOrder.create({
        data: {
          id: order.order.id,
          tenantId,
          orderNo: order.order.orderNo,
          customerCompanyName: order.order.customerCompanyName,
          responsibleUserName: order.order.responsibleUser,
          currencyCode: order.order.currencyCode,
          linkedQuotationNo: order.order.linkedQuotationNo,
          // Direct orders carry '' (no linked quotation) — write NULL, never ''
          // into the @db.Uuid column (BUG-137: '' is an invalid uuid and was
          // silently failing the insert before the persist was awaited).
          linkedQuotationId: order.order.linkedQuotationId || null,
          linkedRfqNo: order.order.linkedRfqNo,
          ...commonFields,
        },
      });
    }

    return { persisted, prev };
  }

  async cancelOrder(orderId: string, actor: AuthUser): Promise<SalesOrderWorkspace> {
    const order = await this.getSalesOrderRecord(orderId);
    assertOperationalSalesOrder(order.order);

    // Completed and closed are as final as fulfilled: shipping and allocation
    // already refuse them, so cancelling must not reopen them either.
    if (['fulfilled', 'completed', 'closed', 'cancelled'].includes(order.order.status)) {
      throw new BadRequestException(`Cannot cancel a ${order.order.status} order`);
    }

    order.order.status = 'cancelled';
    order.timeline.unshift({
      at: new Date().toISOString(),
      label: 'Sales order cancelled',
      actor: actor.displayName,
    });

    await this.persistSalesOrder(order);
    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'sales_order.cancelled',
      entityType: 'sales_order',
      entityId: order.order.id,
      entityLabel: order.order.orderNo,
      detail: {},
    });

    return this.getSalesOrderWorkspace(orderId);
  }

  async markInProgress(orderId: string, actor: AuthUser): Promise<SalesOrderWorkspace> {
    const order = await this.getSalesOrderRecord(orderId);
    assertOperationalSalesOrder(order.order);

    if (order.order.status !== 'confirmed') {
      throw new BadRequestException('Order must be in "confirmed" status to mark as in progress');
    }

    order.order.status = 'in_progress';
    order.timeline.unshift({
      at: new Date().toISOString(),
      label: 'Sales order marked as in progress',
      actor: actor.displayName,
    });

    await this.persistSalesOrder(order);
    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'sales_order.in_progress',
      entityType: 'sales_order',
      entityId: order.order.id,
      entityLabel: order.order.orderNo,
      detail: {},
    });

    return this.getSalesOrderWorkspace(orderId);
  }

  async markCompleted(orderId: string, actor: AuthUser): Promise<SalesOrderWorkspace> {
    const order = await this.getSalesOrderRecord(orderId);
    assertOperationalSalesOrder(order.order);

    // Only a fully delivered order can be completed (owner decision 2026-11-06).
    // "in_progress" means no delivery was posted yet, so completing it would
    // show the customer a delivered order and drop the remainder from sourcing.
    if (order.order.status !== 'fulfilled') {
      throw new BadRequestException('Only a fully delivered order can be completed');
    }

    order.order.status = 'completed';
    order.timeline.unshift({
      at: new Date().toISOString(),
      label: 'Sales order marked as completed',
      actor: actor.displayName,
    });

    await this.persistSalesOrder(order);
    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'sales_order.completed',
      entityType: 'sales_order',
      entityId: order.order.id,
      entityLabel: order.order.orderNo,
      detail: {},
    });

    return this.getSalesOrderWorkspace(orderId);
  }

  async approvePriceChange(
    orderId: string,
    approvedBy: string,
    newLinesJson?: SalesOrderLine[],
  ): Promise<SalesOrderWorkspace> {
    const order = await this.getSalesOrderRecord(orderId);
    assertOperationalSalesOrder(order.order);
    const linesToApply = newLinesJson ?? (order.lines as SalesOrderLine[]);

    order.lines = linesToApply;
    order.order.lockedPricesJson = JSON.parse(JSON.stringify(linesToApply));
    order.order.priceUnlockApprovedBy = approvedBy;
    order.order.priceUnlockRequestedBy = null;
    order.fulfillment = this.buildFulfillment(linesToApply);
    order.timeline.unshift({
      at: new Date().toISOString(),
      label: 'Price change approved',
      actor: approvedBy,
    });

    await this.persistSalesOrder(order);
    await this.alertsService.resolveByEntity(
      'sales_order',
      orderId,
      'price_change_request',
    );

    return this.getSalesOrderWorkspace(orderId);
  }

  async requestPriceChange(
    orderId: string,
    requestingUser: string,
    newLinesJson: SalesOrderLine[],
  ): Promise<void> {
    const order = await this.getSalesOrderRecord(orderId);
    assertOperationalSalesOrder(order.order);

    if (order.order.status !== 'confirmed' || !order.order.lockedPricesJson) {
      throw new BadRequestException('Order is not in confirmed+locked state.');
    }

    const pricesChanged = this.detectPriceChange(
      order.order.lockedPricesJson,
      newLinesJson,
    );

    if (!pricesChanged) {
      throw new BadRequestException('No price changes detected.');
    }

    order.order.priceUnlockRequestedBy = requestingUser;
    await this.persistSalesOrder(order);

    await this.alertsService.createAlert({
      severity: 'critical',
      category: 'price_change_request',
      title: `Price change requested on confirmed order ${order.order.orderNo}`,
      detail: `User ${requestingUser} requested price change on confirmed order. Approve or reject.`,
      entityType: 'sales_order',
      entityId: order.order.id,
      entityLabel: order.order.orderNo,
    });

  }

  private detectPriceChange(lockedLines: unknown, newLines: unknown): boolean {
    const locked = Array.isArray(lockedLines) ? lockedLines : [];
    const updated = Array.isArray(newLines) ? newLines : [];

    for (const newLine of updated) {
      const orig = locked.find(l =>
        (newLine.id && l.id === newLine.id) ||
        (newLine.lineNo && l.lineNo === newLine.lineNo) ||
        (newLine.productCode && l.productCode === newLine.productCode) ||
        (newLine.internalCode && l.internalCode === newLine.internalCode)
      );
      if (orig && String(orig.unitPrice) !== String(newLine.unitPrice)) return true;
    }
    return false;
  }
}
