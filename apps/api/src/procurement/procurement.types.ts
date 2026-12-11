import type { SupplierTierBasis } from './supplier-price-tiers';
import type { PurchaseOrderOrigin } from './purchase-order-origin';
export type SupplierInquiryStatus =
  | 'draft'
  | 'sent'
  | 'partially_answered'
  | 'answered'
  | 'closed'
  | 'cancelled';

export type SupplierOfferStatus =
  | 'received'
  | 'under_review'
  | 'reviewed'
  | 'selected'
  | 'rejected'
  | 'expired'
  | 'closed';

export type PurchaseOrderStatus =
  | 'historical_executed'
  | 'draft'
  | 'sent'
  | 'supplier_exception'
  | 'confirmed_by_supplier'
  | 'partial_ready'
  | 'in_transit'
  | 'partially_received'
  | 'received'
  | 'closed'
  | 'cancelled';

export interface ShipmentSummary {
  id: string;
  shipmentNo: string;
  status: string;
  etaDate: string | null;
  trackingRef: string;
}

export interface UnsourcedDemandItem {
  demandGroupId: string;
  demandItemId: string;
  salesOrderId: string;
  salesOrderNo: string;
  salesOrderLineId: string;
  productId: string | null;
  productName: string | null;
  requestedText: string;
  openQty: number;
  procuredQty: number;
  uom: string;
}

export interface SupplierInquiryListItem {
  id: string;
  inquiryNo: string;
  status: SupplierInquiryStatus;
  supplierCompanyName: string;
  linkedOrderNo: string;
  responsibleUser: string;
  requestedAt: string;
  linesCount: number;
}

export interface SupplierOfferComparisonItem {
  id: string;
  offerNo: string;
  inquiryId: string;
  supplierCompanyName: string;
  status: SupplierOfferStatus;
  totalAmount: string;
  currencyCode: string;
  leadTimeDays: number;
  validUntil: string | null;
  linkedOrderNo: string;
}

export interface PurchaseOrderListItem {
  externalSource?: { reference: string; issuedAt: string | null; snapshot: unknown } | null;
  origin?: PurchaseOrderOrigin;
  id: string;
  poNo: string;
  status: PurchaseOrderStatus;
  supplierCompanyName: string;
  responsibleUser: string;
  linkedOrderNo: string;
  totalAmount: string;
  etaDate: string;
  supplierConfirmedAt: string | null;
  expectedShipDate: string | null;
  currencyCode?: string;
  revision?: number;
  sentAt?: string | null;
  supplierException?: PurchaseOrderSupplierException | null;
}

export type PurchaseOrderCommunicationChannel =
  | 'email'
  | 'phone'
  | 'whatsapp'
  | 'portal'
  | 'other';

export interface PurchaseOrderCommunicationEvidence {
  channel: PurchaseOrderCommunicationChannel;
  counterparty: string;
  occurredAt: string;
  externalRef: string;
  note?: string;
}

export interface PurchaseOrderSupplierException {
  kind: 'non_response' | 'changed_terms' | 'partial_confirmation';
  recordedAt: string;
  detail: string;
  communicationId: string;
}

export interface PurchaseOrderConversionResult {
  demandGroupId: string;
  purchaseOrders: Array<{
    id: string;
    poNo: string;
    supplierCompanyId: string;
    supplierCompanyName: string;
    currencyCode: string;
    lineCount: number;
    totalAmount: string;
  }>;
  replayed: boolean;
}

export interface SendPurchaseOrderRequest
  extends PurchaseOrderCommunicationEvidence {
  expectedRevision: number;
}

export interface AmendPurchaseOrderRequest {
  repriceLines?: Array<{ lineId: string; quantity: string }>;
  expectedRevision: number;
  paymentTerms: string;
  incoterm: string;
  expectedShipDate?: string | null;
  reason: string;
}

export interface MapExternalPurchaseOrderLineRequest {
  expectedRevision: number;
  productId: string;
  reason: string;
}

