import {
  hasIncompleteRfqIncotermPair,
  INCOTERMS_2020_CODES,
} from "./rfq-incoterms";

describe("RFQ Incoterms UI contract", () => {
  it("offers only the 11 Incoterms 2020 rules", () => {
    expect(INCOTERMS_2020_CODES).toEqual([
      "EXW",
      "FCA",
      "CPT",
      "CIP",
      "DAP",
      "DPU",
      "DDP",
      "FAS",
      "FOB",
      "CFR",
      "CIF",
    ]);
    expect(INCOTERMS_2020_CODES).not.toContain("DU_D2");
  });

  it("allows the pair to stay blank, but detects either incomplete side", () => {
    expect(hasIncompleteRfqIncotermPair("", "")).toBe(false);
    expect(hasIncompleteRfqIncotermPair("EXW", "")).toBe(true);
    expect(hasIncompleteRfqIncotermPair("", "Haifa")).toBe(true);
    expect(hasIncompleteRfqIncotermPair("EXW", "Haifa")).toBe(false);
    expect(hasIncompleteRfqIncotermPair(" ", "  ")).toBe(false);
  });
});
