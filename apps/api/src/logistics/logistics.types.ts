import type { PurchaseOrderOrigin } from '../procurement/purchase-order-origin';
export type ShipmentStatus =
  | 'historical_executed'
  | 'planned'
  | 'packed'
  | 'dispatched'
  | 'in_transit'
  | 'in_customs'
  | 'delivered_to_warehouse'
  | 'partially_delivered_to_customer'
  | 'delivered_to_customer'
  | 'closed';

export const SHIPMENT_EXECUTION_STATUSES: readonly ShipmentStatus[] = [
  'dispatched',
  'in_transit',
  'in_customs',
  'delivered_to_warehouse',
  'partially_delivered_to_customer',
  'delivered_to_customer',
];

export type ShipmentDirection = 'legacy' | 'incoming' | 'outgoing';

export interface ShipmentListItem {
  externalSource?: {reference: string; issuedAt: string | null; snapshot: Record<string, unknown>};
  origin?: PurchaseOrderOrigin;
  sourcePurchaseOrderId?: string | null;
  id: string;
  shipmentNo: string;
  status: ShipmentStatus;
  routeLabel: string;
  logisticsOwner: string;
  linkedPurchaseOrderNo: string | null;
  linkedSalesOrderNo: string | null;
  etaDate: string | null;
  trackingRef: string;
  direction?: ShipmentDirection;
  revision?: number;
}

export interface ShipmentWorkspace {
  shipment: ShipmentListItem & {
    mode: string;
    carrierName: string;
    fromLocation: string;
    toLocation: string;
    customsState: string;
    completionSummary: string;
    nextAction: string;
    billOfLadingNo: string | null;
    vesselName: string | null;
    voyageNo: string | null;
    portOfLoading: string | null;
    portOfDischarge: string | null;
    containerNo: string | null;
    awbNo: string | null;
    airline: string | null;
    departureAirport: string | null;
    arrivalAirport: string | null;
    direction?: ShipmentDirection;
    revision?: number;
  };
  linkedPurchaseOrder: {
    id: string;
    poNo: string;
    status: string;
    supplierCompanyName: string;
  } | null;
  linkedSalesOrder: {
    id: string;
    orderNo: string;
    status: string;
    customerCompanyName: string;
  } | null;
  milestones: Array<{
    code: string;
    label: string;
    at: string;
    status: 'done' | 'current' | 'pending';
  }>;
  loads: Array<{
    id: string;
    loadRef: string;
    description: string;
    productId: string | null;
    productName: string;
    scanBarcodes: string[];
    quantity: number;
    dispatchedQty: number;
    receivedQty: number;
    deliveredQty: number;
    uom: string;
    status: string;
    executionState:
      | 'awaiting_dispatch'
      | 'awaiting_receipt'
      | 'ready_for_delivery'
      | 'partial_delivery'
      | 'completed'
      | 'on_hold';
    operatorBucket: 'standard' | 'customer_priority' | 'exception' | 'deferred';
    operatorPriority: 'normal' | 'expedite' | 'defer';
    allocationPriority: 'ready_now' | 'watch' | 'blocked';
    availableToDispatch: number;
    availableToReceive: number;
    availableToDeliver: number;
    remainingQty: number;
    operatorHoldReason: string | null;
    qualityControlEpoch?: string;
    attentionLevel: 'normal' | 'attention' | 'critical';
    attentionReason: string | null;
    blockingReason: string | null;
    recommendedAction: string;
    linkedPurchaseOrderLineId: string | null;
    linkedSalesOrderLineId: string | null;
    /** The product's tracking flags, so the client knows to ask for an identity. */
    tracksSerial: boolean;
    tracksBatch: boolean;
    /**
     * The batches and/or serials received on this line, with what each has
     * had reported damaged. [] when the product is not tracked or nothing
     * has been received yet (FEAT-041 / BUG-228).
     */
    receivedIdentities: Array<{
      serialNumber: string | null;
      batchNumber: string | null;
      receivedQty: number;
      damagedQty: number;
    }>;
  }>;
  receipts: Array<{
    id: string;
    operationKeyHash?: string;
    requestHash?: string;
    qualityReleases?: Array<{ releaseId: string; quantity: string }>;
    eventType: 'dispatch' | 'receipt' | 'delivery';
    loadId: string;
    loadRef: string;
    productName: string;
    quantity: number;
    uom: string;
    recordedAt: string;
    location: string;
    note: string;
  }>;
  summary: {
    dispatchedQty: number;
    receivedQty: number;
    deliveredQty: number;
    inTransitQty: number;
    loadsAwaitingDispatch: number;
    loadsAwaitingReceipt: number;
    loadsReadyForDelivery: number;
    blockedLoads: number;
    loadsOnHold: number;
    loadsRequiringAttention: number;
    completedLoads: number;
    expeditedLoads: number;
    deferredLoads: number;
    customerPriorityLoads: number;
    exceptionLoads: number;
  };
  packaging: PackagingUnit[];
  timeline: Array<{
    at: string;
    label: string;
    actor: string;
  }>;
  events?: ShipmentMovementEvent[];
  discrepancies?: ShipmentDiscrepancy[];
  capabilities?: {
    canDispatch: boolean;
    canReceive: boolean;
    canDeliver: boolean;
    canAllocate: boolean;
    canReportDiscrepancy: boolean;
    canClose: boolean;
  };
}

