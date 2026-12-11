export interface ReceiptQuantityPart {
  reference: string;
  quantity: string;
}

export interface ReceiptQuantityPartSnapshot extends ReceiptQuantityPart {
  sourceQuantity: string;
  sourceIdentity: string;
}

export interface PurchaseOrderReceiptColumnMapping {
  supplierCode: string | null;
  internalSku: string | null;
  quantity: string;
  serialNumber: string | null;
  batchNumber: string | null;
  condition?: string | null;
  /** Installation policy captured by the server when it parses the workbook. */
  inspectionRequired?: true;
  sourceRows?: number[];
  quantityPart?: ReceiptQuantityPart;
  headerRow: number;
  dataStartRow: number;
}

export type PurchaseOrderReceiptRowStatus =
  | 'matched'
  | 'unmatched'
  | 'duplicate'
  | 'invalid';

export interface PurchaseOrderReceiptPreviewRow {
  rowNumber: number;
  supplierCode: string;
  internalSku: string;
  quantity: string | null;
  sourceQuantity?: string;
  serialNumber: string | null;
  batchNumber: string | null;
  condition?: 'OK' | 'Damaged' | 'PendingInspection' | null;
  status: PurchaseOrderReceiptRowStatus;
  purchaseOrderLineId: string | null;
  productId: string | null;
  productName: string | null;
  uom: string | null;
  messages: string[];
}

export interface PurchaseOrderReceiptImportPreview {
  importId: string;
  purchaseOrderId: string;
  purchaseOrderNo: string;
  fileName: string;
  previewHash: string;
  mapping: PurchaseOrderReceiptColumnMapping;
  columns: Array<{ column: string; heading: string }>;
  rows: PurchaseOrderReceiptPreviewRow[];
  counts: {
    total: number;
    matched: number;
    unmatched: number;
    duplicate: number;
    invalid: number;
    excluded: number;
  };
  attachmentId: string;
  alreadyApplied: boolean;
  appliedResult: PurchaseOrderReceiptImportResult | null;
}

export interface PurchaseOrderReceiptDocument {
  receivedBy?: string;
  receivedOn?: string;
  carrier?: string;
  customerName?: string;
  customerOrderReference?: string;
  linkedSalesOrderId?: string;
}

export interface PurchaseOrderReceiptDocumentSnapshot extends PurchaseOrderReceiptDocument {
  linkedSalesOrderNo?: string;
  linkedCustomerName?: string;
}

export interface ConfirmPurchaseOrderReceiptImportRequest {
  document?: PurchaseOrderReceiptDocument;
  previewHash: string;
  acknowledgeExcludedRows: boolean;
  location: string;
  note?: string;
}

export interface PurchaseOrderReceiptImportResult {
  importId: string;
  purchaseOrderId: string;
  purchaseOrderNo: string;
  appliedRows: number;
  appliedQuantity: string;
  recordedByName?: string;
  quantityPart?: ReceiptQuantityPartSnapshot;
  sourceRows?: number[];
  movementIds: string[];
  document?: PurchaseOrderReceiptDocumentSnapshot;
  status: 'applied';
  replayed: boolean;
  reversal?: PurchaseOrderReceiptReversalSummary | null;
}

export interface ReversePurchaseOrderReceiptImportRequest {
  reason: string;
  expectedRevision: number;
  expectedStateToken: string;
}

export interface PurchaseOrderReceiptReversalSummary {
  id: string;
  reversedAt: string;
  reason: string;
  actorUserId: string;
  compensationMovementIds: string[];
}

export interface PurchaseOrderReceiptImportHistory {
  purchaseOrderId: string;
  purchaseOrderNo: string;
  revision: number;
  stateToken: string;
  imports: Array<{
    importId: string;
    fileName: string;
    attachmentId: string;
    appliedAt: string;
    appliedByUserId: string | null;
    recordedByName?: string;
    quantityPart?: ReceiptQuantityPartSnapshot;
    sourceRows?: number[];
    document?: PurchaseOrderReceiptDocumentSnapshot;
    appliedQuantity: string;
    appliedRows: number;
    movements: Array<{
      id: string;
      movementNo: string;
      purchaseOrderLineId: string | null;
      productId: string;
      productName: string;
      quantity: string;
      uom: string;
      serialNumber: string | null;
      batchNumber: string | null;
    }>;
    reversal: PurchaseOrderReceiptReversalSummary | null;
    isLatestUnreversed: boolean;
    blocker?: { code: string; message: string };
  }>;
}

export interface PurchaseOrderReceiptReversalResult {
  reversalId: string;
  importId: string;
  purchaseOrderId: string;
  purchaseOrderNo: string;
  status: 'reversed';
  replayed: boolean;
  reason: string;
  reversedAt: string;
  compensationMovementIds: string[];
  purchaseOrder: {
    status: string;
    nextAction: string;
    revision: number;
    stateToken: string;
    lines: Array<{ id: string; receivedQuantity: string }>;
  };
  stock: Array<{
    productId: string;
    serialNumber: string | null;
    batchNumber: string | null;
    quarantineQuantity?: string;
    onHandQuantity: string;
    reservedQuantity: string;
    availableQuantity: string;
  }>;
}
