import { externalInboundSourceView, inboundSourceRecord } from './external-inbound-source-view';
import { byRevision, consumeQualityRelease, fingerprint, lockQualityOrder, lockQualityShipment,requireLegacyIssueIdentity } from './delivery-quality-controls';
import type { CommitmentLine } from '../sales-orders/delivery-performance';
import { assertLegacyPurchaseOrder, assertOperationalPurchaseOrder, assertOperationalShipment, type PurchaseOrderOrigin } from '../procurement/purchase-order-origin';
import { assertExecutableSalesOrder, assertOperationalSalesOrder } from '../sales-orders/sales-order-history';
import { createHash, randomUUID } from 'node:crypto';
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
import { Prisma, type LogShipment } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { CompaniesService } from '../companies/companies.service';
import { ProcurementService } from '../procurement/procurement.service';
import { purchaseOrderInboundLockKey } from '../procurement/purchase-order-inbound-lock';
import { ProductsService } from '../products/products.service';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import { AuditService } from '../users/audit.service';
import { AlertsService } from '../alerts/alerts.service';
import { MessengerService } from '../messenger/messenger.service';
import { TenantContextService } from '../common/tenant-context.service';
import { stableStringify } from '../common/idempotency.service';
import { OutboundEmailGatewayService } from '../email/outbound-email-gateway.service';
import {
  classifyOutboundEmailError,
  type OutboundEmailIdentity,
  type OutboundEmailSendEvidence,
} from '../email/outbound-email.types';
import {
  cloneDefaultShipments,
  DEFAULT_SHIPMENTS,
  type ShipmentRecord,
} from './logistics.seed';
import { ShipmentWorkspaceBuilder } from './shipment-workspace-builder.service';
import { SHIPMENT_EXECUTION_STATUSES } from './logistics.types';
import type {
  PackagingUnit,
  RegisterShipmentExecutionRequest,
  ScanShipmentReceiptRequest,
  ScanShipmentReceiptResult,
  ShipmentListItem,
  ShipmentStatus,
  ShipmentWorkspace,
  UpdateShipmentLoadBucketRequest,
  UpdateShipmentLoadHoldRequest,
  UpdateShipmentLoadPriorityRequest,
  UpdateShipmentStatusRequest,
} from './logistics.types';

// BUG-149: server-side state machine for the manual shipment status endpoint.
// Forward progress through the pipeline plus the in_customs branch; terminal
// 'closed' allows no further change. (Internal dispatch/receive/deliver flows set
// status through their own logic, not this manual endpoint.)
const SHIPMENT_TRANSITIONS: Record<ShipmentStatus, ShipmentStatus[]> = {
  historical_executed: [],
  planned: ['packed', 'dispatched', 'closed'],
  packed: ['dispatched', 'closed'],
  dispatched: ['in_transit', 'in_customs', 'delivered_to_warehouse', 'closed'],
  in_transit: [
    'in_customs',
    'delivered_to_warehouse',
    'partially_delivered_to_customer',
    'delivered_to_customer',
    'closed',
  ],
  in_customs: [
    'in_transit',
    'delivered_to_warehouse',
    'partially_delivered_to_customer',
    'delivered_to_customer',
    'closed',
  ],
  delivered_to_warehouse: [
    'partially_delivered_to_customer',
    'delivered_to_customer',
    'closed',
  ],
  partially_delivered_to_customer: ['delivered_to_customer', 'closed'],
  delivered_to_customer: ['closed'],
  closed: [],
};

type ShipmentNotificationState =
  | 'sent'
  | 'failed_before_submission'
  | 'outcome_unknown';

export interface ShipmentNotificationResult {
  platform: string;
  externalId: string;
  ok: boolean;
  state: ShipmentNotificationState;
  error?: string;
  rfcMessageId?: string;
}

@Injectable()
export class LogisticsService implements OnModuleInit {
  private readonly logger = new Logger(LogisticsService.name);
  // Per-tenant in-memory store (BUG-135 Phase B): one bucket per tenantId so a
  // tenant's shipment lookups only ever see its own records — fixing the
  // cross-tenant read leak that the single shared array + cachedTenantId allowed.
  // Stores the load PROMISE of HYDRATED shipments so concurrent cold loads for the
  // same tenant share one load and a rejected load is never left cached. Mirrors
  // ClaimsService.
  private shipmentsByTenant = new Map<string, Promise<ShipmentRecord[]>>();
  private readonly legacyShipmentMutationQueues = new Map<string, Promise<void>>();
  private readonly memoryNotificationReservations = new Map<
    string,
    {
      requestHash: string;
      activeScopeKey: string;
      rfcMessageId: string;
      state: 'reserved' | 'submitting' | ShipmentNotificationState;
      result?: ShipmentNotificationResult;
    }
  >();
  private readonly memoryNonEmailDeliveries = new Map<string, {
    tenantId: string;
    shipmentId: string;
    actorUserId: string;
    idempotencyKeyHash: string;
    requestHash: string;
    channelId: string;
    platform: string;
    recipient: string;
    activeScopeKey: string | null;
    state: string;
    errorCode: string | null;
  }>();

  constructor(
    private readonly workspaceBuilder: ShipmentWorkspaceBuilder,
    private readonly procurementService: ProcurementService,
    private readonly salesOrdersService: SalesOrdersService,
    private readonly productsService: ProductsService,
    private readonly companiesService: CompaniesService,
    @Inject(forwardRef(() => InventoryService))
    private readonly inventoryService: InventoryService,
    private readonly prismaService: PrismaService,
    private readonly auditService: AuditService,
    @Inject(forwardRef(() => AlertsService))
    private readonly alertsService: AlertsService,
    private readonly messengerService: MessengerService,
    private readonly tenantContext: TenantContextService,
    private readonly outboundEmail: OutboundEmailGatewayService,
  ) {}

  async onModuleInit(): Promise<void> {
    const isConnected = await this.prismaService.connectIfConfigured();

    if (!isConnected) {
      return;
    }

    await this.seedIfNeeded();
    // Buckets load lazily per tenant via getShipments(); the startup alert sweep
    // runs for the startup-context tenant, as before.
    await this.raiseShipmentAlerts();
  }

  /**
   * The current tenant's shipment bucket (hydrated), loaded from the DB on first
   * access. Every read AND write goes through this, so all access is scoped to the
   * requesting tenant and never sees/mutates another tenant's shipment.
   */
  private getShipments(): Promise<ShipmentRecord[]> {
    const tid = this.tenantContext.getTenantId();
    return this.shipmentsByTenant.get(tid) ?? this.loadBucket(tid);
  }

  invalidateTenantCache(): void {
    this.shipmentsByTenant.delete(this.tenantContext.getTenantId());
  }

  /**
   * Loads a tenant's bucket, hydrates every shipment, and caches the load PROMISE
   * — set synchronously before any await so concurrent cold callers share one
   * load, and dropped on failure so a rejected load is never left cached.
   */
  private loadBucket(tid: string): Promise<ShipmentRecord[]> {
    const bucket = (this.prismaService.connectionEnabled
      ? this.loadFromPrisma()
      : Promise.resolve(cloneDefaultShipments())
    )
      .then((rows) =>
        rows.map((entry) => this.workspaceBuilder.hydrateShipmentWorkspace(entry)),
      )
      .catch((err) => {
        this.shipmentsByTenant.delete(tid);
        throw err;
      });
    this.shipmentsByTenant.set(tid, bucket);
    return bucket;
  }

  private async raiseShipmentAlerts(): Promise<void> {
    const now = new Date();
    const deliveredStatuses: ShipmentStatus[] = [
      'delivered_to_warehouse',
      'delivered_to_customer',
      'closed',
    ];

    const shipments = await this.getShipments();
    for (const { shipment } of shipments) {
      if (shipment.origin === 'external_history' || shipment.status === 'historical_executed') continue;
      if (!deliveredStatuses.includes(shipment.status)) {
        // Check for shipment delay
        if (shipment.linkedSalesOrderNo && shipment.etaDate) {
          const eta = new Date(shipment.etaDate);
          if (eta < now) {
            await this.alertsService.createAlert({
              severity: 'attention',
              category: 'shipment_delay',
              title: `Задержка отгрузки: ${shipment.shipmentNo}`,
              detail: `Плановая дата доставки ${shipment.etaDate} прошла. Заказ: ${shipment.linkedSalesOrderNo}.`,
              dueAt: shipment.etaDate,
              entityType: 'shipment',
              entityId: shipment.id,
              entityLabel: shipment.shipmentNo,
            });
          }
        }
      } else {
        // Delivered — check for missing critical documents
        if (!this.prismaService.connectionEnabled) {
          continue;
        }

        try {
          const docs = await this.prismaService.docLinkedDocument.findMany({
            where: {
              entityType: 'shipment',
              entityId: shipment.id,
              documentType: { in: ['invoice', 'bill_of_lading'] },
            },
          });

          if (docs.length === 0) {
            await this.alertsService.createAlert({
              severity: 'attention',
              category: 'incomplete_shipment_docs',
              title: `Нет документов по отгрузке: ${shipment.shipmentNo}`,
              detail: `Доставлено, но не прикреплён invoice или bill of lading.`,
              entityType: 'shipment',
              entityId: shipment.id,
              entityLabel: shipment.shipmentNo,
            });
          }
        } catch (err) {
          this.logger.warn(`Failed to check docs for shipment ${shipment.id}: ${String(err)}`);
        }
      }
    }
  }

  async listShipments(
    query?: string,
    direction?: 'incoming' | 'outgoing',
    companyId?: string,
    actor?: AuthUser,
  ): Promise<ShipmentListItem[]> {
    const shipments = await this.getShipments();
    const normalizedQuery = query?.trim().toLowerCase();

    let companyDisplayName: string | null = null;
    let matchingSalesOrderIds: Set<string> | null = null;
    if (companyId) {
      try {
        const ws = await this.companiesService.getCompanyWorkspace(companyId);
        companyDisplayName = ws.company.displayName;
      } catch {
        return [];
      }

      // Pre-resolve sales-order → company membership BEFORE the synchronous
      // filter: getCompanyIdForOrder is now async (per-tenant bucket, BUG-135
      // Phase B), so it can't be called from inside .filter(). Resolve every
      // linked SO id once into a Set the filter consults synchronously.
      const soIds = Array.from(
        new Set(
          shipments
            .map((entry) => entry.linkedSalesOrder?.id)
            .filter((id): id is string => !!id),
        ),
      );
      const pairs = await Promise.all(
        soIds.map(
          async (id) =>
            [id, await this.salesOrdersService.getCompanyIdForOrder(id)] as const,
        ),
      );
      matchingSalesOrderIds = new Set(
        pairs.filter(([, cid]) => cid === companyId).map(([id]) => id),
      );
    }

    return shipments
      .filter((entry) => {
        const { shipment, loads } = entry;
        if (direction === 'incoming' && !shipment.linkedPurchaseOrderNo) return false;
        if (direction === 'outgoing' && !shipment.linkedSalesOrderNo) return false;

        if (companyId) {
          const matchesSO =
            !!entry.linkedSalesOrder?.id &&
            !!matchingSalesOrderIds?.has(entry.linkedSalesOrder.id);
          const matchesPO =
            !!companyDisplayName &&
            entry.linkedPurchaseOrder?.supplierCompanyName === companyDisplayName;
          if (!matchesSO && !matchesPO) return false;
        }

        if (!normalizedQuery) {
          return true;
        }

        return [
          shipment.shipmentNo,
          shipment.routeLabel,
          shipment.linkedPurchaseOrderNo ?? '',
          shipment.linkedSalesOrderNo ?? '',
          shipment.trackingRef,
          ...loads.map((load) => load.description),
        ]
          .join(' ')
          .toLowerCase()
          .includes(normalizedQuery);
      })
      .map(({ shipment }) => ({...shipment, externalSource: externalInboundSourceView(shipment.externalSource, actor)}));
  }

  async getShipmentWorkspace(shipmentId: string, actor?: AuthUser): Promise<ShipmentWorkspace> {
    const shipments = await this.getShipments();
    const shipment = shipments.find(
      (entry) => entry.shipment.id === shipmentId,
    );

    if (!shipment) {
      throw new NotFoundException('Shipment not found');
    }

    if (shipment.linkedSalesOrder) {
      const source = await this.salesOrdersService.getSalesOrderWorkspace(shipment.linkedSalesOrder.id);
      assertOperationalSalesOrder(source.order);
    }
    const workspace = this.workspaceBuilder.hydrateShipmentWorkspace(shipment);
    return {...workspace, shipment: {...workspace.shipment, externalSource: externalInboundSourceView(workspace.shipment.externalSource, actor)}};
  }