export interface ShipmentMovementEvent {
  id: string;
  eventType:
    | 'supplier_dispatch'
    | 'warehouse_receipt'
    | 'customer_dispatch'
    | 'customer_delivery'
    | 'hold'
    | 'release'
    | 'damage'
    | 'shortage'
    | 'document_discrepancy'
    | 'discrepancy_resolved';
  shipmentLineId: string | null;
  quantity: number | null;
  fromBucket: string | null;
  toBucket: string | null;
  location: string;
  note: string;
  occurredAt: string;
  actorName: string;
}

export interface ShipmentDiscrepancy {
  id: string;
  shipmentLineId: string | null;
  kind: 'damage' | 'shortage' | 'document' | 'hold';
  status: 'open' | 'resolved';
  quantity: number | null;
  note: string;
  resolutionNote: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface CreateNormalizedShipmentRequest {
  routeLabel?: string;
  logisticsOwner?: string;
  carrierName?: string;
  trackingRef?: string;
  etaDate?: string;
  fromLocation?: string;
  toLocation?: string;
  mode?: string;
  lines?: Array<{ sourceLineId: string; quantity: number }>;
}

export interface AllocateInventoryRequest {
  salesOrderId: string;
  salesOrderLineId: string;
  productId: string;
  quantity: number;
  uom: string;
  /**
   * Which units are being reserved. Required when the product declares serial
   * or batch tracking, ignored when it does not (FEAT-041).
   */
  serialNumber?: string;
  batchNumber?: string;
  note?: string;
}

export interface RegisterShipmentDiscrepancyRequest {
  lineId?: string;
  kind: 'damage' | 'shortage' | 'document' | 'hold';
  quantity?: number;
  location?: string;
  /**
   * Which units are damaged. Required when the product is tracked: quarantining
   * "four of this product" cannot say which four, so neither the damaged batch
   * nor the good one ends up described correctly (FEAT-041).
   */
  serialNumber?: string;
  batchNumber?: string;
  note: string;
  evidence?: Record<string, unknown>;
  expectedRevision?: number;
}

export interface ResolveShipmentDiscrepancyRequest {
  resolutionNote: string;
}

// ── Packaging entities (FEAT-050) ──────────────────────────────────────────

export type PackagingUnitType = 'box' | 'pallet' | 'container';

export interface PackagingUnit {
  id: string;
  type: PackagingUnitType;
  label: string;
  markings: string | null;
  weightKg: number | null;
  lengthCm: number | null;
  widthCm: number | null;
  heightCm: number | null;
  parentId: string | null;
  items: Array<{
    loadId: string;
    productName: string;
    quantity: number;
    uom: string;
  }>;
}

export interface UpdateShipmentStatusRequest {
  status: ShipmentStatus;
  customsState?: string;
  completionSummary?: string;
  nextAction?: string;
  expectedRevision?: number;
}

export interface RegisterShipmentExecutionRequest {
  quantity?: number;
  location: string;
  loadId?: string;
  note?: string;
  sourceType?: 'manual' | 'barcode_scan';
  barcode?: string;
  /**
   * Which units arrived. Required on a warehouse receipt when the product is
   * tracked; on the outbound side the units are already named by the
   * reservation being shipped, so these are ignored there (FEAT-041).
   */
  serialNumber?: string;
  batchNumber?: string;
  expectedRevision?: number;
}

export interface ScanShipmentReceiptRequest {
  barcode: string;
  location: string;
  quantity?: number;
  note?: string;
}

export interface ScanShipmentReceiptResult {
  workspace: ShipmentWorkspace;
  resolvedLoad: {
    loadId: string;
    loadRef: string;
    productId: string;
    productName: string;
    matchedBarcode: string;
    matchedBy: 'load_barcode' | 'product_barcode';
    quantityPosted: number;
  };
}

export interface UpdateShipmentLoadHoldRequest {
  loadId: string;
  reason?: string;
  expectedRevision?: number;
}

export interface UpdateShipmentLoadPriorityRequest {
  loadId: string;
  operatorPriority: 'normal' | 'expedite' | 'defer';
}

export interface UpdateShipmentLoadBucketRequest {
  loadId: string;
  operatorBucket: 'standard' | 'customer_priority' | 'exception' | 'deferred';
}
