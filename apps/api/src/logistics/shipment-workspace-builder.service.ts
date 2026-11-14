import { Injectable } from '@nestjs/common';
import { ProcurementService } from '../procurement/procurement.service';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import type { ShipmentRecord } from './logistics.seed';
import type { ShipmentWorkspace } from './logistics.types';

/**
 * Pure workspace-assembly service: computes derived fields on a ShipmentRecord
 * (load states, summary counts, milestones) and synchronises the denormalised
 * shipment link into linked purchase-order and sales-order workspaces.
 *
 * SRP: this service knows how to BUILD a workspace view — it does not own state
 * and does not perform business operations (dispatch, receipt, delivery).
 */
@Injectable()
export class ShipmentWorkspaceBuilder {
  constructor(
    private readonly procurementService: ProcurementService,
    private readonly salesOrdersService: SalesOrdersService,
  ) {}

  // ---------------------------------------------------------------------------
  // Main entry point — called after every state mutation
  // ---------------------------------------------------------------------------

  hydrateShipmentWorkspace(shipment: ShipmentRecord): ShipmentRecord {
    const etaDate = shipment.shipment.etaDate
      ? new Date(shipment.shipment.etaDate)
      : null;
    const now = new Date();
    const etaBreached =
      etaDate !== null &&
      Number.isFinite(etaDate.getTime()) &&
      etaDate.getTime() < now.getTime();

    shipment.loads = shipment.loads.map((load) => {
      const availableToDispatch = Math.max(load.quantity - load.dispatchedQty, 0);
      const availableToReceive = Math.max(load.dispatchedQty - load.receivedQty, 0);
      const availableToDeliver = Math.max(load.receivedQty - load.deliveredQty, 0);
      const isCompleted = load.deliveredQty >= load.quantity && load.quantity > 0;
      const remainingQty = Math.max(load.quantity - load.deliveredQty, 0);
      const blockingReason = !load.linkedPurchaseOrderLineId
        ? 'Missing linked purchase-order line for logistics execution.'
        : !load.linkedSalesOrderLineId
          ? 'Missing linked sales-order line for customer allocation.'
          : null;
      const holdReason = load.operatorHoldReason
        ? load.operatorHoldReason
        : shipment.shipment.status === 'in_customs'
          ? 'Shipment is in customs control.'
          : blockingReason;
      const executionState = isCompleted
        ? 'completed'
        : holdReason
          ? 'on_hold'
          : availableToDeliver > 0 && load.deliveredQty > 0
            ? 'partial_delivery'
            : availableToDeliver > 0
              ? 'ready_for_delivery'
              : availableToReceive > 0
                ? 'awaiting_receipt'
                : 'awaiting_dispatch';
      const attentionReason = holdReason
        ? holdReason
        : load.operatorBucket === 'customer_priority' && remainingQty > 0
          ? 'Load is assigned to the customer-priority bucket.'
          : load.operatorBucket === 'exception' && remainingQty > 0
            ? 'Load is assigned to the exception bucket.'
            : load.operatorPriority === 'expedite' && remainingQty > 0
              ? 'Operator marked this load as expedite.'
              : load.operatorPriority === 'defer' && remainingQty > 0
                ? 'Operator deferred this load in the execution queue.'
                : etaBreached && availableToReceive > 0
                  ? 'ETA is breached while receipt is still pending.'
                  : load.deliveredQty > 0 && remainingQty > 0
                    ? 'Partial delivery is open on this load.'
                    : null;
      const attentionLevel = holdReason
        ? 'critical'
        : load.operatorBucket === 'exception' && remainingQty > 0
          ? 'attention'
          : load.operatorPriority === 'expedite' && remainingQty > 0
            ? 'attention'
            : etaBreached && availableToReceive > 0
              ? 'attention'
              : load.deliveredQty > 0 && remainingQty > 0
                ? 'attention'
                : 'normal';
      const allocationPriority = isCompleted
        ? 'watch'
        : holdReason
          ? 'blocked'
          : availableToDeliver > 0 || availableToReceive > 0
            ? 'ready_now'
            : availableToDispatch > 0
              ? 'watch'
              : 'blocked';
      const recommendedAction = isCompleted
        ? 'Load execution is complete.'
        : (holdReason ??
          (load.operatorBucket === 'customer_priority' && availableToDeliver > 0
            ? 'Keep this load at the front of customer delivery handling.'
            : load.operatorBucket === 'exception' && remainingQty > 0
              ? 'Handle this load in the exception queue before normal flow resumes.'
              : load.operatorBucket === 'deferred' && remainingQty > 0
                ? 'Keep this load in the deferred bucket until the normal queue is clear.'
                : load.operatorPriority === 'expedite' && availableToDeliver > 0
                  ? 'Expedite customer delivery for this load first.'
                  : load.operatorPriority === 'expedite' && availableToReceive > 0
                    ? 'Expedite warehouse receipt for this load first.'
                    : load.operatorPriority === 'expedite' && availableToDispatch > 0
                      ? 'Dispatch this load ahead of the normal queue.'
                      : load.operatorPriority === 'defer' && remainingQty > 0
                        ? 'Keep this load below the normal queue until higher-priority work is cleared.'
                        : availableToDeliver > 0
                          ? 'Ready for customer delivery posting.'
                          : availableToReceive > 0
                            ? 'Ready for warehouse receipt posting.'
                            : availableToDispatch > 0
                              ? 'Queue this load for the next dispatch wave.'
                              : 'No further execution action available on this load.'));

      return {
        ...load,
        status:
          load.deliveredQty >= load.dispatchedQty && load.dispatchedQty > 0
            ? 'delivered'
            : load.deliveredQty > 0
              ? 'partially_delivered'
              : load.receivedQty >= load.dispatchedQty && load.dispatchedQty > 0
                ? 'received'
                : load.receivedQty > 0
                  ? 'partially_received'
                  : load.dispatchedQty >= load.quantity
                    ? 'in_transit'
                    : load.dispatchedQty > 0
                      ? 'partially_dispatched'
                      : 'planned',
        executionState,
        operatorBucket: load.operatorBucket ?? 'standard',
        operatorPriority: load.operatorPriority ?? 'normal',
        allocationPriority,
        availableToDispatch,
        availableToReceive,
        availableToDeliver,
        remainingQty,
        operatorHoldReason: load.operatorHoldReason ?? null,
        attentionLevel,
        attentionReason,
        blockingReason,
        recommendedAction,
      };
    });

    const dispatchedQty = shipment.loads.reduce((s, l) => s + l.dispatchedQty, 0);
    const receivedQty = shipment.loads.reduce((s, l) => s + l.receivedQty, 0);
    const deliveredQty = shipment.loads.reduce((s, l) => s + l.deliveredQty, 0);

    shipment.summary = {
      dispatchedQty,
      receivedQty,
      deliveredQty,
      inTransitQty: Math.max(dispatchedQty - receivedQty, 0),
      loadsAwaitingDispatch: shipment.loads.filter((l) => l.availableToDispatch > 0).length,
      loadsAwaitingReceipt: shipment.loads.filter((l) => l.availableToReceive > 0).length,
      loadsReadyForDelivery: shipment.loads.filter((l) => l.availableToDeliver > 0).length,
      blockedLoads: shipment.loads.filter((l) => Boolean(l.blockingReason) && l.deliveredQty < l.quantity).length,
      loadsOnHold: shipment.loads.filter((l) => l.executionState === 'on_hold').length,
      loadsRequiringAttention: shipment.loads.filter((l) => l.attentionLevel !== 'normal').length,
      completedLoads: shipment.loads.filter((l) => l.executionState === 'completed').length,
      expeditedLoads: shipment.loads.filter((l) => l.operatorPriority === 'expedite').length,
      deferredLoads: shipment.loads.filter((l) => l.operatorPriority === 'defer').length,
      customerPriorityLoads: shipment.loads.filter((l) => l.operatorBucket === 'customer_priority').length,
      exceptionLoads: shipment.loads.filter((l) => l.operatorBucket === 'exception').length,
    };

    this.updateMilestones(shipment);

    return shipment;
  }

