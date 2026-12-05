import { assertLegacyPurchaseOrder, assertOperationalPurchaseOrder, type PurchaseOrderOrigin } from './purchase-order-origin';
import { checkPurchaseOrder } from './supplier-qualification';
import { assertOperationalSalesOrder, isHistoricalSalesOrder } from '../sales-orders/sales-order-history';
import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  forwardRef,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import type { AuthUser } from '../auth/auth.types';
import { AlertsService } from '../alerts/alerts.service';
import { withScrubbedPricing } from '../auth/sensitive-pricing';
import { externalPurchaseOrderSourceView } from './external-purchase-order-source-view';
import { CompaniesService } from '../companies/companies.service';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import { AuditService } from '../users/audit.service';
import { TenantContextService } from '../common/tenant-context.service';
import { purchaseOrderInboundLockKey } from './purchase-order-inbound-lock';
import { HandoffsService } from '../handoffs/handoffs.service';
import {
  cloneDefaultOffers,
  cloneDefaultPurchaseOrders,
  cloneDefaultSupplierInquiries,
  DEFAULT_OFFERS,
  DEFAULT_PURCHASE_ORDERS,
  DEFAULT_SUPPLIER_INQUIRIES,
  type PurchaseOrderRecord,
} from './procurement.seed';
import type {
  ProcurementWorkspace,
  PurchaseOrderListItem,
  PurchaseOrderWorkspace,
  SupplierInquiryListItem,
  SupplierOfferComparisonItem,
  SupplierOfferStatus,
  UnsourcedDemandItem,
  UpdateSupplierOfferStatusRequest,
} from './procurement.types';

interface ProcurementBucket {
  inquiries: SupplierInquiryListItem[];
  offers: SupplierOfferComparisonItem[];
  purchaseOrders: PurchaseOrderRecord[];
}

// BUG-149: server-side state machine for purchase-order status changes. Forward
// progress through the procurement pipeline; terminal 'closed' allows no change.
const PO_TRANSITIONS: Record<string, string[]> = {
  draft: ['sent', 'closed'],
  sent: ['confirmed_by_supplier', 'closed'],
  confirmed_by_supplier: ['partial_ready', 'in_transit', 'closed'],
  partial_ready: ['in_transit', 'partially_received', 'received', 'closed'],
  in_transit: ['partially_received', 'received', 'closed'],
  partially_received: ['received', 'closed'],
  received: ['closed'],
  closed: [],
};

const OFFER_STATUS_TRANSITIONS: Record<SupplierOfferStatus, SupplierOfferStatus[]> = {
  received: ['under_review', 'rejected'],
  under_review: ['reviewed', 'rejected'],
  reviewed: ['rejected'],
  selected: [],
  rejected: [],
  expired: [],
  closed: [],
};

@Injectable()
export class ProcurementService implements OnModuleInit {
  private readonly pendingMemoryOfferStatuses = new Set<string>();
  private readonly logger = new Logger(ProcurementService.name);
  // Per-tenant in-memory store (BUG-135 Phase B): one bucket per tenantId holding
  // all three procurement caches (inquiries/offers/purchaseOrders), so a tenant's
  // lookups only ever see its own records. Replaces the three startup-loaded
  // shared arrays, which were never reloaded per tenant — every tenant saw the
  // startup tenant's data. Stores the load PROMISE so concurrent cold loads share
  // one load and a rejected load is never left cached. Mirrors ClaimsService.
  private bucketByTenant = new Map<string, Promise<ProcurementBucket>>();

  constructor(
    private readonly salesOrdersService: SalesOrdersService,
    private readonly prismaService: PrismaService,
    private readonly auditService: AuditService,
    @Inject(forwardRef(() => AlertsService))
    private readonly alertsService: AlertsService,
    private readonly tenantContext: TenantContextService,
    private readonly handoffsService: HandoffsService,
    private readonly companiesService: CompaniesService,
  ) {}

  async onModuleInit(): Promise<void> {
    const isConnected = await this.prismaService.connectIfConfigured();

    if (!isConnected) {
      return;
    }

    // Buckets load lazily per tenant via getBucket(); only seed at startup.
    await this.seedIfNeeded();
  }

  /**
   * The current tenant's procurement bucket (all three caches), loaded from the
   * DB on first access. Every read AND write goes through this, so all access is
   * scoped to the requesting tenant (BUG-135 Phase B).
   */
  private getBucket(): Promise<ProcurementBucket> {
    const tid = this.tenantContext.getTenantId();
    return this.bucketByTenant.get(tid) ?? this.loadBucket(tid);
  }

  /**
   * Loads a tenant's bucket and caches the load PROMISE — set synchronously
   * before any await so concurrent cold callers share one load, and dropped on
   * failure so a rejected load is never left cached (the next call retries).
   */
  private loadBucket(tid: string): Promise<ProcurementBucket> {
    const bucket = (this.prismaService.connectionEnabled
      ? this.loadFromPrisma()
      : Promise.resolve({
          inquiries: cloneDefaultSupplierInquiries(),
          offers: cloneDefaultOffers(),
          purchaseOrders: cloneDefaultPurchaseOrders(),
        })
    ).catch((err) => {
      this.bucketByTenant.delete(tid);
      throw err;
    });
    this.bucketByTenant.set(tid, bucket);
    return bucket;
  }

  async getProcurementWorkspace(
    companyId?: string,
    actor?: AuthUser,
  ): Promise<ProcurementWorkspace> {
    let supplierName: string | null = null;
    if (companyId) {
      try {
        const ws = await this.companiesService.getCompanyWorkspace(companyId);
        supplierName = ws.company.displayName;
      } catch {
        return {
          unsourcedDemand: [],
          supplierInquiries: [],
          offersAwaitingSelection: [],
          purchaseOrders: [],
        };
      }
    }

    const bucket = await this.getBucket();
    const inquiries = supplierName
      ? bucket.inquiries.filter((i) => i.supplierCompanyName === supplierName)
      : bucket.inquiries;
    const offers = bucket.offers.filter(
      (offer) =>
        offer.status === 'received' ||
        offer.status === 'under_review' ||
        offer.status === 'reviewed',
    );
    const offersFiltered = supplierName
      ? offers.filter((o) => o.supplierCompanyName === supplierName)
      : offers;
    const purchaseOrders = bucket.purchaseOrders
      .map(({ purchaseOrder }) => ({ ...purchaseOrder,
        externalSource: externalPurchaseOrderSourceView(purchaseOrder.externalSource, actor),
      }))
      .filter((po) =>
        supplierName ? po.supplierCompanyName === supplierName : true,
      );

    return {
      unsourcedDemand: companyId ? [] : await this.buildUnsourcedDemand(),
      supplierInquiries: inquiries,
      offersAwaitingSelection: offersFiltered,
      purchaseOrders,
    };
  }

  async listPurchaseOrders(query?: string, actor?: AuthUser): Promise<PurchaseOrderListItem[]> {
    const bucket = await this.getBucket();
    const normalizedQuery = query?.trim().toLowerCase();

    return bucket.purchaseOrders
      .filter(({ purchaseOrder, lines }) => {
        if (!normalizedQuery) {
          return true;
        }

        return [
          purchaseOrder.poNo,
          purchaseOrder.externalSource?.reference,
          purchaseOrder.supplierCompanyName,
          purchaseOrder.linkedOrderNo,
          ...lines.map((line) => line.requestedText),
        ]
          .join(' ')
          .toLowerCase()
          .includes(normalizedQuery);
      })
      .map(({ purchaseOrder }) => ({ ...purchaseOrder,
        externalSource: externalPurchaseOrderSourceView(purchaseOrder.externalSource, actor),
      }));
  }

