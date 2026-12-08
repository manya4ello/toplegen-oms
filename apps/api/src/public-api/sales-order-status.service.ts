import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { LogisticsService } from '../logistics/logistics.service';
import { ProcurementService } from '../procurement/procurement.service';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import type { SalesOrderWorkspace } from '../sales-orders/sales-orders.types';
import { ACTIVE_TASK_STATUSES } from '../tasks/tasks.types';
import type {
  SalesOrderStageGroup,
  SalesOrderStatusShipment,
  SalesOrderStatusView,
  SalesOrderWaitingItem,
} from './sales-order-status.types';

const FINISHED_PURCHASE_ORDER = new Set([
  'historical_executed',
  'received',
  'closed',
  'cancelled',
]);
const FINISHED_SHIPMENT = new Set([
  'historical_executed',
  'delivered_to_customer',
  'closed',
]);
/** Who a task waits for is treated as a supplier unless it says otherwise. */
const OPEN_WAITING_PARTIES = new Set(['customer', 'internal']);
const NOT_LIVE_ORDER = new Set([
  'historical_executed',
  'fulfilled',
  'closed',
  'cancelled',
]);

/** Assembles the status answer from the same reads the screens use. */
@Injectable()
export class SalesOrderStatusService {
  constructor(
    private readonly salesOrders: SalesOrdersService,
    private readonly logistics: LogisticsService,
    private readonly procurement: ProcurementService,
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async getStatus(
    orderId: string,
    actor: AuthUser,
    companyId?: string,
  ): Promise<SalesOrderStatusView> {
    const workspace = await this.salesOrders.getSalesOrderWorkspace(orderId, actor);
    const { order, lines } = workspace;
    // Same answer as a missing order: a caller scoped to one company learns nothing.
    if (companyId && order.companyId !== companyId) {
      throw new NotFoundException('Sales order not found');
    }

    const canReadShipments = actor.permissions.includes('shipment.read');
    const canReadPurchaseOrders = actor.permissions.includes('purchase_order.read');
    const canReadTasks = actor.permissions.includes('tasks.read');
    const seesSuppliers = actor.permissions.includes('pricing.supplier_terms.read');

    const shipments = canReadShipments
      ? await this.readShipments(workspace, actor, seesSuppliers)
      : [];
    const purchaseOrders = canReadPurchaseOrders
      ? (await this.procurement.listPurchaseOrders(order.orderNo, actor)).filter(
          (item) => item.linkedOrderNo === order.orderNo,
        )
      : [];
    const tasks = canReadTasks ? await this.readWaitingTasks(order.id, actor) : [];

    const openQty = lines.reduce((sum, line) => sum + line.openQty, 0);
    const openPurchaseOrders = purchaseOrders.filter(
      (item) => !FINISHED_PURCHASE_ORDER.has(item.status),
    );
    const openShipments = shipments.filter(
      (item) => !FINISHED_SHIPMENT.has(item.status),
    );
    const isLive =
      order.origin !== 'external_history' && !NOT_LIVE_ORDER.has(order.status);

    const waiting: SalesOrderWaitingItem[] = [
      ...openPurchaseOrders.map((item): SalesOrderWaitingItem => ({
        kind: 'purchase_order',
        id: item.id,
        poNo: item.poNo,
        status: item.status,
        etaDate: item.etaDate || null,
        expectedShipDate: item.expectedShipDate ?? null,
        supplierConfirmedAt: item.supplierConfirmedAt ?? null,
        supplierException: item.supplierException?.kind ?? null,
        ...(seesSuppliers ? { supplierCompanyName: item.supplierCompanyName } : {}),
      })),
      ...openShipments.map((item): SalesOrderWaitingItem => ({
        kind: 'shipment',
        id: item.id,
        shipmentNo: item.shipmentNo,
        status: item.status,
        etaDate: item.etaDate,
      })),
      ...tasks.map((task): SalesOrderWaitingItem => {
        const open =
          seesSuppliers ||
          (task.waitingPartyType !== null &&
            OPEN_WAITING_PARTIES.has(task.waitingPartyType));
        return {
          kind: 'task',
          id: task.id,
          title: open ? task.title : null,
          status: task.status,
          dueDate: task.dueDate?.toISOString() ?? null,
          waitingPartyType: task.waitingPartyType,
          waitingPartyName: open ? task.waitingPartyName : null,
          waitingReason: open ? task.waitingReason : null,
        };
      }),
    ];
    // Stated only when both sources were read: otherwise it could be false.
    if (
      isLive &&
      openQty > 0 &&
      canReadShipments &&
      canReadPurchaseOrders &&
      openPurchaseOrders.length === 0 &&
      openShipments.length === 0
    ) {
      waiting.push({ kind: 'no_open_source', openQty });
    }

    const orderUpdatedAt = await this.readOrderUpdatedAt(order.id);
    const purchaseOrderChanges = await this.readPurchaseOrderChanges(
      purchaseOrders.map((item) => item.id),
    );
    const lastEventAt = latest(workspace.timeline.map((event) => event.at));

    const orderedQty = lines.reduce((sum, line) => sum + line.quantity, 0);
    const shippedQty = lines.reduce((sum, line) => sum + line.shippedQty, 0);

    return {
      order: {
        id: order.id,
        orderNo: order.orderNo,
        customerReference: order.sourceReference ?? null,
        companyId: order.companyId ?? null,
        customerCompanyName: order.customerCompanyName,
        origin: order.origin ?? null,
        createdAt: order.createdAt ?? null,
      },
      stage: { status: order.status, group: stageGroup(order.status), isLive },
      shipped: {
        summary:
          shippedQty <= 0 ? 'none' : shippedQty >= orderedQty ? 'full' : 'partial',
        orderedQty,
        shippedQty,
        deliveredQty: lines.reduce((sum, line) => sum + line.deliveredQty, 0),
        openQty,
        lines: lines.map((line) => ({
          id: line.id,
          requestedText: line.requestedText,
          productName: line.productName,
          uom: line.uom,
          quantity: line.quantity,
          reservedQty: line.reservedQty,
          procuredQty: line.procuredQty,
          shippedQty: line.shippedQty,
          deliveredQty: line.deliveredQty,
          openQty: line.openQty,
          backOrderQty: line.backOrderQty,
        })),
      },
      location: { available: canReadShipments, shipments },
      waitingFor: {
        available: canReadShipments && canReadPurchaseOrders,
        items: waiting,
      },
      next: {
        action: order.nextAction?.trim() || null,
        promisedDate: order.promisedDate || null,
        agreedShipDate: order.agreedShipDate ?? null,
        promisedDateOverdue:
          isLive &&
          Boolean(order.promisedDate) &&
          (order.sourceType === 'customer_purchase_order'
            ? order.promisedDate < new Date().toISOString().slice(0, 10)
            : new Date(order.promisedDate).getTime() < Date.now()),
      },
      freshness: {
        orderUpdatedAt,
        lastEventAt,
        dataUpdatedAt: latest([
          orderUpdatedAt,
          lastEventAt,
          ...shipments.map((item) => item.updatedAt),
          ...purchaseOrderChanges,
        ]),
        generatedAt: new Date().toISOString(),
      },
    };
  }

  private async readShipments(
    workspace: SalesOrderWorkspace,
    actor: AuthUser,
    seesSuppliers: boolean,
  ): Promise<SalesOrderStatusShipment[]> {
    const ids = workspace.linkedShipments.map((item) => item.id);
    const changes = await this.readShipmentChanges(ids);
    return Promise.all(
      workspace.linkedShipments.map(async (summary) => {
        const updatedAt = changes.get(summary.id) ?? null;
        try {
          const { shipment, milestones } = await this.logistics.getShipmentWorkspace(
            summary.id,
            actor,
          );
          const current =
            milestones.find((item) => item.status === 'current') ??
            [...milestones].reverse().find((item) => item.status === 'done') ??
            null;
          return {
            id: shipment.id,
            shipmentNo: shipment.shipmentNo,
            status: shipment.status,
            direction: shipment.direction ?? null,
            mode: shipment.mode || null,
            carrierName: shipment.carrierName || null,
            trackingRef: shipment.trackingRef || null,
            // Origin of anything not outbound comes from the supplier.
            fromLocation:
              shipment.direction !== 'outgoing' && !seesSuppliers
                ? null
                : shipment.fromLocation || null,
            toLocation: shipment.toLocation || null,
            customsState: shipment.customsState || null,
            etaDate: shipment.etaDate,
            currentMilestone: current
              ? { code: current.code, label: current.label, at: current.at }
              : null,
            nextAction: shipment.nextAction || null,
            updatedAt,
            detailAvailable: true,
          };
        } catch (error) {
          if (!(error instanceof NotFoundException)) throw error;
          return {
            id: summary.id,
            shipmentNo: summary.shipmentNo,
            status: summary.status,
            direction: null,
            mode: null,
            carrierName: null,
            trackingRef: summary.trackingRef || null,
            fromLocation: null,
            toLocation: null,
            customsState: null,
            etaDate: summary.etaDate,
            currentMilestone: null,
            nextAction: null,
            updatedAt,
            detailAvailable: false,
          };
        }
      }),
    );
  }

  private async readWaitingTasks(salesOrderId: string, actor: AuthUser) {
    if (!this.prisma.connectionEnabled) return [];
    // The rule of /tasks (TasksService.visibilityWhere): without tasks.oversee a
    // reader sees only tasks they are assignee, creator or executor of (#41).
    const visibility: Prisma.TaskWhereInput = actor.permissions.includes('tasks.oversee')
      ? {}
      : {
          OR: [
            { assigneeId: actor.id },
            { creatorId: actor.id },
            { executorId: actor.id },
          ],
        };
    return this.prisma.task.findMany({
      where: {
        tenantId: this.tenantContext.getTenantId(),
        salesOrderId,
        status: { in: [...ACTIVE_TASK_STATUSES] },
        ...visibility,
      },
      select: {
        id: true,
        title: true,
        status: true,
        dueDate: true,
        waitingPartyType: true,
        waitingPartyName: true,
        waitingReason: true,
      },
      orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
    });
  }

  private async readOrderUpdatedAt(orderId: string): Promise<string | null> {
    if (!this.prisma.connectionEnabled) return null;
    const row = await this.prisma.salesOrder.findFirst({
      where: { id: orderId, tenantId: this.tenantContext.getTenantId() },
      select: { updatedAt: true },
    });
    return row?.updatedAt.toISOString() ?? null;
  }

  private async readShipmentChanges(ids: string[]): Promise<Map<string, string>> {
    if (!this.prisma.connectionEnabled || ids.length === 0) return new Map();
    const rows = await this.prisma.logShipment.findMany({
      where: { id: { in: ids }, tenantId: this.tenantContext.getTenantId() },
      select: { id: true, updatedAt: true },
    });
    return new Map(rows.map((row) => [row.id, row.updatedAt.toISOString()]));
  }

  private async readPurchaseOrderChanges(ids: string[]): Promise<string[]> {
    if (!this.prisma.connectionEnabled || ids.length === 0) return [];
    const rows = await this.prisma.procPurchaseOrder.findMany({
      where: { id: { in: ids }, tenantId: this.tenantContext.getTenantId() },
      select: { updatedAt: true },
    });
    return rows.map((row) => row.updatedAt.toISOString());
  }
}

function stageGroup(status: string): SalesOrderStageGroup {
  if (status === 'draft') return 'draft';
  if (status === 'historical_executed') return 'historical';
  if (status === 'fulfilled' || status === 'completed') return 'fulfilled';
  if (status === 'closed') return 'closed';
  if (status === 'cancelled') return 'cancelled';
  return 'in_work';
}

function latest(values: Array<string | null | undefined>): string | null {
  let best: { at: number; value: string } | null = null;
  for (const value of values) {
    if (!value) continue;
    const at = new Date(value).getTime();
    if (Number.isNaN(at)) continue;
    if (!best || at > best.at) best = { at, value };
  }
  return best ? new Date(best.at).toISOString() : null;
}
