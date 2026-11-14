export const SOURCING_READ_PERMISSIONS = [
  "rfq.read",
  "companies.read",
  "products.read",
  "purchase_order.read",
] as const;

export function getSupplierSourcingAccess(permissions: readonly string[]) {
  const granted = new Set(permissions);
  const canView = SOURCING_READ_PERMISSIONS.every((permission) =>
    granted.has(permission),
  );
  return {
    canView,
    canCreateDrafts: canView && granted.has("purchase_order.write"),
  };
}
