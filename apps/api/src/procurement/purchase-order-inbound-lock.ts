/**
 * Serializes every route that can establish how a purchase order enters stock.
 * Keep shipment creation and direct receipt import on this one lock namespace.
 */
export function purchaseOrderInboundLockKey(
  tenantId: string,
  purchaseOrderId: string,
): string {
  return `purchase-order:${tenantId}:${purchaseOrderId.toLowerCase()}`;
}