  async getPurchaseOrderWorkspace(
    purchaseOrderId: string,
    actor?: AuthUser,
  ): Promise<PurchaseOrderWorkspace> {
    const bucket = await this.getBucket();
    const purchaseOrder = bucket.purchaseOrders.find(
      (entry) => entry.purchaseOrder.id === purchaseOrderId,
    );

    if (!purchaseOrder) {
      throw new NotFoundException('Purchase order not found');
    }

    // Default-deny scrub of cost / supplier-terms fields per FEAT-069 / brief §5.5.
    const view = actor ? withScrubbedPricing(purchaseOrder, actor) : purchaseOrder;
    return { ...view, purchaseOrder: { ...view.purchaseOrder,
      externalSource: externalPurchaseOrderSourceView(purchaseOrder.purchaseOrder.externalSource, actor),
    } };
  }

  // BUG-138: in-flight guard keyed by offerId. The find-existing idempotency
  // check below and the eventual insert are separated by awaits, so two
  // concurrent "Create PO" clicks both pass the check before either inserts →
  // two purchase orders from one offer. Sharing one promise per offer (set
  // synchronously, before any await) collapses concurrent conversions; the
  // find-existing check still covers the sequential (already-done) retry.
  private readonly poFromOfferInFlight = new Map<
    string,
    Promise<PurchaseOrderWorkspace>
  >();

  async createPurchaseOrderFromOffer(
    offerId: string,
    actor: AuthUser,
  ): Promise<PurchaseOrderWorkspace> {
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) throw new ForbiddenException('Actor tenant does not match active tenant');
    const flightKey = tenantId + ':' + offerId;
    const inFlight = this.poFromOfferInFlight.get(flightKey);
    if (inFlight) return inFlight;

