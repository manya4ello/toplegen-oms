import type { EligibleSuppliersResult } from "@/lib/domain";
import {
  assignSupplierToLines,
  buildExcludedLines,
  buildInquirySelections,
  coverageForSelection,
  suppliersForLine,
  supplierOptionsResponse,
  unassignSupplierFromLine,
  unassignAllSuppliersFromLine,
  createdCycleSummary,
  formatSourcingNumber,
  formatSourcingPrice,
  groupSupplierCandidates,
  inquiryStatusLabel,
  keepRetryOperationKey,
  sourcingCycleLinks,
  sourcingErrorCode,
  sourcingInquiryDeliveryLink,
} from "./supplier-sourcing-panel";
import { dict } from "@/lib/i18n";

const eligibility: EligibleSuppliersResult = {
  rfqId: "rfq-1",
  rfqNo: "RFQ-001",
  readiness: "ready",
  catalogCoverage: { linesWithCandidates: 2, totalLines: 2 },
  suggestions: [],
  activeCycle: null,
  lines: [
    {
      rfqLineId: "line-1",
      productId: "product-1",
      requestedText: "Bearing A",
      quantity: 10,
      uom: "pcs",
      dueDate: null,
      blockers: [],
      candidates: [
        {
          supplierCompanyId: "supplier-a",
          supplierCompanyName: "Supplier A",
          supplierProductCode: "A-10",
          preferred: true,
          criteria: ["SUPPLIER_PRODUCT_LINK", "PREFERRED_LINK"],
          moq: 5,
          qtyMultiple: 5,
          leadTimeDays: 7,
          lastKnownPrice: 12,
          currency: "EUR",
        },
      ],
    },
    {
      rfqLineId: "line-2",
      productId: "product-2",
      requestedText: "Bearing B",
      quantity: 20,
      uom: "pcs",
      dueDate: null,
      blockers: [],
      candidates: [
        {
          supplierCompanyId: "supplier-a",
          supplierCompanyName: "Supplier A",
          supplierProductCode: "B-20",
          preferred: false,
          criteria: ["SUPPLIER_PRODUCT_LINK"],
          moq: null,
          qtyMultiple: null,
          leadTimeDays: null,
          lastKnownPrice: null,
          currency: null,
        },
        {
          supplierCompanyId: "supplier-b",
          supplierCompanyName: "Supplier B",
          supplierProductCode: null,
          preferred: false,
          criteria: ["CURRENT_PRICE"],
          moq: 10,
          qtyMultiple: 10,
          leadTimeDays: 5,
          lastKnownPrice: 9,
          currency: "USD",
        },
      ],
    },
  ],
};