  // ---------------------------------------------------------------------------
  // Cross-service sync — push updated shipment link into linked workspaces
  // ---------------------------------------------------------------------------

  syncLinkedWorkspaces(shipment: ShipmentWorkspace): void {
    const shipmentLink = this.buildShipmentLink(shipment);

    // Fire-and-forget cross-service sync (BUG-135 Phase B): syncShipmentSummary
    // is now async (per-tenant bucket) and best-effort (a missing/unlinked order
    // is a silent no-op), so the denormalized shipment-link copy updates on a
    // microtask without blocking the shipment write path.
    if (shipment.linkedPurchaseOrder) {
      void this.procurementService.syncShipmentSummary(
        shipment.linkedPurchaseOrder.id,
        shipmentLink,
      );
    }

    if (shipment.linkedSalesOrder) {
      void this.salesOrdersService.syncShipmentSummary(
        shipment.linkedSalesOrder.id,
        shipmentLink,
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Pure helpers
  // ---------------------------------------------------------------------------

  buildShipmentLink(shipment: ShipmentWorkspace) {
    return {
      id: shipment.shipment.id,
      shipmentNo: shipment.shipment.shipmentNo,
      status: shipment.shipment.status,
      etaDate: shipment.shipment.etaDate,
      trackingRef: shipment.shipment.trackingRef,
    };
  }

  buildCompletionSummary(shipment: ShipmentWorkspace): string {
    return `${shipment.summary.dispatchedQty} pcs shipped, ${shipment.summary.receivedQty} received, ${shipment.summary.deliveredQty} delivered to customer.`;
  }

  validateSeedLinks(
    shipments: ShipmentRecord[],
  ): void {
    for (const shipment of shipments) {
      if (shipment.linkedPurchaseOrder) {
        this.procurementService.getPurchaseOrderWorkspace(shipment.linkedPurchaseOrder.id);
      }
      if (shipment.linkedSalesOrder) {
        this.salesOrdersService.getSalesOrderWorkspace(shipment.linkedSalesOrder.id);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Private
  // ---------------------------------------------------------------------------

  private updateMilestones(shipment: ShipmentWorkspace): void {
    const statusStages = new Map<string, number>([
      ['planned', 0], ['packed', 1], ['dispatched', 2], ['in_transit', 3],
      ['in_customs', 4], ['delivered_to_warehouse', 5],
      ['partially_delivered_to_customer', 6], ['delivered_to_customer', 7], ['closed', 8],
    ]);
    const milestoneStages = new Map<string, number>([
      ['planned', 0], ['packed', 1], ['dispatched', 2], ['in_transit', 3],
      ['delivered_to_warehouse', 5], ['delivered_to_customer', 7],
    ]);
    const currentStage = statusStages.get(shipment.shipment.status) ?? 0;

    shipment.milestones = shipment.milestones.map((milestone) => {
      const milestoneStage = milestoneStages.get(milestone.code) ?? 0;
      return {
        ...milestone,
        status:
          milestoneStage < currentStage
            ? 'done'
            : milestoneStage === currentStage
              ? 'current'
              : 'pending',
      };
    });
  }
}
