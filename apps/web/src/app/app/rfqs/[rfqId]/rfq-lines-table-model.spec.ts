import type { RfqLine } from "@/lib/domain";
import { sortRfqLines } from "./rfq-lines-table-model";

const lines: RfqLine[] = [
  {
    id: "line-b",
    requestedText: "Milling cutter 10",
    productId: "product-b",
    productName: "Beta",
    quantity: 10,
    uom: "pcs",
    targetPrice: "USD 10.00",
    requestedDueDate: "2026-10-10T00:00:00.000Z",
  },
  {
    id: "line-a",
    requestedText: "Milling cutter 2",
    productId: "product-a",
    productName: "Alpha",
    quantity: 2,
    uom: "pcs",
    targetPrice: null,
    requestedDueDate: "2026-09-10T00:00:00.000Z",
  },
  {
    id: "line-no-product",
    requestedText: "Other tool",
    productId: null,
    productName: null,
    quantity: 1,
    uom: "pcs",
    targetPrice: "USD 2.00",
    requestedDueDate: null,
  },
];

describe("sortRfqLines", () => {
  it("sorts text naturally using the active UI locale", () => {
    expect(sortRfqLines(lines, "request", "ascending", "en-US").map(({ id }) => id)).toEqual([
      "line-a",
      "line-b",
      "line-no-product",
    ]);
  });

  it("sorts quantities numerically and does not mutate the source list", () => {
    const sorted = sortRfqLines(lines, "quantity", "ascending", "en-US");
    expect(sorted.map(({ id }) => id)).toEqual(["line-no-product", "line-a", "line-b"]);
    expect(lines.map(({ id }) => id)).toEqual(["line-b", "line-a", "line-no-product"]);
  });

  it("keeps missing products and prices last in either direction", () => {
    expect(sortRfqLines(lines, "product", "ascending", "en-US").at(-1)?.id).toBe("line-no-product");
    expect(sortRfqLines(lines, "product", "descending", "en-US").at(-1)?.id).toBe("line-no-product");
    expect(sortRfqLines(lines, "targetPrice", "ascending", "en-US").at(-1)?.id).toBe("line-a");
    expect(sortRfqLines(lines, "targetPrice", "descending", "en-US").at(-1)?.id).toBe("line-a");
  });

  it("sorts valid requested delivery dates and leaves absent dates last", () => {
    expect(sortRfqLines(lines, "requestedDelivery", "ascending", "en-US").map(({ id }) => id)).toEqual([
      "line-a",
      "line-b",
      "line-no-product",
    ]);
  });

  it("preserves source order when sort values tie", () => {
    const tied = [lines[0]!, { ...lines[0]!, id: "line-b-copy" }];
    expect(sortRfqLines(tied, "quantity", "descending", "en-US").map(({ id }) => id)).toEqual([
      "line-b",
      "line-b-copy",
    ]);
  });
});
