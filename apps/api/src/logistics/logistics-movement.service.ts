import { effectivePromisedDate } from '../sales-orders/sales-order-promise';
import { externalInboundSourceView, inboundSourceRecord } from './external-inbound-source-view';
import { assertOperationalPurchaseOrder, assertOperationalShipment } from '../procurement/purchase-order-origin';
import { assertExecutableSalesOrder } from '../sales-orders/sales-order-history';
import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  forwardRef,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { lockInventoryStock } from '../inventory/inventory-stock-lock';
import type { AuthUser } from '../auth/auth.types';
import { stableStringify } from '../common/idempotency.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { consumeQualityRelease } from './delivery-quality-controls';
import { TasksService } from '../tasks/tasks.service';
import { AuditService } from '../users/audit.service';
import { AlertsService } from '../alerts/alerts.service';
import { inventoryQuantity } from '../inventory/inventory-quantity';
import { inventoryBalanceEffect } from '../inventory/inventory-balance-rule';
import {
  identityWhere,
  type StockIdentity,
} from '../inventory/product-position';
import {
  assertSerialNotAlreadyHeld,
  identityLabel,
  requireTrackedIdentity,
} from '../inventory/tracked-identity';
import type { InventoryMovementType } from '../inventory/inventory.types';
import { purchaseOrderInboundLockKey } from '../procurement/purchase-order-inbound-lock';
import type {
  AllocateInventoryRequest,
  CreateNormalizedShipmentRequest,
  RegisterShipmentDiscrepancyRequest,
  RegisterShipmentExecutionRequest,
  ResolveShipmentDiscrepancyRequest,
  ShipmentDirection,
  ShipmentWorkspace,
  UpdateShipmentLoadHoldRequest,
} from './logistics.types';

type Tx = Prisma.TransactionClient;

interface OperationResult {
  response: Record<string, any>;
  audits: Array<Awaited<ReturnType<AuditService['recordEventDurably']>>>;
}

interface StoredOperationResult {
  response: Record<string, any>;
  replayed: boolean;
}