    const promise = this.createPurchaseOrderFromOfferImpl(offerId, actor).finally(
      () => {
        this.poFromOfferInFlight.delete(flightKey);
      },
    );
    this.poFromOfferInFlight.set(flightKey, promise);
    return promise;
  }

  private async createPurchaseOrderFromOfferImpl(
    offerId: string,
    actor: AuthUser,
  ): Promise<PurchaseOrderWorkspace> {
    const bucket = await this.getBucket();
    const existing = bucket.purchaseOrders.find(
      (entry) => entry.sourceOffer?.id === offerId,
    );

    if (existing) {
      return existing;
    }

    if (this.prismaService.connectionEnabled) {
      const immutableAward = await this.prismaService.procDemandAward.findFirst({
        where: {
          tenantId: this.tenantContext.getTenantId(),
          offerId,
        },
        select: { demandGroupId: true },
      });
      if (immutableAward) {
        throw new ConflictException(
          `Supplier offer is part of an awarded demand group (${immutableAward.demandGroupId}); create purchase orders from the approved awards`,
        );
      }
    }

    const offer = bucket.offers.find((entry) => entry.id === offerId);

    if (!offer) {
      throw new NotFoundException('Supplier offer not found');
    }

    const salesOrder = (await this.salesOrdersService
      .listSalesOrders())
      .find((item) => item.orderNo === offer.linkedOrderNo);

    if (!salesOrder) {
      throw new NotFoundException('Linked sales order not found');
    }

    assertOperationalSalesOrder(salesOrder);
    const salesOrderWorkspace = await this.salesOrdersService.getSalesOrderWorkspace(
      salesOrder.id,
    );
    const sourceLine =
      salesOrderWorkspace.lines.find((line) => line.procuredQty === 0) ??
      salesOrderWorkspace.lines[0];

    if (!sourceLine) {
      throw new NotFoundException('Sales order line not found for procurement');
    }

    const purchaseOrderId = randomUUID();
    const purchaseOrderNo = this.nextPoNo(bucket.purchaseOrders);
    const createdAt = new Date().toISOString();

    const record: PurchaseOrderRecord = {
      purchaseOrder: {
        id: purchaseOrderId,
        poNo: purchaseOrderNo,
        status: 'draft',
        supplierCompanyName: offer.supplierCompanyName,
        responsibleUser: 'Purchaser',
        linkedOrderNo: salesOrderWorkspace.order.orderNo,
        totalAmount: offer.totalAmount,
        etaDate: new Date(Date.now() + offer.leadTimeDays * 86400000)
          .toISOString()
          .slice(0, 10),
        supplierConfirmedAt: null,
        expectedShipDate: null,
        paymentTerms: '50% advance / 50% before dispatch',
        incoterm: 'FCA Supplier Warehouse',
        nextAction: 'Review supplier acknowledgement and convert PO to sent.',
      },
      lines: [
        {
          id: `po-line-${purchaseOrderId.slice(0, 8)}`,
          requestedText: sourceLine.requestedText,
          productName: sourceLine.productName,
          productId: sourceLine.productId ?? null,
          quantity: Math.max(sourceLine.openQty - sourceLine.reservedQty, 0),
          receivedQty: 0,
          uom: sourceLine.uom,
          unitCost: this.estimateUnitCost(
            offer.totalAmount,
            sourceLine.openQty,
          ),
          lineTotal: offer.totalAmount,
          freightCost: null,
          customsCost: null,
          brokerFee: null,
          otherCost: null,
          landedCostPerUnit: null,
          moq: null,
          moqWarning: null,
          alternativeProductName: null,
          isSubstitution: false,
        },
      ],
      linkedSalesOrder: {
        id: salesOrderWorkspace.order.id,
        orderNo: salesOrderWorkspace.order.orderNo,
        status: salesOrderWorkspace.order.status,
      },
      sourceOffer: {
        id: offer.id,
        offerNo: offer.offerNo,
        supplierCompanyName: offer.supplierCompanyName,
      },
      linkedShipments: [],
      timeline: [
        {
          at: createdAt,
          label: 'Purchase order created from selected offer',
          actor: 'Purchaser',
        },
      ],
    };

    // BUG-168: persist the new purchase order AND the source-offer status change
    // (→ selected) in ONE database transaction, so a failure of the second write
    // rolls back the first — never an orphaned PO or an offer that doesn't show
    // it was selected. Caches are mutated only AFTER the tx commits, so a
    // rollback never leaves a cache ahead of the DB (write-before-cache, BUG-137).
    // When the DB is disabled (unit tests) the tx is skipped and caches update.
    if (this.prismaService.connectionEnabled) {
      await this.prismaService.$transaction(async (tx) => {
        await checkPurchaseOrder(tx, { id: purchaseOrderId, supplierCompanyId: null, sourceOfferId: offerId,
          linesJson: record.lines as unknown as Prisma.JsonArray }, actor, 'create_from_offer');
        await this.writePurchaseOrderWith(tx, record);
        const offerWritten = await this.writeOfferStatusWith(tx, offer.id, 'selected');
        // BUG-168: a 0-row offer UPDATE means the offer is missing for this
        // tenant — roll back so we never commit a PO whose source offer was
        // never marked selected.
        if (offerWritten === 0) {
          throw new Error(
            `Supplier offer ${offer.id} not found for the current tenant — PO conversion rolled back to avoid a silent no-op offer write.`,
          );
        }
      });
    }

    bucket.purchaseOrders.unshift(record);
    offer.status = 'selected';
    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'purchase_order.created_from_offer',
      entityType: 'purchase_order',
      entityId: record.purchaseOrder.id,
      entityLabel: record.purchaseOrder.poNo,
      detail: {
        offerId,
        offerNo: offer.offerNo,
        linkedOrderNo: record.purchaseOrder.linkedOrderNo,
      },
    });

    void this.handoffsService.createHandoff({
      entityType: 'purchase_order',
      entityId: record.purchaseOrder.id,
      entityLabel: record.purchaseOrder.poNo,
      fromUserId: actor.id,
      fromUserName: actor.displayName || actor.login,
      toUserName: record.purchaseOrder.responsibleUser,
    });

    return record;
  }

  async getOfferStatus(offerId: string, actor: AuthUser): Promise<{ id: string; status: string }> {
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) throw new ForbiddenException('Actor tenant does not match active tenant');
    if (!this.prismaService.connectionEnabled) throw new ServiceUnavailableException('Durable offer status is unavailable');
    const offer = await this.prismaService.procSupplierOffer.findFirst({ where: { id: offerId, tenantId }, select: { id: true, status: true } });
    if (!offer) throw new NotFoundException('Supplier offer not found');
    return offer;
  }

  async updateOfferStatus(
    offerId: string,
    input: UpdateSupplierOfferStatusRequest,
    actor: AuthUser,
  ): Promise<{ offer: SupplierOfferComparisonItem }> {
    const bucket = await this.getBucket();
    const offer = bucket.offers.find((entry) => entry.id === offerId);

    if (!offer) {
      throw new NotFoundException('Supplier offer not found');
    }

    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) {
      throw new ForbiddenException('Actor tenant does not match active tenant');
    }
    const expectedStatus = offer.status;
    const requestedStatus = input.status;
    if (expectedStatus === requestedStatus) {
      if (this.prismaService.connectionEnabled && (await this.getOfferStatus(offerId, actor)).status !== requestedStatus) {
        this.invalidateCurrentTenantBucket();
        throw new ConflictException('Supplier offer changed concurrently');
      }
      return { offer: { ...offer, status: requestedStatus } };
    }
    const allowed = OFFER_STATUS_TRANSITIONS[expectedStatus] ?? [];
    if (!allowed.includes(input.status)) {
      throw new ConflictException(
        `Supplier offer cannot transition from ${offer.status} to ${input.status}`,
      );
    }

    let durableAudit: Awaited<
      ReturnType<AuditService['recordEventDurably']>
    > | null = null;
    const auditInput = {
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'supplier_offer.status_updated',
      entityType: 'supplier_offer',
      entityId: offer.id,
      entityLabel: offer.offerNo,
      detail: {
        previousStatus: expectedStatus,
        status: input.status,
        linkedOrderNo: offer.linkedOrderNo,
      },
    };
    if (this.prismaService.connectionEnabled) {
      durableAudit = await this.prismaService.$transaction(async (tx) => {
        const updated = await tx.procSupplierOffer.updateMany({
          where: { id: offer.id, tenantId, status: expectedStatus },
          data: { status: requestedStatus },
        });
        if (updated.count !== 1) {
          throw new ConflictException(
            'Supplier offer changed concurrently or is outside the active tenant',
          );
        }
        return this.auditService.recordEventDurably(
          auditInput,
          randomUUID(),
          tx,
        );
      });
    } else {
      const key = `${tenantId}:${offer.id}`;
      if (this.pendingMemoryOfferStatuses.has(key) || offer.status !== expectedStatus) throw new ConflictException('Supplier offer changed concurrently');
      this.pendingMemoryOfferStatuses.add(key);
      try {
        await this.auditService.recordEvent(auditInput);
      } finally {
        this.pendingMemoryOfferStatuses.delete(key);
      }
    }

    if (offer.status === expectedStatus) offer.status = requestedStatus;
    else this.invalidateCurrentTenantBucket();
    if (durableAudit) this.auditService.rememberEvent(durableAudit);

    return { offer: { ...offer, status: requestedStatus } };
  }

  invalidateCurrentTenantBucket(): void {
    this.bucketByTenant.delete(this.tenantContext.getTenantId());
  }

  async updatePurchaseOrderStatus(
    poId: string,
    newStatus: string,
    actor: AuthUser,
  ): Promise<PurchaseOrderWorkspace> {
    const VALID = ['draft', 'sent', 'confirmed_by_supplier', 'partial_ready', 'in_transit', 'partially_received', 'received', 'closed'];
    if (!VALID.includes(newStatus)) {
      throw new BadRequestException(`Invalid status. Allowed: ${VALID.join(', ')}`);
    }

    if (this.prismaService.connectionEnabled) {
      const tenantId = this.tenantContext.getTenantId();
      const audit = await this.prismaService.$transaction(async (tx) => {
        if (actor.tenantId !== tenantId) throw new ForbiddenException('Actor tenant does not match active tenant');
        await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${purchaseOrderInboundLockKey(tenantId, poId)}))`);
        const po = await tx.procPurchaseOrder.findFirst({ where: { id: poId, tenantId } });
        if (!po) throw new NotFoundException('Purchase order not found');
        assertLegacyPurchaseOrder(po);
        if (po.sourceDemandGroupId) throw new ConflictException('Award-backed purchase orders must use the evidence-backed send, amend, confirm, exception, cancel, or logistics actions');
        const allowed = PO_TRANSITIONS[po.status] ?? [];
        if (newStatus !== po.status && (newStatus === 'sent' || newStatus === 'confirmed_by_supplier')) {
          await checkPurchaseOrder(tx, po, actor, 'legacy_' + newStatus, newStatus === 'confirmed_by_supplier' && po.status !== 'draft');
        }
        if (newStatus !== po.status && !allowed.includes(newStatus)) throw new BadRequestException(`Cannot change purchase order status from '${po.status}' to '${newStatus}'. Allowed: ${allowed.join(', ') || 'none'}`);
        await tx.procPurchaseOrder.update({ where: { id: poId, tenantId }, data: { status: newStatus, timelineJson: [{ at: new Date().toISOString(), label: `Status changed: ${po.status} → ${newStatus}`, actor: actor.displayName || actor.login }, ...(Array.isArray(po.timelineJson) ? po.timelineJson : [])] as Prisma.InputJsonValue } });
        return this.auditService.recordEventDurably({ actorUserId: actor.id, actorLogin: actor.login, action: 'purchase_order.status_changed', entityType: 'purchase_order', entityId: poId, entityLabel: po.poNo, detail: { oldStatus: po.status, newStatus } }, randomUUID(), tx);
      });
      this.invalidateCurrentTenantBucket();
      this.auditService.rememberEvent(audit);
      return this.getPurchaseOrderWorkspace(poId);
    }

    await this.assertLegacyPurchaseOrderMutationAllowed(poId);

    const bucket = await this.getBucket();
    const record = bucket.purchaseOrders.find((r) => r.purchaseOrder.id === poId);
    if (!record) throw new NotFoundException('Purchase order not found');

    const oldStatus = record.purchaseOrder.status;
    // BUG-149: validate the TRANSITION, not just that the value is a known status
    // (the previous check let a PO jump from received→draft, closed→sent, etc.).
    const allowed = PO_TRANSITIONS[oldStatus] ?? [];
    if (newStatus !== oldStatus && !allowed.includes(newStatus)) {
      throw new BadRequestException(
        `Cannot change purchase order status from '${oldStatus}' to '${newStatus}'. Allowed: ${allowed.join(', ') || 'none'}`,
      );
    }
    record.purchaseOrder.status = newStatus as PurchaseOrderWorkspace['purchaseOrder']['status'];
    record.timeline.unshift({
      at: new Date().toISOString(),
      label: `Status changed: ${oldStatus} → ${newStatus}`,
      actor: actor.displayName || actor.login,
    });

    void this.persistPurchaseOrder(record);
    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'purchase_order.status_changed',
      entityType: 'purchase_order',
      entityId: poId,
      entityLabel: record.purchaseOrder.poNo,
      detail: { oldStatus, newStatus },
    });

    return record;
  }

  async confirmPurchaseOrder(
    poId: string,
    expectedShipDate: string | null,
    actor: AuthUser,
  ): Promise<PurchaseOrderWorkspace> {
    await this.assertLegacyPurchaseOrderMutationAllowed(poId);
    const bucket = await this.getBucket();
    const record = bucket.purchaseOrders.find((r) => r.purchaseOrder.id === poId);
    if (!record) throw new NotFoundException('Purchase order not found');

    const now = new Date().toISOString();
    record.purchaseOrder.supplierConfirmedAt = now;
    if (expectedShipDate) record.purchaseOrder.expectedShipDate = expectedShipDate;
    record.purchaseOrder.status = 'confirmed_by_supplier';
    record.timeline.unshift({
      at: now,
      label: `Supplier confirmed${expectedShipDate ? `, expected ship: ${expectedShipDate}` : ''}`,
      actor: actor.displayName || actor.login,
    });

    void this.persistPurchaseOrder(record);
    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'purchase_order.supplier_confirmed',
      entityType: 'purchase_order',
      entityId: poId,
      entityLabel: record.purchaseOrder.poNo,
    });

    // FEAT-024: category 'new_payable' is routed to accountant role by the
    // default NotificationRule (in_app + telegram channels).
    void this.alertsService.createAlert({
      severity: 'attention',
      category: 'new_payable',
      title: `PO подтверждён поставщиком — ожидается оплата`,
      detail: `${record.purchaseOrder.poNo} · ${record.purchaseOrder.supplierCompanyName} · ${record.purchaseOrder.totalAmount}`,
      entityType: 'purchase_order',
      entityId: poId,
      entityLabel: record.purchaseOrder.poNo,
    });

    return record;
  }

  private async assertLegacyPurchaseOrderMutationAllowed(
    purchaseOrderId: string,
    allowSourcedAward = false,
  ): Promise<void> {
    if (!this.prismaService.connectionEnabled) {
      const record = (await this.getBucket()).purchaseOrders.find(entry => entry.purchaseOrder.id === purchaseOrderId);
      if (!record) throw new NotFoundException('Purchase order not found');
      assertLegacyPurchaseOrder(record.purchaseOrder);
      return;
    }
    const purchaseOrder = await this.prismaService.procPurchaseOrder.findFirst({
      where: {
        id: purchaseOrderId,
        tenantId: this.tenantContext.getTenantId(),
      },
      select: { sourceDemandGroupId: true, origin: true, status: true },
    });
    if (!purchaseOrder) throw new NotFoundException('Purchase order not found');
    assertLegacyPurchaseOrder(purchaseOrder);
    if (!allowSourcedAward && purchaseOrder.sourceDemandGroupId) {
      throw new ConflictException(
        'Award-backed purchase orders must use the evidence-backed send, amend, confirm, exception, cancel, or logistics actions',
      );
    }
  }

  async updateLineLandedCosts(
    poId: string,
    lineId: string,
    costs: { freightCost?: number | null; customsCost?: number | null; brokerFee?: number | null; otherCost?: number | null },
    actor: AuthUser,
  ): Promise<PurchaseOrderWorkspace> {
    await this.assertLegacyPurchaseOrderMutationAllowed(poId, true);
    // Validate numeric inputs
    for (const [key, val] of Object.entries(costs)) {
      if (val === undefined || val === null) continue;
      if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
        throw new BadRequestException(`${key} must be a non-negative number`);
      }
    }

    const bucket = await this.getBucket();

    // Check if any field was actually provided
    const hasUpdate = costs.freightCost !== undefined || costs.customsCost !== undefined
      || costs.brokerFee !== undefined || costs.otherCost !== undefined;
    if (!hasUpdate) {
      const record = bucket.purchaseOrders.find((r) => r.purchaseOrder.id === poId);
      if (!record) throw new NotFoundException('Purchase order not found');
      return record;
    }

    const record = bucket.purchaseOrders.find((r) => r.purchaseOrder.id === poId);
    if (!record) throw new NotFoundException('Purchase order not found');

    const line = record.lines.find((l) => l.id === lineId);
    if (!line) throw new NotFoundException('Purchase order line not found');

    const currency = record.purchaseOrder.totalAmount.replace(/[\d\s.,]/g, '').trim() || 'USD';
    const fmt = (v: number) => `${currency} ${v.toFixed(2)}`;

    if (costs.freightCost === null) line.freightCost = null;
    else if (costs.freightCost !== undefined) line.freightCost = fmt(costs.freightCost);
    if (costs.customsCost === null) line.customsCost = null;
    else if (costs.customsCost !== undefined) line.customsCost = fmt(costs.customsCost);
    if (costs.brokerFee === null) line.brokerFee = null;
    else if (costs.brokerFee !== undefined) line.brokerFee = fmt(costs.brokerFee);
    if (costs.otherCost === null) line.otherCost = null;
    else if (costs.otherCost !== undefined) line.otherCost = fmt(costs.otherCost);

    // Recalculate landed cost per unit
    const parseAmt = (s: string | null) => s ? Number.parseFloat(s.replace(/[^0-9.]/g, '')) : 0;
    const unitCost = parseAmt(line.unitCost);
    const totalExtra = parseAmt(line.freightCost) + parseAmt(line.customsCost) + parseAmt(line.brokerFee) + parseAmt(line.otherCost);
    const landed = unitCost + (line.quantity > 0 ? totalExtra / line.quantity : 0);
    line.landedCostPerUnit = fmt(landed);

    // Reset landed cost if all extras are null
    if (!line.freightCost && !line.customsCost && !line.brokerFee && !line.otherCost) {
      line.landedCostPerUnit = null;
    }

    record.timeline.unshift({
      at: new Date().toISOString(),
      label: `Landed costs updated for line "${line.requestedText}"`,
      actor: actor.displayName || actor.login,
    });

    void this.persistPurchaseOrder(record);
    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'purchase_order.landed_costs_updated',
      entityType: 'purchase_order',
      entityId: poId,
      entityLabel: record.purchaseOrder.poNo,
      detail: { lineId, ...costs, landedCostPerUnit: line.landedCostPerUnit },
    });

    return record;
  }

  async setLineSubstitution(
    poId: string,
    lineId: string,
    alternativeProductName: string | null,
    actor: AuthUser,
  ): Promise<PurchaseOrderWorkspace> {
    await this.assertLegacyPurchaseOrderMutationAllowed(poId, true);
    if (alternativeProductName !== null && typeof alternativeProductName !== 'string') {
      throw new BadRequestException('alternativeProductName must be a string or null');
    }

    const trimmed = alternativeProductName?.trim().slice(0, 500) || null;
    if (this.prismaService.connectionEnabled) {
      const tenantId = this.tenantContext.getTenantId();
      const event = await this.prismaService.$transaction(async (tx) => {
        if (actor.tenantId !== tenantId) throw new ForbiddenException('Actor tenant does not match active tenant');
        await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${purchaseOrderInboundLockKey(tenantId, poId)}))`);
        const po = await tx.procPurchaseOrder.findFirst({ where: { id: poId, tenantId } });
        if (!po) throw new NotFoundException('Purchase order not found');
        assertLegacyPurchaseOrder(po);
        const lines = Array.isArray(po.linesJson) ? structuredClone(po.linesJson) : [];
        const line = lines.find((value) => value && typeof value === 'object' && !Array.isArray(value) && value.id === lineId);
        if (!line || typeof line !== 'object' || Array.isArray(line)) throw new NotFoundException('Purchase order line not found');
        line.alternativeProductName = trimmed;
        line.isSubstitution = trimmed !== null;
        await checkPurchaseOrder(tx, { ...po, linesJson: lines }, actor, 'substitution');
        const label = trimmed ? `Substitution set: "${line.requestedText}" → "${trimmed}"` : `Substitution removed for "${line.requestedText}"`;
        await tx.procPurchaseOrder.update({ where: { id: poId, tenantId }, data: {
          linesJson: lines as Prisma.InputJsonArray, timelineJson: [
            { at: new Date().toISOString(), label, actor: actor.displayName || actor.login },
            ...(Array.isArray(po.timelineJson) ? po.timelineJson : []),
          ] as Prisma.InputJsonArray,
        } });
        return this.auditService.recordEventDurably({ actorUserId: actor.id, actorLogin: actor.login,
          action: 'purchase_order.line_substitution', entityType: 'purchase_order', entityId: poId,
          entityLabel: po.poNo, detail: { lineId, alternativeProductName: trimmed, isSubstitution: trimmed !== null } }, randomUUID(), tx);
      });
      this.invalidateCurrentTenantBucket();
      this.auditService.rememberEvent(event);
      return this.getPurchaseOrderWorkspace(poId);
    }

    const bucket = await this.getBucket();
    const record = bucket.purchaseOrders.find((r) => r.purchaseOrder.id === poId);
    if (!record) throw new NotFoundException('Purchase order not found');

    const line = record.lines.find((l) => l.id === lineId);
    if (!line) throw new NotFoundException('Purchase order line not found');

    line.alternativeProductName = trimmed;
    line.isSubstitution = line.alternativeProductName !== null;

    record.timeline.unshift({
      at: new Date().toISOString(),
      label: line.isSubstitution
        ? `Substitution set: "${line.requestedText}" → "${line.alternativeProductName}"`
        : `Substitution removed for "${line.requestedText}"`,
      actor: actor.displayName || actor.login,
    });

    void this.persistPurchaseOrder(record);
    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'purchase_order.line_substitution',
      entityType: 'purchase_order',
      entityId: poId,
      entityLabel: record.purchaseOrder.poNo,
      detail: { lineId, alternativeProductName: line.alternativeProductName, isSubstitution: line.isSubstitution },
    });

    return record;
  }

  async createInquiry(
    body: { supplierCompanyName: string; responsibleUser?: string; linkedOrderNo?: string; notes?: string },
    actor: AuthUser,
  ): Promise<SupplierInquiryListItem> {
    const bucket = await this.getBucket();
    const id = randomUUID();
    const inquiryNo = this.nextInquiryNo(bucket.inquiries);
    const tenantId = this.tenantContext.getTenantId();

    const item: SupplierInquiryListItem = {
      id,
      inquiryNo,
      status: 'draft',
      supplierCompanyName: body.supplierCompanyName.trim(),
      linkedOrderNo: body.linkedOrderNo?.trim() ?? '',
      responsibleUser: body.responsibleUser?.trim() || actor.displayName || actor.login,
      requestedAt: new Date().toISOString(),
      linesCount: 0,
    };

    // Persist FIRST (await + throws) so a failed insert surfaces to the user
    // instead of leaving a phantom inquiry that vanishes on restart (BUG-137).
    if (this.prismaService.connectionEnabled) {
      await this.prismaService.procSupplierInquiry.create({
        data: {
          id,
          tenantId,
          inquiryNo,
          status: 'draft',
          supplierCompanyName: item.supplierCompanyName,
          linkedOrderNo: item.linkedOrderNo,
          responsibleUser: item.responsibleUser,
          requestedAt: new Date(),
          linesCount: 0,
        },
      });
    }

    bucket.inquiries.unshift(item);

    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'procurement.inquiry_created',
      entityType: 'supplier_inquiry',
      entityId: id,
      entityLabel: inquiryNo,
      detail: { supplierCompanyName: item.supplierCompanyName },
    });

    void this.handoffsService.createHandoff({
      entityType: 'supplier_inquiry',
      entityId: id,
      entityLabel: inquiryNo,
      fromUserId: actor.id,
      fromUserName: actor.displayName || actor.login,
      toUserName: item.responsibleUser,
    });

    return item;
  }

  async createSupplierOffer(
    data: {
      supplierCompanyName: string;
      inquiryId?: string;
      totalAmount: number;
      currencyCode: string;
      leadTimeDays: number;
      validUntil?: string | null;
      linkedOrderNo?: string;
    },
    actor: AuthUser,
  ): Promise<SupplierOfferComparisonItem> {
    const bucket = await this.getBucket();
    const id = randomUUID();
    const offerNo = this.nextOfferNo(bucket.offers);
    const tenantId = this.tenantContext.getTenantId();

    // If no inquiryId, create an auto-inquiry
    let inquiryId = data.inquiryId;
    if (!inquiryId) {
      const inquiry = await this.createInquiry(
        {
          supplierCompanyName: data.supplierCompanyName,
          responsibleUser: actor.displayName || actor.login,
          linkedOrderNo: data.linkedOrderNo,
        },
        actor,
      );
      inquiryId = inquiry.id;
    }

    const totalFormatted = `${data.currencyCode} ${data.totalAmount.toFixed(2)}`;

    const validUntilDate = data.validUntil ? new Date(data.validUntil) : null;

    const offer: SupplierOfferComparisonItem = {
      id,
      offerNo,
      inquiryId,
      supplierCompanyName: data.supplierCompanyName.trim(),
      status: 'received',
      totalAmount: totalFormatted,
      currencyCode: data.currencyCode,
      leadTimeDays: data.leadTimeDays,
      validUntil: validUntilDate?.toISOString() ?? null,
      linkedOrderNo: data.linkedOrderNo?.trim() ?? '',
    };

    // Persist FIRST (await + throws) so a failed insert surfaces to the user
    // instead of leaving a phantom offer that vanishes on restart (BUG-137).
    if (this.prismaService.connectionEnabled) {
      await this.prismaService.procSupplierOffer.create({
        data: {
          id,
          tenantId,
          offerNo,
          inquiryId,
          supplierCompanyName: offer.supplierCompanyName,
          status: 'received',
          totalAmount: totalFormatted,
          currencyCode: data.currencyCode,
          leadTimeDays: data.leadTimeDays,
          validUntil: validUntilDate,
          linkedOrderNo: offer.linkedOrderNo,
        },
      });
    }

    bucket.offers.unshift(offer);

    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'procurement.offer_created',
      entityType: 'supplier_offer',
      entityId: id,
      entityLabel: offerNo,
      detail: { supplierCompanyName: offer.supplierCompanyName, source: 'email_parsing' },
    });

    return offer;
  }

  async registerShipmentReceipt(
    purchaseOrderId: string,
    quantity: number,
    purchaseOrderLineId: string | null,
    shipmentSummary: {
      id: string;
      shipmentNo: string;
      status: string;
      etaDate: string | null;
      trackingRef: string;
    },
    actor: AuthUser,
  ): Promise<PurchaseOrderWorkspace> {
    await this.assertLegacyPurchaseOrderMutationAllowed(purchaseOrderId, true);
    const purchaseOrder = await this.getPurchaseOrderWorkspace(purchaseOrderId);
    const totalQty = purchaseOrder.lines.reduce(
      (sum, line) => sum + line.quantity,
      0,
    );
    const targetLine =
      purchaseOrder.lines.find((line) => line.id === purchaseOrderLineId) ??
      purchaseOrder.lines[0];

    if (targetLine) {
      targetLine.receivedQty = Math.min(
        targetLine.quantity,
        targetLine.receivedQty + quantity,
      );
    }

    const receivedToDate = purchaseOrder.lines.reduce(
      (sum, line) => sum + line.receivedQty,
      0,
    );

    purchaseOrder.purchaseOrder.status =
      receivedToDate >= totalQty ? 'received' : 'partially_received';
    purchaseOrder.purchaseOrder.nextAction =
      purchaseOrder.purchaseOrder.status === 'received'
        ? 'Complete inbound reconciliation and close supplier follow-up.'
        : 'Await remaining supplier quantity and keep receipt control active.';

    const linkedShipment = purchaseOrder.linkedShipments.find(
      (entry) => entry.id === shipmentSummary.id,
    );

    if (linkedShipment) {
      assertOperationalPurchaseOrder(purchaseOrder.purchaseOrder);
      linkedShipment.status = shipmentSummary.status;
      linkedShipment.etaDate = shipmentSummary.etaDate;
      linkedShipment.trackingRef = shipmentSummary.trackingRef;
    } else {
      purchaseOrder.linkedShipments.unshift(shipmentSummary);
    }

    purchaseOrder.timeline.unshift({
      at: new Date().toISOString(),
      label: `Warehouse receipt posted from ${shipmentSummary.shipmentNo} for ${quantity} units${targetLine ? ` on ${targetLine.id}` : ''}`,
      actor: actor.displayName,
    });

    void this.persistPurchaseOrder(purchaseOrder);

    return purchaseOrder;
  }

  async syncShipmentSummary(
    purchaseOrderId: string,
    shipmentSummary: {
      id: string;
      shipmentNo: string;
      status: string;
      etaDate: string | null;
      trackingRef: string;
    },
  ): Promise<void> {
    // Best-effort cross-service sync (BUG-135 Phase B): callers fire-and-forget
    // this (void), so it must NEVER reject — a missing PO/link is a silent no-op,
    // and a bucket-load failure is caught+logged rather than surfacing as an
    // unhandled rejection (the prior sync version read an already-loaded array
    // and could not hit the DB).
    try {
      const bucket = await this.getBucket();
      const purchaseOrder = bucket.purchaseOrders.find(
        (entry) => entry.purchaseOrder.id === purchaseOrderId,
      );
      const linkedShipment = purchaseOrder?.linkedShipments.find(
        (entry) => entry.id === shipmentSummary.id,
      );

      if (!purchaseOrder || !linkedShipment) {
        return;
      }

      assertOperationalPurchaseOrder(purchaseOrder.purchaseOrder);
      if (purchaseOrder.purchaseOrder.status === 'cancelled') return;
      if (purchaseOrder.purchaseOrder.origin && purchaseOrder.purchaseOrder.origin !== 'sourced') {
        this.invalidateCurrentTenantBucket();
        return; // normalized logistics owns the external projection, never a stale legacy write
      }
      linkedShipment.status = shipmentSummary.status;
      linkedShipment.etaDate = shipmentSummary.etaDate;
      linkedShipment.trackingRef = shipmentSummary.trackingRef;
      await this.persistPurchaseOrder(purchaseOrder);
    } catch (err) {
      this.logger.error(
        `syncShipmentSummary failed for PO ${purchaseOrderId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async buildUnsourcedDemand(): Promise<UnsourcedDemandItem[]> {
    if (this.prismaService.connectionEnabled) {
      const groups = await this.prismaService.procDemandGroup.findMany({
        where: {
          tenantId: this.tenantContext.getTenantId(),
          sourceSalesOrderId: { not: null },
          sourceSalesOrder: { status: 'confirmed', origin: { not: 'external_history' } },
          status: { in: ['open', 'awarded'] },
        },
        select: {
          id: true,
          sourceSalesOrderId: true,
          sourceSalesOrderNoSnapshot: true,
          sourceSalesOrder: { select: { status: true } },
          items: {
            select: {
              id: true,
              sourceId: true,
              productId: true,
              description: true,
              needQty: true,
              awardedQty: true,
              uom: true,
            },
            orderBy: { createdAt: 'asc' },
          },
        },
        orderBy: { createdAt: 'asc' },
      });
      return groups.flatMap((group) => {
        if (!group.sourceSalesOrderId || !group.sourceSalesOrderNoSnapshot) {
          return [];
        }
        return group.items.flatMap((item) => {
          if (!item.sourceId) return [];
          const needQty = item.needQty.toNumber();
          const procuredQty = item.awardedQty.toNumber();
          const openQty = Math.max(0, needQty - procuredQty);
          if (openQty <= 0) return [];
          return [
            {
              demandGroupId: group.id,
              demandItemId: item.id,
              salesOrderId: group.sourceSalesOrderId!,
              salesOrderNo: group.sourceSalesOrderNoSnapshot!,
              salesOrderLineId: item.sourceId,
              productId: item.productId,
              productName: item.description,
              requestedText: item.description,
              openQty,
              procuredQty,
              uom: item.uom,
            },
          ];
        });
      });
    }

    const orders = (await this.salesOrdersService.listSalesOrders()).filter(
      (order) =>
        !isHistoricalSalesOrder(order) &&
        order.status !== 'draft' &&
        order.status !== 'cancelled' &&
        order.status !== 'completed' &&
        order.status !== 'closed',
    );
    const result: UnsourcedDemandItem[] = [];
    for (const order of orders) {
      const workspace = await this.salesOrdersService.getSalesOrderWorkspace(
        order.id,
      );

      const items = workspace.lines
        .filter((line) => line.openQty > line.reservedQty + line.procuredQty)
        .map((line) => ({
          demandGroupId: '',
          demandItemId: '',
          salesOrderId: workspace.order.id,
          salesOrderNo: workspace.order.orderNo,
          salesOrderLineId: line.id,
          productId: line.productId ?? null,
          productName: line.productName,
          requestedText: line.requestedText,
          openQty: line.openQty,
          procuredQty: line.procuredQty,
          uom: line.uom,
        }));
      result.push(...items);
    }
    return result;
  }

  private estimateUnitCost(totalAmount: string, quantity: number): string {
    const numeric = Number.parseFloat(totalAmount.replace(/[A-Z\s]/g, ''));
    const unitCost = quantity > 0 ? numeric / quantity : numeric;

    return `USD ${unitCost.toFixed(2)}`;
  }

  async seedIfNeeded(force = false): Promise<void> {
    const tenantId = this.tenantContext.getTenantId();
    if (
      (await this.prismaService.procSupplierInquiry.count()) === 0 &&
      process.env.DATABASE_BASELINE_SEED !== 'false'
    ) {
      for (const entry of DEFAULT_SUPPLIER_INQUIRIES) {
        await this.prismaService.procSupplierInquiry.upsert({
          where: { id: entry.id },
          update: {
            inquiryNo: entry.inquiryNo,
            status: entry.status,
            supplierCompanyName: entry.supplierCompanyName,
            linkedOrderNo: entry.linkedOrderNo,
            responsibleUser: entry.responsibleUser,
            requestedAt: new Date(entry.requestedAt),
            linesCount: entry.linesCount,
          },
          create: {
            id: entry.id,
            tenantId,
            inquiryNo: entry.inquiryNo,
            status: entry.status,
            supplierCompanyName: entry.supplierCompanyName,
            linkedOrderNo: entry.linkedOrderNo,
            responsibleUser: entry.responsibleUser,
            requestedAt: new Date(entry.requestedAt),
            linesCount: entry.linesCount,
          },
        });
      }
    }

    if (
      (await this.prismaService.procSupplierOffer.count()) === 0 &&
      process.env.DATABASE_BASELINE_SEED !== 'false'
    ) {
      for (const entry of DEFAULT_OFFERS) {
        const validUntil = entry.validUntil
          ? new Date(entry.validUntil)
          : null;
        await this.prismaService.procSupplierOffer.upsert({
          where: { id: entry.id },
          update: { ...entry, validUntil },
          create: { ...entry, validUntil, tenantId },
        });
      }
    }

    if (
      (await this.prismaService.procPurchaseOrder.count()) === 0 &&
      process.env.DATABASE_BASELINE_SEED !== 'false'
    ) {
      for (const entry of DEFAULT_PURCHASE_ORDERS) {
        await this.prismaService.procPurchaseOrder.upsert({
          where: { id: entry.purchaseOrder.id },
          update: {
            poNo: entry.purchaseOrder.poNo,
            status: entry.purchaseOrder.status,
            supplierCompanyName: entry.purchaseOrder.supplierCompanyName,
            responsibleUser: entry.purchaseOrder.responsibleUser,
            linkedOrderNo: entry.purchaseOrder.linkedOrderNo,
            totalAmount: entry.purchaseOrder.totalAmount,
            etaDate: entry.purchaseOrder.etaDate,
            paymentTerms: entry.purchaseOrder.paymentTerms,
            incoterm: entry.purchaseOrder.incoterm,
            nextAction: entry.purchaseOrder.nextAction,
            sourceOfferId: entry.sourceOffer?.id,
            linesJson: entry.lines as unknown as Prisma.InputJsonValue,
            linkedSalesOrderJson:
              entry.linkedSalesOrder as unknown as Prisma.InputJsonValue,
            sourceOfferJson:
              entry.sourceOffer as unknown as Prisma.InputJsonValue,
            linkedShipmentsJson:
              entry.linkedShipments as unknown as Prisma.InputJsonValue,
            timelineJson: entry.timeline as Prisma.InputJsonValue,
          },
          create: {
            id: entry.purchaseOrder.id,
            tenantId,
            poNo: entry.purchaseOrder.poNo,
            status: entry.purchaseOrder.status,
            supplierCompanyName: entry.purchaseOrder.supplierCompanyName,
            responsibleUser: entry.purchaseOrder.responsibleUser,
            linkedOrderNo: entry.purchaseOrder.linkedOrderNo,
            totalAmount: entry.purchaseOrder.totalAmount,
            etaDate: entry.purchaseOrder.etaDate,
            paymentTerms: entry.purchaseOrder.paymentTerms,
            incoterm: entry.purchaseOrder.incoterm,
            nextAction: entry.purchaseOrder.nextAction,
            sourceOfferId: entry.sourceOffer?.id,
            linesJson: entry.lines as unknown as Prisma.InputJsonValue,
            linkedSalesOrderJson:
              entry.linkedSalesOrder as unknown as Prisma.InputJsonValue,
            sourceOfferJson:
              entry.sourceOffer as unknown as Prisma.InputJsonValue,
            linkedShipmentsJson:
              entry.linkedShipments as unknown as Prisma.InputJsonValue,
            timelineJson: entry.timeline as Prisma.InputJsonValue,
          },
        });
      }
    }
  }

  async clearSeedData(): Promise<void> {
    const poIds = DEFAULT_PURCHASE_ORDERS.map((e) => e.purchaseOrder.id);
    await this.prismaService.procPurchaseOrder.deleteMany({ where: { id: { in: poIds } } });
    const offerIds = DEFAULT_OFFERS.map((e) => e.id);
    await this.prismaService.procSupplierOffer.deleteMany({ where: { id: { in: offerIds } } });
    const inquiryIds = DEFAULT_SUPPLIER_INQUIRIES.map((e) => e.id);
    await this.prismaService.procSupplierInquiry.deleteMany({ where: { id: { in: inquiryIds } } });
    // Reload the current tenant's bucket via the shared helper (catch-on-failure
    // so a rejected reload is not left cached) and AWAIT it so callers see a fresh
    // cache when clearSeedData resolves — after ALL deletes (the original reloaded
    // before the inquiry delete; ordering corrected here so the reload reflects it).
    await this.loadBucket(this.tenantContext.getTenantId());
  }

  /** Reload the current tenant's in-memory bucket from the DB. */
  async reloadFromDb(): Promise<void> {
    await this.loadBucket(this.tenantContext.getTenantId());
  }

  private nextInquiryNo(inquiries: SupplierInquiryListItem[]): string {
    const year = new Date().getFullYear();
    const prefix = `INQ-${year}-`;
    let max = 0;
    for (const inq of inquiries) {
      if (inq.inquiryNo.startsWith(prefix)) {
        const n = parseInt(inq.inquiryNo.slice(prefix.length), 10);
        if (n > max) max = n;
      }
    }
    return `${prefix}${String(max + 1).padStart(4, '0')}`;
  }

  private nextOfferNo(offers: SupplierOfferComparisonItem[]): string {
    const year = new Date().getFullYear();
    const prefix = `OFF-${year}-`;
    let max = 0;
    for (const offer of offers) {
      if (offer.offerNo.startsWith(prefix)) {
        const n = parseInt(offer.offerNo.slice(prefix.length), 10);
        if (n > max) max = n;
      }
    }
    return `${prefix}${String(max + 1).padStart(4, '0')}`;
  }

  // Max-based per-tenant PO numbering (BUG-138) — replaces array-length+hardcoded
  // year, which reused numbers after deletes/restart and raced under concurrency.
  private nextPoNo(purchaseOrders: PurchaseOrderRecord[]): string {
    const year = new Date().getFullYear();
    const prefix = `PO-${year}-`;
    let max = 0;
    for (const po of purchaseOrders) {
      if (po.purchaseOrder.poNo.startsWith(prefix)) {
        const n = parseInt(po.purchaseOrder.poNo.slice(prefix.length), 10);
        if (n > max) max = n;
      }
    }
    return `${prefix}${String(max + 1).padStart(4, '0')}`;
  }

  private async loadFromPrisma(): Promise<ProcurementBucket> {
    const tenantId = this.tenantContext.getTenantId();
    const [inquiries, offers, purchaseOrders] = await Promise.all([
      this.prismaService.procSupplierInquiry.findMany({
        where: { tenantId },
        orderBy: { inquiryNo: 'desc' },
      }),
      this.prismaService.procSupplierOffer.findMany({
        where: { tenantId },
        orderBy: { offerNo: 'desc' },
      }),
      this.prismaService.procPurchaseOrder.findMany({
        include: { lines: { orderBy: { createdAt: 'asc' } } },
        where: { tenantId },
        orderBy: { poNo: 'desc' },
      }),
    ]);

    const mappedInquiries: SupplierInquiryListItem[] = inquiries.map((entry) => ({
      id: entry.id,
      inquiryNo: entry.inquiryNo,
      status: entry.status as SupplierInquiryListItem['status'],
      supplierCompanyName: entry.supplierCompanyName,
      linkedOrderNo: entry.linkedOrderNo,
      responsibleUser: entry.responsibleUser,
      requestedAt: entry.requestedAt.toISOString(),
      linesCount: entry.linesCount,
    }));

    const mappedOffers: SupplierOfferComparisonItem[] = offers.map((entry) => ({
      id: entry.id,
      offerNo: entry.offerNo,
      inquiryId: entry.inquiryId,
      supplierCompanyName: entry.supplierCompanyName,
      status: entry.status as SupplierOfferComparisonItem['status'],
      totalAmount: entry.totalAmount,
      currencyCode: entry.currencyCode,
      leadTimeDays: entry.leadTimeDays,
      validUntil: entry.validUntil?.toISOString() ?? null,
      linkedOrderNo: entry.linkedOrderNo,
    }));

    const mappedPurchaseOrders: PurchaseOrderRecord[] = purchaseOrders.map((entry) => ({
      purchaseOrder: {
        id: entry.id,
        poNo: entry.poNo,
        externalSource: entry.externalSourceReference ? { reference: entry.externalSourceReference,
          issuedAt: entry.externalSourceIssuedAt, snapshot: entry.externalSourceJson } : null,
        origin: (entry.origin ?? 'sourced') as PurchaseOrderOrigin,
        status:
          entry.status as PurchaseOrderWorkspace['purchaseOrder']['status'],
        supplierCompanyName: entry.supplierCompanyName,
        responsibleUser: entry.responsibleUser,
        linkedOrderNo: entry.linkedOrderNo,
        totalAmount: entry.totalAmount,
        currencyCode: entry.currencyCode,
        revision: entry.revision,
        etaDate: entry.etaDate,
        sentAt: entry.sentAt?.toISOString() ?? null,
        supplierConfirmedAt: entry.supplierConfirmedAt?.toISOString() ?? null,
        expectedShipDate: entry.expectedShipDate ?? null,
        supplierException: entry.supplierExceptionJson
          ? (entry.supplierExceptionJson as unknown as PurchaseOrderWorkspace['purchaseOrder']['supplierException'])
          : null,
        paymentTerms: entry.paymentTerms,
        incoterm: entry.incoterm,
        nextAction: entry.nextAction,
      },
      lines: (entry.origin && entry.origin !== 'sourced' ? (entry.lines ?? []).map(line => ({
        id: line.id, requestedText: line.description, productName: line.productId ? line.description : null,
        productId: line.productId, quantity: line.quantity.toNumber(), receivedQty: line.receivedQty.toNumber(),
        confirmedQty: line.confirmedQty.toNumber(), uom: line.uom,
        unitCost: line.currencyCode + ' ' + line.unitCost.toString(), lineTotal: line.currencyCode + ' ' + line.lineTotal.toString(),
        demandAwardId: line.demandAwardId, demandItemId: line.demandItemId, sourceOfferLineId: line.sourceOfferLineId,
        sourceSalesOrderLineId: line.sourceSalesOrderLineId,
      })) as PurchaseOrderWorkspace['lines'] : entry.linesJson as PurchaseOrderWorkspace['lines']).map(l => ({
        ...l,
        freightCost: l.freightCost ?? null,
        customsCost: l.customsCost ?? null,
        brokerFee: l.brokerFee ?? null,
        otherCost: l.otherCost ?? null,
        landedCostPerUnit: l.landedCostPerUnit ?? null,
        moq: l.moq ?? null,
        moqWarning: l.moqWarning ?? null,
        alternativeProductName: l.alternativeProductName ?? null,
        isSubstitution: l.isSubstitution ?? false,
      })),
      linkedSalesOrder:
        entry.origin && entry.origin !== 'sourced' ? null : entry.linkedSalesOrderJson as PurchaseOrderWorkspace['linkedSalesOrder'],
      sourceOffers: entry.origin && entry.origin !== 'sourced' ? [] : undefined,
      sourceOffer:
        entry.origin && entry.origin !== 'sourced' ? null : entry.sourceOfferJson as PurchaseOrderWorkspace['sourceOffer'],
      linkedShipments:
        entry.linkedShipmentsJson as unknown as PurchaseOrderWorkspace['linkedShipments'],
      timeline: entry.timelineJson as PurchaseOrderWorkspace['timeline'],
    }));

    return {
      inquiries: mappedInquiries,
      offers: mappedOffers,
      purchaseOrders: mappedPurchaseOrders,
    };
  }

  // BUG-168: client-injectable offer-status write. Accepts the root PrismaService
  // or an interactive-transaction client so the offer status change can commit in
  // the SAME transaction as the purchase order it spawned (createPurchaseOrderFromOffer).
  // Returns the number of rows written (updateMany count). The offer→PO
  // conversion uses it to detect a silent no-op (count 0 → the offer is missing
  // for this tenant) and roll the transaction back rather than commit a PO whose
  // source offer was never marked selected (BUG-168).
  private async writeOfferStatusWith(
    client: Prisma.TransactionClient,
    offerId: string,
    status: string,
  ): Promise<number> {
    if (!this.prismaService.connectionEnabled) {
      return 1;
    }
    const tenantId = this.tenantContext.getTenantId();
    const res = await client.procSupplierOffer.updateMany({
      where: { id: offerId, tenantId },
      data: { status },
    });
    return res.count;
  }

  // Fire-and-forget-safe wrapper used by UPDATE paths: swallows + logs so a
  // failed background persist never rejects. The CREATE path
  // (createPurchaseOrderFromOffer) calls writePurchaseOrder() directly and
  // AWAITs it, so a failed insert surfaces instead of a phantom PO (BUG-137).
  private async persistPurchaseOrder(
    record: PurchaseOrderRecord,
  ): Promise<void> {
    try {
      await this.writePurchaseOrder(record);
    } catch (err) {
      this.logger.error(`Failed to persist purchase order ${record.purchaseOrder.poNo}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async writePurchaseOrder(
    record: PurchaseOrderRecord,
  ): Promise<void> {
    await this.writePurchaseOrderWith(this.prismaService, record);
  }

  // BUG-168: client-injectable core write. Accepts the root PrismaService or an
  // interactive-transaction client so the PO insert can commit atomically with
  // the source-offer status change (createPurchaseOrderFromOffer).
  private async writePurchaseOrderWith(
    client: Prisma.TransactionClient,
    record: PurchaseOrderRecord,
  ): Promise<void> {
    if (!this.prismaService.connectionEnabled) {
      return;
    }

    assertOperationalPurchaseOrder(record.purchaseOrder);
    const commonFields = {
      origin: record.purchaseOrder.origin ?? 'sourced',
      status: record.purchaseOrder.status,
      totalAmount: record.purchaseOrder.totalAmount,
      etaDate: record.purchaseOrder.etaDate,
      supplierConfirmedAt: record.purchaseOrder.supplierConfirmedAt ? new Date(record.purchaseOrder.supplierConfirmedAt) : null,
      expectedShipDate: record.purchaseOrder.expectedShipDate ?? null,
      paymentTerms: record.purchaseOrder.paymentTerms,
      incoterm: record.purchaseOrder.incoterm,
      nextAction: record.purchaseOrder.nextAction,
      linesJson: record.lines as unknown as Prisma.InputJsonValue,
      linkedSalesOrderJson:
        (record.linkedSalesOrder ?? Prisma.JsonNull) as Prisma.InputJsonValue,
      sourceOfferJson: (record.sourceOffer ?? Prisma.JsonNull) as Prisma.InputJsonValue,
      linkedShipmentsJson:
        record.linkedShipments as unknown as Prisma.InputJsonValue,
      timelineJson: record.timeline as Prisma.InputJsonValue,
    };

    const tenantId = this.tenantContext.getTenantId();
    const existing = await client.procPurchaseOrder.findUnique({
      where: { id: record.purchaseOrder.id },
      select: { id: true },
    });
    if (existing) {
      // A delayed legacy shipment callback can still hold a pre-cancellation
      // snapshot. Fence status changes while allowing metadata on a cancelled PO.
      const result = await client.procPurchaseOrder.updateMany({
        where: {
          id: record.purchaseOrder.id,
          tenantId,
          status: commonFields.status === 'cancelled' ? 'cancelled' : { not: 'cancelled' },
        },
        data: commonFields,
      });
      if (result.count === 0) this.invalidateCurrentTenantBucket();
    } else {
      assertLegacyPurchaseOrder(record.purchaseOrder);
      await client.procPurchaseOrder.create({
        data: {
          id: record.purchaseOrder.id,
          tenantId,
          poNo: record.purchaseOrder.poNo,
          supplierCompanyName: record.purchaseOrder.supplierCompanyName,
          responsibleUser: record.purchaseOrder.responsibleUser,
          linkedOrderNo: record.purchaseOrder.linkedOrderNo,
          sourceOfferId: record.sourceOffer?.id,
          ...commonFields,
        },
      });
    }
  }
}
