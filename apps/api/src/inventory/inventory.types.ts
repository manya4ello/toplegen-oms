export interface InventoryProductOption {
  id: string;
  defaultName: string;
  internalCode: string;
  baseUom: string;
  tracksSerial: boolean;
  tracksBatch: boolean;
}

export interface InventoryAllocationOption {
  id: string;
  orderNo: string;
  lines: Array<{
    id: string;
    productId: string;
    productName: string;
    uom: string;
    remainingQty: number;
  }>;
}

export type InventoryMovementType =
  | 'opening_balance'
  | 'reservation'
  | 'stock_allocation'
  | 'allocation_release'
  | 'inbound_in_transit'
  | 'warehouse_receipt'
  | 'purchase_order_receipt_import'
  | 'purchase_order_receipt_import_reversal'
  | 'customer_dispatch'
  | 'customer_delivery'
  | 'damage_quarantine'
  | 'quarantine_release'
  | 'quarantine_write_off'
  | 'quarantine_return_to_supplier'
  | 'trial_out'
  | 'trial_return'
  | 'return_from_customer'
  | 'return_to_supplier'
  | 'manual_adjustment'
  | 'write_off'
  | 'stock_count';

export interface CreateManualMovementRequest {
  sourceDirectTradeNo?: string;
  productName: string;
  /**
   * Required. Corrections used to travel with a free-text product name and no
   * identifier, so they landed in the ledger under an empty productId and could
   * never move any product's balance — see BUG-212.
   */
  productId: string;
  quantity: number;
  uom: string;
  movementType: 'manual_adjustment' | 'write_off' | 'stock_count';
  /**
   * Which way a correction goes. A write-off is always a decrease and needs
   * none; an adjustment has no direction of its own and must be told.
   */
  direction?: 'increase' | 'decrease';
  /**
   * What the count actually found, for `stock_count`. The movement written is
   * the correction it implies, so the ledger stays a pure sum, and this figure
   * is kept as the reason for it.
   */
  countedQuantity?: number;
  fromBucket?: string;
  toBucket?: string;
  note?: string;
  /** Which units this correction concerns, when the product is tracked. */
  serialNumber?: string;
  batchNumber?: string;
}

export interface CreateTrialInventoryMovementInput {
  caseId: string;
  caseNo: string;
  productId: string;
  productName: string;
  quantity: number;
  uomCode: string;
  eventType: 'trial_out' | 'trial_return';
  actorName: string;
}

export interface CreateClaimInventoryMovementInput {
  claimId: string;
  claimNo: string;
  claimItemId?: string;
  serialNumber?: string;
  batchNumber?: string;
  sourceShipmentId?: string;
  sourceShipmentLineId?: string;
  productId: string;
  productName: string;
  quantity: number;
  uomCode: string;
  eventType: 'return_from_customer' | 'return_to_supplier';
  actorName: string;
}

export interface InventoryMovementListItem {
  id: string;
  sourceMovementId?: string;
  movementNo: string;
  movementType: InventoryMovementType;
  productId: string;
  productName: string;
  quantity: number;
  uom: string;
  /**
   * Which units moved, when the product is tracked by serial or batch
   * (FEAT-041). Null on everything received before tracking existed, and on
   * every product that does not declare it.
   */
  serialNumber: string | null;
  batchNumber: string | null;
  fromBucket: string | null;
  toBucket: string | null;
  effectiveAt: string;
  referenceLabel: string;
}

export interface InventoryMovementSummary {
  id: string;
  movementNo: string;
  movementType: InventoryMovementType;
  quantity: number;
  uom: string;
  effectiveAt: string;
}

/**
 * One batch or one serialized unit of a product, and what it holds.
 *
 * Derived from the ledger, not from the product's flags: it reports what the
 * movements actually say, so a product that was tracked and then had tracking
 * turned off still shows the identities its stock arrived under, and one that
 * has the flag but no identified stock yet shows nothing to choose from.
 */
export interface InventoryBalanceIdentity {
  serialNumber: string | null;
  batchNumber: string | null;
  onHandQty: number;
  reservedQty: number;
  availableQty: number;
  quarantineQty: number;
}

export interface InventoryBalanceItem {
  productId: string;
  productName: string;
  uom?: string;
  onHandQty: number;
  reservedQty: number;
  availableQty: number;
  inboundQty: number;
  outboundQty: number;
  quarantineQty: number;
  /**
   * Empty unless the ledger holds more than one identity for this product —
   * a single anonymous pile has nothing to break down, and printing one row
   * that repeats the total would only be noise.
   */
  identities: InventoryBalanceIdentity[];
  lastMovementAt: string;
}

export interface InventoryMovementsWorkspace {
  balances: InventoryBalanceItem[];
  movements: InventoryMovementListItem[];
}

export interface InventoryMovementWorkspace {
  quarantineDisposition?: {
    remainingQuantity: number;
    history: Array<{ id: string; movementNo: string; movementType: string; quantity: number; actor: string; reason: string; at: string }>;
  };
  movement: InventoryMovementListItem & {
    note: string;
    actor: string;
    inventoryEffect: string;
  };
  linkedShipment: {
    id: string;
    shipmentNo: string;
    status: string;
  } | null;
  linkedPurchaseOrder: {
    id: string;
    poNo: string;
    status: string;
  } | null;
  linkedSalesOrder: {
    id: string;
    orderNo: string;
    status: string;
  } | null;
  productBalance: InventoryBalanceItem;
  timeline: Array<{
    at: string;
    label: string;
    actor: string;
  }>;
}

export interface CreateShipmentInventoryMovementInput {
  shipment: {
    id: string;
    shipmentNo: string;
    status: string;
  };
  linkedPurchaseOrder: {
    id: string;
    poNo: string;
    status: string;
  } | null;
  linkedSalesOrder: {
    id: string;
    orderNo: string;
    status: string;
  } | null;
  product: {
    id: string;
    name: string;
  };
  eventType: 'dispatch' | 'receipt' | 'delivery';
  quantity: number;
  uom: string;
  location: string;
  note: string;
  actorName: string;
}
