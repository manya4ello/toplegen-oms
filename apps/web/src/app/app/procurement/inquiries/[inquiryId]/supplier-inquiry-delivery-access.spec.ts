import {
  getSupplierInquiryDeliveryAccess,
  SUPPLIER_INQUIRY_DELIVERY_READ_PERMISSIONS,
  SUPPLIER_INQUIRY_DELIVERY_SEND_PERMISSIONS,
  shouldShowSupplierInquiryDeliveryLauncher,
} from "./supplier-inquiry-delivery-access";

describe("supplier inquiry delivery access", () => {
  it("allows a read-only view with the complete read permission set", () => {
    expect(
      getSupplierInquiryDeliveryAccess(
        SUPPLIER_INQUIRY_DELIVERY_READ_PERMISSIONS,
      ),
    ).toEqual({ canView: true, canSend: false });
  });

  it("requires every business and communication permission to send", () => {
    expect(
      getSupplierInquiryDeliveryAccess(
        SUPPLIER_INQUIRY_DELIVERY_SEND_PERMISSIONS,
      ),
    ).toEqual({ canView: true, canSend: true });
    expect(
      getSupplierInquiryDeliveryAccess(
        SUPPLIER_INQUIRY_DELIVERY_SEND_PERMISSIONS.filter(
          (permission) => permission !== "email.send",
        ),
      ),
    ).toEqual({ canView: true, canSend: false });
  });

  it("never grants write-only users visibility", () => {
    expect(
      getSupplierInquiryDeliveryAccess([
        "purchase_order.write",
        "email.send",
        "tasks.write",
      ]),
    ).toEqual({ canView: false, canSend: false });
  });

  it("hides the Procurement launcher unless companies.read accompanies purchase_order.read", () => {
    expect(
      shouldShowSupplierInquiryDeliveryLauncher(["purchase_order.read"]),
    ).toBe(false);
    expect(
      shouldShowSupplierInquiryDeliveryLauncher([
        "purchase_order.read",
        "companies.read",
      ]),
    ).toBe(true);
  });
});
