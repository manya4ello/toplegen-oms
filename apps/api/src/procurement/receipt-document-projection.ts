import type { AuthUser } from '../auth/auth.types';
import type { PurchaseOrderReceiptDocumentSnapshot } from './purchase-order-receipt-import.types';

export function readableReceiptDocument(document: PurchaseOrderReceiptDocumentSnapshot | undefined, actor: AuthUser) {
  if (!document?.linkedSalesOrderId || actor.permissions.includes('sales_order.read')) return document;
  const { linkedSalesOrderId, linkedSalesOrderNo, linkedCustomerName, ...documentaryFields } = document;
  return Object.keys(documentaryFields).length ? documentaryFields : undefined;
}