  async createShipment(
    req: {
      direction: 'incoming' | 'outgoing';
      linkedPurchaseOrderId?: string;
      linkedSalesOrderId?: string;
      routeLabel?: string;
      logisticsOwner?: string;
      carrierName?: string;
      trackingRef?: string;
      etaDate?: string;
      fromLocation?: string;
      toLocation?: string;
      mode?: string;
    },
    actor: AuthUser,
  ): Promise<ShipmentWorkspace> {
    if (req.direction !== 'incoming' && req.direction !== 'outgoing') {
      throw new BadRequestException('direction must be "incoming" or "outgoing"');
    }

    let linkedPurchaseOrder: ShipmentRecord['linkedPurchaseOrder'] = null;
    let linkedSalesOrder: ShipmentRecord['linkedSalesOrder'] = null;
    let derivedFrom = req.fromLocation?.trim() ?? '';
    let derivedTo = req.toLocation?.trim() ?? '';

    if (req.direction === 'incoming') {
      if (!req.linkedPurchaseOrderId) {
        throw new BadRequestException('linkedPurchaseOrderId is required for incoming shipment');
      }
      const po = await this.procurementService.getPurchaseOrderWorkspace(req.linkedPurchaseOrderId);
      assertLegacyPurchaseOrder(po.purchaseOrder);
      if (po.linkedSalesOrder) {
        const source = await this.salesOrdersService.getSalesOrderWorkspace(po.linkedSalesOrder.id);
        assertExecutableSalesOrder(source.order);
      }
      linkedPurchaseOrder = {
        id: po.purchaseOrder.id,
        poNo: po.purchaseOrder.poNo,
        status: po.purchaseOrder.status,
        supplierCompanyName: po.purchaseOrder.supplierCompanyName,
      };
      if (!derivedFrom) derivedFrom = po.purchaseOrder.supplierCompanyName;
      if (!derivedTo) derivedTo = 'Tenant warehouse';
    } else {
      if (!req.linkedSalesOrderId) {
        throw new BadRequestException('linkedSalesOrderId is required for outgoing shipment');
      }
      const so = await this.salesOrdersService.getSalesOrderWorkspace(req.linkedSalesOrderId);
      assertExecutableSalesOrder(so.order);
      linkedSalesOrder = {
        id: so.order.id,
        orderNo: so.order.orderNo,
        status: so.order.status,
        customerCompanyName: so.order.customerCompanyName,
      };
      if (!derivedFrom) derivedFrom = 'Tenant warehouse';
      if (!derivedTo) derivedTo = so.order.participants?.shipTo.name ?? so.order.customerCompanyName;
    }

    const shipments = await this.getShipments();
    const shipmentNo = this.nextShipmentNo(shipments);
    const createdAtIso = new Date().toISOString();
    const routeLabel = req.routeLabel?.trim() || `${derivedFrom} → ${derivedTo}`;

    const record: ShipmentRecord = {
      shipment: {
        id: randomUUID(),
        shipmentNo,
        status: 'planned',
        routeLabel,
        logisticsOwner: req.logisticsOwner?.trim() || actor.displayName,
        linkedPurchaseOrderNo: linkedPurchaseOrder?.poNo ?? null,
        linkedSalesOrderNo: linkedSalesOrder?.orderNo ?? null,
        etaDate: req.etaDate?.trim() || null,
        trackingRef: req.trackingRef?.trim() || '',
        mode: req.mode?.trim() || 'road',
        carrierName: req.carrierName?.trim() || '',
        fromLocation: derivedFrom,
        toLocation: derivedTo,
        customsState: '',
        completionSummary: 'Shipment planned, awaiting dispatch.',
        nextAction: 'Dispatch when goods are ready.',
        billOfLadingNo: null,
        vesselName: null,
        voyageNo: null,
        portOfLoading: null,
        portOfDischarge: null,
        containerNo: null,
        awbNo: null,
        airline: null,
        departureAirport: null,
        arrivalAirport: null,
      },
      linkedPurchaseOrder,
      linkedSalesOrder,
      milestones: [
        { code: 'planned', label: 'Shipment planned', at: createdAtIso, status: 'current' },
        { code: 'dispatched', label: 'Awaiting dispatch', at: createdAtIso, status: 'pending' },
        { code: 'in_transit', label: 'Awaiting transit', at: createdAtIso, status: 'pending' },
        { code: 'delivered_to_warehouse', label: 'Awaiting receipt', at: createdAtIso, status: 'pending' },
      ],
      loads: [],
      receipts: [],
      summary: {
        dispatchedQty: 0,
        receivedQty: 0,
        deliveredQty: 0,
        inTransitQty: 0,
        loadsAwaitingDispatch: 0,
        loadsAwaitingReceipt: 0,
        loadsReadyForDelivery: 0,
        blockedLoads: 0,
        loadsOnHold: 0,
        loadsRequiringAttention: 0,
        completedLoads: 0,
        expeditedLoads: 0,
        deferredLoads: 0,
        customerPriorityLoads: 0,
        exceptionLoads: 0,
      },
      packaging: [],
      timeline: [
        { at: createdAtIso, label: `Shipment created (${req.direction})`, actor: actor.displayName },
      ],
    };

    if (this.prismaService.connectionEnabled) {
      await this.prismaService.logShipment.create({
        data: {
          id: record.shipment.id,
          tenantId: this.tenantContext.getTenantId(),
          shipmentNo: record.shipment.shipmentNo,
          status: record.shipment.status,
          routeLabel: record.shipment.routeLabel,
          logisticsOwner: record.shipment.logisticsOwner,
          linkedPurchaseOrderNo: record.shipment.linkedPurchaseOrderNo,
          linkedSalesOrderNo: record.shipment.linkedSalesOrderNo,
          etaDate: record.shipment.etaDate,
          trackingRef: record.shipment.trackingRef,
          mode: record.shipment.mode,
          carrierName: record.shipment.carrierName,
          fromLocation: record.shipment.fromLocation,
          toLocation: record.shipment.toLocation,
          customsState: record.shipment.customsState,
          completionSummary: record.shipment.completionSummary,
          nextAction: record.shipment.nextAction,
          linkedPurchaseOrderJson: record.linkedPurchaseOrder as unknown as Prisma.InputJsonValue,
          linkedSalesOrderJson: record.linkedSalesOrder as unknown as Prisma.InputJsonValue,
          milestonesJson: record.milestones as Prisma.InputJsonValue,
          loadsJson: record.loads as Prisma.InputJsonValue,
          receiptsJson: record.receipts as Prisma.InputJsonValue,
          summaryJson: record.summary as Prisma.InputJsonValue,
          timelineJson: record.timeline as Prisma.InputJsonValue,
        },
      });
    }

    try {
      const hydrated = this.workspaceBuilder.hydrateShipmentWorkspace(record);
      shipments.unshift(hydrated);
    } catch (err) {
      // Cache push failed after successful DB insert — roll back DB row so state stays consistent.
      // Without this, the row persists in Postgres but is invisible to the in-memory list until
      // the container restarts and re-loads from DB.
      this.logger.error(`Cache push failed after shipment create; rolling back DB row: ${String(err)}`);
      if (this.prismaService.connectionEnabled) {
        await this.prismaService.logShipment
          .delete({ where: { id: record.shipment.id } })
          .catch((e) => this.logger.error(`Rollback delete failed: ${String(e)}`));
      }
      throw err;
    }

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'shipment.created',
      entityType: 'shipment',
      entityId: record.shipment.id,
      entityLabel: record.shipment.shipmentNo,
      detail: { direction: req.direction },
    });

    return this.getShipmentWorkspace(record.shipment.id);
  }

  async updateBillOfLading(
    shipmentId: string,
    input: {
      billOfLadingNo?: string;
      vesselName?: string;
      voyageNo?: string;
      portOfLoading?: string;
      portOfDischarge?: string;
      containerNo?: string;
    },
    actor: AuthUser,
  ): Promise<ShipmentWorkspace> {
    const shipment = await this.getShipmentRecord(shipmentId);
    if (input.billOfLadingNo !== undefined) shipment.shipment.billOfLadingNo = input.billOfLadingNo.trim() || null;
    if (input.vesselName !== undefined) shipment.shipment.vesselName = input.vesselName.trim() || null;
    if (input.voyageNo !== undefined) shipment.shipment.voyageNo = input.voyageNo.trim() || null;
    if (input.portOfLoading !== undefined) shipment.shipment.portOfLoading = input.portOfLoading.trim() || null;
    if (input.portOfDischarge !== undefined) shipment.shipment.portOfDischarge = input.portOfDischarge.trim() || null;
    if (input.containerNo !== undefined) shipment.shipment.containerNo = input.containerNo.trim() || null;

    shipment.timeline.unshift({
      at: new Date().toISOString(),
      label: `B/L details updated${input.billOfLadingNo ? ` (${input.billOfLadingNo})` : ''}`,
      actor: actor.displayName || actor.login,
    });

    await this.persistMetadata(shipment, {
      billOfLadingNo:shipment.shipment.billOfLadingNo,vesselName:shipment.shipment.vesselName,voyageNo:shipment.shipment.voyageNo,
      portOfLoading:shipment.shipment.portOfLoading,portOfDischarge:shipment.shipment.portOfDischarge,containerNo:shipment.shipment.containerNo,
    },shipment.timeline[0]!);
    return this.getShipmentWorkspace(shipmentId);
  }

  async updateShipmentStatus(
    shipmentId: string,
    input: UpdateShipmentStatusRequest,
    actor: AuthUser,
  ): Promise<ShipmentWorkspace> {
    return this.serializeLegacyShipmentMutation(shipmentId, () => this.postLegacyStatusUpdate(shipmentId, input, actor));
  }

  private async postLegacyStatusUpdate(
    shipmentId: string,
    input: UpdateShipmentStatusRequest,
    actor: AuthUser,
  ): Promise<ShipmentWorkspace> {
    const shipments = await this.getShipments();
    const shipment = shipments.find(
      (entry) => entry.shipment.id === shipmentId,
    );

    if (!shipment) {
      throw new NotFoundException('Shipment not found');
    }

    if (shipment.linkedSalesOrder) {
      const source = await this.salesOrdersService.getSalesOrderWorkspace(shipment.linkedSalesOrder.id);
      assertExecutableSalesOrder(source.order);
    }

    const persistStatus = async (tx?: Prisma.TransactionClient) => {
      const tenantId = this.tenantContext.getTenantId();
      if (tx) {
        await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`shipment:${tenantId}:${shipmentId}`}))`);
      }
      const persisted = await this.assertPurchaseOrderMutationBoundary(shipment, {
        legacyCommand: true,
        ...(tx ? { statusWrite: { tx, nextStatus: input.status } } : {
          movesStock: input.status !== shipment.shipment.status && SHIPMENT_EXECUTION_STATUSES.includes(input.status),
        }),
      });
      const current = persisted ?? shipment.shipment;
      const previousStatus = current.status as ShipmentStatus;
      const sourceOrderId = persisted?.sourceSalesOrderId ?? shipment.linkedSalesOrder?.id;
      if (tx && sourceOrderId && input.status !== previousStatus &&
        ['partially_delivered_to_customer','delivered_to_customer','closed'].includes(input.status)) {
        await lockQualityOrder(tx,tenantId,sourceOrderId);
        const agreement = await tx.salesDeliveryCommitment.findFirst({ where:{tenantId,orderId:sourceOrderId}, orderBy:byRevision });
        if (agreement) {
          const controlled = (agreement.linesJson as unknown as CommitmentLine[]).filter(line => line.releaseCriteria);
          const loads = (persisted?.loadsJson ?? shipment.loads) as unknown as ShipmentWorkspace['loads'];
          const relevant = loads.filter(load => controlled.some(line => line.id === load.linkedSalesOrderLineId));
          if (relevant.length && (input.status !== 'closed' || relevant.some(line => line.deliveredQty < line.quantity))) {
            throw new ConflictException('Record physical delivery of controlled loads before advancing the customer status');
          }
        }
      }
      const allowed = SHIPMENT_TRANSITIONS[previousStatus] ?? [];
      if (input.status !== previousStatus && !allowed.includes(input.status)) {
        throw new BadRequestException(
          `Cannot change shipment status from '${previousStatus}' to '${input.status}'. Allowed: ${allowed.join(', ') || 'none'}`,
        );
      }
      const next = {
        status: input.status,
        customsState: input.customsState ?? current.customsState,
        completionSummary: input.completionSummary ?? current.completionSummary,
        nextAction: input.nextAction ?? current.nextAction,
      };
      const timeline = [
        {
          at: new Date().toISOString(),
          label: `Shipment status updated from ${previousStatus} to ${input.status}`,
          actor: actor.displayName,
        },
        ...(persisted ? persisted.timelineJson as ShipmentRecord['timeline'] : shipment.timeline),
      ];
      const auditInput = {
        actorUserId: actor.id,
        actorLogin: actor.login,
        action: 'shipment.status_updated',
        entityType: 'shipment',
        entityId: shipmentId,
        entityLabel: shipment.shipment.shipmentNo,
        detail: { previousStatus, nextStatus: next.status, customsState: next.customsState },
      };
      let durableAudit: Awaited<ReturnType<AuditService['recordEventDurably']>> | undefined;
      if (tx) {
        const result = await tx.logShipment.updateMany({
          where: { id: shipmentId, tenantId },
          data: { ...next, timelineJson: timeline as Prisma.InputJsonValue },
        });
        if (result.count === 0) throw new NotFoundException('Shipment not found');
        // A later legacy metadata write can replace the cached timeline. Keep
        // the execution evidence in the same transaction as the status write.
        durableAudit = await this.auditService.recordEventDurably(auditInput, randomUUID(), tx);
      }
      return { previousStatus, next, timeline, auditInput, durableAudit };
    };
    const { previousStatus, next, timeline, auditInput, durableAudit } = this.prismaService.connectionEnabled
      ? await this.prismaService.$transaction((tx) => persistStatus(tx))
      : await persistStatus();
    Object.assign(shipment.shipment, next);
    shipment.timeline = timeline;
    this.workspaceBuilder.hydrateShipmentWorkspace(shipment);
    this.workspaceBuilder.syncLinkedWorkspaces(shipment);

    if (durableAudit) this.auditService.rememberEvent(durableAudit);
    else await this.auditService.recordEvent(auditInput);

    // Auto-notify on every status change (manager always; customer only for outgoing).
    void this.notifyOnStatusChange(shipment, previousStatus).catch((err) =>
      this.logger.error(`Notification dispatch failed: ${String(err)}`),
    );

    if (shipment.linkedSalesOrder) {
      const source = await this.salesOrdersService.getSalesOrderWorkspace(shipment.linkedSalesOrder.id);
      assertExecutableSalesOrder(source.order);
    }
    return this.workspaceBuilder.hydrateShipmentWorkspace(shipment);
  }

  /**
   * Auto-notification pipeline triggered on every shipment status change.
   * - Customer: only for outgoing shipments (linked to SO) via channels with order_status capability
   * - Manager: always, via alert (so it surfaces in the alerts panel and inbox)
   */
  private async notifyOnStatusChange(
    shipment: ShipmentRecord,
    previousStatus: ShipmentStatus,
  ): Promise<void> {
    const text = this.buildStatusUpdateText(shipment, previousStatus);

    // Manager-side alert (always)
    await this.alertsService.createAlert({
      severity: 'info',
      category: 'shipment_status_changed',
      title: `Отгрузка ${shipment.shipment.shipmentNo}: ${previousStatus} → ${shipment.shipment.status}`,
      detail: text,
      entityType: 'shipment',
      entityId: shipment.shipment.id,
      entityLabel: shipment.shipment.shipmentNo,
    });

    // Customer-side: only for outgoing
    if (!shipment.linkedSalesOrder) return;
    const companyId = await this.resolveCompanyId(shipment.linkedSalesOrder.id);
    if (!companyId) return;

    // Automatic status transitions have no initiating employee and therefore
    // cannot satisfy U24's explicit-sender contract. Email is available only
    // through the manual notification action, where the operator chooses the
    // authorized identity and the send receives a durable reservation.
    const channels = (
      await this.loadCustomerChannels(companyId, 'order_status')
    ).filter((channel) => channel.platform !== 'email');
    const failures: Array<{ platform: string; externalId: string; error: string }> = [];
    for (const ch of channels) {
      try {
        await this.dispatchToChannel(ch.platform, ch.externalId, text, undefined, ch.id);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Channel send failed (${ch.platform}/${ch.externalId}): ${msg}`);
        failures.push({ platform: ch.platform, externalId: ch.externalId, error: msg });
      }
    }
    // Aggregate alert so ops sees silent dead ends (unregistered adapters, expired tokens).
    if (failures.length > 0) {
      await this.alertsService.createAlert({
        severity: 'attention',
        category: 'shipment_notification_failed',
        title: `Не удалось уведомить клиента по ${failures.length} из ${channels.length} каналов (${shipment.shipment.shipmentNo})`,
        detail: failures.map((f) => `${f.platform}/${f.externalId}: ${f.error}`).join('\n'),
        entityType: 'shipment',
        entityId: shipment.shipment.id,
        entityLabel: shipment.shipment.shipmentNo,
      });
    }
  }

  /**
   * Computes the next shipment number based on max existing number across the in-memory list.
   * Array length is unsafe: two concurrent creates produce the same number; seed data offsets
   * the counter; DB unique-constraint violations would desync memory from DB until restart.
   */
  private nextShipmentNo(shipments: ShipmentRecord[]): string {
    const year = new Date().getFullYear();
    const prefix = `SHP-${year}-`;
    let maxSeq = 0;
    for (const entry of shipments) {
      const no = entry.shipment.shipmentNo;
      if (!no.startsWith(prefix)) continue;
      const tail = parseInt(no.slice(prefix.length), 10);
      if (Number.isFinite(tail) && tail > maxSeq) maxSeq = tail;
    }
    return `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;
  }

  private async resolveCompanyId(salesOrderId: string): Promise<string | null> {
    if (!this.prismaService.connectionEnabled) return null;
    // Scope by tenant so a crafted SO id from another tenant cannot leak a companyId.
    const so = await this.prismaService.salesOrder.findFirst({
      where: { id: salesOrderId, tenantId: this.tenantContext.getTenantId() },
      select: { companyId: true },
    });
    return so?.companyId ?? null;
  }

  private async loadCustomerChannels(
    companyId: string,
    capability: string,
  ): Promise<Array<{ id: string; platform: string; externalId: string; label: string | null }>> {
    if (!this.prismaService.connectionEnabled) return [];
    const rows = await this.prismaService.crmCompanyChannel.findMany({
      where: {
        companyId,
        tenantId: this.tenantContext.getTenantId(),
        isActive: true,
        capabilities: { has: capability },
      },
    });
    return rows.map((r) => ({ id: r.id, platform: r.platform, externalId: r.externalId, label: r.label }));
  }

  private async dispatchToChannel(
    platform: string,
    externalId: string,
    text: string,
    context?: {
      actor: AuthUser;
      identity: OutboundEmailIdentity;
      shipmentId: string;
      shipmentNo: string;
      rfcMessageId: string;
    },
    channelId?: string,
  ): Promise<OutboundEmailSendEvidence | void> {
    if (channelId && this.prismaService.connectionEnabled) {
      let submission: Promise<OutboundEmailSendEvidence | void> | undefined;
      await this.prismaService.$transaction(async tx => {
        const tenantId = this.tenantContext.getTenantId();
        await tx.$queryRaw`SELECT id FROM crm_company_channels WHERE id = ${channelId}::uuid AND "tenantId" = ${tenantId} FOR UPDATE`;
        const current = await tx.crmCompanyChannel.findFirst({ where: { id: channelId, tenantId, platform, externalId, isActive: true } });
        if (!current) throw new Error('CHANNEL_CHANGED_OR_ERASED');
        // Email already has a durable reservation; erasure preserves its channel.
        // Non-email initiation holds this fence, provider completion does not.
        submission = this.dispatchToChannel(platform, externalId, text, context);
        void submission.catch(() => undefined);
      });
      return submission;
    }
    if (platform === 'email') {
      if (!context) throw new Error('EMAIL_SENDER_REQUIRED');
      return this.outboundEmail.send(
        {
          identityId: context.identity.id,
          expectedIdentity: expectedIdentity(context.identity),
          to: externalId,
          subject: `Shipment ${context.shipmentNo} update`,
          bodyText: text,
          rfcMessageId: context.rfcMessageId,
        },
        context.actor,
      );
    }
    // MessengerService.send logs-and-returns when adapter missing. Verify platform is registered
    // so an unknown/inactive platform reports as a failure instead of silent success.
    const hasActiveConnection = this.messengerService
      .getConnections()
      .some((c) => c.platform === platform && c.isActive);
    // Telegram may operate on an env token without a DB row — treat as registered if env is set.
    const envFallback = platform === 'telegram' && !!process.env.TELEGRAM_BOT_TOKEN;
    if (!hasActiveConnection && !envFallback) {
      throw new Error(`No active adapter configured for platform '${platform}'`);
    }
    await this.messengerService.send(platform, externalId, text);
  }

  private static readonly STATUS_LABEL_RU: Record<ShipmentStatus, string> = {
    historical_executed: 'Историческая поставка',
    planned: 'Запланирована',
    packed: 'Упакована',
    dispatched: 'Отправлена',
    in_transit: 'В пути',
    in_customs: 'На таможне',
    delivered_to_warehouse: 'Получена на склад',
    partially_delivered_to_customer: 'Частично доставлена клиенту',
    delivered_to_customer: 'Доставлена клиенту',
    closed: 'Закрыта',
  };

  private statusLabel(code: ShipmentStatus): string {
    return LogisticsService.STATUS_LABEL_RU[code] ?? code;
  }

  private buildStatusUpdateText(shipment: ShipmentRecord, previousStatus: ShipmentStatus): string {
    const orderRef = shipment.linkedSalesOrder?.orderNo
      ? ` по заказу ${shipment.linkedSalesOrder.orderNo}`
      : '';
    const eta = shipment.shipment.etaDate ? `\nETA: ${shipment.shipment.etaDate}` : '';
    const tracking = shipment.shipment.trackingRef ? `\nТрекинг: ${shipment.shipment.trackingRef}` : '';
    return (
      `Отгрузка ${shipment.shipment.shipmentNo}${orderRef}\n` +
      `Статус: ${this.statusLabel(previousStatus)} → ${this.statusLabel(shipment.shipment.status)}${eta}${tracking}`
    );
  }

  /**
   * Manual customer notification — invoked from UI button.
   * Returns per-channel result so UI can show what was delivered.
   */
  async notifyCustomer(
    shipmentId: string,
    input: { channelIds?: string[]; message?: string; senderIdentityId?: string },
    actor: AuthUser,
    idempotencyKey?: string,
    expectedOwner?: { tenantId: string; userId: string },
  ): Promise<{ sent: ShipmentNotificationResult[] }> {
    this.assertNotificationOwner(actor, expectedOwner);
    const shipment = await this.getShipmentRecord(shipmentId);
    if (!shipment.linkedSalesOrder) {
      throw new BadRequestException('Shipment is not linked to a sales order');
    }
    const companyId = await this.resolveCompanyId(shipment.linkedSalesOrder.id);
    if (!companyId) {
      throw new BadRequestException('Customer company not found for this order');
    }

    let channels = await this.loadCustomerChannelsAll(companyId);
    if (input.channelIds?.length) {
      channels = channels.filter((c) => input.channelIds!.includes(c.id));
    }
    if (channels.length === 0) {
      throw new BadRequestException('No active channels selected');
    }

    const hasEmail = channels.some((channel) => channel.platform === 'email');
    if (hasEmail && !input.senderIdentityId) {
      throw new BadRequestException('Choose an authorized email sender');
    }
    const deliveryKey = idempotencyKey?.trim();
    if (hasEmail && !deliveryKey) {
      throw new BadRequestException('Idempotency-Key is required for customer email');
    }
    if (deliveryKey && deliveryKey.length > 160) {
      throw new BadRequestException('Idempotency-Key must be 160 characters or less');
    }
    const emailIdentity = hasEmail
      ? await this.outboundEmail.resolveIdentity(input.senderIdentityId!, actor)
      : null;
    if (emailIdentity && !emailIdentity.ready) {
      throw new BadRequestException(emailIdentity.reason ?? 'Email sender is not ready');
    }

    const text = input.message?.trim() || this.buildStatusUpdateText(shipment, shipment.shipment.status);
    const nonEmailKey = deliveryKey || randomUUID();
    const operationHash = sha256(stableStringify({
      shipmentId: shipment.shipment.id,
      channelIds: (input.channelIds ?? channels.map((channel) => channel.id)).slice().sort(),
      text,
      senderIdentityId: input.senderIdentityId ?? null,
    }));
    const sent: ShipmentNotificationResult[] = [];

    for (const ch of channels) {
      if (ch.platform === 'email' && emailIdentity) {
        sent.push(
          await this.deliverReservedShipmentEmail({
            shipment,
            channel: ch,
            text,
            actor,
            identity: emailIdentity,
            idempotencyKey: deliveryKey!,
          }),
        );
        continue;
      }
      sent.push(await this.deliverReservedNonEmail({
        shipmentId: shipment.shipment.id,
        channel: ch,
        text,
        actor,
        idempotencyKey: nonEmailKey,
        requestHash: operationHash,
      }));
    }

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'shipment.notify_customer',
      entityType: 'shipment',
      entityId: shipment.shipment.id,
      entityLabel: shipment.shipment.shipmentNo,
      detail: {
        channels: sent.map((s) => `${s.platform}:${s.state}`),
        senderIdentity: emailIdentity
          ? {
              id: emailIdentity.id,
              version: emailIdentity.version,
              fingerprint: emailIdentity.fingerprint,
              authorizationVersion: emailIdentity.authorizationVersion,
              authorizationFingerprint: emailIdentity.authorizationFingerprint,
              ownership: emailIdentity.ownership,
            }
          : null,
      },
    });

    return { sent };
  }

  async findCustomerNotificationOutcome(
    shipmentId: string,
    input: { channelIds: string[]; message?: string; senderIdentityId?: string },
    actor: AuthUser,
    idempotencyKey: string,
    expectedOwner?: { tenantId: string; userId: string },
  ): Promise<{ status: 'pending' | 'recorded'; sent: ShipmentNotificationResult[] }> {
    this.assertNotificationOwner(actor, expectedOwner);
    const key = idempotencyKey?.trim();
    if (!key || key.length > 160 || !Array.isArray(input.channelIds) || !input.channelIds.length) {
      throw new BadRequestException('Notification key and channels are required for lookup');
    }
    const shipment = await this.getShipmentRecord(shipmentId);
    const text = input.message?.trim() || this.buildStatusUpdateText(shipment, shipment.shipment.status);
    const requestHash = sha256(stableStringify({
      shipmentId: shipment.shipment.id,
      channelIds: input.channelIds.slice().sort(),
      text,
      senderIdentityId: input.senderIdentityId ?? null,
    }));
    const tenantId = this.tenantContext.getTenantId();
    const keyHash = sha256(key);
    const rows = this.prismaService.connectionEnabled
      ? await this.prismaService.logShipmentNonEmailDelivery.findMany({ where: {
          tenantId, shipmentId: shipment.shipment.id, actorUserId: actor.id,
          idempotencyKeyHash: keyHash,
        } })
      : Array.from(this.memoryNonEmailDeliveries.values()).filter(
          (row) => row.tenantId === tenantId && row.shipmentId === shipment.shipment.id &&
            row.actorUserId === actor.id && row.idempotencyKeyHash === keyHash,
        );
    if (rows.some((row) => row.requestHash !== requestHash)) throw notificationKeyConflict();
    const companyId = shipment.linkedSalesOrder
      ? await this.resolveCompanyId(shipment.linkedSalesOrder.id) : null;
    const currentChannels = companyId ? await this.loadCustomerChannelsAll(companyId) : [];
    const byChannel = new Map<string, ShipmentNotificationResult>();
    for (const row of rows) {
      const current = currentChannels.find((channel) => channel.id === row.channelId);
      if (!current) continue;
      if (current.platform !== row.platform ||
        current.externalId.trim().toLowerCase() !== row.recipient.trim().toLowerCase()) {
        throw notificationKeyConflict();
      }
      byChannel.set(row.channelId, persistedNonEmailResult(row));
    }
    // Existing email reservations are already durable; include them without
    // changing their sender/active-scope semantics.
    let emailRowCount = 0;
    if (this.prismaService.connectionEnabled) {
      const emailRows = await this.prismaService.logShipmentNotificationDelivery.findMany({ where: {
        tenantId, shipmentId: shipment.shipment.id, actorUserId: actor.id,
        idempotencyKeyHash: keyHash,
      } });
      emailRowCount = emailRows.length;
      if (emailRows.length && input.senderIdentityId && shipment.linkedSalesOrder) {
        // Email's existing per-channel hash binds text, recipient and the
        // authorized sender snapshot. A lookup is evidence only if that exact
        // hash can still be reconstructed; changed or unavailable sender/channel
        // state remains pending rather than claiming an unrelated send succeeded.
        const identity = await this.outboundEmail.resolveIdentity(input.senderIdentityId, actor)
          .catch(() => null);
        for (const row of emailRows) {
          const channel = currentChannels.find((item) => item.id === row.channelId &&
            item.platform === 'email' && item.externalId === row.recipient);
          if (!identity || !channel || row.senderIdentityId !== identity.id) continue;
          const expectedHash = sha256(stableStringify({
            shipmentId: shipment.shipment.id,
            channelId: row.channelId,
            recipient: channel.externalId.trim().toLowerCase(),
            text,
            sender: expectedIdentity(identity),
          }));
          if (row.requestHash !== expectedHash) continue;
          byChannel.set(row.channelId,
            persistedShipmentEmailResult(row) ?? unresolvedShipmentEmailResult(row.recipient, row.rfcMessageId));
        }
      }
    }
    const sent = input.channelIds.flatMap((channelId) => {
      const result = byChannel.get(channelId);
      return result ? [result] : [];
    });
    return {
      status: rows.length + emailRowCount === input.channelIds.length &&
        input.channelIds.every((channelId) => byChannel.has(channelId)) ? 'recorded' : 'pending',
      sent,
    };
  }

  private assertNotificationOwner(
    actor: AuthUser,
    expectedOwner?: { tenantId: string; userId: string },
  ): void {
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId || (expectedOwner &&
      (expectedOwner.tenantId !== tenantId || expectedOwner.userId !== actor.id))) {
      throw new ForbiddenException('Shipment notification operation owner changed');
    }
  }

  private async deliverReservedNonEmail(input: {
    shipmentId: string;
    channel: { id: string; platform: string; externalId: string };
    text: string;
    actor: AuthUser;
    idempotencyKey: string;
    requestHash: string;
  }): Promise<ShipmentNotificationResult> {
    const tenantId = this.tenantContext.getTenantId();
    const keyHash = sha256(input.idempotencyKey);
    const activeScopeKey = sha256(stableStringify({
      tenantId,
      shipmentId: input.shipmentId,
      channelId: input.channel.id,
      recipient: input.channel.externalId.trim().toLowerCase(),
    }));
    const memoryKey = [tenantId, input.actor.id, keyHash, input.channel.id].join(':');
    const model = this.prismaService.logShipmentNonEmailDelivery;
    const whereKey = { tenantId_actorUserId_idempotencyKeyHash_channelId: {
      tenantId, actorUserId: input.actor.id, idempotencyKeyHash: keyHash,
      channelId: input.channel.id,
    } };
    let row: {
      id: string;
      tenantId: string;
      shipmentId: string;
      actorUserId: string;
      idempotencyKeyHash: string;
      requestHash: string;
      channelId: string;
      platform: string;
      recipient: string;
      activeScopeKey: string | null;
      state: string;
      errorCode: string | null;
    } | null = null;

    if (this.prismaService.connectionEnabled) {
      const sameOperation = await model.findFirst({ where: {
        tenantId, actorUserId: input.actor.id, idempotencyKeyHash: keyHash,
      } });
      if (sameOperation && sameOperation.requestHash !== input.requestHash) throw notificationKeyConflict();
      const existing = await model.findUnique({ where: whereKey });
      if (existing) {
        if (existing.requestHash !== input.requestHash || existing.shipmentId !== input.shipmentId ||
          existing.platform !== input.channel.platform ||
          existing.recipient.trim().toLowerCase() !== input.channel.externalId.trim().toLowerCase()) {
          throw notificationKeyConflict();
        }
        return persistedNonEmailResult(existing);
      }
      const unresolved = await model.findUnique({ where: { activeScopeKey } });
      if (unresolved) return unknownNonEmailResult(input.channel.platform, input.channel.externalId);
      try {
        row = await this.prismaService.$transaction(async tx => {
          await tx.$queryRaw`SELECT id FROM crm_company_channels WHERE id = ${input.channel.id}::uuid AND "tenantId" = ${tenantId} FOR UPDATE`;
          if (!await tx.crmCompanyChannel.findFirst({ where: { id: input.channel.id, tenantId, platform: input.channel.platform, externalId: input.channel.externalId, isActive: true } })) throw new Error('CHANNEL_CHANGED_OR_ERASED');
        return tx.logShipmentNonEmailDelivery.create({ data: {
          tenantId, shipmentId: input.shipmentId, actorUserId: input.actor.id,
          idempotencyKeyHash: keyHash, requestHash: input.requestHash,
          channelId: input.channel.id, platform: input.channel.platform,
          recipient: input.channel.externalId, activeScopeKey, state: 'reserved',
        } });
        });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        const raced = await model.findUnique({ where: whereKey });
        if (raced) {
          if (raced.requestHash !== input.requestHash || raced.shipmentId !== input.shipmentId ||
            raced.platform !== input.channel.platform ||
            raced.recipient.trim().toLowerCase() !== input.channel.externalId.trim().toLowerCase()) {
            throw notificationKeyConflict();
          }
          return persistedNonEmailResult(raced);
        }
        return unknownNonEmailResult(input.channel.platform, input.channel.externalId);
      }
    } else {
      const sameOperation = Array.from(this.memoryNonEmailDeliveries.values()).find(
        (candidate) => candidate.tenantId === tenantId &&
          candidate.actorUserId === input.actor.id && candidate.idempotencyKeyHash === keyHash,
      );
      if (sameOperation && sameOperation.requestHash !== input.requestHash) throw notificationKeyConflict();
      const existing = this.memoryNonEmailDeliveries.get(memoryKey);
      if (existing) {
        if (existing.requestHash !== input.requestHash || existing.shipmentId !== input.shipmentId ||
          existing.platform !== input.channel.platform ||
          existing.recipient.trim().toLowerCase() !== input.channel.externalId.trim().toLowerCase()) {
          throw notificationKeyConflict();
        }
        return persistedNonEmailResult(existing);
      }
      const unresolved = Array.from(this.memoryNonEmailDeliveries.values()).find(
        (candidate) => candidate.activeScopeKey === activeScopeKey,
      );
      if (unresolved) return unknownNonEmailResult(input.channel.platform, input.channel.externalId);
      row = {
        id: memoryKey, tenantId, shipmentId: input.shipmentId, actorUserId: input.actor.id,
        idempotencyKeyHash: keyHash, requestHash: input.requestHash,
        channelId: input.channel.id, platform: input.channel.platform,
        recipient: input.channel.externalId, activeScopeKey, state: 'reserved', errorCode: null,
      };
      this.memoryNonEmailDeliveries.set(memoryKey, row);
    }

    if (!row) throw new Error('Shipment notification reservation was not created');

    if (!this.nonEmailAdapterAvailable(input.channel.platform)) {
      const result: ShipmentNotificationResult = {
        platform: input.channel.platform, externalId: input.channel.externalId,
        ok: false, state: 'failed_before_submission',
        error: 'No active adapter configured for platform',
      };
      if (this.prismaService.connectionEnabled) {
        await model.updateMany({ where: { id: row.id, state: 'reserved' }, data: {
          state: result.state, activeScopeKey: null, errorCode: result.error,
        } });
      } else {
        row.state = result.state; row.activeScopeKey = null; row.errorCode = result.error ?? null;
      }
      return result;
    }

    if (this.prismaService.connectionEnabled) {
      const claimed = await model.updateMany({ where: { id: row.id, state: 'reserved' }, data: { state: 'submitting' } });
      if (claimed.count !== 1) return unknownNonEmailResult(input.channel.platform, input.channel.externalId);
    } else {
      row.state = 'submitting';
    }
    let result: ShipmentNotificationResult;
    try {
      await this.dispatchToChannel(input.channel.platform, input.channel.externalId, input.text, undefined, input.channel.id);
      result = { platform: input.channel.platform, externalId: input.channel.externalId, ok: true, state: 'sent' };
    } catch (error) {
      result = {
        ...unknownNonEmailResult(input.channel.platform, input.channel.externalId),
        error: error instanceof Error ? error.message : String(error),
      };
    }
    if (this.prismaService.connectionEnabled) {
      const finalized = await model.updateMany({ where: { id: row.id, state: 'submitting' }, data: {
        state: result.state,
        activeScopeKey: result.state === 'outcome_unknown' ? activeScopeKey : null,
        errorCode: result.ok ? null : result.error,
      } });
      if (finalized.count !== 1) return unknownNonEmailResult(input.channel.platform, input.channel.externalId);
    } else {
      row.state = result.state;
      row.activeScopeKey = result.state === 'outcome_unknown' ? activeScopeKey : null;
      row.errorCode = result.ok ? null : result.error ?? null;
    }
    return result;
  }

  private nonEmailAdapterAvailable(platform: string): boolean {
    return this.messengerService.getConnections().some(
      (connection) => connection.platform === platform && connection.isActive,
    ) || (platform === 'telegram' && !!process.env.TELEGRAM_BOT_TOKEN);
  }

  private async deliverReservedShipmentEmail(input: {
    shipment: ShipmentRecord;
    channel: {
      id: string;
      platform: string;
      externalId: string;
    };
    text: string;
    actor: AuthUser;
    identity: OutboundEmailIdentity;
    idempotencyKey: string;
  }): Promise<ShipmentNotificationResult> {
    const tenantId = this.tenantContext.getTenantId();
    const idempotencyKeyHash = sha256(input.idempotencyKey);
    const requestHash = sha256(
      stableStringify({
        shipmentId: input.shipment.shipment.id,
        channelId: input.channel.id,
        recipient: input.channel.externalId.trim().toLowerCase(),
        text: input.text,
        sender: expectedIdentity(input.identity),
      }),
    );
    const rfcMessageId = `<shipment-${input.shipment.shipment.id}-${input.channel.id}-${input.actor.id}-${idempotencyKeyHash.slice(0, 24)}@toplegen.local>`;
    const reservation = await this.reserveShipmentEmailDelivery({
      tenantId,
      shipmentId: input.shipment.shipment.id,
      actorUserId: input.actor.id,
      channelId: input.channel.id,
      recipient: input.channel.externalId,
      identity: input.identity,
      idempotencyKeyHash,
      requestHash,
      rfcMessageId,
    });
    if (reservation.result) return reservation.result;

    const claimed = await this.claimShipmentEmailSubmission(
      reservation.id,
      reservation.memoryKey,
    );
    if (!claimed) {
      return {
        platform: 'email',
        externalId: input.channel.externalId,
        ok: false,
        state: 'outcome_unknown',
        error: 'Delivery is already submitting; do not resend until reconciled',
        rfcMessageId,
      };
    }

    try {
      const evidence = await this.dispatchToChannel(
        'email',
        input.channel.externalId,
        input.text,
        {
          actor: input.actor,
          identity: input.identity,
          shipmentId: input.shipment.shipment.id,
          shipmentNo: input.shipment.shipment.shipmentNo,
          rfcMessageId,
        },
        input.channel.id,
      );
      const result: ShipmentNotificationResult = {
        platform: 'email',
        externalId: input.channel.externalId,
        ok: true,
        state: 'sent',
        rfcMessageId,
      };
      await this.finalizeShipmentEmailDelivery(
        reservation.id,
        reservation.memoryKey,
        result,
        evidence?.providerMessageId ?? null,
        null,
      );
      return result;
    } catch (error) {
      const phase = classifyOutboundEmailError(error);
      const result: ShipmentNotificationResult = {
        platform: 'email',
        externalId: input.channel.externalId,
        ok: false,
        state:
          phase === 'before_submission'
            ? 'failed_before_submission'
            : 'outcome_unknown',
        error: error instanceof Error ? error.message : String(error),
        rfcMessageId,
      };
      await this.finalizeShipmentEmailDelivery(
        reservation.id,
        reservation.memoryKey,
        result,
        null,
        errorCode(error),
      );
      return result;
    }
  }

  private async reserveShipmentEmailDelivery(input: {
    tenantId: string;
    shipmentId: string;
    actorUserId: string;
    channelId: string;
    recipient: string;
    identity: OutboundEmailIdentity;
    idempotencyKeyHash: string;
    requestHash: string;
    rfcMessageId: string;
  }): Promise<{
    id: string;
    memoryKey: string;
    result?: ShipmentNotificationResult;
  }> {
    const activeScopeKey = shipmentEmailActiveScopeKey({
      tenantId: input.tenantId,
      shipmentId: input.shipmentId,
      channelId: input.channelId,
      recipient: input.recipient,
    });
    const memoryKey = [
      input.tenantId,
      input.actorUserId,
      input.idempotencyKeyHash,
      input.channelId,
    ].join(':');
    if (!this.prismaService.connectionEnabled) {
      const unresolved = Array.from(
        this.memoryNotificationReservations.entries(),
      ).find(
        ([key, value]) =>
          value.activeScopeKey === activeScopeKey &&
          ['submitting', 'outcome_unknown'].includes(value.state),
      );
      if (unresolved && unresolved[0] !== memoryKey) {
        return {
          id: memoryKey,
          memoryKey,
          result: unresolvedShipmentEmailResult(
            input.recipient,
            unresolved[1].rfcMessageId,
          ),
        };
      }
      const existing = this.memoryNotificationReservations.get(memoryKey);
      if (existing) {
        if (existing.requestHash !== input.requestHash) {
          throw notificationKeyConflict();
        }
        if (existing.result) {
          return { id: memoryKey, memoryKey, result: existing.result };
        }
        if (existing.state === 'submitting') {
          return {
            id: memoryKey,
            memoryKey,
            result: unresolvedShipmentEmailResult(
              input.recipient,
              input.rfcMessageId,
            ),
          };
        }
      } else {
        this.memoryNotificationReservations.set(memoryKey, {
          requestHash: input.requestHash,
          activeScopeKey,
          rfcMessageId: input.rfcMessageId,
          state: 'reserved',
        });
      }
      return { id: memoryKey, memoryKey };
    }

    const unresolved = await this.prismaService.logShipmentNotificationDelivery.findFirst({
      where: {
        tenantId: input.tenantId,
        shipmentId: input.shipmentId,
        channelId: input.channelId,
        recipient: input.recipient,
        state: { in: ['submitting', 'outcome_unknown'] },
        idempotencyKeyHash: { not: input.idempotencyKeyHash },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (unresolved) {
      return {
        id: unresolved.id,
        memoryKey,
        result: unresolvedShipmentEmailResult(
          input.recipient,
          unresolved.rfcMessageId,
        ),
      };
    }

    try {
      const created = await this.prismaService.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM crm_company_channels WHERE id = ${input.channelId}::uuid AND "tenantId" = ${input.tenantId} FOR UPDATE`;
        if (!await tx.crmCompanyChannel.findFirst({ where: { id: input.channelId, tenantId: input.tenantId, platform: 'email', externalId: input.recipient, isActive: true } })) throw new Error('CHANNEL_CHANGED_OR_ERASED');
      return tx.logShipmentNotificationDelivery.create({
        data: {
          tenantId: input.tenantId,
          shipmentId: input.shipmentId,
          actorUserId: input.actorUserId,
          idempotencyKeyHash: input.idempotencyKeyHash,
          requestHash: input.requestHash,
          state: 'reserved',
          channelId: input.channelId,
          recipient: input.recipient,
          senderIdentityId: input.identity.id,
          senderIdentityVersion: input.identity.version,
          senderIdentityFingerprint: input.identity.fingerprint,
          senderOwnership: input.identity.ownership,
          senderAuthorizationVersion: input.identity.authorizationVersion,
          senderAuthorizationFingerprint:
            input.identity.authorizationFingerprint,
          activeScopeKey,
          rfcMessageId: input.rfcMessageId,
        },
      });
      });
      return { id: created.id, memoryKey };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const existing =
        await this.prismaService.logShipmentNotificationDelivery.findUnique({
          where: {
            tenantId_actorUserId_idempotencyKeyHash_channelId: {
              tenantId: input.tenantId,
              actorUserId: input.actorUserId,
              idempotencyKeyHash: input.idempotencyKeyHash,
              channelId: input.channelId,
            },
          },
        });
      if (existing) {
        if (existing.requestHash !== input.requestHash) {
          throw notificationKeyConflict();
        }
        const result = persistedShipmentEmailResult(existing);
        if (result) return { id: existing.id, memoryKey, result };
        return { id: existing.id, memoryKey };
      }
      const active =
        await this.prismaService.logShipmentNotificationDelivery.findUnique({
          where: { activeScopeKey },
        });
      if (!active) throw error;
      return {
        id: active.id,
        memoryKey,
        result: unresolvedShipmentEmailResult(
          input.recipient,
          active.rfcMessageId,
        ),
      };
    }
  }

  private async claimShipmentEmailSubmission(
    id: string,
    memoryKey: string,
  ): Promise<boolean> {
    if (!this.prismaService.connectionEnabled) {
      const reservation = this.memoryNotificationReservations.get(memoryKey);
      if (!reservation || reservation.state !== 'reserved') return false;
      reservation.state = 'submitting';
      return true;
    }
    const claimed =
      await this.prismaService.logShipmentNotificationDelivery.updateMany({
        where: { id, state: { in: ['reserved', 'failed_before_submission'] } },
        data: { state: 'submitting', errorCode: null },
      });
    return claimed.count === 1;
  }

  private async finalizeShipmentEmailDelivery(
    id: string,
    memoryKey: string,
    result: ShipmentNotificationResult,
    providerMessageId: string | null,
    errorCodeValue: string | null,
  ): Promise<void> {
    if (!this.prismaService.connectionEnabled) {
      const reservation = this.memoryNotificationReservations.get(memoryKey);
      if (reservation) {
        reservation.state = result.state;
        reservation.result = result;
      }
      return;
    }
    try {
      const finalized =
        await this.prismaService.logShipmentNotificationDelivery.updateMany({
          where: { id, state: 'submitting' },
          data: {
            state: result.state,
            activeScopeKey:
              result.state === 'outcome_unknown' ? undefined : null,
            providerMessageId,
            errorCode: errorCodeValue,
          },
        });
      if (finalized.count !== 1) {
        throw new Error('shipment email delivery reservation changed');
      }
    } catch (error) {
      // The row was durably marked `submitting` before provider I/O. If writing
      // final evidence fails, preserving that state is safer than allowing a
      // blind resend; the API still reports the outcome as unknown.
      this.logger.error(
        `Shipment email evidence update failed for ${id}: ${String(error)}`,
      );
      result.ok = false;
      result.state = 'outcome_unknown';
      result.error = 'Delivery evidence could not be persisted; do not resend';
    }
  }

  /**
   * List all customer channels for shipment's company — used by UI to render checkboxes.
   */
  async listCustomerChannels(shipmentId: string): Promise<Array<{ id: string; platform: string; externalId: string; label: string | null; capabilities: string[] }>> {
    const shipment = await this.getShipmentRecord(shipmentId);
    if (!shipment.linkedSalesOrder) return [];
    const companyId = await this.resolveCompanyId(shipment.linkedSalesOrder.id);
    if (!companyId) return [];
    return this.loadCustomerChannelsAll(companyId);
  }

  private async loadCustomerChannelsAll(
    companyId: string,
  ): Promise<Array<{ id: string; platform: string; externalId: string; label: string | null; capabilities: string[] }>> {
    if (!this.prismaService.connectionEnabled) return [];
    const rows = await this.prismaService.crmCompanyChannel.findMany({
      where: { companyId, tenantId: this.tenantContext.getTenantId(), isActive: true },
    });
    return rows.map((r) => ({
      id: r.id,
      platform: r.platform,
      externalId: r.externalId,
      label: r.label,
      capabilities: r.capabilities,
    }));
  }

  /**
   * List shipments linked to a given sales order (by orderNo).
   * Used by portal so customer sees shipments inside their order.
   */
  async listShipmentsForSalesOrderById(salesOrderId: string): Promise<ShipmentListItem[]> {
    const shipments = await this.getShipments();
    return shipments
      .filter((entry) => entry.linkedSalesOrder?.id === salesOrderId)
      .map((entry) => ({...entry.shipment, externalSource: externalInboundSourceView(entry.shipment.externalSource)}));
  }

  async registerReceipt(
    shipmentId: string,
    input: RegisterShipmentExecutionRequest,
    actor: AuthUser,
  ): Promise<ShipmentWorkspace> {
    return this.serializeLegacyShipmentMutation(shipmentId, () => this.postLegacyReceipt(shipmentId, input, actor));
  }

  private async postLegacyReceipt(
    shipmentId: string,
    input: RegisterShipmentExecutionRequest,
    actor: AuthUser,
  ): Promise<ShipmentWorkspace> {
    const shipment = await this.getShipmentRecord(shipmentId, true);
    const quantity = this.validateExecutionInput(input);
    const targetLoad = this.getExecutionLoad(shipment, 'receipt', input.loadId);
    const receivableQty = targetLoad.dispatchedQty - targetLoad.receivedQty;

    if (quantity > shipment.summary.inTransitQty || quantity > receivableQty) {
      throw new BadRequestException(
        'Receipt quantity exceeds available shipment load quantity',
      );
    }

    const nextStatus = shipment.summary.receivedQty + quantity >= shipment.summary.dispatchedQty
      ? 'delivered_to_warehouse'
      : 'in_transit';
    await this.inventoryService.createShipmentMovement(
      {
        shipment: { ...this.workspaceBuilder.buildShipmentLink(shipment), status: nextStatus },
        linkedPurchaseOrder: shipment.linkedPurchaseOrder,
        linkedSalesOrder: shipment.linkedSalesOrder,
        product: {
          id: targetLoad.productId,
          name: targetLoad.productName,
        },
        eventType: 'receipt',
        quantity,
        uom: targetLoad.uom,
        location: input.location.trim(),
        note:
          input.note?.trim() ||
          `Receipt recorded from ${shipment.shipment.shipmentNo} at ${input.location.trim()}.`,
        actorName: actor.displayName,
      },
      actor,
    );

    shipment.receipts.unshift({
      id: `receipt-${Date.now()}`,
      eventType: 'receipt',
      loadId: targetLoad.id,
      loadRef: targetLoad.loadRef,
      productName: targetLoad.productName,
      quantity,
      uom: targetLoad.uom,
      recordedAt: new Date().toISOString(),
      location: input.location.trim(),
      note:
        input.note?.trim() || 'Warehouse receipt posted from shipment control',
    });
    this.requireLoadById(shipment, targetLoad.id).receivedQty += quantity;

    shipment.summary.receivedQty += quantity;
    shipment.summary.inTransitQty = Math.max(
      shipment.summary.dispatchedQty - shipment.summary.receivedQty,
      0,
    );
    shipment.shipment.status = nextStatus;
    shipment.shipment.customsState =
      shipment.shipment.status === 'delivered_to_warehouse'
        ? 'Goods cleared and received into warehouse control'
        : shipment.shipment.customsState;
    shipment.shipment.completionSummary = this.workspaceBuilder.buildCompletionSummary(shipment);
    shipment.shipment.nextAction =
      shipment.summary.receivedQty >= shipment.summary.dispatchedQty
        ? 'Prepare customer delivery allocation and final inbound reconciliation.'
        : 'Await remaining warehouse receipt and keep transit monitoring active.';
    shipment.timeline.unshift({
      at: new Date().toISOString(),
      label:
        input.sourceType === 'barcode_scan' && input.barcode
          ? `Warehouse receipt posted for ${quantity} ${targetLoad.uom} on ${targetLoad.loadRef} via barcode ${input.barcode.trim()}`
          : `Warehouse receipt posted for ${quantity} ${targetLoad.uom} on ${targetLoad.loadRef}`,
      actor: actor.displayName,
    });
    this.workspaceBuilder.hydrateShipmentWorkspace(shipment);

    if (shipment.linkedPurchaseOrder) {
      this.procurementService.registerShipmentReceipt(
        shipment.linkedPurchaseOrder.id,
        quantity,
        targetLoad.linkedPurchaseOrderLineId,
        this.workspaceBuilder.buildShipmentLink(shipment),
        actor,
      );
    }

    this.workspaceBuilder.syncLinkedWorkspaces(shipment);
    await this.persistShipment(shipment);
    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'shipment.receipt_posted',
      entityType: 'shipment',
      entityId: shipment.shipment.id,
      entityLabel: shipment.shipment.shipmentNo,
      detail: {
        quantity,
        location: input.location.trim(),
        loadId: targetLoad.id,
        receivedQty: shipment.summary.receivedQty,
        sourceType: input.sourceType ?? 'manual',
        barcode: input.barcode?.trim() ?? null,
      },
    });

    if (shipment.linkedSalesOrder) {
      const source = await this.salesOrdersService.getSalesOrderWorkspace(shipment.linkedSalesOrder.id);
      assertExecutableSalesOrder(source.order);
    }
    return this.workspaceBuilder.hydrateShipmentWorkspace(shipment);
  }

  async scanReceipt(
    shipmentId: string,
    input: ScanShipmentReceiptRequest,
    actor: AuthUser,
  ): Promise<ScanShipmentReceiptResult> {
    if (!input.barcode?.trim()) {
      throw new BadRequestException('Barcode is required');
    }

    if (!input.location?.trim()) {
      throw new BadRequestException('Location is required');
    }

    const shipment = await this.getShipmentRecord(shipmentId, true);
    const resolution = await this.resolveReceiptBarcode(shipment, input.barcode);
    const quantityToPost =
      input.quantity ?? resolution.targetLoad.availableToReceive;

    const workspace = await this.registerReceipt(
      shipmentId,
      {
        loadId: resolution.targetLoad.id,
        quantity: quantityToPost,
        location: input.location.trim(),
        note:
          input.note?.trim() ||
          `Barcode ${resolution.matchedBarcode} received on ${resolution.targetLoad.loadRef}.`,
        sourceType: 'barcode_scan',
        barcode: resolution.matchedBarcode,
      },
      actor,
    );

    return {
      workspace,
      resolvedLoad: {
        loadId: resolution.targetLoad.id,
        loadRef: resolution.targetLoad.loadRef,
        productId: resolution.targetLoad.productId,
        productName: resolution.targetLoad.productName,
        matchedBarcode: resolution.matchedBarcode,
        matchedBy: resolution.matchedBy,
        quantityPosted: quantityToPost,
      },
    };
  }

  async registerDelivery(
    shipmentId: string,
    input: RegisterShipmentExecutionRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<ShipmentWorkspace> {
    return this.serializeLegacyShipmentMutation(shipmentId, async () => {
      if (!this.prismaService.connectionEnabled) return this.postLegacyDelivery(shipmentId,input,actor);
      const afterCommit: Array<() => void> = [];
      const result = await this.prismaService.$transaction(async tx => {
        await lockQualityShipment(tx,this.tenantContext.getTenantId(),shipmentId);
        return this.postLegacyDelivery(shipmentId,input,actor,{tx,afterCommit,operationKey});
      });
      for (const notify of afterCommit) notify();
      return result;
    });
  }

  private async postLegacyDelivery(shipmentId: string,input: RegisterShipmentExecutionRequest,actor: AuthUser,
    transaction?: { tx: Prisma.TransactionClient; afterCommit: Array<() => void>; operationKey?: string }): Promise<ShipmentWorkspace> {
    const cachedShipment = await this.getShipmentRecord(shipmentId);
    // Do not publish delivery quantities before the linked order accepts them.
    const shipment = transaction ? await this.lockedLegacyShipment(transaction.tx,shipmentId) : structuredClone(cachedShipment);
    const quantity = this.validateExecutionInput(input);
    const operationKeyHash = transaction?.operationKey ? fingerprint([actor.id,transaction.operationKey]) : undefined;
    const requestHash = fingerprint([input.loadId,quantity,input.location,input.note]);
    if (transaction) {
      const already = operationKeyHash && shipment.receipts.find(row => row.operationKeyHash === operationKeyHash);
      if (already) {
        if (already.requestHash !== requestHash) throw new ConflictException('Delivery operation has a different payload');
        return shipment;
      }
    }
    const targetLoad = this.getExecutionLoad(
      shipment,
      'delivery',
      input.loadId,
    );
    const availableForDelivery =
      targetLoad.receivedQty - targetLoad.deliveredQty;
    const qualityReleases = transaction && shipment.linkedSalesOrder
      ? await consumeQualityRelease(transaction.tx,this.tenantContext.getTenantId(),shipmentId,{id:targetLoad.id,
        orderLineId:targetLoad.linkedSalesOrderLineId,productId:targetLoad.productId,uom:targetLoad.uom},shipment.linkedSalesOrder.id,new Prisma.Decimal(quantity))
      : [];
    if(transaction && qualityReleases.length)await requireLegacyIssueIdentity(transaction.tx,this.tenantContext.getTenantId(),targetLoad.productId);

    if (quantity > availableForDelivery) {
      throw new BadRequestException(
        'Delivery quantity exceeds received stock available on the selected shipment load',
      );
    }

    shipment.receipts.unshift({
      id: `delivery-${randomUUID()}`,
      ...(operationKeyHash ? { operationKeyHash, requestHash } : {}),
      ...(qualityReleases.length ? { qualityReleases } : {}),
      eventType: 'delivery',
      loadId: targetLoad.id,
      loadRef: targetLoad.loadRef,
      productName: targetLoad.productName,
      quantity,
      uom: targetLoad.uom,
      recordedAt: new Date().toISOString(),
      location: input.location.trim(),
      note:
        input.note?.trim() || 'Customer delivery posted from shipment control',
    });
    targetLoad.deliveredQty += quantity;

    shipment.summary.deliveredQty += quantity;
    shipment.shipment.status =
      shipment.summary.deliveredQty >= shipment.summary.dispatchedQty
        ? 'delivered_to_customer'
        : 'partially_delivered_to_customer';
    shipment.shipment.completionSummary = this.workspaceBuilder.buildCompletionSummary(shipment);
    shipment.shipment.nextAction =
      shipment.summary.deliveredQty >= shipment.summary.dispatchedQty
        ? 'Validate closure and archive shipment execution pack.'
        : 'Continue customer delivery for remaining quantity.';
    shipment.timeline.unshift({
      at: new Date().toISOString(),
      label: `Customer delivery posted for ${quantity} ${targetLoad.uom} on ${targetLoad.loadRef}`,
      actor: actor.displayName,
    });
    this.workspaceBuilder.hydrateShipmentWorkspace(shipment);

    await this.inventoryService.createShipmentMovement(
      {
        shipment: this.workspaceBuilder.buildShipmentLink(shipment),
        linkedPurchaseOrder: shipment.linkedPurchaseOrder,
        linkedSalesOrder: shipment.linkedSalesOrder,
        product: {
          id: targetLoad.productId,
          name: targetLoad.productName,
        },
        eventType: 'delivery',
        quantity,
        uom: targetLoad.uom,
        location: input.location.trim(),
        note:
          input.note?.trim() ||
          `Delivery recorded from ${shipment.shipment.shipmentNo} at ${input.location.trim()}.`,
        actorName: actor.displayName,
      },
      actor,
      ...(transaction ? [transaction.tx] : []),
    );

    if (shipment.linkedSalesOrder) {
      await this.salesOrdersService.registerShipmentDelivery(
        shipment.linkedSalesOrder.id,
        quantity,
        targetLoad.linkedSalesOrderLineId,
        this.workspaceBuilder.buildShipmentLink(shipment),
        actor,
        ...(transaction ? [transaction] : []),
      );
    }

    this.workspaceBuilder.hydrateShipmentWorkspace(shipment);
    const persisted = await this.persistShipment(shipment,transaction?.tx);
    if (!persisted) throw new NotFoundException('Shipment not found');
    const publish = () => {
      Object.assign(cachedShipment,shipment);
      if (transaction) {
        this.inventoryService.invalidateCache();
        if (shipment.linkedPurchaseOrder) void this.procurementService.syncShipmentSummary(shipment.linkedPurchaseOrder.id,this.workspaceBuilder.buildShipmentLink(shipment));
      } else this.workspaceBuilder.syncLinkedWorkspaces(shipment);
    };
    if (transaction) transaction.afterCommit.push(publish);
    else publish();
    const audit = {
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'shipment.delivery_posted',
      entityType: 'shipment',
      entityId: shipment.shipment.id,
      entityLabel: shipment.shipment.shipmentNo,
      detail: {
        quantity,
        location: input.location.trim(),
        loadId: targetLoad.id,
        deliveredQty: shipment.summary.deliveredQty,
      },
    };
    if (transaction) await this.auditService.recordEventDurably(audit,randomUUID(),transaction.tx);
    else await this.auditService.recordEvent(audit);

    if (shipment.linkedSalesOrder) {
      const source = await this.salesOrdersService.getSalesOrderWorkspace(shipment.linkedSalesOrder.id);
      assertExecutableSalesOrder(source.order);
    }
    return this.workspaceBuilder.hydrateShipmentWorkspace(shipment);
  }

  async registerDispatch(
    shipmentId: string,
    input: RegisterShipmentExecutionRequest,
    actor: AuthUser,
  ): Promise<ShipmentWorkspace> {
    return this.serializeLegacyShipmentMutation(shipmentId, () => this.postLegacyDispatch(shipmentId, input, actor));
  }

  private async postLegacyDispatch(
    shipmentId: string,
    input: RegisterShipmentExecutionRequest,
    actor: AuthUser,
  ): Promise<ShipmentWorkspace> {
    const shipment = await this.getShipmentRecord(shipmentId, true);
    const quantity = this.validateExecutionInput(input);
    const targetLoad = this.getExecutionLoad(
      shipment,
      'dispatch',
      input.loadId,
    );
    const dispatchableQty = targetLoad.quantity - targetLoad.dispatchedQty;

    if (quantity > dispatchableQty) {
      throw new BadRequestException(
        'Dispatch quantity exceeds remaining quantity on the selected shipment load',
      );
    }

    const nextStatus = shipment.summary.dispatchedQty + quantity > 0 ? 'in_transit' : shipment.shipment.status;
    await this.inventoryService.createShipmentMovement(
      {
        shipment: { ...this.workspaceBuilder.buildShipmentLink(shipment), status: nextStatus },
        linkedPurchaseOrder: shipment.linkedPurchaseOrder,
        linkedSalesOrder: shipment.linkedSalesOrder,
        product: {
          id: targetLoad.productId,
          name: targetLoad.productName,
        },
        eventType: 'dispatch',
        quantity,
        uom: targetLoad.uom,
        location: input.location.trim(),
        note:
          input.note?.trim() ||
          `Dispatch recorded from ${shipment.shipment.shipmentNo} at ${input.location.trim()}.`,
        actorName: actor.displayName,
      },
      actor,
    );

    shipment.receipts.unshift({
      id: `dispatch-${Date.now()}`,
      eventType: 'dispatch',
      loadId: targetLoad.id,
      loadRef: targetLoad.loadRef,
      productName: targetLoad.productName,
      quantity,
      uom: targetLoad.uom,
      recordedAt: new Date().toISOString(),
      location: input.location.trim(),
      note:
        input.note?.trim() || 'Load dispatched from shipment execution control',
    });
    this.requireLoadById(shipment, targetLoad.id).dispatchedQty += quantity;

    shipment.summary.dispatchedQty += quantity;
    shipment.summary.inTransitQty = Math.max(
      shipment.summary.dispatchedQty - shipment.summary.receivedQty,
      0,
    );
    shipment.shipment.status = nextStatus;
    shipment.shipment.completionSummary = this.workspaceBuilder.buildCompletionSummary(shipment);
    shipment.shipment.nextAction =
      shipment.summary.dispatchedQty >=
      shipment.loads.reduce((sum, load) => sum + load.quantity, 0)
        ? 'Await warehouse receipt posting for all dispatched loads.'
        : 'Dispatch remaining shipment loads and keep carrier handoff under control.';
    shipment.timeline.unshift({
      at: new Date().toISOString(),
      label: `Dispatch posted for ${quantity} ${targetLoad.uom} on ${targetLoad.loadRef}`,
      actor: actor.displayName,
    });
    this.workspaceBuilder.hydrateShipmentWorkspace(shipment);
    this.workspaceBuilder.syncLinkedWorkspaces(shipment);
    await this.persistShipment(shipment);
    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'shipment.dispatch_posted',
      entityType: 'shipment',
      entityId: shipment.shipment.id,
      entityLabel: shipment.shipment.shipmentNo,
      detail: {
        quantity,
        location: input.location.trim(),
        loadId: targetLoad.id,
        dispatchedQty: shipment.summary.dispatchedQty,
      },
    });

    if (shipment.linkedSalesOrder) {
      const source = await this.salesOrdersService.getSalesOrderWorkspace(shipment.linkedSalesOrder.id);
      assertExecutableSalesOrder(source.order);
    }
    return this.workspaceBuilder.hydrateShipmentWorkspace(shipment);
  }

  async holdLoad(shipmentId:string, input:UpdateShipmentLoadHoldRequest, actor:AuthUser) {
    return this.updateLoadControl(shipmentId,input.loadId,actor,'shipment.load_held',load=>{
      const reason=input.reason?.trim() || 'Operator hold applied from shipment workspace.';
      load.operatorHoldReason=reason;
      return {label:'Load '+load.loadRef+' placed on hold',detail:{reason}};
    });
  }

  async releaseLoad(shipmentId:string,input:UpdateShipmentLoadHoldRequest,actor:AuthUser) {
    return this.updateLoadControl(shipmentId,input.loadId,actor,'shipment.load_released',load=>{
      const previousReason=load.operatorHoldReason;
      if (!previousReason) throw new BadRequestException('Selected load is not on operator hold');
      load.operatorHoldReason=null;
      return {label:'Load '+load.loadRef+' released from hold',detail:{previousReason}};
    });
  }

  async updateLoadPriority(shipmentId:string,input:UpdateShipmentLoadPriorityRequest,actor:AuthUser) {
    return this.updateLoadControl(shipmentId,input.loadId,actor,'shipment.load_priority_updated',load=>{
      const previousPriority=load.operatorPriority ?? 'normal';
      load.operatorPriority=input.operatorPriority;
      return {label:`Load ${load.loadRef} priority updated from ${previousPriority} to ${input.operatorPriority}`,
        detail:{previousPriority,nextPriority:input.operatorPriority}};
    });
  }

  async updateLoadBucket(shipmentId:string,input:UpdateShipmentLoadBucketRequest,actor:AuthUser) {
    return this.updateLoadControl(shipmentId,input.loadId,actor,'shipment.load_bucket_updated',load=>{
      const previousBucket=load.operatorBucket ?? 'standard';
      load.operatorBucket=input.operatorBucket;
      return {label:`Load ${load.loadRef} bucket updated from ${previousBucket} to ${input.operatorBucket}`,
        detail:{previousBucket,nextBucket:input.operatorBucket}};
    });
  }

  private updateLoadControl(shipmentId:string,loadId:string,actor:AuthUser,action:string,
    change:(load:ShipmentWorkspace['loads'][number])=>{label:string;detail:Record<string,string>}) {
    return this.serializeLegacyShipmentMutation(shipmentId,async()=>{
      const cached=await this.getShipmentRecord(shipmentId);
      const execute=async(tx?:Prisma.TransactionClient)=>{
        const shipment=tx ? await this.lockedLegacyShipment(tx,shipmentId) : structuredClone(cached);
        const load=this.requireLoadById(shipment,loadId);
        const {label,detail}=change(load);
        if(action!=='shipment.load_priority_updated')load.qualityControlEpoch=randomUUID();
        shipment.timeline.unshift({at:new Date().toISOString(),label,actor:actor.displayName});
        this.workspaceBuilder.hydrateShipmentWorkspace(shipment);
        const audit={actorUserId:actor.id,actorLogin:actor.login,action,entityType:'shipment',entityId:shipmentId,
          entityLabel:shipment.shipment.shipmentNo,detail:{loadId,loadRef:load.loadRef,...detail}};
        if (!await this.persistShipment(shipment,tx)) throw new NotFoundException('Shipment not found');
        if(tx) await this.auditService.recordEventDurably(audit,randomUUID(),tx);
        else await this.auditService.recordEvent(audit);
        return shipment;
      };
      const result=this.prismaService.connectionEnabled ? await this.prismaService.$transaction(execute) : await execute();
      Object.assign(cached,result);
      return result;
    });
  }

  private async lockedLegacyShipment(tx:Prisma.TransactionClient,shipmentId:string) {
    const tenantId=this.tenantContext.getTenantId();
    await lockQualityShipment(tx,tenantId,shipmentId);
    const row=await tx.logShipment.findFirst({where:{id:shipmentId,tenantId}});
    if(!row)throw new NotFoundException('Shipment not found');
    assertOperationalShipment(row);
    if(row.direction!=='legacy')throw new ConflictException('Use normalized shipment controls');
    return this.workspaceBuilder.hydrateShipmentWorkspace(this.storedShipment(row));
  }

  async listShipmentsForPurchaseOrder(purchaseOrderId: string): Promise<ShipmentListItem[]> {
    const shipments = await this.getShipments();
    return shipments
      .filter((entry) => entry.linkedPurchaseOrder?.id === purchaseOrderId)
      .map(({ shipment }) => ({...shipment, externalSource: externalInboundSourceView(shipment.externalSource)}));
  }

  async listShipmentsForSalesOrder(orderId: string): Promise<ShipmentListItem[]> {
    const shipments = await this.getShipments();
    return shipments
      .filter((entry) => entry.linkedSalesOrder?.id === orderId)
      .map(({ shipment }) => ({...shipment, externalSource: externalInboundSourceView(shipment.externalSource)}));
  }

  async validateSeedLinks(): Promise<void> {
    this.workspaceBuilder.validateSeedLinks(await this.getShipments());
  }

  private async serializeLegacyShipmentMutation(
    shipmentId: string,
    operation: () => Promise<ShipmentWorkspace>,
  ): Promise<ShipmentWorkspace> {
    // Publish each legacy execution change after its durable admission, before
    // another command for this shipment validates its cached quantities.
    const key = `${this.tenantContext.getTenantId()}:${shipmentId}`;
    const previous = this.legacyShipmentMutationQueues.get(key) ?? Promise.resolve();
    const result = previous.then(operation);
    const tail = result.then(() => undefined, () => undefined);
    this.legacyShipmentMutationQueues.set(key, tail);
    try {
      return await result;
    } finally {
      if (this.legacyShipmentMutationQueues.get(key) === tail) this.legacyShipmentMutationQueues.delete(key);
    }
  }

  private async getShipmentRecord(shipmentId: string, movesStock = false): Promise<ShipmentRecord> {
    const shipments = await this.getShipments();
    const shipment = shipments.find(
      (entry) => entry.shipment.id === shipmentId,
    );

    if (!shipment) {
      throw new NotFoundException('Shipment not found');
    }

    await this.assertPurchaseOrderMutationBoundary(shipment, { legacyCommand: true, movesStock });
    if (shipment.linkedSalesOrder) {
      const source = await this.salesOrdersService.getSalesOrderWorkspace(shipment.linkedSalesOrder.id);
      assertExecutableSalesOrder(source.order);
    }
    return this.workspaceBuilder.hydrateShipmentWorkspace(shipment);
  }

  private requireLoadById(
    shipment: ShipmentWorkspace,
    loadId: string,
  ): ShipmentWorkspace['loads'][number] & { productId: string } {
    if (!loadId?.trim()) {
      throw new BadRequestException('Load id is required');
    }

    const targetLoad = shipment.loads.find((load) => load.id === loadId);

    if (!targetLoad) {
      throw new NotFoundException('Shipment load not found');
    }

    if (targetLoad.productId === null) throw new ConflictException('Match the shipment product before stock operations');
    return targetLoad as ShipmentWorkspace['loads'][number] & { productId: string };
  }

  private async resolveReceiptBarcode(
    shipment: ShipmentWorkspace,
    barcode: string,
  ): Promise<{
    targetLoad: ShipmentWorkspace['loads'][number] & { productId: string };
    matchedBarcode: string;
    matchedBy: 'load_barcode' | 'product_barcode';
  }> {
    const normalizedBarcode = barcode.trim().toUpperCase();

    const executableLoads = shipment.loads.filter(
      (load) =>
        load.availableToReceive > 0 &&
        Boolean(load.linkedPurchaseOrderLineId) &&
        load.executionState !== 'on_hold' &&
        load.allocationPriority !== 'blocked',
    );

    const loadMatches = executableLoads.filter((load) =>
      (load.scanBarcodes ?? []).some(
        (scanBarcode) => scanBarcode.trim().toUpperCase() === normalizedBarcode,
      ),
    );

    if (loadMatches.length === 1) {
      return {
        targetLoad: this.requireLoadById(shipment, loadMatches[0]!.id),
        matchedBarcode: normalizedBarcode,
        matchedBy: 'load_barcode',
      };
    }

    if (loadMatches.length > 1) {
      throw new BadRequestException(
        'Barcode matches multiple shipment loads. Scan a more specific package label.',
      );
    }

    const productMatches =
      await this.productsService.findProductsByBarcode(normalizedBarcode);

    if (productMatches.length === 0) {
      throw new NotFoundException(
        'Barcode not found in shipment scan codes or product barcode registry',
      );
    }

    const matchingLoads = executableLoads.filter((load) =>
      productMatches.some((product) => product.id === load.productId),
    );

    if (matchingLoads.length === 0) {
      throw new BadRequestException(
        'Barcode is valid for a known product, but not for the current shipment receiving queue.',
      );
    }

    if (matchingLoads.length > 1) {
      throw new BadRequestException(
        'Barcode matches multiple receipt-ready loads in this shipment. Scan the package barcode instead.',
      );
    }

    return {
      targetLoad: this.requireLoadById(shipment, matchingLoads[0]!.id),
      matchedBarcode: normalizedBarcode,
      matchedBy: 'product_barcode',
    };
  }

  private validateExecutionInput(
    input: RegisterShipmentExecutionRequest,
  ): number {
    const quantity = Number(input.quantity);

    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new BadRequestException('Quantity must be a positive number');
    }

    if (!input.location?.trim()) {
      throw new BadRequestException('Location is required');
    }

    return quantity;
  }

  private getExecutionLoad(
    shipment: ShipmentWorkspace,
    mode: 'dispatch' | 'receipt' | 'delivery',
    loadId?: string,
  ): ShipmentWorkspace['loads'][number] & { productId: string } {
    const orderedLoads = this.orderLoadsForMode(shipment, mode);
    const targetLoad = loadId === undefined ? orderedLoads[0] : orderedLoads.find((load) => load.id === loadId);
    if (loadId !== undefined && !targetLoad) throw new BadRequestException('Unknown shipment load for this operation');

    if (!targetLoad) {
      throw new BadRequestException(
        'Shipment has no executable loads for this action',
      );
    }

    if (mode === 'dispatch' && !targetLoad.linkedPurchaseOrderLineId) {
      throw new BadRequestException(
        'Selected load cannot be dispatched without a linked purchase-order line',
      );
    }

    if (mode === 'receipt' && !targetLoad.linkedPurchaseOrderLineId) {
      throw new BadRequestException(
        'Selected load cannot be received without a linked purchase-order line',
      );
    }

    if (mode === 'delivery' && !targetLoad.linkedSalesOrderLineId) {
      throw new BadRequestException(
        'Selected load cannot be delivered without a linked sales-order line',
      );
    }

    const availableQuantity =
      mode === 'dispatch'
        ? targetLoad.availableToDispatch
        : mode === 'receipt'
          ? targetLoad.availableToReceive
          : targetLoad.availableToDeliver;

    if (availableQuantity <= 0) {
      throw new BadRequestException(
        'Selected load has no available quantity for this execution action',
      );
    }

    if (
      targetLoad.executionState === 'on_hold' ||
      targetLoad.allocationPriority === 'blocked'
    ) {
      throw new BadRequestException(
        'Selected load is blocked for this execution action',
      );
    }

    if (targetLoad.productId === null) throw new ConflictException('Match the shipment product before stock operations');
    return targetLoad as ShipmentWorkspace['loads'][number] & { productId: string };
  }

  private orderLoadsForMode(
    shipment: ShipmentWorkspace,
    mode: 'dispatch' | 'receipt' | 'delivery',
  ): ShipmentWorkspace['loads'] {
    const metric = (load: ShipmentWorkspace['loads'][number]) =>
      mode === 'dispatch'
        ? load.availableToDispatch
        : mode === 'receipt'
          ? load.availableToReceive
          : load.availableToDeliver;

    return [...shipment.loads].sort((left, right) => {
      const operatorBucketRank = {
        customer_priority: 0,
        standard: 1,
        exception: 2,
        deferred: 3,
      } as const;
      const leftBucketRank =
        operatorBucketRank[left.operatorBucket ?? 'standard'];
      const rightBucketRank =
        operatorBucketRank[right.operatorBucket ?? 'standard'];

      if (leftBucketRank !== rightBucketRank) {
        return leftBucketRank - rightBucketRank;
      }

      const operatorPriorityRank = {
        expedite: 0,
        normal: 1,
        defer: 2,
      } as const;
      const leftOperatorPriority =
        operatorPriorityRank[left.operatorPriority ?? 'normal'];
      const rightOperatorPriority =
        operatorPriorityRank[right.operatorPriority ?? 'normal'];

      if (leftOperatorPriority !== rightOperatorPriority) {
        return leftOperatorPriority - rightOperatorPriority;
      }

      const priorityRank = { ready_now: 0, watch: 1, blocked: 2 } as const;
      const leftPriority = priorityRank[left.allocationPriority];
      const rightPriority = priorityRank[right.allocationPriority];

      if (leftPriority !== rightPriority) {
        return leftPriority - rightPriority;
      }

      const quantityDelta = metric(right) - metric(left);

      if (quantityDelta !== 0) {
        return quantityDelta;
      }

      return left.loadRef.localeCompare(right.loadRef);
    });
  }

  // Returns the number of rows written (updateMany count, or 1 when the DB is
  // disabled). Mutation callers that must not leave the cache ahead of the DB
  // use it to detect a no-op write (0 rows) and revert (BUG-139).
  private async persistShipment(shipment: ShipmentRecord, tx?: Prisma.TransactionClient): Promise<number> {
    if (!this.prismaService.connectionEnabled) {
      return 1;
    }

    // Tenant-scoped update (BUG-131/U1): foreign-id write affects 0 rows.
    const res = await (tx ?? this.prismaService).logShipment.updateMany({
      where: { id: shipment.shipment.id, tenantId: this.tenantContext.getTenantId() },
      data: {
        status: shipment.shipment.status,
        customsState: shipment.shipment.customsState,
        completionSummary: shipment.shipment.completionSummary,
        nextAction: shipment.shipment.nextAction,
        milestonesJson: shipment.milestones as Prisma.InputJsonValue,
        loadsJson: shipment.loads as Prisma.InputJsonValue,
        receiptsJson: shipment.receipts as Prisma.InputJsonValue,
        summaryJson: shipment.summary as Prisma.InputJsonValue,
        timelineJson: shipment.timeline as Prisma.InputJsonValue,
      },
    });
    return res.count;
  }

  private async persistMetadata(shipment:ShipmentRecord,changes:Prisma.LogShipmentUpdateManyMutationInput,entry:ShipmentWorkspace['timeline'][number]){
    if(!this.prismaService.connectionEnabled)return 1;
    const tenantId=this.tenantContext.getTenantId(),id=shipment.shipment.id;
    return this.prismaService.$transaction(async tx=>{
      await lockQualityShipment(tx,tenantId,id);
      const old=await tx.logShipment.findFirst({where:{tenantId,id},select:{timelineJson:true}});
      if(!old)return 0;
      const result=await tx.logShipment.updateMany({where:{tenantId,id},data:{...changes,timelineJson:[entry,...old.timelineJson as ShipmentWorkspace['timeline']]}});
      return result.count;
    });
  }

  async seedIfNeeded(force = false): Promise<void> {
    const existingCount = await this.prismaService.logShipment.count();

    if (!force && process.env.DATABASE_BASELINE_SEED !== 'force' && (existingCount > 0 || process.env.DATABASE_BASELINE_SEED === 'false')) {
      return;
    }

    const tenantId = this.tenantContext.getTenantId();
    for (const entry of DEFAULT_SHIPMENTS) {
      await this.prismaService.logShipment.upsert({
        where: { id: entry.shipment.id },
        update: {
          shipmentNo: entry.shipment.shipmentNo,
          status: entry.shipment.status,
          routeLabel: entry.shipment.routeLabel,
          logisticsOwner: entry.shipment.logisticsOwner,
          linkedPurchaseOrderNo: entry.shipment.linkedPurchaseOrderNo,
          linkedSalesOrderNo: entry.shipment.linkedSalesOrderNo,
          etaDate: entry.shipment.etaDate,
          trackingRef: entry.shipment.trackingRef,
          mode: entry.shipment.mode,
          carrierName: entry.shipment.carrierName,
          fromLocation: entry.shipment.fromLocation,
          toLocation: entry.shipment.toLocation,
          customsState: entry.shipment.customsState,
          completionSummary: entry.shipment.completionSummary,
          nextAction: entry.shipment.nextAction,
          linkedPurchaseOrderJson:
            entry.linkedPurchaseOrder as unknown as Prisma.InputJsonValue,
          linkedSalesOrderJson:
            entry.linkedSalesOrder as unknown as Prisma.InputJsonValue,
          milestonesJson: entry.milestones as Prisma.InputJsonValue,
          loadsJson: entry.loads as Prisma.InputJsonValue,
          receiptsJson: entry.receipts as Prisma.InputJsonValue,
          summaryJson: entry.summary as Prisma.InputJsonValue,
          timelineJson: entry.timeline as Prisma.InputJsonValue,
        },
        create: {
          id: entry.shipment.id,
          tenantId,
          shipmentNo: entry.shipment.shipmentNo,
          status: entry.shipment.status,
          routeLabel: entry.shipment.routeLabel,
          logisticsOwner: entry.shipment.logisticsOwner,
          linkedPurchaseOrderNo: entry.shipment.linkedPurchaseOrderNo,
          linkedSalesOrderNo: entry.shipment.linkedSalesOrderNo,
          etaDate: entry.shipment.etaDate,
          trackingRef: entry.shipment.trackingRef,
          mode: entry.shipment.mode,
          carrierName: entry.shipment.carrierName,
          fromLocation: entry.shipment.fromLocation,
          toLocation: entry.shipment.toLocation,
          customsState: entry.shipment.customsState,
          completionSummary: entry.shipment.completionSummary,
          nextAction: entry.shipment.nextAction,
          linkedPurchaseOrderJson:
            entry.linkedPurchaseOrder as unknown as Prisma.InputJsonValue,
          linkedSalesOrderJson:
            entry.linkedSalesOrder as unknown as Prisma.InputJsonValue,
          milestonesJson: entry.milestones as Prisma.InputJsonValue,
          loadsJson: entry.loads as Prisma.InputJsonValue,
          receiptsJson: entry.receipts as Prisma.InputJsonValue,
          summaryJson: entry.summary as Prisma.InputJsonValue,
          timelineJson: entry.timeline as Prisma.InputJsonValue,
        },
      });
    }
  }

  async clearSeedData(): Promise<void> {
    const ids = DEFAULT_SHIPMENTS.map((e) => e.shipment.id);
    await this.prismaService.logShipment.deleteMany({ where: { id: { in: ids } } });
    // Reload the current tenant's bucket via the shared helper (hydrates +
    // catch-on-failure) and AWAIT it so callers see a fresh cache.
    await this.loadBucket(this.tenantContext.getTenantId());
  }

  /** Reload the current tenant's in-memory bucket from the DB. */
  async reloadFromDb(): Promise<void> {
    await this.loadBucket(this.tenantContext.getTenantId());
  }

  private async loadFromPrisma(): Promise<ShipmentRecord[]> {
    const shipments = await this.prismaService.logShipment.findMany({
      where: { tenantId: this.tenantContext.getTenantId() },
      orderBy: { shipmentNo: 'desc' },
    });

    return shipments.map(entry=>this.storedShipment(entry));
  }

  private storedShipment(entry:LogShipment):ShipmentRecord {
    return {
      shipment: {
        id: entry.id,
        shipmentNo: entry.shipmentNo,
        origin: (entry.origin ?? 'sourced') as PurchaseOrderOrigin,
        externalSource: inboundSourceRecord(entry.externalSourceJson),
        sourcePurchaseOrderId: entry.sourcePurchaseOrderId,
        status: entry.status as ShipmentWorkspace['shipment']['status'],
        routeLabel: entry.routeLabel,
        logisticsOwner: entry.logisticsOwner,
        linkedPurchaseOrderNo: entry.linkedPurchaseOrderNo,
        linkedSalesOrderNo: entry.linkedSalesOrderNo,
        etaDate: entry.etaDate,
        trackingRef: entry.trackingRef,
        mode: entry.mode,
        carrierName: entry.carrierName,
        fromLocation: entry.fromLocation,
        toLocation: entry.toLocation,
        customsState: entry.customsState,
        completionSummary: entry.completionSummary,
        nextAction: entry.nextAction,
        billOfLadingNo: entry.billOfLadingNo ?? null,
        vesselName: entry.vesselName ?? null,
        voyageNo: entry.voyageNo ?? null,
        portOfLoading: entry.portOfLoading ?? null,
        portOfDischarge: entry.portOfDischarge ?? null,
        containerNo: entry.containerNo ?? null,
        awbNo: (entry as Record<string, unknown>).awbNo as string ?? null,
        airline: (entry as Record<string, unknown>).airline as string ?? null,
        departureAirport: (entry as Record<string, unknown>).departureAirport as string ?? null,
        arrivalAirport: (entry as Record<string, unknown>).arrivalAirport as string ?? null,
        direction: entry.direction as ShipmentWorkspace['shipment']['direction'],
        revision: entry.revision,
      },
      linkedPurchaseOrder:
        (entry.linkedPurchaseOrderJson as unknown as ShipmentWorkspace['linkedPurchaseOrder']) ??
        null,
      linkedSalesOrder:
        (entry.linkedSalesOrderJson as unknown as ShipmentWorkspace['linkedSalesOrder']) ??
        null,
      milestones: entry.milestonesJson as ShipmentWorkspace['milestones'],
      loads: (entry.loadsJson as ShipmentWorkspace['loads']).map((load) => ({
        ...load,
        scanBarcodes: load.scanBarcodes ?? [],
        dispatchedQty:
          typeof load.dispatchedQty === 'number'
            ? load.dispatchedQty
            : load.quantity,
      })),
      receipts: entry.receiptsJson as ShipmentWorkspace['receipts'],
      summary: entry.summaryJson as ShipmentWorkspace['summary'],
      packaging: (entry.packagingJson as unknown as ShipmentWorkspace['packaging']) ?? [],
      timeline: entry.timelineJson as ShipmentWorkspace['timeline'],
    };
  }

  async addPackagingUnit(
    shipmentId: string,
    input: { type: string; label: string; markings?: string; weightKg?: number; lengthCm?: number; widthCm?: number; heightCm?: number; parentId?: string },
    actor: AuthUser,
  ): Promise<ShipmentWorkspace> {
    const shipment = await this.getRecordById(shipmentId);
    const VALID_TYPES = ['box', 'pallet', 'container'];
    if (!VALID_TYPES.includes(input.type)) {
      throw new BadRequestException(`Invalid packaging type. Allowed: ${VALID_TYPES.join(', ')}`);
    }
    if (!input.label?.trim()) {
      throw new BadRequestException('Packaging label is required');
    }

    const unit: PackagingUnit = {
      id: randomUUID(),
      type: input.type as PackagingUnit['type'],
      label: input.label.trim(),
      markings: input.markings?.trim() || null,
      weightKg: input.weightKg ?? null,
      lengthCm: input.lengthCm ?? null,
      widthCm: input.widthCm ?? null,
      heightCm: input.heightCm ?? null,
      parentId: input.parentId || null,
      items: [],
    };

    const entry = {
      at: new Date().toISOString(),
      label: `Packaging unit added: ${unit.type} "${unit.label}"`,
      actor: actor.displayName,
    };
    // BUG-139 (BUG-137 invariant): write-before-cache — persist a DRAFT first
    // (the column was never persisted before, and the write was fire-and-forget),
    // then mutate the live record only after the write lands. A failed/no-op
    // write leaves the cache untouched, so there is no revert that could clobber
    // a concurrent committed change.
    const written = await this.persistMetadata(shipment, {packagingJson:[...shipment.packaging,unit] as unknown as Prisma.InputJsonValue},entry);
    if (written === 0) {
      throw new NotFoundException('Shipment not found for the current tenant');
    }

    shipment.packaging.push(unit);
    shipment.timeline.unshift(entry);

    return {
      ...shipment,
      shipment: {
        ...shipment.shipment,
        externalSource: externalInboundSourceView(shipment.shipment.externalSource, actor),
      },
    };
  }

  async removePackagingUnit(
    shipmentId: string,
    unitId: string,
    actor: AuthUser,
  ): Promise<ShipmentWorkspace> {
    const shipment = await this.getRecordById(shipmentId);
    const idx = shipment.packaging.findIndex((u) => u.id === unitId);
    if (idx < 0) throw new NotFoundException('Packaging unit not found');

    const removed = shipment.packaging[idx]!;
    // Compute the post-removal packaging (the unit + its children) WITHOUT
    // mutating the live array yet.
    const nextPackaging = shipment.packaging.filter(
      (u) => u.id !== unitId && u.parentId !== unitId,
    );
    const entry = {
      at: new Date().toISOString(),
      label: `Packaging unit removed: ${removed.type} "${removed.label}"`,
      actor: actor.displayName,
    };
    // BUG-139 (BUG-137 invariant): write-before-cache — persist the draft first,
    // then apply the removal to the live record on success. A failed/no-op write
    // leaves the cache untouched. On success we re-derive the removal from the
    // CURRENT live array so a concurrent add is not clobbered.
    const written = await this.persistMetadata(shipment,{packagingJson:nextPackaging as unknown as Prisma.InputJsonValue},entry);
    if (written === 0) {
      throw new NotFoundException('Shipment not found for the current tenant');
    }

    shipment.packaging = shipment.packaging.filter(
      (u) => u.id !== unitId && u.parentId !== unitId,
    );
    shipment.timeline.unshift(entry);

    return {
      ...shipment,
      shipment: {
        ...shipment.shipment,
        externalSource: externalInboundSourceView(shipment.shipment.externalSource, actor),
      },
    };
  }

  private async assertPurchaseOrderMutationBoundary(
    record: ShipmentWorkspace,
    { legacyCommand = false, movesStock = false, statusWrite }: {
      legacyCommand?: boolean;
      movesStock?: boolean;
      statusWrite?: { tx: Prisma.TransactionClient; nextStatus: ShipmentStatus };
    } = {},
  ) {
    assertOperationalShipment(record.shipment);
    if (legacyCommand && record.shipment.origin && record.shipment.origin !== 'sourced') throw new ConflictException('External shipment requires authoritative logistics commands');
    if (!this.prismaService.connectionEnabled) {
      if (record.linkedPurchaseOrder) {
        const po = await this.procurementService.getPurchaseOrderWorkspace(record.linkedPurchaseOrder.id);
        assertOperationalPurchaseOrder(po.purchaseOrder);
        if (movesStock && po.purchaseOrder.status === 'cancelled') {
          throw new ConflictException('Source purchase order is cancelled');
        }
      }
      return;
    }
    // Source-less ordinary outbound/seed records have no PO boundary to resolve.
    // Cold-load retains the canonical FK even when legacy link JSON is absent.
    if (!statusWrite && !record.linkedPurchaseOrder && !record.shipment.sourcePurchaseOrderId && record.shipment.direction !== 'incoming' && (record.shipment.origin ?? 'sourced') === 'sourced') return;
    const tenantId = this.tenantContext.getTenantId();
    const client = statusWrite?.tx ?? this.prismaService;
    const persisted = await client.logShipment.findFirst({ where: { id: record.shipment.id, tenantId } });
    if (!persisted) throw new NotFoundException('Shipment not found');
    assertOperationalShipment(persisted);
    if (legacyCommand && (persisted.origin ?? 'sourced') !== 'sourced') throw new ConflictException('External shipment requires authoritative logistics commands');
    const linked = persisted.linkedPurchaseOrderJson as { id?: string } | null;
    const ids = new Set([persisted.sourcePurchaseOrderId, linked?.id, record.linkedPurchaseOrder?.id]
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
      .map((id) => id.toLowerCase()));
    if (ids.size === 0 && (persisted.origin ?? 'sourced') !== 'sourced') {
      throw new NotFoundException('Source purchase order not found');
    }
    if (statusWrite) {
      for (const id of [...ids].sort()) {
        await client.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${purchaseOrderInboundLockKey(tenantId, id)}))`);
      }
    }
    const movesForward = statusWrite && statusWrite.nextStatus !== persisted.status
      && SHIPMENT_EXECUTION_STATUSES.includes(statusWrite.nextStatus);
    for (const id of ids) {
      const parent = await client.procPurchaseOrder.findFirst({ where: { id, tenantId } });
      if (!parent) throw new NotFoundException('Source purchase order not found');
      assertOperationalPurchaseOrder(parent);
      if ((movesStock || movesForward) && parent.status === 'cancelled') {
        throw new ConflictException('Source purchase order is cancelled');
      }
      if ((parent.origin ?? 'sourced') !== 'sourced' && (legacyCommand || persisted.direction === 'legacy')) {
        throw new ConflictException('External PO requires authoritative logistics commands');
      }
    }
    return persisted;
  }

  private async getRecordById(shipmentId: string): Promise<ShipmentWorkspace> {
    const shipments = await this.getShipments();
    const record = shipments.find((s) => s.shipment.id === shipmentId);
    if (!record) throw new NotFoundException('Shipment not found');
    await this.assertPurchaseOrderMutationBoundary(record);
    if (record.linkedSalesOrder) {
      const source = await this.salesOrdersService.getSalesOrderWorkspace(record.linkedSalesOrder.id);
      assertExecutableSalesOrder(source.order);
    }
    return record;
  }
}

function expectedIdentity(identity: OutboundEmailIdentity) {
  return {
    provider: identity.provider,
    connectionId: identity.connectionId,
    fromEmail: identity.fromEmail,
    displayName: identity.displayName,
    version: identity.version,
    fingerprint: identity.fingerprint,
    ownership: identity.ownership,
    authorizationVersion: identity.authorizationVersion,
    authorizationFingerprint: identity.authorizationFingerprint,
  };
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function shipmentEmailActiveScopeKey(input: {
  tenantId: string;
  shipmentId: string;
  channelId: string;
  recipient: string;
}): string {
  return sha256(
    stableStringify({
      tenantId: input.tenantId,
      shipmentId: input.shipmentId,
      channelId: input.channelId,
      recipient: input.recipient.trim().toLowerCase(),
    }),
  );
}

function errorCode(error: unknown): string | null {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof (error as { code?: unknown }).code === 'string'
  ) {
    return (error as { code: string }).code;
  }
  return null;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

function notificationKeyConflict(): ConflictException {
  return new ConflictException({
    code: 'SHIPMENT_NOTIFICATION_KEY_REUSED',
    message: 'Idempotency-Key was already used for a different notification',
  });
}

function unknownNonEmailResult(platform: string, recipient: string): ShipmentNotificationResult {
  return {
    platform,
    externalId: recipient,
    ok: false,
    state: 'outcome_unknown',
    error: 'Provider outcome is unknown; reconcile before another send',
  };
}

function persistedNonEmailResult(row: {
  platform: string;
  recipient: string;
  state: string;
  errorCode: string | null;
}): ShipmentNotificationResult {
  if (row.state === 'sent') {
    return { platform: row.platform, externalId: row.recipient, ok: true, state: 'sent' };
  }
  if (row.state === 'failed_before_submission') {
    return {
      platform: row.platform, externalId: row.recipient, ok: false,
      state: 'failed_before_submission',
      error: row.errorCode ?? 'Delivery failed before provider submission',
    };
  }
  return unknownNonEmailResult(row.platform, row.recipient);
}

function unresolvedShipmentEmailResult(
  recipient: string,
  rfcMessageId: string,
): ShipmentNotificationResult {
  return {
    platform: 'email',
    externalId: recipient,
    ok: false,
    state: 'outcome_unknown',
    error: 'Delivery outcome is unknown; do not resend until reconciled',
    rfcMessageId,
  };
}

function persistedShipmentEmailResult(row: {
  state: string;
  recipient: string;
  rfcMessageId: string;
  errorCode: string | null;
}): ShipmentNotificationResult | undefined {
  if (row.state === 'sent') {
    return {
      platform: 'email',
      externalId: row.recipient,
      ok: true,
      state: 'sent',
      rfcMessageId: row.rfcMessageId,
    };
  }
  if (row.state === 'failed_before_submission') {
    return {
      platform: 'email',
      externalId: row.recipient,
      ok: false,
      state: 'failed_before_submission',
      error: row.errorCode ?? 'Delivery failed before provider submission',
      rfcMessageId: row.rfcMessageId,
    };
  }
  if (row.state === 'submitting' || row.state === 'outcome_unknown') {
    return unresolvedShipmentEmailResult(row.recipient, row.rfcMessageId);
  }
  return undefined;
}