export interface ConfirmPurchaseOrderRequest
  extends PurchaseOrderCommunicationEvidence {
  expectedRevision: number;
  expectedShipDate?: string | null;
  paymentTerms: string;
  incoterm: string;
  acceptChangedTerms?: boolean;
  lines: Array<{ lineId: string; confirmedQty: number }>;
}

export interface RecordPurchaseOrderExceptionRequest
  extends PurchaseOrderCommunicationEvidence {
  expectedRevision: number;
  kind: 'non_response';
  detail: string;
}

export interface CancelPurchaseOrderRequest {
  expectedRevision: number;
  reason: string;
}

export interface PurchaseOrderWorkspace {
  purchaseOrder: PurchaseOrderListItem & {
    paymentTerms: string;
    incoterm: string;
    nextAction: string;
    supplierCompanyId?: string | null;
  };
  lines: Array<{
    id: string;
    requestedText: string;
    productName: string | null;
    productId?: string | null;
    quantity: number;
    receivedQty: number;
    uom: string;
    unitCost: string;
    lineTotal: string;
    freightCost: string | null;
    customsCost: string | null;
    brokerFee: string | null;
    otherCost: string | null;
    landedCostPerUnit: string | null;
    moq: number | null;
    moqWarning: string | null;
    alternativeProductName: string | null;
    isSubstitution: boolean;
    tierPricingBasis?: SupplierTierBasis;
    demandAwardId?: string | null;
    demandItemId?: string | null;
    sourceOfferLineId?: string | null;
    sourceSalesOrderLineId?: string | null;
    confirmedQty?: number;
  }>;
  linkedSalesOrder: {
    id: string;
    orderNo: string;
    status: string;
  } | null;
  sourceOffer: {
    id: string;
    offerNo: string;
    supplierCompanyName: string;
  } | null;
  sourceOffers?: Array<{
    id: string;
    offerNo: string;
    supplierCompanyName: string;
  }>;
  linkedShipments: ShipmentSummary[];
  timeline: Array<{
    at: string;
    label: string;
    actor: string;
  }>;
  communications?: Array<{
    id: string;
    kind: string;
    channel: PurchaseOrderCommunicationChannel;
    direction: string;
    counterparty: string;
    occurredAt: string;
    externalRef: string;
    note: string | null;
  }>;
  payableIntent?: {
    id: string;
    status: string;
    currencyCode: string;
    amount: string;
    dueDate: string;
  } | null;
  controlledWork?: {
    id: string;
    taskNo: string;
    status: string;
    nextAction: string | null;
    exceptionReason: string | null;
  } | null;
  actions?: {
    canSend: boolean;
    canAmend: boolean;
    canConfirm: boolean;
    canRecordNonResponse: boolean;
    canCancel: boolean;
  };
  sourceCoverage?: Array<{
    demandItemId: string;
    salesOrderLineId: string | null;
    description: string;
    uom: string;
    requiredQty: number;
    awardedQty: number;
    orderedQty: number;
    confirmedQty: number;
    receivedQty: number;
    unsourcedQty: number;
    changedQty: number;
    supplierOutstandingQty: number;
    purchaseOrders: Array<{
      id: string;
      poNo: string;
      status: PurchaseOrderStatus;
      revision: number;
      orderedQty: number;
      confirmedQty: number;
      receivedQty: number;
      exceptionKind: PurchaseOrderSupplierException['kind'] | null;
    }>;
  }>;
}

export interface ProcurementWorkspace {
  unsourcedDemand: UnsourcedDemandItem[];
  supplierInquiries: SupplierInquiryListItem[];
  offersAwaitingSelection: SupplierOfferComparisonItem[];
  purchaseOrders: PurchaseOrderListItem[];
}

export interface UpdateSupplierOfferStatusRequest {
  status: Extract<
    SupplierOfferStatus,
    'under_review' | 'reviewed' | 'rejected'
  >;
}
