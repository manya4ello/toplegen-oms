import type { SupplierOfferInquiryCandidate, SupplierOfferRevision } from "@/lib/domain";
import { dateInputValue, isStaleRevisionConflict, operationIdentity, parseHistoryResponse, prepareCorrectionForSubmission, productOptionFromWorkspace, productOptionsResponse, revisionToCorrection, staleRevisionFromConflict, structuredErrorCode, validateCorrection } from "./supplier-offer-review-model";

const inquiry: SupplierOfferInquiryCandidate = {
  id: "inq-1", inquiryNo: "INQ-1", status: "sent", requestedAt: "2026-01-01", demandGroupId: "group-1",
  lines: [
    { id: "il-1", lineNo: 1, requestedText: "A", quantity: "2", uom: "pcs", requestedDueDate: null, supplierProductCode: null },
    { id: "il-2", lineNo: 2, requestedText: "B", quantity: "3", uom: "pcs", requestedDueDate: null, supplierProductCode: null },
  ],
};
const revision: SupplierOfferRevision = {
  id: "rev-1", responseId: "response-1", version: 1, kind: "extracted", status: "draft", supersedesRevisionId: null,
  supplierReference: null, currencyCode: "EUR", validUntil: null, leadTimeDays: 5, paymentTerms: null, incoterm: null, notes: null,
  createdAt: "2026-01-01", lines: [
    { id: "rl-1", inquiryLineId: "il-1", lineNo: 1, disposition: "quoted", descriptionSnapshot: "A", supplierProductCode: null, quotedQty: "2", uom: "pcs", unitPrice: "10", currencyCode: "EUR", leadTimeDays: 5, moq: null, qtyMultiple: null, validUntil: "2026-08-01T00:00:00.000Z", alternativeProductId: "123e4567-e89b-42d3-a456-426614174000", supplierNote: null },
    { id: "rl-2", inquiryLineId: "il-2", lineNo: 2, disposition: "no_bid", descriptionSnapshot: "B", supplierProductCode: null, quotedQty: null, uom: "pcs", unitPrice: null, currencyCode: null, leadTimeDays: null, moq: null, qtyMultiple: null, validUntil: null, alternativeProductId: null, supplierNote: null },
  ],
};

