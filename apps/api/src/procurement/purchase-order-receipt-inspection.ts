import { ServiceUnavailableException } from '@nestjs/common';
import { ON_HAND_BUCKET } from '../inventory/inventory-balance-rule';
import type { PurchaseOrderReceiptPreviewRow } from './purchase-order-receipt-import.types';

export function receiptInspectionRequired(): boolean {
  const value = process.env.PO_RECEIPT_INSPECTION_REQUIRED?.trim();
  if (value === undefined || value === 'false') return false;
  if (value === 'true') return true;
  throw new ServiceUnavailableException('Invalid PO_RECEIPT_INSPECTION_REQUIRED configuration');
}

/** Read the policy saved with the receipt, including rows recorded before it existed. */
export function stagedReceiptInspection(mapping: unknown): boolean {
  return !!mapping && typeof mapping === 'object' && 'inspectionRequired' in mapping && mapping.inspectionRequired === true;
}

export function receiptStockBucket(condition: PurchaseOrderReceiptPreviewRow['condition'], inspectionRequired: boolean) {
  return inspectionRequired || condition === 'Damaged' || condition === 'PendingInspection' ? 'quarantine' : ON_HAND_BUCKET;
}