describe("RFQ supplier sourcing selection", () => {
  it("groups candidate links by supplier without losing RFQ line metadata", () => {
    const suppliers = groupSupplierCandidates(eligibility.lines);
    const supplierA = suppliers.find(
      (supplier) => supplier.supplierCompanyId === "supplier-a",
    );

    expect(suppliers).toHaveLength(2);
    expect(supplierA).toMatchObject({
      supplierCompanyId: "supplier-a",
      supplierCompanyName: "Supplier A",
    });
    expect(supplierA?.links.map((link) => link.line.rfqLineId)).toEqual([
      "line-1",
      "line-2",
    ]);
  });

  it("keeps submit blocked until every RFQ line is selected at least once", () => {
    expect(coverageForSelection(eligibility, {})).toEqual({
      covered: 0,
      total: 2,
      complete: false,
    });
    expect(
      coverageForSelection(eligibility, { "supplier-a": ["line-1"] }),
    ).toEqual({ covered: 1, total: 2, complete: false });
    expect(
      coverageForSelection(eligibility, {
        "supplier-a": ["line-1"],
        "supplier-b": ["line-2"],
      }),
    ).toEqual({ covered: 2, total: 2, complete: true });
  });

  it("maps only selected candidate links to the inquiry contract", () => {
    expect(
      buildInquirySelections({
        "supplier-b": ["line-2"],
        "supplier-a": ["line-2", "line-1"],
        empty: [],
      }),
    ).toEqual([
      { supplierCompanyId: "supplier-a", rfqLineIds: ["line-1", "line-2"] },
      { supplierCompanyId: "supplier-b", rfqLineIds: ["line-2"] },
    ]);
  });

  it("never reports complete coverage while backend readiness is blocked", () => {
    expect(
      coverageForSelection(
        { ...eligibility, readiness: "blocked" },
        {
          "supplier-a": ["line-1", "line-2"],
        },
      ).complete,
    ).toBe(false);
  });

  it("keeps one idempotency key for retry and rotates only after reset", () => {
    const create = jest
      .fn()
      .mockReturnValueOnce("key-1")
      .mockReturnValueOnce("key-2");
    const first = keepRetryOperationKey(null, create);
    const retry = keepRetryOperationKey(first, create);
    const changedSelection = keepRetryOperationKey(null, create);

    expect([first, retry, changedSelection]).toEqual([
      "key-1",
      "key-1",
      "key-2",
    ]);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("recognizes direct and nested RFQ_ALREADY_ROUTED conflicts", () => {
    expect(sourcingErrorCode({ code: "RFQ_ALREADY_ROUTED" })).toBe(
      "RFQ_ALREADY_ROUTED",
    );
    expect(
      sourcingErrorCode({ message: { code: "RFQ_ALREADY_ROUTED" } }),
    ).toBe("RFQ_ALREADY_ROUTED");
    expect(sourcingErrorCode({ message: "Conflict" })).toBeNull();
  });

  it("keeps successful drafts in-panel and exposes procurement as the primary destination", () => {
    const cycle = createdCycleSummary({
      operationId: "operation-1",
      demandGroupId: "group/1",
      excludedLines: [],
      inquiries: [
        {
          inquiryId: "inquiry-1",
          inquiryNo: "INQ-001",
          supplierCompanyId: "supplier-a",
          linesCount: 2,
          status: "draft",
        },
      ],
    });

    expect(cycle.kind).toBe("created");
    expect(cycle.inquiries).toHaveLength(1);
    expect(cycle.excludedLines).toEqual([]);
    expect(sourcingCycleLinks(cycle.demandGroupId)).toEqual({
      procurement: "/app/procurement",
      comparison: "/app/procurement/comparison/group%2F1",
    });
    expect(sourcingInquiryDeliveryLink("inquiry/1")).toBe(
      "/app/procurement/inquiries/inquiry%2F1",
    );
  });

  it("formats quantities and currencies with the selected locale", () => {
    expect(formatSourcingNumber("en", 1234.5)).toContain("1,234.5");
    expect(formatSourcingNumber("ru", 1234.5)).toMatch(/1[\s\u00a0]234,5/);
    expect(formatSourcingPrice("en", 12.5, "USD")).toMatch(/\$|USD/);
    expect(formatSourcingPrice("he", 12.5, "NOT_A_CURRENCY")).toContain(
      "NOT_A_CURRENCY",
    );
  });

  it.each([
    ["ru", "Черновик", "В работе"],
    ["en", "Draft", "In progress"],
    ["he", "טיוטה", "בתהליך"],
  ] as const)(
    "localizes inquiry status for %s without leaking unknown enums",
    (locale, draftLabel, fallbackLabel) => {
      const copy = dict[locale].pages.rfqDetail.sourcing;

      expect(inquiryStatusLabel("draft", copy)).toBe(draftLabel);
      expect(inquiryStatusLabel("future_backend_status", copy)).toBe(
        fallbackLabel,
      );
      expect(inquiryStatusLabel("future_backend_status", copy)).not.toContain(
        "future_backend_status",
      );
    },
  );
  // -- FEAT-139: assigning a supplier the catalog never proposed -----------

  it("assigns one supplier across the whole list in a single step", () => {
    const lineIds = eligibility.lines.map((line) => line.rfqLineId);
    const selection = assignSupplierToLines({}, "pelton", lineIds);

    expect(selection).toEqual({ pelton: ["line-1", "line-2"] });
    expect(coverageForSelection(eligibility, selection)).toEqual({
      covered: 2,
      total: 2,
      complete: true,
    });
  });

  it("covers a line by whoever the buyer assigned, not only by catalog candidates", () => {
    // "pelton" is a candidate for neither line — it is the buyer's own call.
    const selection = { pelton: ["line-1", "line-2"] };
    expect(coverageForSelection(eligibility, selection).complete).toBe(true);
  });

  it("adds a supplier to the list without dropping the ones already there", () => {
    const first = assignSupplierToLines({}, "pelton", ["line-1", "line-2"]);
    const second = assignSupplierToLines(first, "supplier-a", ["line-1"]);

    expect(suppliersForLine(second, "line-1").sort()).toEqual([
      "supplier-a",
      "pelton",
    ]);
    expect(suppliersForLine(second, "line-2")).toEqual(["pelton"]);
  });

  it("does not duplicate a line already assigned to that supplier", () => {
    const once = assignSupplierToLines({}, "pelton", ["line-1"]);
    const twice = assignSupplierToLines(once, "pelton", ["line-1", "line-2"]);
    expect(twice.pelton).toEqual(["line-1", "line-2"]);
  });

  it("corrects a single line without disturbing the rest of the assignment", () => {
    const all = assignSupplierToLines({}, "pelton", ["line-1", "line-2"]);
    const corrected = unassignSupplierFromLine(all, "pelton", "line-2");

    expect(corrected).toEqual({ pelton: ["line-1"] });
    expect(coverageForSelection(eligibility, corrected)).toMatchObject({
      covered: 1,
      complete: false,
    });
  });

  it("drops a supplier entirely once its last line is taken away", () => {
    const one = assignSupplierToLines({}, "pelton", ["line-1"]);
    const none = unassignSupplierFromLine(one, "pelton", "line-1");

    // An empty entry would be rejected by the API and was never asked for.
    expect(none).toEqual({});
    expect(buildInquirySelections(none)).toEqual([]);
  });

  it("leaves the original selection untouched when editing it", () => {
    const original = { pelton: ["line-1", "line-2"] };
    assignSupplierToLines(original, "supplier-a", ["line-1"]);
    unassignSupplierFromLine(original, "pelton", "line-1");
    expect(original).toEqual({ pelton: ["line-1", "line-2"] });
  });

  it("still refuses to submit while the RFQ itself cannot be routed", () => {
    const selection = { pelton: ["line-1", "line-2"] };
    expect(
      coverageForSelection(
        { ...eligibility, readiness: "blocked" },
        selection,
      ).complete,
    ).toBe(false);
  });

  it("maps the supplier directory response into picker options", () => {
    expect(
      supplierOptionsResponse({
        items: [
          { id: "pelton", displayName: "Pelton", city: "Haifa" },
          { id: "no-name" },
          "not an object",
        ],
      }),
    ).toEqual([{ value: "pelton", label: "Pelton", secondary: "Haifa" }]);
  });

  it("returns no options rather than throwing on an unexpected envelope", () => {
    for (const payload of [null, {}, { items: null }, "nope"]) {
      expect(supplierOptionsResponse(payload)).toEqual([]);
    }
  });

  it("routes valid lines while retaining a reason for an excluded invalid line", () => {
    const blocked = {
      ...eligibility,
      readiness: "blocked" as const,
      lines: [
        eligibility.lines[0]!,
        { ...eligibility.lines[1]!, blockers: ["INVALID_DEMAND" as const] },
      ],
    };
    const originalSelection = { "supplier-a": ["line-1", "line-2"] };
    const selection = unassignAllSuppliersFromLine(originalSelection, "line-2");
    const reasons = { "line-2": "Customer will not source this item" };

    expect(selection).toEqual({ "supplier-a": ["line-1"] });
    expect(originalSelection).toEqual({ "supplier-a": ["line-1", "line-2"] });
    expect(coverageForSelection(blocked, selection, reasons)).toEqual({
      covered: 1,
      total: 1,
      complete: true,
    });
    expect(buildExcludedLines(reasons)).toEqual([
      { rfqLineId: "line-2", reason: "Customer will not source this item" },
    ]);
  });

  it("requires a reason and at least one included line for exclusions", () => {
    const selected = { "supplier-a": ["line-1", "line-2"] };
    expect(coverageForSelection(eligibility, selected, { "line-2": "  " }).complete).toBe(false);
    expect(coverageForSelection(eligibility, {}, { "line-1": "skip", "line-2": "skip" })).toEqual({
      covered: 0,
      total: 0,
      complete: false,
    });
    expect(coverageForSelection(eligibility, selected, { "line-2": "skip" }).complete).toBe(false);
  });

  it("keeps exclusions in a stable API payload without changing source data", () => {
    const reasons = { "line-2": "  unavailable  ", "line-1": "duplicate" };
    expect(buildExcludedLines(reasons)).toEqual([
      { rfqLineId: "line-1", reason: "duplicate" },
      { rfqLineId: "line-2", reason: "unavailable" },
    ]);
    expect(reasons["line-2"]).toBe("  unavailable  ");
    expect(eligibility.lines).toHaveLength(2);
  });

  it("shows the server's saved exclusion reason after creating a cycle", () => {
    const excludedLines = [
      { rfqLineId: "line-2", requestedText: "Bearing B", reason: "Not needed" },
    ];
    const cycle = createdCycleSummary({
      operationId: "op-2", demandGroupId: "group-2", inquiries: [], excludedLines,
    });
    expect(cycle.excludedLines).toEqual(excludedLines);
  });
});