describe("supplier offer review model", () => {
  it("builds a full correction snapshot and accepts explicit no-bid", () => {
    const correction = revisionToCorrection(revision);
    expect(correction.lines).toHaveLength(2);
    expect(correction.lines[0]).toMatchObject({
      validUntil: "2026-08-01T00:00:00.000Z",
      alternativeProductId: "123e4567-e89b-42d3-a456-426614174000",
    });
    expect(validateCorrection(correction, inquiry)).toEqual([]);
  });

  it("persists the visible offer currency on quoted lines that inherit it", () => {
    const correction = revisionToCorrection({
      ...revision,
      lines: [
        { ...revision.lines[0]!, currencyCode: null },
        revision.lines[1]!,
      ],
    });
    correction.currencyCode = " eur ";
    correction.lines[0] = { ...correction.lines[0]!, currencyCode: null };

    expect(prepareCorrectionForSubmission(correction)).toMatchObject({
      currencyCode: "EUR",
      lines: [
        { disposition: "quoted", currencyCode: "EUR" },
        { disposition: "no_bid", currencyCode: null },
      ],
    });
  });

  it("blocks unresolved, duplicate, missing and invalid quoted lines", () => {
    const correction = revisionToCorrection(revision);
    correction.lines[0] = { ...correction.lines[0]!, inquiryLineId: "il-2", unitPrice: "0", quotedQty: null, validUntil: "invalid", alternativeProductId: "not-a-uuid" };
    correction.lines[1] = { ...correction.lines[1]!, disposition: "unresolved", inquiryLineId: "il-2" };
    expect(validateCorrection(correction, inquiry).map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["INVALID_PRICE", "INVALID_QUANTITY", "INVALID_DATE", "INVALID_ALTERNATIVE_PRODUCT", "UNRESOLVED", "MISSING_RESPONSE"]),
    );
  });

  it("reuses an idempotency key for unchanged payload and rotates after edits", () => {
    const create = jest.fn().mockReturnValueOnce("key-1").mockReturnValueOnce("key-2");
    const first = operationIdentity(null, "patch", { b: 2, a: 1 }, create);
    const retry = operationIdentity(first, "patch", { a: 1, b: 2 }, create);
    const edited = operationIdentity(retry, "patch", { a: 2, b: 2 }, create);
    expect([first.key, retry.key, edited.key]).toEqual(["key-1", "key-1", "key-2"]);
  });

  it("keeps successful parse replay stable but rotates after deliberate failed-parse retry", () => {
    const create = jest.fn().mockReturnValueOnce("key-1").mockReturnValueOnce("key-2");
    const first = operationIdentity(null, "parse", { inquiryId: "inq-1", retryNonce: 0 }, create);
    const replay = operationIdentity(first, "parse", { retryNonce: 0, inquiryId: "inq-1" }, create);
    const deliberateRetry = operationIdentity(replay, "parse", { inquiryId: "inq-1", retryNonce: 1 }, create);
    expect([first.key, replay.key, deliberateRetry.key]).toEqual(["key-1", "key-1", "key-2"]);
  });

  it("guards malformed history responses and accepts only parse-shaped array entries", () => {
    expect(parseHistoryResponse({ items: [] })).toEqual([]);
    expect(parseHistoryResponse(null)).toEqual([]);
    expect(parseHistoryResponse([null, { id: "bad" }])).toEqual([]);
    const valid = { id: "parse-1", inquiryId: "inq-1", sourceThreadId: "thread-1", sourceMessageId: "message-1", parseStatus: "failed", parseFailure: "failed", createdAt: "2026-07-12T10:00:00Z", latestRevision: null };
    expect(parseHistoryResponse([valid, "bad"])).toEqual([valid]);
  });

  it("normalizes ISO timestamps for date inputs", () => {
    expect(dateInputValue("2026-07-12T09:30:00.000Z")).toBe("2026-07-12");
    expect(dateInputValue("2026-07-12")).toBe("2026-07-12");
    expect(dateInputValue("not-a-date")).toBe("");
    expect(dateInputValue(null)).toBe("");
  });

  it("reloads only the specific stale-revision 409", () => {
    expect(isStaleRevisionConflict(409, { code: "STALE_SUPPLIER_OFFER_REVISION" })).toBe(true);
    expect(isStaleRevisionConflict(409, { message: { code: "STALE_SUPPLIER_OFFER_REVISION" } })).toBe(true);
    expect(isStaleRevisionConflict(409, { code: "SUPPLIER_OFFER_FX_UNAVAILABLE" })).toBe(false);
    expect(isStaleRevisionConflict(409, { code: "SUPPLIER_RESPONSE_OPERATION_IN_PROGRESS" })).toBe(false);
    expect(isStaleRevisionConflict(409, { code: "SUPPLIER_OFFER_LEAD_TIME_REQUIRED" })).toBe(false);
    expect(isStaleRevisionConflict(422, { code: "STALE_SUPPLIER_OFFER_REVISION" })).toBe(false);
  });

  it("extracts the latest revision from a stale conflict", () => {
    expect(
      staleRevisionFromConflict({
        message: {
          code: "STALE_SUPPLIER_OFFER_REVISION",
          latestRevision: revision,
        },
      }),
    ).toEqual(revision);
    expect(
      staleRevisionFromConflict({ code: "STALE_SUPPLIER_OFFER_REVISION" }),
    ).toBeNull();
  });

  it("extracts structured direct and nested error codes without trusting text", () => {
    expect(structuredErrorCode({ code: "DIRECT" })).toBe("DIRECT");
    expect(structuredErrorCode({ error: { code: "NESTED" } })).toBe("NESTED");
    expect(structuredErrorCode({ message: "raw backend text" })).toBeNull();
  });

  it("maps only usable catalog products for the alternative-product combobox", () => {
    expect(productOptionsResponse({ items: [
      { id: "product-1", defaultName: "Alternative A", internalCode: "ALT-A" },
      { id: "", defaultName: "Broken" },
      null,
    ] })).toEqual([{ value: "product-1", label: "Alternative A", secondary: "ALT-A" }]);
    expect(productOptionsResponse({ broken: true })).toEqual([]);
    expect(productOptionFromWorkspace({ product: { id: "product-9", defaultName: "Selected product", internalCode: "SEL-9" } })).toEqual({ value: "product-9", label: "Selected product", secondary: "SEL-9" });
  });
});
