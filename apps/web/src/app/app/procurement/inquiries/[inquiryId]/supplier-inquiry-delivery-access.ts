export const SUPPLIER_INQUIRY_DELIVERY_READ_PERMISSIONS = [
  "purchase_order.read",
  "companies.read",
] as const;

export const SUPPLIER_INQUIRY_DELIVERY_SEND_PERMISSIONS = [
  ...SUPPLIER_INQUIRY_DELIVERY_READ_PERMISSIONS,
  "purchase_order.write",
  "email.send",
  "tasks.write",
] as const;

export function getSupplierInquiryDeliveryAccess(
  permissions: readonly string[],
) {
  const granted = new Set(permissions);
  const canView = SUPPLIER_INQUIRY_DELIVERY_READ_PERMISSIONS.every(
    (permission) => granted.has(permission),
  );
  return {
    canView,
    canSend:
      canView &&
      SUPPLIER_INQUIRY_DELIVERY_SEND_PERMISSIONS.every((permission) =>
        granted.has(permission),
      ),
  };
}

export function shouldShowSupplierInquiryDeliveryLauncher(
  permissions: readonly string[],
) {
  return getSupplierInquiryDeliveryAccess(permissions).canView;
}
