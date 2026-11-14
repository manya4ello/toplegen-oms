import type {
  SalesOrderOrigin,
  SalesOrderStatus,
} from '../sales-orders/sales-orders.types';

export type SalesOrderStageGroup =
  | 'draft'
  | 'historical'
  | 'in_work'
  | 'fulfilled'
  | 'closed'
  | 'cancelled';

export interface SalesOrderStatusShipment {
  id: string;
  shipmentNo: string;
  status: string;
  direction: string | null;
  mode: string | null;
  carrierName: string | null;
  trackingRef: string | null;
  fromLocation: string | null;
  toLocation: string | null;
  customsState: string | null;
  etaDate: string | null;
  currentMilestone: { code: string; label: string; at: string } | null;
  nextAction: string | null;
  updatedAt: string | null;
  /** False when the order still names a shipment that can no longer be read. */
  detailAvailable: boolean;
}

export type SalesOrderWaitingItem =
  | {
      kind: 'purchase_order';
      id: string;
      poNo: string;
      status: string;
      etaDate: string | null;
      expectedShipDate: string | null;
      supplierConfirmedAt: string | null;
      supplierException: string | null;
      /** Only with pricing.supplier_terms.read. */
      supplierCompanyName?: string;
    }
  | {
      kind: 'shipment';
      id: string;
      shipmentNo: string;
      status: string;
      etaDate: string | null;
    }
  | {
      kind: 'task';
      id: string;
      /** Title, name and reason only when the party is a customer or internal, or with pricing.supplier_terms.read. */
      title: string | null;
      status: string;
      dueDate: string | null;
      waitingPartyType: string | null;
      waitingPartyName: string | null;
      waitingReason: string | null;
    }
  | {
      /** Open quantity with no open purchase order or shipment behind it. */
      kind: 'no_open_source';
      openQty: number;
    };

/**
 * One answer to "where is this order". A section the caller may not read says
 * available=false: it is never an empty list that reads as "nothing there".
 * The view carries no sale prices, costs or margins.
 */
export interface SalesOrderStatusView {
  order: {
    id: string;
    orderNo: string;
    customerReference: string | null;
    companyId: string | null;
    customerCompanyName: string;
    origin: SalesOrderOrigin | null;
    createdAt: string | null;
  };
  stage: {
    status: SalesOrderStatus;
    group: SalesOrderStageGroup;
    /** The same rule the management dashboard uses for open orders. */
    isLive: boolean;
  };
  shipped: {
    summary: 'none' | 'partial' | 'full';
    orderedQty: number;
    shippedQty: number;
    deliveredQty: number;
    openQty: number;
    lines: Array<{
      id: string;
      requestedText: string;
      productName: string | null;
      uom: string;
      quantity: number;
      reservedQty: number;
      procuredQty: number;
      shippedQty: number;
      deliveredQty: number;
      openQty: number;
      backOrderQty: number;
    }>;
  };
  location: { available: boolean; shipments: SalesOrderStatusShipment[] };
  waitingFor: { available: boolean; items: SalesOrderWaitingItem[] };
  next: {
    action: string | null;
    promisedDate: string | null;
    agreedShipDate: string | null;
    promisedDateOverdue: boolean;
  };
  freshness: {
    orderUpdatedAt: string | null;
    lastEventAt: string | null;
    /** The newest change across the order, its shipments and purchase orders. */
    dataUpdatedAt: string | null;
    generatedAt: string;
  };
}