@Injectable()
export class LogisticsMovementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly auditService: AuditService,
    private readonly tasksService: TasksService,
    @Inject(forwardRef(() => AlertsService))
    private readonly alertsService: AlertsService,
    @Inject(forwardRef(() => InventoryService))
    private readonly inventoryService: InventoryService,
  ) {}

  async isNormalizedShipment(shipmentId: string): Promise<boolean> {
    if (!this.prisma.connectionEnabled || !this.isUuid(shipmentId)) return false;
    return Boolean(
      await this.prisma.logShipment.findFirst({
        where: {
          id: shipmentId,
          tenantId: this.tenantContext.getTenantId(),
          direction: { in: ['incoming', 'outgoing'] },
        },
        select: { id: true },
      }),
    );
  }

  async getWorkspaceOrNull(
    shipmentId: string,
    actor?: AuthUser,
  ): Promise<ShipmentWorkspace | null> {
    if (!this.prisma.connectionEnabled || !this.isUuid(shipmentId)) return null;
    const tenantId = actor
      ? this.assertActor(actor)
      : this.tenantContext.getTenantId();
    const record = await this.prisma.logShipment.findFirst({
      where: {
        id: shipmentId,
        tenantId,
        direction: { in: ['incoming', 'outgoing'] },
      },
      include: {
        sourcePurchaseOrder: true,
        sourceSalesOrder: true,
        lines: {
          orderBy: { createdAt: 'asc' },
          include: {
            inventoryAllocation: true,
            product: { select: { tracksSerial: true, tracksBatch: true } },
          },
        },
        events: { orderBy: [{ occurredAt: 'desc' }, { createdAt: 'desc' }] },
        discrepancies: { orderBy: { createdAt: 'desc' } },
      },
    });
    return record ? await this.toWorkspace(record, actor) : null;
  }

  async createInboundShipment(
    purchaseOrderId: string,
    body: CreateNormalizedShipmentRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<ShipmentWorkspace> {
    this.assertDatabase();
    this.assertUuid(purchaseOrderId, 'purchaseOrderId');
    const result = await this.runOperation(
      'create_inbound',
      null,
      { purchaseOrderId, body },
      actor,
      operationKey,
      (tx) => this.createInboundInTransaction(tx, purchaseOrderId, body, actor),
    );
    const workspace = await this.getWorkspaceOrNull(result.response.shipmentId, actor);
    if (!workspace) throw new NotFoundException('Created shipment not found');
    return workspace;
  }

  /** Trusted intake entry; no controller binds these options from request JSON. */
  async createExternalInboundInTransaction(
    tx: Tx,
    purchaseOrderId: string,
    body: CreateNormalizedShipmentRequest,
    actor: AuthUser,
    source: Pick<Prisma.LogShipmentUncheckedCreateInput, 'externalGroupId' | 'externalSourceJson' | 'containerNo' | 'billOfLadingNo'>,
  ): Promise<OperationResult> {
    this.assertActor(actor);
    return this.createInboundInTransaction(tx, purchaseOrderId, body, actor, true, source);
  }

  private async createInboundInTransaction(
    tx: Tx,
    purchaseOrderId: string,
    body: CreateNormalizedShipmentRequest,
    actor: AuthUser,
    strict = false,
    source: Partial<Pick<Prisma.LogShipmentUncheckedCreateInput, 'externalGroupId' | 'externalSourceJson' | 'containerNo' | 'billOfLadingNo'>> = {},
  ): Promise<OperationResult> {
        const tenantId = this.tenantContext.getTenantId();
        await this.lock(
          tx,
          purchaseOrderInboundLockKey(tenantId, purchaseOrderId),
        );
        const purchaseOrder = await tx.procPurchaseOrder.findFirst({
          where: { id: purchaseOrderId, tenantId },
          include: {
            lines: { orderBy: { createdAt: 'asc' } },
            sourceDemandGroup: true,
          },
        });
        if (!purchaseOrder) throw new NotFoundException('Purchase order not found');
        assertOperationalPurchaseOrder(purchaseOrder);
        if ((purchaseOrder.origin ?? 'sourced') !== 'sourced' && !purchaseOrder.supplierConfirmedAt) {
          throw new ConflictException('External PO requires authoritative supplier confirmation');
        }
        const directReceipt = await tx.procPurchaseOrderReceiptImport.findFirst({
          where: {
            tenantId,
            purchaseOrderId,
            status: 'applied',
          },
          select: { id: true },
        });
        if (directReceipt) {
          throw new ConflictException(
            'This purchase order already has a direct Excel receipt; an inbound shipment cannot be created for it',
          );
        }
        if (
          !['confirmed_by_supplier', 'in_transit', 'partially_received'].includes(
            purchaseOrder.status,
          )
        ) {
          throw new ConflictException(
            `Inbound shipment requires an authoritative supplier commitment; current PO state is ${purchaseOrder.status}`,
          );
        }
        const sourceId = purchaseOrder.sourceDemandGroup?.sourceSalesOrderId ?? this.objectValue(purchaseOrder.linkedSalesOrderJson).id;
        if (typeof sourceId === 'string') {
          const source = await tx.salesOrder.findFirst({ where: { id: sourceId, tenantId } });
          if (!source) throw new NotFoundException('Source sales order not found');
          assertExecutableSalesOrder(source);
        }
        if (purchaseOrder.lines.length === 0) {
          throw new ConflictException('Purchase order has no normalized lines');
        }

        const existingLines = await tx.logShipmentLine.findMany({
          where: {
            tenantId,
            purchaseOrderLineId: { in: purchaseOrder.lines.map((line) => line.id) },
            shipment: { direction: 'incoming', status: { notIn: ['closed', 'historical_executed'] }, origin: { not: 'external_history' } },
          },
          select: { purchaseOrderLineId: true, quantity: true, shortageQty: true, receivedQty: true },
        });
        const assigned = this.sumById(
          existingLines.map((line) => ({
            purchaseOrderLineId: line.purchaseOrderLineId,
            quantity: Prisma.Decimal.max(
              new Prisma.Decimal(0),
              line.quantity.sub(line.shortageQty).sub(strict ? line.receivedQty : 0),
            ),
          })),
          'purchaseOrderLineId',
        );
        if (strict && (!body.lines?.length || new Set(body.lines.map((line) => line.sourceLineId)).size !== body.lines.length))
          throw new BadRequestException('Intake requires distinct positive PO line selections');
        const requested = this.requestedLineQuantities(body.lines);
        const sourceLines = purchaseOrder.lines
          .map((line) => {
            const available = Prisma.Decimal.max(
              new Prisma.Decimal(0),
              line.confirmedQty.sub(strict ? line.receivedQty : 0).sub(assigned.get(line.id) ?? 0),
            );
            const requestedQty = requested.get(line.id);
            const quantity = requestedQty ?? (strict ? new Prisma.Decimal(0) : available);
            if (requestedQty && requestedQty.gt(available)) {
              throw new BadRequestException(
                `Inbound quantity for PO line ${line.id} exceeds unassigned confirmed quantity`,
              );
            }
            return { line, quantity };
          })
          .filter(({ quantity }) => quantity.gt(0));
        this.assertRequestedSourcesExist(requested, sourceLines.map(({ line }) => line.id));
        if (sourceLines.length === 0) {
          throw new ConflictException(
            'No confirmed purchase-order quantity remains for a new inbound shipment',
          );
        }

        if ((purchaseOrder.origin ?? 'sourced') !== 'sourced' && sourceLines.some(({ line }) => !line.productId)) {
          throw new ConflictException('Match external PO products before reserving inbound quantity');
        }
        await lockInventoryStock(tx, tenantId, sourceLines.map(({ line }) => ({ productId: line.productId ?? line.id })));
        const shipmentId = randomUUID();
        const shipmentNo = await this.nextShipmentNo(tx, tenantId);
        const now = new Date();
        const sourceSalesOrderId =
          purchaseOrder.sourceDemandGroup?.sourceSalesOrderId ?? null;
        const linkedSalesOrderJson = this.objectValue(
          purchaseOrder.linkedSalesOrderJson,
        );
        await tx.logShipment.create({
          data: {
            ...source,
            id: shipmentId,
            tenantId,
            shipmentNo,
            direction: 'incoming',
            origin: purchaseOrder.origin ?? 'sourced',
            revision: 1,
            status: 'planned',
            routeLabel:
              body.routeLabel?.trim() ||
              `${body.fromLocation?.trim() || purchaseOrder.supplierCompanyName} → ${body.toLocation?.trim() || 'Tenant warehouse'}`,
            logisticsOwner: body.logisticsOwner?.trim() || actor.displayName,
            linkedPurchaseOrderNo: purchaseOrder.poNo,
            linkedSalesOrderNo:
              typeof linkedSalesOrderJson.orderNo === 'string'
                ? linkedSalesOrderJson.orderNo
                : purchaseOrder.linkedOrderNo || null,
            sourcePurchaseOrderId: purchaseOrder.id,
            sourceSalesOrderId,
            etaDate: body.etaDate?.trim() || purchaseOrder.etaDate || null,
            trackingRef: body.trackingRef?.trim() || '',
            mode: body.mode?.trim() || 'road',
            carrierName: body.carrierName?.trim() || '',
            fromLocation:
              body.fromLocation?.trim() || purchaseOrder.supplierCompanyName,
            toLocation: body.toLocation?.trim() || 'Tenant warehouse',
            customsState: '',
            completionSummary: 'Inbound shipment planned from confirmed supplier quantity.',
            nextAction: 'Record supplier dispatch when carrier evidence is available.',
            linkedPurchaseOrderJson: {
              id: purchaseOrder.id,
              poNo: purchaseOrder.poNo,
              status: purchaseOrder.status,
              supplierCompanyName: purchaseOrder.supplierCompanyName,
            },
            linkedSalesOrderJson:
              Object.keys(linkedSalesOrderJson).length > 0
                ? (linkedSalesOrderJson as Prisma.InputJsonValue)
                : Prisma.JsonNull,
            milestonesJson: this.initialMilestones('incoming', now),
            loadsJson: [],
            receiptsJson: [],
            packagingJson: [],
            summaryJson: this.emptySummary(),
            timelineJson: [
              {
                at: now.toISOString(),
                label: `Inbound shipment created from ${purchaseOrder.poNo}`,
                actor: actor.displayName || actor.login,
              },
            ],
          },
        });
        await tx.logShipmentLine.createMany({
          data: sourceLines.map(({ line, quantity }) => ({
            id: randomUUID(),
            tenantId,
            shipmentId,
            purchaseOrderLineId: line.id,
            demandItemId: line.demandItemId,
            sourceSalesOrderLineId: line.sourceSalesOrderLineId,
            productId: line.productId,
            description: line.description,
            quantity,
            uom: line.uom,
            sourceEvidenceJson: {
              purchaseOrderId: purchaseOrder.id,
              purchaseOrderLineId: line.id,
              demandAwardId: line.demandAwardId,
              demandItemId: line.demandItemId,
              sourceOfferLineId: line.sourceOfferLineId,
            },
          })),
        });
        await this.ensureShipmentTask(
          tx,
          {
            id: shipmentId,
            shipmentNo,
            companyId: purchaseOrder.supplierCompanyId,
            companyName: purchaseOrder.supplierCompanyName,
            nextAction: 'Record supplier dispatch when carrier evidence is available',
          },
          actor,
        );
        const audit = await this.auditService.recordEventDurably(
          {
            actorUserId: actor.id,
            actorLogin: actor.login,
            action: 'shipment.inbound_created',
            entityType: 'shipment',
            entityId: shipmentId,
            entityLabel: shipmentNo,
            detail: {
              purchaseOrderId,
              lineCount: sourceLines.length,
              quantity: sourceLines.reduce((sum, item) => sum.add(item.quantity), new Prisma.Decimal(0)).toString(),
            },
          },
          randomUUID(),
          tx,
        );
        return { response: { shipmentId }, audits: [audit] };
  }

  async allocateInventory(
    body: AllocateInventoryRequest,
    actor: AuthUser,
    operationKey?: string,
  ) {
    this.assertDatabase();
    this.assertUuid(body.salesOrderId, 'salesOrderId');
    this.assertUuid(body.salesOrderLineId, 'salesOrderLineId');
    this.assertUuid(body.productId, 'productId');
    const quantity = this.positiveQuantity(body.quantity);
    const uom = this.requiredText(body.uom, 'uom');
    const result = await this.runOperation(
      'allocate_stock',
      null,
      { ...body, quantity: quantity.toString(), uom },
      actor,
      operationKey,
      async (tx, operationId) => {
        const tenantId = this.tenantContext.getTenantId();
        await lockInventoryStock(tx, tenantId, [{ productId: body.productId, serialNumber: body.serialNumber, batchNumber: body.batchNumber }]);
        const order = await tx.salesOrder.findFirst({
          where: { id: body.salesOrderId, tenantId },
        });
        if (!order) throw new NotFoundException('Sales order not found');
        assertExecutableSalesOrder(order);
        if (['cancelled', 'completed', 'closed'].includes(order.status)) {
          throw new ConflictException(
            `Cannot allocate inventory to a ${order.status} sales order`,
          );
        }
        const salesLine = this.salesOrderLine(
          order.linesJson,
          body.salesOrderLineId,
        );
        const productId = this.stringValue(salesLine.productId);
        if (productId && productId !== body.productId) {
          throw new BadRequestException(
            'Allocation product does not match the sales-order line',
          );
        }
        const orderedQty = this.numberValue(salesLine.quantity);
        const deliveredQty = this.numberValue(salesLine.deliveredQty);
        const allocatedToLine = await tx.logInventoryAllocation.aggregate({
          where: {
            tenantId,
            salesOrderId: order.id,
            sourceSalesOrderLineId: body.salesOrderLineId,
            status: { not: 'released' },
          },
          _sum: { quantity: true, releasedQty: true },
        });
        const existingAllocation = new Prisma.Decimal(
          allocatedToLine._sum.quantity ?? 0,
        ).sub(new Prisma.Decimal(allocatedToLine._sum.releasedQty ?? 0));
        const openQty = new Prisma.Decimal(orderedQty).sub(deliveredQty);
        if (existingAllocation.add(quantity).gt(openQty)) {
          throw new BadRequestException(
            'Allocation exceeds the remaining sales-order line quantity',
          );
        }
        const identity = await requireTrackedIdentity(
          tx,
          tenantId,
          body.productId,
          { serialNumber: body.serialNumber, batchNumber: body.batchNumber },
          { quantity },
        );
        const position = await this.inventoryPosition(
          tx,
          tenantId,
          body.productId,
          identity,
        );
        if (quantity.gt(position.availableQty)) {
          throw new ConflictException(
            `Insufficient free stock${identityLabel(identity)}: requested ${quantity.toString()}, available ${position.availableQty.toString()}`,
          );
        }
        const allocationId = randomUUID();
        const productName =
          this.stringValue(salesLine.productName) ||
          this.stringValue(salesLine.requestedText) ||
          this.stringValue(salesLine.description) ||
          'Product';
        await tx.logInventoryAllocation.create({
          data: {
            id: allocationId,
            tenantId,
            operationId,
            salesOrderId: order.id,
            sourceSalesOrderLineId: body.salesOrderLineId,
            demandItemId: await this.resolveDemandItemId(
              tx,
              tenantId,
              order.id,
              body.salesOrderLineId,
            ),
            productId: body.productId,
            productName,
            quantity,
            uom,
            serialNumber: identity.serialNumber ?? null,
            batchNumber: identity.batchNumber ?? null,
            note: body.note?.trim() || 'Stock allocated to customer-order demand.',
            createdByUserId: actor.id,
          },
        });
        await this.createInventoryMovement(tx, {
          tenantId,
          movementType: 'stock_allocation',
          productId: body.productId,
          productName,
          quantity,
          uom,
          serialNumber: identity.serialNumber ?? null,
          batchNumber: identity.batchNumber ?? null,
          fromBucket: 'main_warehouse_on_hand',
          toBucket: 'main_warehouse_allocated',
          referenceLabel: `${order.orderNo} allocation`,
          note: body.note?.trim() || 'Stock allocated to customer order.',
          actorName: actor.displayName || actor.login,
          inventoryEffect: `Reserved stock increased by ${quantity.toString()} ${uom}.`,
          linkedSalesOrder: { id: order.id, orderNo: order.orderNo, status: order.status },
          salesOrderId: order.id,
          sourceSalesOrderLineId: body.salesOrderLineId,
        });
        const audit = await this.auditService.recordEventDurably(
          {
            actorUserId: actor.id,
            actorLogin: actor.login,
            action: 'inventory.allocated',
            entityType: 'inventory_allocation',
            entityId: allocationId,
            entityLabel: order.orderNo,
            detail: {
              salesOrderId: order.id,
              salesOrderLineId: body.salesOrderLineId,
              productId: body.productId,
              quantity: quantity.toString(),
            },
          },
          randomUUID(),
          tx,
        );
        return { response: { allocationId }, audits: [audit] };
      },
    );
    this.inventoryService.invalidateCache();
    return this.getAllocation(result.response.allocationId, actor);
  }

  async createOutboundShipment(
    salesOrderId: string,
    body: CreateNormalizedShipmentRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<ShipmentWorkspace> {
    this.assertDatabase();
    this.assertUuid(salesOrderId, 'salesOrderId');
    const result = await this.runOperation(
      'create_outbound',
      null,
      { salesOrderId, body },
      actor,
      operationKey,
      async (tx, _operationId) => {
        const tenantId = this.tenantContext.getTenantId();
        await this.lock(tx, `so-outbound:${tenantId}:${salesOrderId}`);
        const order = await tx.salesOrder.findFirst({
          where: { id: salesOrderId, tenantId },
        });
        if (!order) throw new NotFoundException('Sales order not found');
        assertExecutableSalesOrder(order);
        if (!['confirmed', 'in_progress', 'partially_fulfilled'].includes(order.status)) {
          throw new ConflictException(
            `Outbound shipment requires an active committed sales order; current state is ${order.status}`,
          );
        }
        const allocations = await tx.logInventoryAllocation.findMany({
          where: { tenantId, salesOrderId, status: { not: 'released' } },
          orderBy: { createdAt: 'asc' },
        });
        if (allocations.length === 0) {
          throw new ConflictException(
            'Allocate received stock before creating an outbound shipment',
          );
        }
        const existingLines = await tx.logShipmentLine.findMany({
          where: {
            tenantId,
            inventoryAllocationId: { in: allocations.map((item) => item.id) },
            shipment: { direction: 'outgoing', status: { not: 'closed' } },
          },
          select: { inventoryAllocationId: true, quantity: true },
        });
        const assigned = this.sumById(existingLines, 'inventoryAllocationId');
        const requested = this.requestedLineQuantities(body.lines);
        const sourceLines = allocations
          .map((allocation) => {
            const available = Prisma.Decimal.max(
              new Prisma.Decimal(0),
              allocation.quantity
                .sub(allocation.releasedQty)
                .sub(assigned.get(allocation.id) ?? 0),
            );
            const requestedQty = requested.get(allocation.id);
            const quantity = requestedQty ?? available;
            if (requestedQty && requestedQty.gt(available)) {
              throw new BadRequestException(
                `Outbound quantity for allocation ${allocation.id} exceeds unassigned allocated quantity`,
              );
            }
            return { allocation, quantity };
          })
          .filter(({ quantity }) => quantity.gt(0));
        this.assertRequestedSourcesExist(
          requested,
          sourceLines.map(({ allocation }) => allocation.id),
        );
        if (sourceLines.length === 0) {
          throw new ConflictException(
            'No allocated quantity remains for a new outbound shipment',
          );
        }
        await lockInventoryStock(tx, tenantId, sourceLines.map(({ allocation }) => ({ productId: allocation.productId ?? '', serialNumber: allocation.serialNumber, batchNumber: allocation.batchNumber })));
        const shipmentId = randomUUID();
        const shipmentNo = await this.nextShipmentNo(tx, tenantId);
        const now = new Date();
        await tx.logShipment.create({
          data: {
            id: shipmentId,
            tenantId,
            shipmentNo,
            direction: 'outgoing',
            revision: 1,
            status: 'planned',
            routeLabel:
              body.routeLabel?.trim() ||
              `${body.fromLocation?.trim() || 'Tenant warehouse'} → ${body.toLocation?.trim() || order.customerCompanyName}`,
            logisticsOwner: body.logisticsOwner?.trim() || actor.displayName,
            linkedPurchaseOrderNo: null,
            linkedSalesOrderNo: order.orderNo,
            sourceSalesOrderId: order.id,
            etaDate: body.etaDate?.trim() || effectivePromisedDate(order) || null,
            trackingRef: body.trackingRef?.trim() || '',
            mode: body.mode?.trim() || 'road',
            carrierName: body.carrierName?.trim() || '',
            fromLocation: body.fromLocation?.trim() || 'Tenant warehouse',
            toLocation: body.toLocation?.trim() || order.customerCompanyName,
            customsState: '',
            completionSummary: 'Outbound shipment planned from allocated stock.',
            nextAction: 'Record customer dispatch when the allocated load leaves the warehouse.',
            linkedPurchaseOrderJson: Prisma.JsonNull,
            linkedSalesOrderJson: {
              id: order.id,
              orderNo: order.orderNo,
              status: order.status,
              customerCompanyName: order.customerCompanyName,
            },
            milestonesJson: this.initialMilestones('outgoing', now),
            loadsJson: [],
            receiptsJson: [],
            packagingJson: [],
            summaryJson: this.emptySummary(),
            timelineJson: [
              {
                at: now.toISOString(),
                label: `Outbound shipment created from allocated stock for ${order.orderNo}`,
                actor: actor.displayName || actor.login,
              },
            ],
          },
        });
        await tx.logShipmentLine.createMany({
          data: sourceLines.map(({ allocation, quantity }) => ({
            id: randomUUID(),
            tenantId,
            shipmentId,
            inventoryAllocationId: allocation.id,
            demandItemId: allocation.demandItemId,
            sourceSalesOrderLineId: allocation.sourceSalesOrderLineId,
            productId: allocation.productId,
            description: allocation.productName,
            quantity,
            uom: allocation.uom,
            sourceEvidenceJson: {
              allocationId: allocation.id,
              salesOrderId: order.id,
              salesOrderLineId: allocation.sourceSalesOrderLineId,
            },
          })),
        });
        await this.ensureShipmentTask(
          tx,
          {
            id: shipmentId,
            shipmentNo,
            companyId: order.companyId,
            companyName: order.customerCompanyName,
            nextAction: 'Record customer dispatch from allocated stock',
          },
          actor,
        );
        const audit = await this.auditService.recordEventDurably(
          {
            actorUserId: actor.id,
            actorLogin: actor.login,
            action: 'shipment.outbound_created',
            entityType: 'shipment',
            entityId: shipmentId,
            entityLabel: shipmentNo,
            detail: { salesOrderId, allocationCount: sourceLines.length },
          },
          randomUUID(),
          tx,
        );
        return { response: { shipmentId }, audits: [audit] };
      },
    );
    const workspace = await this.getWorkspaceOrNull(result.response.shipmentId, actor);
    if (!workspace) throw new NotFoundException('Created shipment not found');
    return workspace;
  }

  async registerDispatch(
    shipmentId: string,
    body: RegisterShipmentExecutionRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<ShipmentWorkspace> {
    return this.moveQuantity('dispatch', shipmentId, body, actor, operationKey);
  }

  async registerReceipt(
    shipmentId: string,
    body: RegisterShipmentExecutionRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<ShipmentWorkspace> {
    return this.moveQuantity('receipt', shipmentId, body, actor, operationKey);
  }

  async registerDelivery(
    shipmentId: string,
    body: RegisterShipmentExecutionRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<ShipmentWorkspace> {
    return this.moveQuantity('delivery', shipmentId, body, actor, operationKey);
  }

  async holdLine(
    shipmentId: string,
    body: UpdateShipmentLoadHoldRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<ShipmentWorkspace> {
    return this.reportDiscrepancy(
      shipmentId,
      {
        lineId: body.loadId,
        kind: 'hold',
        note: this.requiredText(body.reason, 'reason'),
        expectedRevision: body.expectedRevision,
      },
      actor,
      operationKey,
    );
  }

  async releaseLine(
    shipmentId: string,
    body: UpdateShipmentLoadHoldRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<ShipmentWorkspace> {
    this.assertDatabase();
    this.assertUuid(shipmentId, 'shipmentId');
    this.assertUuid(body.loadId, 'loadId');
    await this.runOperation(
      'release_hold',
      shipmentId,
      body,
      actor,
      operationKey,
      async (tx, operationId) => {
        const tenantId = this.tenantContext.getTenantId();
        const shipment = await this.lockShipment(tx, tenantId, shipmentId);
        this.assertRevision(shipment.revision, body.expectedRevision);
        const line = await tx.logShipmentLine.findFirst({
          where: { id: body.loadId, shipmentId, tenantId },
        });
        if (!line) throw new NotFoundException('Shipment line not found');
        if (!line.holdReason) throw new ConflictException('Shipment line is not on hold');
        const now = new Date();
        await tx.logShipmentLine.update({
          where: { id: line.id },
          data: { holdReason: null },
        });
        await tx.logShipmentDiscrepancy.updateMany({
          where: { shipmentId, shipmentLineId: line.id, kind: 'hold', status: 'open' },
          data: {
            status: 'resolved',
            resolutionNote: body.reason?.trim() || 'Operational hold released.',
            resolvedByUserId: actor.id,
            resolvedAt: now,
          },
        });
        await this.createShipmentEvent(tx, {
          tenantId,
          shipmentId,
          shipmentLineId: line.id,
          operationId,
          eventType: 'release',
          quantity: null,
          fromBucket: 'on_hold',
          toBucket: 'execution_queue',
          location: '',
          note: body.reason?.trim() || 'Operational hold released.',
          evidence: {},
          actor,
          occurredAt: now,
        });
        await this.updateShipmentProjection(tx, shipmentId, actor, 'Shipment hold released');
        const transition = await this.tasksService.transitionControlledSourceTask(
          {
            sourceType: 'shipment',
            sourceId: shipmentId,
            status: 'open',
            nextAction: 'Continue the next valid logistics quantity movement',
            transition: 'shipment.hold_released',
            exceptionReason: null,
          },
          actor,
          tx,
        );
        const audit = await this.auditService.recordEventDurably(
          {
            actorUserId: actor.id,
            actorLogin: actor.login,
            action: 'shipment.hold_released',
            entityType: 'shipment',
            entityId: shipmentId,
            entityLabel: shipment.shipmentNo,
            detail: { lineId: line.id },
          },
          randomUUID(),
          tx,
        );
        return { response: { shipmentId }, audits: [...transition.audits, audit] };
      },
    );
    return this.requireWorkspace(shipmentId, actor);
  }

  async reportDiscrepancy(
    shipmentId: string,
    body: RegisterShipmentDiscrepancyRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<ShipmentWorkspace> {
    this.assertDatabase();
    this.assertUuid(shipmentId, 'shipmentId');
    const note = this.requiredText(body.note, 'note');
    if (!['damage', 'shortage', 'document', 'hold'].includes(body.kind)) {
      throw new BadRequestException('Unsupported discrepancy kind');
    }
    const quantity =
      body.kind === 'damage' || body.kind === 'shortage'
        ? this.positiveQuantity(body.quantity)
        : null;
    const operation = await this.runOperation(
      `report_${body.kind}`,
      shipmentId,
      { ...body, note, quantity: quantity?.toString() ?? null },
      actor,
      operationKey,
      async (tx, operationId) => {
        const tenantId = this.tenantContext.getTenantId();
        const shipment = await this.lockShipment(tx, tenantId, shipmentId, { movesStock: body.kind === 'damage' });
        this.assertRevision(shipment.revision, body.expectedRevision);
        const line = body.lineId
          ? await tx.logShipmentLine.findFirst({
              where: { id: body.lineId, shipmentId, tenantId },
            })
          : null;
        if (body.lineId && !line) throw new NotFoundException('Shipment line not found');
        if ((body.kind === 'damage' || body.kind === 'shortage' || body.kind === 'hold') && !line) {
          throw new BadRequestException(`${body.kind} discrepancy requires a shipment line`);
        }
        // Hoisted: the quarantine movement is written further down, in its own
        // block, and must record the same units this check was made against.
        let damaged: StockIdentity = {};
        if (body.kind === 'damage' && line && quantity) {
          const undamaged = line.receivedQty.sub(line.damagedQty);
          if (quantity.gt(undamaged)) {
            throw new BadRequestException('Damaged quantity exceeds received good stock');
          }
          damaged = await requireTrackedIdentity(
            tx,
            tenantId,
            line.productId,
            { serialNumber: body.serialNumber, batchNumber: body.batchNumber },
            { quantity },
          );
          if (damaged.serialNumber || damaged.batchNumber) {
            // D1: only an identity actually received on this line may be
            // damaged, and only up to what this line still shows as good —
            // a batch received on a different line or shipment is a
            // different question, however much of it sits free elsewhere.
            const onLine = await this.identityProgressOnLine(
              tx,
              tenantId,
              line.id,
              damaged,
            );
            const goodOnLine = onLine.receivedQty.sub(onLine.damagedQty);
            if (quantity.gt(goodOnLine)) {
              throw new ConflictException({
                code: 'INVENTORY_IDENTITY_NOT_ON_LINE',
                message: `Damaged quantity${identityLabel(damaged)} exceeds what this shipment line received: available ${goodOnLine.toString()}`,
                available: goodOnLine.toNumber(),
              });
            }
          }
          const position = line.productId
            ? await this.inventoryPosition(tx, tenantId, line.productId, damaged)
            : null;
          if (position && quantity.gt(position.availableQty)) {
            throw new ConflictException(
              `Damaged quantity${identityLabel(damaged)} is already allocated or no longer available as free stock`,
            );
          }
          await tx.logShipmentLine.update({
            where: { id: line.id },
            data: { damagedQty: { increment: quantity } },
          });
        }
        if (body.kind === 'shortage' && line && quantity) {
          const outstanding = line.supplierDispatchedQty
            .sub(line.receivedQty)
            .sub(line.shortageQty);
          if (quantity.gt(outstanding)) {
            throw new BadRequestException(
              'Shortage quantity exceeds dispatched quantity still awaiting receipt',
            );
          }
          await tx.logShipmentLine.update({
            where: { id: line.id },
            data: { shortageQty: { increment: quantity } },
          });
        }
        if (body.kind === 'hold' && line) {
          if (line.holdReason) throw new ConflictException('Shipment line is already on hold');
          await tx.logShipmentLine.update({
            where: { id: line.id },
            data: { holdReason: note },
          });
        }
        const now = new Date();
        const discrepancyId = randomUUID();
        await tx.logShipmentDiscrepancy.create({
          data: {
            id: discrepancyId,
            tenantId,
            operationId,
            shipmentId,
            shipmentLineId: line?.id ?? null,
            kind: body.kind,
            quantity,
            note,
            evidenceJson: (body.evidence ?? {}) as Prisma.InputJsonValue,
            createdByUserId: actor.id,
          },
        });
        const eventId = await this.createShipmentEvent(tx, {
          tenantId,
          shipmentId,
          shipmentLineId: line?.id ?? null,
          operationId,
          eventType:
            body.kind === 'document' ? 'document_discrepancy' : body.kind,
          quantity,
          fromBucket: body.kind === 'damage' ? 'main_warehouse_on_hand' : null,
          toBucket: body.kind === 'damage' ? 'quarantine' : body.kind === 'hold' ? 'on_hold' : null,
          location: body.location?.trim() || '',
          note,
          evidence: body.evidence ?? {},
          actor,
          occurredAt: now,
        });
        if (body.kind === 'damage' && line?.productId && quantity) {
          await this.createInventoryMovement(tx, {
            tenantId,
            movementType: 'damage_quarantine',
            productId: line.productId,
            productName: line.description,
            quantity,
            uom: line.uom,
            serialNumber: damaged.serialNumber ?? null,
            batchNumber: damaged.batchNumber ?? null,
            fromBucket: 'main_warehouse_on_hand',
            toBucket: 'quarantine',
            referenceLabel: `${shipment.shipmentNo} damage`,
            note,
            actorName: actor.displayName || actor.login,
            inventoryEffect: `Free on-hand stock decreased by ${quantity.toString()} ${line.uom}; quantity moved to quarantine.`,
            shipmentId,
            shipmentLineId: line.id,
            shipmentEventId: eventId,
            purchaseOrderId: shipment.sourcePurchaseOrderId,
            purchaseOrderLineId: line.purchaseOrderLineId,
            salesOrderId: shipment.sourceSalesOrderId,
            sourceSalesOrderLineId: line.sourceSalesOrderLineId,
          });
        }
        await this.updateShipmentProjection(tx, shipmentId, actor, `${body.kind} discrepancy reported`);
        await this.ensureShipmentTask(
          tx,
          {
            id: shipmentId,
            shipmentNo: shipment.shipmentNo,
            companyId: null,
            companyName: shipment.routeLabel,
            nextAction: `Resolve ${body.kind} discrepancy`,
          },
          actor,
        );
        const transition = await this.tasksService.transitionControlledSourceTask(
          {
            sourceType: 'shipment',
            sourceId: shipmentId,
            status: 'open',
            nextAction: `Resolve ${body.kind} discrepancy: ${note}`,
            transition: `shipment.${body.kind}_reported`,
            exceptionReason: body.kind,
          },
          actor,
          tx,
        );
        const audit = await this.auditService.recordEventDurably(
          {
            actorUserId: actor.id,
            actorLogin: actor.login,
            action: `shipment.${body.kind}_reported`,
            entityType: 'shipment_discrepancy',
            entityId: discrepancyId,
            entityLabel: shipment.shipmentNo,
            detail: { shipmentId, lineId: line?.id ?? null, quantity: quantity?.toString() ?? null },
          },
          randomUUID(),
          tx,
        );
        return {
          response: {
            shipmentId,
            discrepancyId,
            shipmentNo: shipment.shipmentNo,
            discrepancyKind: body.kind,
          },
          audits: [...transition.audits, audit],
        };
      },
    );
    this.inventoryService.invalidateCache();
    const workspace = await this.requireWorkspace(shipmentId, actor);
    if (!operation.replayed) {
      await this.alertsService.createAlert({
        severity: 'attention',
        category: 'shipment_exception',
        title: `Shipment ${workspace.shipment.shipmentNo}: ${body.kind} exception`,
        detail: note,
        entityType: 'shipment',
        entityId: shipmentId,
        entityLabel: workspace.shipment.shipmentNo,
      });
    }
    return workspace;
  }

  async resolveDiscrepancy(
    shipmentId: string,
    discrepancyId: string,
    body: ResolveShipmentDiscrepancyRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<ShipmentWorkspace> {
    this.assertDatabase();
    this.assertUuid(shipmentId, 'shipmentId');
    this.assertUuid(discrepancyId, 'discrepancyId');
    const resolutionNote = this.requiredText(body.resolutionNote, 'resolutionNote');
    await this.runOperation(
      'resolve_discrepancy',
      shipmentId,
      { discrepancyId, resolutionNote },
      actor,
      operationKey,
      async (tx, operationId) => {
        const tenantId = this.tenantContext.getTenantId();
        const shipment = await this.lockShipment(tx, tenantId, shipmentId);
        const discrepancy = await tx.logShipmentDiscrepancy.findFirst({
          where: { id: discrepancyId, shipmentId, tenantId },
        });
        if (!discrepancy) throw new NotFoundException('Shipment discrepancy not found');
        if (discrepancy.status === 'resolved') {
          throw new ConflictException('Shipment discrepancy is already resolved');
        }
        const now = new Date();
        await tx.logShipmentDiscrepancy.update({
          where: { id: discrepancy.id },
          data: {
            status: 'resolved',
            resolutionNote,
            resolvedByUserId: actor.id,
            resolvedAt: now,
          },
        });
        if (discrepancy.kind === 'hold' && discrepancy.shipmentLineId) {
          await tx.logShipmentLine.update({
            where: { id: discrepancy.shipmentLineId },
            data: { holdReason: null },
          });
        }
        await this.createShipmentEvent(tx, {
          tenantId,
          shipmentId,
          shipmentLineId: discrepancy.shipmentLineId,
          operationId,
          eventType: 'discrepancy_resolved',
          quantity: discrepancy.quantity,
          fromBucket: 'exception',
          toBucket: 'execution_queue',
          location: '',
          note: resolutionNote,
          evidence: { discrepancyId },
          actor,
          occurredAt: now,
        });
        await this.updateShipmentProjection(tx, shipmentId, actor, 'Shipment discrepancy resolved');
        const remaining = await tx.logShipmentDiscrepancy.count({
          where: { shipmentId, tenantId, status: 'open', id: { not: discrepancy.id } },
        });
        const transition = await this.tasksService.transitionControlledSourceTask(
          {
            sourceType: 'shipment',
            sourceId: shipmentId,
            status: 'open',
            nextAction:
              remaining > 0
                ? 'Resolve remaining shipment discrepancies'
                : 'Continue the next valid logistics quantity movement',
            transition: 'shipment.discrepancy_resolved',
            exceptionReason: remaining > 0 ? 'shipment_exception' : null,
          },
          actor,
          tx,
        );
        const audit = await this.auditService.recordEventDurably(
          {
            actorUserId: actor.id,
            actorLogin: actor.login,
            action: 'shipment.discrepancy_resolved',
            entityType: 'shipment_discrepancy',
            entityId: discrepancy.id,
            entityLabel: shipment.shipmentNo,
            detail: { shipmentId, resolutionNote },
          },
          randomUUID(),
          tx,
        );
        return { response: { shipmentId }, audits: [...transition.audits, audit] };
      },
    );
    return this.requireWorkspace(shipmentId, actor);
  }

  async closeShipment(
    shipmentId: string,
    expectedRevision: number | undefined,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<ShipmentWorkspace> {
    this.assertDatabase();
    this.assertUuid(shipmentId, 'shipmentId');
    await this.runOperation(
      'close',
      shipmentId,
      { expectedRevision },
      actor,
      operationKey,
      async (tx, _operationId) => {
        const tenantId = this.tenantContext.getTenantId();
        const shipment = await this.lockShipment(tx, tenantId, shipmentId);
        this.assertRevision(shipment.revision, expectedRevision);
        if (shipment.status === 'closed') {
          return { response: { shipmentId }, audits: [] };
        }
        const [lines, openDiscrepancies] = await Promise.all([
          tx.logShipmentLine.findMany({ where: { tenantId, shipmentId } }),
          tx.logShipmentDiscrepancy.count({
            where: { tenantId, shipmentId, status: 'open' },
          }),
        ]);
        if (openDiscrepancies > 0) {
          throw new ConflictException('Resolve every shipment discrepancy before closure');
        }
        const complete = lines.length > 0 && lines.every((line) =>
          shipment.direction === 'incoming'
            ? line.receivedQty.add(line.shortageQty).gte(line.quantity)
            : line.deliveredQty.gte(line.quantity),
        );
        if (!complete) {
          throw new ConflictException('Every shipment line must be complete before closure');
        }
        const now = new Date();
        await tx.logShipment.update({
          where: { id: shipmentId },
          data: {
            status: 'closed',
            revision: { increment: 1 },
            completionSummary: 'Shipment movement and exceptions reconciled; shipment closed.',
            nextAction: 'No further logistics action required.',
            timelineJson: [
              {
                at: now.toISOString(),
                label: 'Shipment closed after quantity reconciliation',
                actor: actor.displayName || actor.login,
              },
              ...this.arrayValue(shipment.timelineJson),
            ] as Prisma.InputJsonValue,
          },
        });
        const transition = await this.tasksService.transitionControlledSourceTask(
          {
            sourceType: 'shipment',
            sourceId: shipmentId,
            status: 'done',
            nextAction: 'No further logistics action required',
            transition: 'shipment.closed',
          },
          actor,
          tx,
        );
        const audit = await this.auditService.recordEventDurably(
          {
            actorUserId: actor.id,
            actorLogin: actor.login,
            action: 'shipment.closed',
            entityType: 'shipment',
            entityId: shipmentId,
            entityLabel: shipment.shipmentNo,
            detail: { direction: shipment.direction, lineCount: lines.length },
          },
          randomUUID(),
          tx,
        );
        return { response: { shipmentId }, audits: [...transition.audits, audit] };
      },
    );
    return this.requireWorkspace(shipmentId, actor);
  }

  private async moveQuantity(
    mode: 'dispatch' | 'receipt' | 'delivery',
    shipmentId: string,
    body: RegisterShipmentExecutionRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<ShipmentWorkspace> {
    this.assertDatabase();
    this.assertUuid(shipmentId, 'shipmentId');
    this.assertUuid(body.loadId, 'loadId');
    const quantity = this.positiveQuantity(body.quantity);
    const location = this.requiredText(body.location, 'location');
    const note = body.note?.trim() || `${mode} quantity posted.`;
    await this.runOperation(
      mode,
      shipmentId,
      { ...body, quantity: quantity.toString(), location, note },
      actor,
      operationKey,
      async (tx, operationId) => {
        const tenantId = this.tenantContext.getTenantId();
        const shipment = await this.lockShipment(tx, tenantId, shipmentId, { movesStock: true });
        this.assertRevision(shipment.revision, body.expectedRevision);
        const line = await tx.logShipmentLine.findFirst({
          where: { id: body.loadId, shipmentId, tenantId },
          include: { inventoryAllocation: true },
        });
        if (!line) throw new NotFoundException('Shipment line not found');
        if (line.holdReason) {
          throw new ConflictException(`Shipment line is on hold: ${line.holdReason}`);
        }
        const direction = shipment.direction as ShipmentDirection;
        if (mode === 'receipt' && direction !== 'incoming') {
          throw new ConflictException('Warehouse receipt is valid only for inbound shipments');
        }
        if (mode === 'delivery' && direction !== 'outgoing') {
          throw new ConflictException('Customer delivery is valid only for outbound shipments');
        }
        const isInboundDispatch = mode === 'dispatch' && direction === 'incoming';
        const isOutboundDispatch = mode === 'dispatch' && direction === 'outgoing';
        if (mode === 'dispatch' && !isInboundDispatch && !isOutboundDispatch) {
          throw new ConflictException('Legacy shipment cannot use normalized movement execution');
        }
        const available = isInboundDispatch
          ? line.quantity.sub(line.supplierDispatchedQty)
          : isOutboundDispatch
            ? line.quantity.sub(line.customerDispatchedQty)
            : mode === 'receipt'
              ? line.supplierDispatchedQty.sub(line.receivedQty).sub(line.shortageQty)
              : line.customerDispatchedQty.sub(line.deliveredQty);
        if (quantity.gt(available)) {
          throw new BadRequestException(
            `${mode} quantity exceeds available quantity ${available.toString()} on the selected shipment line`,
          );
        }
        if (isOutboundDispatch && !line.inventoryAllocation) {
          throw new ConflictException('Outbound shipment line has no inventory allocation');
        }
        const orderId = shipment.sourceSalesOrderId ?? line.inventoryAllocation?.salesOrderId;
        if (isOutboundDispatch && (!orderId || line.inventoryAllocation?.salesOrderId !== orderId ||
            line.inventoryAllocation?.sourceSalesOrderLineId !== line.sourceSalesOrderLineId)) {
          throw new ConflictException('Shipment line and allocation must identify the same order line');
        }
        const releases = isOutboundDispatch && orderId
          ? await consumeQualityRelease(tx,tenantId,shipmentId,{ id:line.id, orderLineId:line.sourceSalesOrderLineId, productId:line.productId,uom:line.uom },
            orderId,quantity)
          : [];

        const eventType = isInboundDispatch
          ? 'supplier_dispatch'
          : isOutboundDispatch
            ? 'customer_dispatch'
            : mode === 'receipt'
              ? 'warehouse_receipt'
              : 'customer_delivery';
        const buckets = this.eventBuckets(eventType);
        const now = new Date();
        const eventId = await this.createShipmentEvent(tx, {
          tenantId,
          shipmentId,
          shipmentLineId: line.id,
          operationId,
          eventType,
          quantity,
          fromBucket: buckets.from,
          toBucket: buckets.to,
          location,
          note,
          evidence: {
            sourceType: body.sourceType ?? 'manual',
            ...(releases.length ? { releases } : {}),
            barcode: body.barcode?.trim() || null,
          },
          actor,
          occurredAt: now,
        });

        if (isInboundDispatch) {
          await tx.logShipmentLine.update({
            where: { id: line.id },
            data: { supplierDispatchedQty: { increment: quantity } },
          });
          if (!line.purchaseOrderLineId || !shipment.sourcePurchaseOrderId) {
            throw new ConflictException('Inbound shipment line has no purchase-order source');
          }
          await tx.procPurchaseOrderLine.update({
            where: { id: line.purchaseOrderLineId },
            data: { supplierDispatchedQty: { increment: quantity } },
          });
          await tx.procPurchaseOrder.update({
            where: { id: shipment.sourcePurchaseOrderId },
            data: {
              status: 'in_transit',
              nextAction: 'Track inbound transit and post warehouse receipt evidence.',
            },
          });
        } else if (isOutboundDispatch) {
          await tx.logShipmentLine.update({
            where: { id: line.id },
            data: { customerDispatchedQty: { increment: quantity } },
          });
          await tx.logInventoryAllocation.update({
            where: { id: line.inventoryAllocation!.id },
            data: {
              dispatchedQty: { increment: quantity },
              status: line.inventoryAllocation!.dispatchedQty.add(quantity).gte(
                line.inventoryAllocation!.quantity.sub(line.inventoryAllocation!.releasedQty),
              )
                ? 'dispatched'
                : 'partially_dispatched',
            },
          });
        } else if (mode === 'receipt') {
          await tx.logShipmentLine.update({
            where: { id: line.id },
            data: { receivedQty: { increment: quantity } },
          });
          if (!line.purchaseOrderLineId || !shipment.sourcePurchaseOrderId) {
            throw new ConflictException('Inbound receipt has no purchase-order source');
          }
          await tx.procPurchaseOrderLine.update({
            where: { id: line.purchaseOrderLineId },
            data: { receivedQty: { increment: quantity } },
          });
          await this.updatePurchaseOrderReceiptState(
            tx,
            tenantId,
            shipment.sourcePurchaseOrderId,
          );
        } else {
          await tx.logShipmentLine.update({
            where: { id: line.id },
            data: { deliveredQty: { increment: quantity } },
          });
          await tx.logInventoryAllocation.update({
            where: { id: line.inventoryAllocation!.id },
            data: {
              deliveredQty: { increment: quantity },
              status: line.inventoryAllocation!.deliveredQty.add(quantity).gte(
                line.inventoryAllocation!.quantity.sub(line.inventoryAllocation!.releasedQty),
              )
                ? 'delivered'
                : 'partially_delivered',
            },
          });
          if (!shipment.sourceSalesOrderId || !line.sourceSalesOrderLineId) {
            throw new ConflictException('Customer delivery has no sales-order source');
          }
          await this.updateSalesOrderDeliveryState(
            tx,
            tenantId,
            shipment.sourceSalesOrderId,
            line.sourceSalesOrderLineId,
            quantity,
          );
        }

        // Which units this movement is about.
        //
        // Inbound, the operator says so: stock arriving from a supplier has no
        // identity until somebody writes one down, and a tracked product may
        // not be shelved without it — otherwise it can never be allocated,
        // because every batch would hold nothing.
        //
        // Outbound, nobody is asked. The units were named when they were
        // reserved, and asking again would let a dispatch ship a batch other
        // than the one it holds. If the reservation says nothing and the
        // product is tracked, the trail is already broken and the dispatch
        // stops rather than shipping an anonymous unit.
        const moved =
          eventType === 'warehouse_receipt'
            ? await requireTrackedIdentity(
                tx,
                tenantId,
                line.productId,
                {
                  serialNumber: body.serialNumber,
                  batchNumber: body.batchNumber,
                },
                { quantity },
              )
            : eventType === 'customer_dispatch' || eventType === 'customer_delivery'
              ? await requireTrackedIdentity(
                  tx,
                  tenantId,
                  line.productId,
                  {
                    serialNumber: line.inventoryAllocation?.serialNumber ?? undefined,
                    batchNumber: line.inventoryAllocation?.batchNumber ?? undefined,
                  },
                  {
                    quantity,
                    unnamedMessage:
                      'This product is tracked, but the reservation this line ships against does not name the units. Allocate the batch or serial before dispatching.',
                  },
                )
              : {};
        if (eventType === 'warehouse_receipt') {
          await assertSerialNotAlreadyHeld(tx, tenantId, line.productId, moved);
        }

        await this.createInventoryMovement(tx, {
          tenantId,
          movementType:
            eventType === 'supplier_dispatch'
              ? 'inbound_in_transit'
              : eventType === 'warehouse_receipt'
                ? 'warehouse_receipt'
                : eventType === 'customer_dispatch'
                  ? 'customer_dispatch'
                  : 'customer_delivery',
          productId: line.productId ?? line.description,
          productName: line.description,
          quantity,
          uom: line.uom,
          serialNumber: moved.serialNumber ?? null,
          batchNumber: moved.batchNumber ?? null,
          fromBucket: buckets.from,
          toBucket: buckets.to,
          referenceLabel: `${shipment.shipmentNo} ${eventType}`,
          note,
          actorName: actor.displayName || actor.login,
          inventoryEffect: `${eventType.replace(/_/g, ' ')}: ${quantity.toString()} ${line.uom}.`,
          shipmentId,
          shipmentLineId: line.id,
          shipmentEventId: eventId,
          purchaseOrderId: shipment.sourcePurchaseOrderId,
          purchaseOrderLineId: line.purchaseOrderLineId,
          salesOrderId: shipment.sourceSalesOrderId,
          sourceSalesOrderLineId: line.sourceSalesOrderLineId,
        });

        await this.updateShipmentProjection(tx, shipmentId, actor, `${eventType.replace(/_/g, ' ')} posted`);
        const nextAction =
          eventType === 'supplier_dispatch'
            ? 'Track transit and post warehouse receipt'
            : eventType === 'warehouse_receipt'
              ? 'Allocate received stock or receive remaining supplier quantity'
              : eventType === 'customer_dispatch'
                ? 'Track carrier delivery and capture proof of delivery'
                : 'Deliver remaining quantity or close shipment';
        const waitsForTransit =
          eventType === 'supplier_dispatch' || eventType === 'customer_dispatch';
        const transition = await this.tasksService.transitionControlledSourceTask(
          {
            sourceType: 'shipment',
            sourceId: shipmentId,
            status: waitsForTransit ? 'waiting' : 'open',
            nextAction,
            transition: `shipment.${eventType}`,
            waitingPartyType: waitsForTransit ? 'other' : null,
            waitingReason: waitsForTransit ? 'Physical goods are in transit' : null,
          },
          actor,
          tx,
        );
        const audit = await this.auditService.recordEventDurably(
          {
            actorUserId: actor.id,
            actorLogin: actor.login,
            action: `shipment.${eventType}`,
            entityType: 'shipment',
            entityId: shipmentId,
            entityLabel: shipment.shipmentNo,
            detail: { lineId: line.id, quantity: quantity.toString(), location },
          },
          randomUUID(),
          tx,
        );
        return { response: { shipmentId, eventId }, audits: [...transition.audits, audit] };
      },
    );
    this.inventoryService.invalidateCache();
    return this.requireWorkspace(shipmentId, actor);
  }

  private async runOperation(
    kind: string,
    shipmentId: string | null,
    request: unknown,
    actor: AuthUser,
    operationKey: string | undefined,
    handler: (tx: Tx, operationId: string) => Promise<OperationResult>,
  ): Promise<StoredOperationResult> {
    const tenantId = this.assertActor(actor);
    const key = this.operationKey(operationKey);
    const operationKeyHash = this.hash(key);
    const requestHash = this.hash(stableStringify(request));
    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lock(
        tx,
        `shipment-operation:${tenantId}:${actor.id}:${kind}:${operationKeyHash}`,
      );
      if (shipmentId) await this.lockShipment(tx, tenantId, shipmentId, { allowClosed: true });
      const existing = await tx.logShipmentOperation.findUnique({
        where: {
          tenantId_actorUserId_kind_operationKeyHash: {
            tenantId,
            actorUserId: actor.id,
            kind,
            operationKeyHash,
          },
        },
      });
      if (existing) {
        if (existing.requestHash !== requestHash) {
          throw new ConflictException(
            'Idempotency key was already used with a different logistics request',
          );
        }
        return {
          response: existing.responseJson as unknown as Record<string, any>,
          replayed: true,
          audits: [],
        };
      }
      const operationId = randomUUID();
      await tx.logShipmentOperation.create({
        data: {
          id: operationId,
          tenantId,
          kind,
          shipmentId,
          actorUserId: actor.id,
          operationKeyHash,
          requestHash,
          responseJson: { state: 'pending' },
        },
      });
      const result = await handler(tx, operationId);
      const resolvedShipmentId =
        typeof result.response.shipmentId === 'string'
          ? result.response.shipmentId
          : shipmentId;
      await tx.logShipmentOperation.update({
        where: { id: operationId },
        data: {
          shipmentId: resolvedShipmentId,
          responseJson: this.json(result.response),
        },
      });
      return { response: result.response, replayed: false, audits: result.audits };
    });
    for (const audit of outcome.audits) this.auditService.rememberEvent(audit);
    return { response: outcome.response, replayed: outcome.replayed };
  }

  private async getAllocation(allocationId: string, actor: AuthUser) {
    const tenantId = this.assertActor(actor);
    const allocation = await this.prisma.logInventoryAllocation.findFirst({
      where: { id: allocationId, tenantId },
    });
    if (!allocation) throw new NotFoundException('Inventory allocation not found');
    return {
      id: allocation.id,
      salesOrderId: allocation.salesOrderId,
      salesOrderLineId: allocation.sourceSalesOrderLineId,
      productId: allocation.productId,
      productName: allocation.productName,
      quantity: allocation.quantity.toNumber(),
      releasedQty: allocation.releasedQty.toNumber(),
      dispatchedQty: allocation.dispatchedQty.toNumber(),
      deliveredQty: allocation.deliveredQty.toNumber(),
      uom: allocation.uom,
      status: allocation.status,
      createdAt: allocation.createdAt.toISOString(),
    };
  }

  private async requireWorkspace(shipmentId: string, actor: AuthUser) {
    const workspace = await this.getWorkspaceOrNull(shipmentId, actor);
    if (!workspace) throw new NotFoundException('Shipment not found');
    return workspace;
  }

  private async toWorkspace(record: any, actor?: AuthUser): Promise<ShipmentWorkspace> {
    const direction = record.direction as ShipmentDirection;
    const historical = record.origin === 'external_history' || record.status === 'historical_executed';
    // Contract 1 / D2: every line names what arrived on it and what of that
    // has already been damaged, per identity. One query for the whole
    // shipment, not one per line — the movements are grouped below by the
    // shipmentLineId and identity they were actually posted against.
    const identityMovements: Array<{
      shipmentLineId: string | null;
      serialNumber: string | null;
      batchNumber: string | null;
      quantity: Prisma.Decimal;
      movementType: string;
    }> = record.lines.length
      ? await this.prisma.logInventoryMovement.findMany({
          where: {
            tenantId: record.tenantId,
            shipmentId: record.id,
            movementType: { in: ['warehouse_receipt', 'damage_quarantine'] },
          },
          select: {
            shipmentLineId: true,
            serialNumber: true,
            batchNumber: true,
            quantity: true,
            movementType: true,
          },
        })
      : [];
    const identitiesByLine = new Map<
      string,
      Map<
        string,
        {
          serialNumber: string | null;
          batchNumber: string | null;
          receivedQty: Prisma.Decimal;
          damagedQty: Prisma.Decimal;
        }
      >
    >();
    for (const movement of identityMovements) {
      if (!movement.shipmentLineId) continue;
      if (!movement.serialNumber && !movement.batchNumber) continue;
      const key = `${movement.serialNumber ?? ''}|${movement.batchNumber ?? ''}`;
      const forLine = identitiesByLine.get(movement.shipmentLineId) ?? new Map();
      const entry = forLine.get(key) ?? {
        serialNumber: movement.serialNumber,
        batchNumber: movement.batchNumber,
        receivedQty: new Prisma.Decimal(0),
        damagedQty: new Prisma.Decimal(0),
      };
      const quantity = new Prisma.Decimal(movement.quantity);
      if (movement.movementType === 'warehouse_receipt') {
        entry.receivedQty = entry.receivedQty.add(quantity);
      } else {
        entry.damagedQty = entry.damagedQty.add(quantity);
      }
      forLine.set(key, entry);
      identitiesByLine.set(movement.shipmentLineId, forLine);
    }

    const loads = record.lines.map((line: any) => {
      const quantity = line.quantity.toNumber();
      const dispatched =
        direction === 'incoming'
          ? line.supplierDispatchedQty.toNumber()
          : line.customerDispatchedQty.toNumber();
      const received =
        direction === 'incoming'
          ? line.receivedQty.toNumber()
          : line.customerDispatchedQty.toNumber();
      const delivered = line.deliveredQty.toNumber();
      const availableToDispatch = historical ? 0 : Math.max(quantity - dispatched, 0);
      const availableToReceive =
        !historical && direction === 'incoming'
          ? Math.max(dispatched - line.receivedQty.toNumber() - line.shortageQty.toNumber(), 0)
          : 0;
      const availableToDeliver =
        !historical && direction === 'outgoing' ? Math.max(dispatched - delivered, 0) : 0;
      const holdReason = line.holdReason ?? null;
      const completed =
        direction === 'incoming'
          ? line.receivedQty.add(line.shortageQty).gte(line.quantity)
          : line.deliveredQty.gte(line.quantity);
      const blockingReason = holdReason;
      const tracksSerial: boolean = line.product?.tracksSerial ?? false;
      const tracksBatch: boolean = line.product?.tracksBatch ?? false;
      const receivedIdentities =
        tracksSerial || tracksBatch
          ? Array.from(identitiesByLine.get(line.id)?.values() ?? [])
              .map((entry) => ({
                serialNumber: entry.serialNumber,
                batchNumber: entry.batchNumber,
                receivedQty: entry.receivedQty.toNumber(),
                damagedQty: entry.damagedQty.toNumber(),
              }))
              .sort(
                (a, b) =>
                  (a.batchNumber ?? '').localeCompare(b.batchNumber ?? '') ||
                  (a.serialNumber ?? '').localeCompare(b.serialNumber ?? ''),
              )
          : [];
      const executionState = completed
        ? 'completed'
        : holdReason
          ? 'on_hold'
          : availableToDeliver > 0 && delivered > 0
            ? 'partial_delivery'
            : availableToDeliver > 0
              ? 'ready_for_delivery'
              : availableToReceive > 0
                ? 'awaiting_receipt'
                : 'awaiting_dispatch';
      return {
        id: line.id,
        loadRef: `${record.shipmentNo}-${String(record.lines.indexOf(line) + 1).padStart(2, '0')}`,
        description: line.description,
        productId: line.productId ?? null,
        productName: line.description,
        scanBarcodes: [],
        quantity,
        dispatchedQty: dispatched,
        receivedQty: received,
        deliveredQty: delivered,
        uom: line.uom,
        status: completed
          ? direction === 'incoming'
            ? 'received'
            : 'delivered'
          : dispatched > 0
            ? direction === 'incoming' && line.receivedQty.gt(0)
              ? 'partially_received'
              : direction === 'outgoing' && line.deliveredQty.gt(0)
                ? 'partially_delivered'
                : 'in_transit'
            : 'planned',
        executionState,
        operatorBucket: line.operatorBucket,
        operatorPriority: line.operatorPriority,
        allocationPriority: holdReason ? 'blocked' : 'ready_now',
        availableToDispatch,
        availableToReceive,
        availableToDeliver,
        remainingQty: Math.max(quantity - (direction === 'incoming' ? line.receivedQty.toNumber() : delivered), 0),
        operatorHoldReason: holdReason,
        attentionLevel: holdReason ? 'critical' : line.damagedQty.gt(0) || line.shortageQty.gt(0) ? 'attention' : 'normal',
        attentionReason: holdReason || (line.shortageQty.gt(0) ? 'Supplier shortage is open.' : line.damagedQty.gt(0) ? 'Damaged quantity is quarantined.' : null),
        blockingReason,
        recommendedAction: completed
          ? 'Line movement is complete.'
          : holdReason || (availableToReceive > 0 ? 'Post warehouse receipt.' : availableToDeliver > 0 ? 'Post customer delivery.' : 'Post dispatch.'),
        linkedPurchaseOrderLineId: line.purchaseOrderLineId,
        linkedSalesOrderLineId: line.sourceSalesOrderLineId,
        tracksSerial,
        tracksBatch,
        receivedIdentities,
      };
    });
    const dispatchedQty = loads.reduce((sum: number, line: any) => sum + line.dispatchedQty, 0);
    const receivedQty =
      direction === 'incoming'
        ? record.lines.reduce((sum: number, line: any) => sum + line.receivedQty.toNumber(), 0)
        : 0;
    const deliveredQty =
      direction === 'outgoing'
        ? record.lines.reduce((sum: number, line: any) => sum + line.deliveredQty.toNumber(), 0)
        : 0;
    const openDiscrepancies = record.discrepancies.filter((item: any) => item.status === 'open').length;
    return {
      shipment: {
        id: record.id,
        shipmentNo: record.shipmentNo,
        origin: record.origin ?? 'sourced',
        externalSource: externalInboundSourceView(inboundSourceRecord(record.externalSourceJson), actor),
        sourcePurchaseOrderId: record.sourcePurchaseOrderId,
        status: record.status,
        routeLabel: record.routeLabel,
        logisticsOwner: record.logisticsOwner,
        linkedPurchaseOrderNo: record.linkedPurchaseOrderNo,
        linkedSalesOrderNo: record.linkedSalesOrderNo,
        etaDate: record.etaDate,
        trackingRef: record.trackingRef,
        mode: record.mode,
        carrierName: record.carrierName,
        fromLocation: record.fromLocation,
        toLocation: record.toLocation,
        customsState: record.customsState,
        completionSummary: record.completionSummary,
        nextAction: record.nextAction,
        billOfLadingNo: record.billOfLadingNo,
        vesselName: record.vesselName,
        voyageNo: record.voyageNo,
        portOfLoading: record.portOfLoading,
        portOfDischarge: record.portOfDischarge,
        containerNo: record.containerNo,
        awbNo: null,
        airline: null,
        departureAirport: null,
        arrivalAirport: null,
        direction,
        revision: record.revision,
      },
      linkedPurchaseOrder: record.sourcePurchaseOrder
        ? {
            id: record.sourcePurchaseOrder.id,
            poNo: record.sourcePurchaseOrder.poNo,
            status: record.sourcePurchaseOrder.status,
            supplierCompanyName: record.sourcePurchaseOrder.supplierCompanyName,
          }
        : null,
      linkedSalesOrder: record.sourceSalesOrder
        ? {
            id: record.sourceSalesOrder.id,
            orderNo: record.sourceSalesOrder.orderNo,
            status: record.sourceSalesOrder.status,
            customerCompanyName: record.sourceSalesOrder.customerCompanyName,
          }
        : null,
      milestones: this.arrayValue(record.milestonesJson) as ShipmentWorkspace['milestones'],
      loads,
      receipts: record.events
        .filter(
          (item: any) =>
            item.quantity !== null &&
            [
              'supplier_dispatch',
              'warehouse_receipt',
              'customer_dispatch',
              'customer_delivery',
            ].includes(item.eventType),
        )
        .map((item: any) => ({
          id: item.id,
          eventType:
            item.eventType === 'supplier_dispatch' || item.eventType === 'customer_dispatch'
              ? 'dispatch'
              : item.eventType === 'warehouse_receipt'
                ? 'receipt'
                : 'delivery',
          loadId: item.shipmentLineId ?? '',
          loadRef: item.shipmentLineId ?? '',
          productName:
            record.lines.find((line: any) => line.id === item.shipmentLineId)?.description ?? record.shipmentNo,
          quantity: item.quantity.toNumber(),
          uom: record.lines.find((line: any) => line.id === item.shipmentLineId)?.uom ?? '',
          recordedAt: item.occurredAt.toISOString(),
          location: item.location,
          note: item.note,
        })),
      summary: {
        dispatchedQty,
        receivedQty,
        deliveredQty,
        inTransitQty:
          direction === 'incoming'
            ? Math.max(dispatchedQty - receivedQty, 0)
            : Math.max(dispatchedQty - deliveredQty, 0),
        loadsAwaitingDispatch: loads.filter((line: any) => line.availableToDispatch > 0).length,
        loadsAwaitingReceipt: loads.filter((line: any) => line.availableToReceive > 0).length,
        loadsReadyForDelivery: loads.filter((line: any) => line.availableToDeliver > 0).length,
        blockedLoads: loads.filter((line: any) => line.allocationPriority === 'blocked').length,
        loadsOnHold: loads.filter((line: any) => line.executionState === 'on_hold').length,
        loadsRequiringAttention: loads.filter((line: any) => line.attentionLevel !== 'normal').length,
        completedLoads: loads.filter((line: any) => line.executionState === 'completed').length,
        expeditedLoads: loads.filter((line: any) => line.operatorPriority === 'expedite').length,
        deferredLoads: loads.filter((line: any) => line.operatorPriority === 'defer').length,
        customerPriorityLoads: loads.filter((line: any) => line.operatorBucket === 'customer_priority').length,
        exceptionLoads: openDiscrepancies,
      },
      packaging: this.arrayValue(record.packagingJson) as ShipmentWorkspace['packaging'],
      timeline: this.arrayValue(record.timelineJson) as ShipmentWorkspace['timeline'],
      events: record.events.map((item: any) => ({
        id: item.id,
        eventType: item.eventType,
        shipmentLineId: item.shipmentLineId,
        quantity: item.quantity?.toNumber() ?? null,
        fromBucket: item.fromBucket,
        toBucket: item.toBucket,
        location: item.location,
        note: item.note,
        occurredAt: item.occurredAt.toISOString(),
        actorName: item.actorName,
      })),
      discrepancies: record.discrepancies.map((item: any) => ({
        id: item.id,
        shipmentLineId: item.shipmentLineId,
        kind: item.kind,
        status: item.status,
        quantity: item.quantity?.toNumber() ?? null,
        note: item.note,
        resolutionNote: item.resolutionNote,
        createdAt: item.createdAt.toISOString(),
        resolvedAt: item.resolvedAt?.toISOString() ?? null,
      })),
      capabilities: {
        canDispatch: !historical && loads.some((line: any) => line.availableToDispatch > 0 && !line.operatorHoldReason),
        canReceive: !historical && direction === 'incoming' && loads.some((line: any) => line.availableToReceive > 0 && !line.operatorHoldReason),
        canDeliver: !historical && direction === 'outgoing' && loads.some((line: any) => line.availableToDeliver > 0 && !line.operatorHoldReason),
        canAllocate: !historical && direction === 'incoming' && receivedQty > 0,
        canReportDiscrepancy: !historical && record.status !== 'closed',
        canClose: !historical && openDiscrepancies === 0 && loads.every((line: any) => line.executionState === 'completed'),
      },
    };
  }

  private async updateShipmentProjection(
    tx: Tx,
    shipmentId: string,
    actor: AuthUser,
    timelineLabel: string,
  ): Promise<void> {
    const shipment = await tx.logShipment.findUniqueOrThrow({
      where: { id: shipmentId },
      include: { lines: true },
    });
    const incoming = shipment.direction === 'incoming';
    const total = shipment.lines.reduce((sum, line) => sum.add(line.quantity), new Prisma.Decimal(0));
    const dispatched = shipment.lines.reduce(
      (sum, line) => sum.add(incoming ? line.supplierDispatchedQty : line.customerDispatchedQty),
      new Prisma.Decimal(0),
    );
    const completed = shipment.lines.reduce(
      (sum, line) => sum.add(incoming ? line.receivedQty.add(line.shortageQty) : line.deliveredQty),
      new Prisma.Decimal(0),
    );
    const status = completed.gte(total)
      ? incoming
        ? 'delivered_to_warehouse'
        : 'delivered_to_customer'
      : completed.gt(0)
        ? incoming
          ? 'in_transit'
          : 'partially_delivered_to_customer'
        : dispatched.gt(0)
          ? 'in_transit'
          : 'planned';
    const nextAction = completed.gte(total)
      ? incoming
        ? 'Allocate received stock and reconcile any supplier exceptions.'
        : 'Validate proof of delivery and close the outbound shipment.'
      : incoming
        ? dispatched.gt(completed)
          ? 'Post warehouse receipt or report shortage/damage.'
          : 'Record remaining supplier dispatch.'
        : dispatched.gt(completed)
          ? 'Post customer delivery evidence.'
          : 'Record remaining customer dispatch.';
    const timeline = [
      {
        at: new Date().toISOString(),
        label: timelineLabel,
        actor: actor.displayName || actor.login,
      },
      ...this.arrayValue(shipment.timelineJson),
    ];
    await tx.logShipment.update({
      where: { id: shipmentId },
      data: {
        revision: { increment: 1 },
        status,
        completionSummary: `${dispatched.toString()} dispatched; ${completed.toString()} completed of ${total.toString()}.`,
        nextAction,
        timelineJson: timeline as Prisma.InputJsonValue,
      },
    });
  }

  private async updatePurchaseOrderReceiptState(
    tx: Tx,
    tenantId: string,
    purchaseOrderId: string,
  ) {
    const lines = await tx.procPurchaseOrderLine.findMany({
      where: { tenantId, purchaseOrderId },
      select: { confirmedQty: true, receivedQty: true },
    });
    const confirmed = lines.reduce((sum, line) => sum.add(line.confirmedQty), new Prisma.Decimal(0));
    const received = lines.reduce((sum, line) => sum.add(line.receivedQty), new Prisma.Decimal(0));
    await tx.procPurchaseOrder.update({
      where: { id: purchaseOrderId },
      data: {
        status: received.gte(confirmed) ? 'received' : 'partially_received',
        nextAction: received.gte(confirmed)
          ? 'Complete inbound reconciliation and close supplier follow-up.'
          : 'Receive remaining supplier quantity or resolve the open exception.',
      },
    });
  }

  private async updateSalesOrderDeliveryState(
    tx: Tx,
    tenantId: string,
    salesOrderId: string,
    salesOrderLineId: string,
    quantity: Prisma.Decimal,
  ) {
    const order = await tx.salesOrder.findFirst({
      where: { id: salesOrderId, tenantId },
    });
    if (!order) throw new NotFoundException('Sales order not found');
        assertExecutableSalesOrder(order);
    const lines = this.arrayValue(order.linesJson).map((value) => ({ ...this.objectValue(value) }));
    const line = lines.find((item) => this.stringValue(item.id) === salesOrderLineId);
    if (!line) throw new ConflictException('Sales-order source line no longer exists');
    const ordered = this.numberValue(line.quantity);
    const delivered = this.numberValue(line.deliveredQty) + quantity.toNumber();
    if (delivered > ordered) throw new ConflictException('Customer delivery exceeds ordered line quantity');
    line.deliveredQty = delivered;
    line.openQty = Math.max(ordered - delivered, 0);
    const total = lines.reduce((sum, item) => sum + this.numberValue(item.quantity), 0);
    const deliveredTotal = lines.reduce((sum, item) => sum + this.numberValue(item.deliveredQty), 0);
    await tx.salesOrder.update({
      where: { id: order.id },
      data: {
        linesJson: lines as Prisma.InputJsonValue,
        fulfillmentJson: {
          openQty: Math.max(total - deliveredTotal, 0),
          deliveredQty: deliveredTotal,
          remainingQty: Math.max(total - deliveredTotal, 0),
        },
        status: deliveredTotal >= total ? 'fulfilled' : 'partially_fulfilled',
        nextAction:
          deliveredTotal >= total
            ? 'Validate closure, invoicing, and final balance reconciliation.'
            : 'Continue delivery execution for remaining customer quantity.',
      },
    });
  }

  private async createShipmentEvent(
    tx: Tx,
    input: {
      tenantId: string;
      shipmentId: string;
      shipmentLineId: string | null;
      operationId: string;
      eventType: string;
      quantity: Prisma.Decimal | null;
      fromBucket: string | null;
      toBucket: string | null;
      location: string;
      note: string;
      evidence: Record<string, unknown>;
      actor: AuthUser;
      occurredAt: Date;
    },
  ): Promise<string> {
    const id = randomUUID();
    await tx.logShipmentEvent.create({
      data: {
        id,
        tenantId: input.tenantId,
        shipmentId: input.shipmentId,
        shipmentLineId: input.shipmentLineId,
        operationId: input.operationId,
        eventType: input.eventType,
        quantity: input.quantity,
        fromBucket: input.fromBucket,
        toBucket: input.toBucket,
        location: input.location,
        note: input.note,
        evidenceJson: input.evidence as Prisma.InputJsonValue,
        actorUserId: input.actor.id,
        actorName: input.actor.displayName || input.actor.login,
        occurredAt: input.occurredAt,
      },
    });
    return id;
  }

  private async createInventoryMovement(
    tx: Tx,
    input: {
      tenantId: string;
      movementType: string;
      productId: string;
      productName: string;
      quantity: Prisma.Decimal;
      uom: string;
      fromBucket: string | null;
      toBucket: string | null;
      referenceLabel: string;
      note: string;
      actorName: string;
      inventoryEffect: string;
      serialNumber?: string | null;
      batchNumber?: string | null;
      shipmentId?: string | null;
      shipmentLineId?: string | null;
      shipmentEventId?: string | null;
      purchaseOrderId?: string | null;
      purchaseOrderLineId?: string | null;
      salesOrderId?: string | null;
      sourceSalesOrderLineId?: string | null;
      linkedSalesOrder?: Record<string, unknown>;
    },
  ) {
    const movementNo = await this.nextMovementNo(tx, input.tenantId);
    await tx.logInventoryMovement.create({
      data: {
        id: randomUUID(),
        tenantId: input.tenantId,
        movementNo,
        movementType: input.movementType,
        productId: input.productId,
        productName: input.productName,
        quantity: input.quantity,
        uom: input.uom,
        fromBucket: input.fromBucket,
        toBucket: input.toBucket,
        effectiveAt: new Date(),
        createdAt: new Date(),
        referenceLabel: input.referenceLabel,
        note: input.note,
        actor: input.actorName,
        inventoryEffect: input.inventoryEffect,
        serialNumber: input.serialNumber ?? null,
        batchNumber: input.batchNumber ?? null,
        linkedShipmentJson: Prisma.JsonNull,
        linkedPurchaseOrderJson: Prisma.JsonNull,
        linkedSalesOrderJson: input.linkedSalesOrder
          ? (input.linkedSalesOrder as Prisma.InputJsonValue)
          : Prisma.JsonNull,
        productBalanceJson: {},
        timelineJson: [],
        shipmentId: input.shipmentId ?? null,
        shipmentLineId: input.shipmentLineId ?? null,
        shipmentEventId: input.shipmentEventId ?? null,
        purchaseOrderId: input.purchaseOrderId ?? null,
        purchaseOrderLineId: input.purchaseOrderLineId ?? null,
        salesOrderId: input.salesOrderId ?? null,
        sourceSalesOrderLineId: input.sourceSalesOrderLineId ?? null,
      },
    });
  }

  private async inventoryPosition(
    tx: Tx,
    tenantId: string,
    productId: string,
    identity?: StockIdentity,
  ) {
    const movements = await tx.logInventoryMovement.findMany({
      where: { tenantId, productId, ...identityWhere(identity) },
      select: {
        movementType: true,
        quantity: true,
        fromBucket: true,
        toBucket: true,
      },
    });
    let onHand = new Prisma.Decimal(0);
    let reserved = new Prisma.Decimal(0);
    let inbound = new Prisma.Decimal(0);
    let outbound = new Prisma.Decimal(0);
    let quarantine = new Prisma.Decimal(0);
    for (const movement of movements) {
      const quantity = new Prisma.Decimal(movement.quantity);
      // The rule this used to carry its own copy of. The copies disagreed, so
      // the guard here and the balance on screen answered the same question
      // differently (BUG-212).
      const effect = inventoryBalanceEffect(
        movement.movementType as InventoryMovementType,
        movement,
      );
      onHand = onHand.add(quantity.mul(effect.onHand));
      reserved = reserved.add(quantity.mul(effect.reserved));
      inbound = inbound.add(quantity.mul(effect.inbound));
      outbound = outbound.add(quantity.mul(effect.outbound));
      quarantine = quarantine.add(quantity.mul(effect.quarantine));
    }
    return {
      onHandQty: onHand,
      reservedQty: reserved,
      availableQty: onHand.sub(reserved),
      inboundQty: inbound,
      outboundQty: outbound,
      quarantineQty: quarantine,
    };
  }

  /**
   * How much of one identity this shipment line has received and already
   * reported damaged — read from its own inventory movements (D1), not from
   * the line's totals, which mix every identity received on it together.
   */
  private async identityProgressOnLine(
    tx: Tx,
    tenantId: string,
    shipmentLineId: string,
    identity: StockIdentity,
  ): Promise<{ receivedQty: Prisma.Decimal; damagedQty: Prisma.Decimal }> {
    const movements = await tx.logInventoryMovement.findMany({
      where: {
        tenantId,
        shipmentLineId,
        movementType: { in: ['warehouse_receipt', 'damage_quarantine'] },
        ...identityWhere(identity),
      },
      select: { movementType: true, quantity: true },
    });
    let receivedQty = new Prisma.Decimal(0);
    let damagedQty = new Prisma.Decimal(0);
    for (const movement of movements) {
      const quantity = new Prisma.Decimal(movement.quantity);
      if (movement.movementType === 'warehouse_receipt') {
        receivedQty = receivedQty.add(quantity);
      } else {
        damagedQty = damagedQty.add(quantity);
      }
    }
    return { receivedQty, damagedQty };
  }

  private async resolveDemandItemId(
    tx: Tx,
    tenantId: string,
    salesOrderId: string,
    salesOrderLineId: string,
  ): Promise<string | null> {
    const item = await tx.procDemandGroupItem.findFirst({
      where: {
        sourceId: salesOrderLineId,
        demandGroup: { tenantId, sourceSalesOrderId: salesOrderId },
      },
      select: { id: true },
    });
    return item?.id ?? null;
  }

  private async ensureShipmentTask(
    tx: Tx,
    shipment: {
      id: string;
      shipmentNo: string;
      companyId: string | null;
      companyName: string;
      nextAction: string;
    },
    actor: AuthUser,
  ) {
    await this.tasksService.ensureCaptureTask(
      {
        captureId: shipment.id,
        durableSourceId: shipment.id,
        sourceType: 'shipment',
        sourceLabel: shipment.shipmentNo,
        title: `Control logistics execution for ${shipment.shipmentNo}`,
        detail: shipment.companyName,
        nextAction: shipment.nextAction,
        responsibleRoleCode: 'logistician',
        processKey: 'shipment_execution',
        actorType: 'human',
        actorId: actor.id,
        actorName: actor.displayName || actor.login,
        actorRoleCode: actor.roles[0] ?? null,
        companyId: shipment.companyId,
        companyName: shipment.companyName,
      },
      tx,
    );
  }

  private async lockShipment(
    tx: Tx,
    tenantId: string,
    shipmentId: string,
    { allowClosed = false, movesStock = false }: { allowClosed?: boolean; movesStock?: boolean } = {},
  ) {
    await this.lock(tx, `shipment:${tenantId}:${shipmentId}`);
    const shipment = await tx.logShipment.findFirst({
      where: {
        id: shipmentId,
        tenantId,
        direction: { in: ['incoming', 'outgoing'] },
      },
    });
    if (!shipment) throw new NotFoundException('Shipment not found');
    assertOperationalShipment(shipment);
    const sourceId = shipment.sourceSalesOrderId ?? this.objectValue(shipment.linkedSalesOrderJson).id;
    if (typeof sourceId === 'string') {
      const source = await tx.salesOrder.findFirst({ where: { id: sourceId, tenantId } });
      if (!source) throw new NotFoundException('Source sales order not found');
      assertExecutableSalesOrder(source);
    }
    if (!allowClosed && shipment.status === 'closed') throw new ConflictException('Shipment is closed');
    const poId = shipment.sourcePurchaseOrderId ?? this.objectValue(shipment.linkedPurchaseOrderJson).id;
    if (typeof poId === 'string') {
      await this.lock(tx, purchaseOrderInboundLockKey(tenantId, poId));
      const parent = await tx.procPurchaseOrder.findFirst({ where: { id: poId, tenantId } });
      if (!parent) throw new NotFoundException('Source purchase order not found');
      assertOperationalPurchaseOrder(parent);
      if (movesStock && parent.status === 'cancelled') {
        throw new ConflictException('Source purchase order is cancelled');
      }
      if ((parent.origin ?? 'sourced') !== 'sourced' && !parent.supplierConfirmedAt) {
        throw new ConflictException('External PO requires authoritative supplier confirmation');
      }
      const lines = await tx.logShipmentLine.findMany({ where: { tenantId, shipmentId } });
      for (const line of lines) {
        const source = line.purchaseOrderLineId ? await tx.procPurchaseOrderLine.findFirst({
          where: { id: line.purchaseOrderLineId, purchaseOrderId: poId, tenantId },
        }) : null;
        if (!source) throw new NotFoundException('Source purchase-order line not found');
        if ((parent.origin ?? 'sourced') !== 'sourced' && (!source.productId || line.productId !== source.productId)) {
          throw new ConflictException('Match external PO and shipment products before stock operations');
        }
      }
    // Legacy sourced received stock may have no PO provenance. External stock may not.
    } else if ((shipment.origin ?? 'sourced') !== 'sourced') {
      throw new NotFoundException('Source purchase order not found');
    }
    const stockLines = await tx.logShipmentLine.findMany({ where: { tenantId, shipmentId }, select: { productId: true } });
    await lockInventoryStock(tx, tenantId, stockLines.map((line) => ({ productId: line.productId ?? '' })));
    return shipment;
  }

  private async nextShipmentNo(tx: Tx, tenantId: string): Promise<string> {
    const year = new Date().getUTCFullYear();
    await this.lock(tx, `shipment-number:${tenantId}:${year}`);
    const rows = await tx.logShipment.findMany({
      where: { tenantId, shipmentNo: { startsWith: `SHP-${year}-` } },
      select: { shipmentNo: true },
    });
    const next = this.nextSequence(rows.map((row) => row.shipmentNo), `SHP-${year}-`);
    return `SHP-${year}-${String(next).padStart(4, '0')}`;
  }

  private async nextMovementNo(tx: Tx, tenantId: string): Promise<string> {
    const year = new Date().getUTCFullYear();
    await this.lock(tx, `inventory-number:${tenantId}:${year}`);
    const rows = await tx.logInventoryMovement.findMany({
      where: { tenantId, movementNo: { startsWith: `IMV-${year}-` } },
      select: { movementNo: true },
    });
    const next = this.nextSequence(rows.map((row) => row.movementNo), `IMV-${year}-`);
    return `IMV-${year}-${String(next).padStart(5, '0')}`;
  }

  private nextSequence(values: string[], prefix: string): number {
    return values.reduce((max, value) => {
      const parsed = Number.parseInt(value.slice(prefix.length), 10);
      return Number.isFinite(parsed) ? Math.max(max, parsed) : max;
    }, 0) + 1;
  }

  private requestedLineQuantities(
    lines?: CreateNormalizedShipmentRequest['lines'],
  ): Map<string, Prisma.Decimal> {
    const result = new Map<string, Prisma.Decimal>();
    for (const line of lines ?? []) {
      this.assertUuid(line.sourceLineId, 'sourceLineId');
      if (result.has(line.sourceLineId)) {
        throw new BadRequestException('Shipment source line is duplicated');
      }
      result.set(line.sourceLineId, this.positiveQuantity(line.quantity));
    }
    return result;
  }

  private assertRequestedSourcesExist(
    requested: Map<string, Prisma.Decimal>,
    acceptedIds: string[],
  ) {
    if (requested.size === 0) return;
    const accepted = new Set(acceptedIds);
    for (const [id, quantity] of requested) {
      if (quantity.lte(0) || !accepted.has(id)) {
        throw new BadRequestException(`Shipment source line ${id} is not available`);
      }
    }
  }

  private sumById(
    rows: Array<Record<string, unknown>>,
    key: string,
  ): Map<string, Prisma.Decimal> {
    const result = new Map<string, Prisma.Decimal>();
    for (const row of rows) {
      const id = row[key];
      if (typeof id !== 'string') continue;
      result.set(
        id,
        (result.get(id) ?? new Prisma.Decimal(0)).add(
          new Prisma.Decimal(row.quantity as Prisma.Decimal),
        ),
      );
    }
    return result;
  }

  private salesOrderLine(value: Prisma.JsonValue, lineId: string) {
    const line = this.arrayValue(value)
      .map((item) => this.objectValue(item))
      .find((item) => this.stringValue(item.id) === lineId);
    if (!line) throw new NotFoundException('Sales order line not found');
    return line;
  }

  private eventBuckets(eventType: string) {
    switch (eventType) {
      case 'supplier_dispatch':
        return { from: 'supplier_confirmed', to: 'inbound_transit' };
      case 'warehouse_receipt':
        return { from: 'inbound_transit', to: 'main_warehouse_on_hand' };
      case 'customer_dispatch':
        return { from: 'main_warehouse_allocated', to: 'outbound_transit' };
      default:
        return { from: 'outbound_transit', to: 'customer_delivered' };
    }
  }

  private initialMilestones(direction: 'incoming' | 'outgoing', now: Date) {
    const labels =
      direction === 'incoming'
        ? [
            ['planned', 'Inbound shipment planned'],
            ['dispatched', 'Awaiting supplier dispatch'],
            ['in_transit', 'Awaiting warehouse receipt'],
            ['delivered_to_warehouse', 'Awaiting inbound reconciliation'],
          ]
        : [
            ['planned', 'Outbound shipment planned'],
            ['dispatched', 'Awaiting customer dispatch'],
            ['in_transit', 'Awaiting proof of delivery'],
            ['delivered_to_customer', 'Awaiting closure'],
          ];
    return labels.map(([code, label], index) => ({
      code,
      label,
      at: now.toISOString(),
      status: index === 0 ? 'current' : 'pending',
    }));
  }

  private emptySummary() {
    return {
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
    };
  }

  private assertDatabase() {
    if (!this.prisma.connectionEnabled) {
      throw new BadRequestException(
        'Database connection required for normalized logistics movement',
      );
    }
  }

  private assertActor(actor: AuthUser): string {
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) {
      throw new ForbiddenException('Actor tenant does not match active tenant');
    }
    this.assertUuid(actor.id, 'actor.id');
    return tenantId;
  }

  private assertRevision(actual: number, expected?: number) {
    if (expected !== undefined && expected !== actual) {
      throw new ConflictException(
        `Shipment revision is stale: expected ${expected}, current ${actual}`,
      );
    }
  }

  private operationKey(value?: string): string {
    const key = value?.trim();
    if (!key || key.length < 8 || key.length > 200) {
      throw new BadRequestException(
        'Idempotency-Key header must contain 8-200 characters',
      );
    }
    return key;
  }

  private positiveQuantity(value: unknown): Prisma.Decimal {
    return inventoryQuantity(value, 'Quantity');
  }

  private requiredText(value: unknown, field: string): string {
    if (typeof value !== 'string' || !value.trim()) {
      throw new BadRequestException(`${field} is required`);
    }
    return value.trim();
  }

  private assertUuid(value: unknown, field: string): asserts value is string {
    if (!this.isUuid(value)) throw new BadRequestException(`${field} must be a UUID`);
  }

  private isUuid(value: unknown): value is string {
    return (
      typeof value === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        value,
      )
    );
  }

  private async lock(tx: Tx, key: string) {
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`,
    );
  }

  private hash(value: string): string {
    return createHash('sha256').update(value, 'utf8').digest('hex');
  }

  private json(value: unknown): Prisma.InputJsonValue {
    return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
  }

  private arrayValue(value: unknown): unknown[] {
    return Array.isArray(value) ? value : [];
  }

  private objectValue(value: unknown): Record<string, any> {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, any>)
      : {};
  }

  private stringValue(value: unknown): string {
    return typeof value === 'string' ? value : '';
  }

  private numberValue(value: unknown): number {
    const parsed = typeof value === 'number' ? value : Number(value ?? 0);
    return Number.isFinite(parsed) ? parsed : 0;
  }
}
