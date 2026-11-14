import {
  getSupplierSourcingAccess,
  SOURCING_READ_PERMISSIONS,
} from "./supplier-sourcing-access";

describe("RFQ supplier sourcing permissions", () => {
  it("does not render sourcing unless every GET permission is present", () => {
    const missingProducts = SOURCING_READ_PERMISSIONS.filter(
      (permission) => permission !== "products.read",
    );

    expect(getSupplierSourcingAccess(missingProducts)).toEqual({
      canView: false,
      canCreateDrafts: false,
    });
  });

  it("separates read access from inquiry draft creation", () => {
    expect(getSupplierSourcingAccess(SOURCING_READ_PERMISSIONS)).toEqual({
      canView: true,
      canCreateDrafts: false,
    });
    expect(
      getSupplierSourcingAccess([
        ...SOURCING_READ_PERMISSIONS,
        "purchase_order.write",
      ]),
    ).toEqual({ canView: true, canCreateDrafts: true });
  });

  it("never grants write-only users access to eligibility data", () => {
    expect(getSupplierSourcingAccess(["purchase_order.write"])).toEqual({
      canView: false,
      canCreateDrafts: false,
    });
  });
});
