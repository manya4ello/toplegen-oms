const REQUIRED_PERMISSIONS = [
  "inbox.read",
  "inbox.write",
  "purchase_order.read",
  "purchase_order.write",
  "products.read",
] as const;

export function canReviewSupplierOffers(permissions: readonly string[]) {
  const granted = new Set(permissions);
  return REQUIRED_PERMISSIONS.every((permission) => granted.has(permission));
}
