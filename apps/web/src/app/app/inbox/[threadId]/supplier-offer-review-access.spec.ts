import { canReviewSupplierOffers } from "./supplier-offer-review-access";

describe("supplier offer review access", () => {
  const all = [
    "inbox.read",
    "inbox.write",
    "purchase_order.read",
    "purchase_order.write",
    "products.read",
  ];

  it("requires the combined inbox and procurement permission set", () => {
    expect(canReviewSupplierOffers(all)).toBe(true);
    for (const permission of all) {
      expect(canReviewSupplierOffers(all.filter((item) => item !== permission))).toBe(false);
    }
  });
});
