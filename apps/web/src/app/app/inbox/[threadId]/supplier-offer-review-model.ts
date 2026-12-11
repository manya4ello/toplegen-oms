import type {
  CorrectSupplierOfferRevisionRequest,
  SupplierOfferInquiryCandidate,
  SupplierOfferRevision,
  SupplierOfferParse,
} from "@/lib/domain";

export interface ReviewIssue {
  path: string;
  code: "UNRESOLVED" | "MAPPING_REQUIRED" | "DUPLICATE_MAPPING" | "INVALID_PRICE" | "INVALID_QUANTITY" | "INVALID_DATE" | "INVALID_ALTERNATIVE_PRODUCT" | "MISSING_RESPONSE";
}

export function revisionToCorrection(
  revision: SupplierOfferRevision,
): CorrectSupplierOfferRevisionRequest {
  return prepareCorrectionForSubmission({
    expectedVersion: revision.version,
    supplierReference: revision.supplierReference,
    currencyCode: revision.currencyCode,
    validUntil: revision.validUntil,
    leadTimeDays: revision.leadTimeDays,
    paymentTerms: revision.paymentTerms,
    incoterm: revision.incoterm,
    notes: revision.notes,
    lines: revision.lines.map((line) => ({
      inquiryLineId: line.inquiryLineId,
      disposition: line.disposition,
      description: line.descriptionSnapshot,
      supplierProductCode: line.supplierProductCode,
      quotedQty: line.quotedQty,
      uom: line.uom,
      unitPrice: line.unitPrice,
      ...(line.priceSchedule ? { priceSchedule: line.priceSchedule } : {}),
      currencyCode: line.currencyCode,
      leadTimeDays: line.leadTimeDays,
      moq: line.moq,
      qtyMultiple: line.qtyMultiple,
      validUntil: line.validUntil,
      alternativeProductId: line.alternativeProductId,
      supplierNote: line.supplierNote,
    })),
  });
}

function normalizedCurrency(value: string | null | undefined) {
  const normalized = value?.trim().toUpperCase();
  return normalized || null;
}

export function prepareCorrectionForSubmission(
  correction: CorrectSupplierOfferRevisionRequest,
): CorrectSupplierOfferRevisionRequest {
  const currencyCode = normalizedCurrency(correction.currencyCode);
  return {
    ...correction,
    currencyCode,
    lines: correction.lines.map((line) => {
      const lineCurrency = normalizedCurrency(line.currencyCode);
      return {
        ...line,
        ...(line.priceSchedule ? { unitPrice: line.priceSchedule.tiers[0]?.unitPrice ?? null } : {}),
        currencyCode:
          line.disposition === "quoted"
            ? lineCurrency ?? currencyCode
            : lineCurrency,
      };
    }),
  };
}

function positive(value: string | number | null | undefined) {
  if (value === null || value === undefined || value === "") return false;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0;
}

export function validateCorrection(
  correction: CorrectSupplierOfferRevisionRequest,
  inquiry: SupplierOfferInquiryCandidate,
): ReviewIssue[] {
  const prepared = prepareCorrectionForSubmission(correction);
  const issues: ReviewIssue[] = [];
  const mapped = new Map<string, number>();

  prepared.lines.forEach((line, index) => {
    const path = `lines.${index}`;
    if (line.disposition === "unresolved") {
      issues.push({ path: `${path}.disposition`, code: "UNRESOLVED" });
      return;
    }
    if (!line.inquiryLineId) {
      issues.push({ path: `${path}.inquiryLineId`, code: "MAPPING_REQUIRED" });
    } else {
      mapped.set(line.inquiryLineId, (mapped.get(line.inquiryLineId) ?? 0) + 1);
    }
    if (line.disposition === "quoted") {
      if (!positive(line.unitPrice)) {
        issues.push({ path: `${path}.unitPrice`, code: "INVALID_PRICE" });
      }
      if (!positive(line.quotedQty)) {
        issues.push({ path: `${path}.quotedQty`, code: "INVALID_QUANTITY" });
      }
      if (line.validUntil && !dateInputValue(line.validUntil)) {
        issues.push({ path: `${path}.validUntil`, code: "INVALID_DATE" });
      }
      if (
        line.alternativeProductId &&
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          line.alternativeProductId,
        )
      ) {
        issues.push({
          path: `${path}.alternativeProductId`,
          code: "INVALID_ALTERNATIVE_PRODUCT",
        });
      }
    }
  });

  for (const [lineId, count] of mapped) {
    if (count > 1) {
      issues.push({ path: `mapping.${lineId}`, code: "DUPLICATE_MAPPING" });
    }
  }
  for (const inquiryLine of inquiry.lines) {
    if (!mapped.has(inquiryLine.id)) {
      issues.push({ path: `mapping.${inquiryLine.id}`, code: "MISSING_RESPONSE" });
    }
  }
  return issues;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, child]) => [key, canonical(child)]),
    );
  }
  return value;
}

export function operationIdentity(
  previous: { fingerprint: string; key: string } | null,
  action: string,
  payload: unknown,
  createKey: () => string,
) {
  const fingerprint = `${action}:${JSON.stringify(canonical(payload))}`;
  return previous?.fingerprint === fingerprint
    ? previous
    : { fingerprint, key: createKey() };
}

export function parseHistoryResponse(payload: unknown): SupplierOfferParse[] {
  if (!Array.isArray(payload)) return [];
  return payload.filter((item): item is SupplierOfferParse => {
    if (!item || typeof item !== "object") return false;
    const candidate = item as Partial<SupplierOfferParse>;
    return (
      typeof candidate.id === "string" &&
      typeof candidate.inquiryId === "string" &&
      typeof candidate.sourceThreadId === "string" &&
      typeof candidate.sourceMessageId === "string" &&
      typeof candidate.createdAt === "string" &&
      !Number.isNaN(Date.parse(candidate.createdAt)) &&
      (candidate.parseFailure === null || typeof candidate.parseFailure === "string") &&
      (candidate.latestRevision === null ||
        (typeof candidate.latestRevision === "object" &&
          typeof candidate.latestRevision.id === "string" &&
          typeof candidate.latestRevision.version === "number" &&
          Array.isArray(candidate.latestRevision.lines))) &&
      ["pending", "parsed", "failed"].includes(candidate.parseStatus ?? "")
    );
  });
}

export function dateInputValue(value: string | null | undefined) {
  if (!value) return "";
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(value);
  return match?.[1] ?? "";
}

export function structuredErrorCode(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;
  if (typeof record.code === "string") return record.code;
  for (const key of ["message", "error"]) {
    const nested = record[key];
    if (nested && typeof nested === "object") {
      const code = (nested as Record<string, unknown>).code;
      if (typeof code === "string") return code;
    }
  }
  return null;
}

export function isStaleRevisionConflict(status: number, payload: unknown) {
  return (
    status === 409 &&
    structuredErrorCode(payload) === "STALE_SUPPLIER_OFFER_REVISION"
  );
}

export function staleRevisionFromConflict(
  payload: unknown,
): SupplierOfferRevision | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;
  const candidate = record.latestRevision;
  if (
    candidate &&
    typeof candidate === "object" &&
    typeof (candidate as Partial<SupplierOfferRevision>).id === "string" &&
    typeof (candidate as Partial<SupplierOfferRevision>).version === "number" &&
    Array.isArray((candidate as Partial<SupplierOfferRevision>).lines)
  ) {
    return candidate as SupplierOfferRevision;
  }
  for (const key of ["message", "error"]) {
    const nested = staleRevisionFromConflict(record[key]);
    if (nested) return nested;
  }
  return null;
}

export function productOptionsResponse(payload: unknown) {
  const items =
    payload && typeof payload === "object" &&
    Array.isArray((payload as { items?: unknown }).items)
      ? ((payload as { items: unknown[] }).items)
      : [];
  return items.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const record = item as Record<string, unknown>;
    const value = typeof record.id === "string" ? record.id : "";
    const labelSource = record.displayName ?? record.defaultName ?? record.name;
    const label = typeof labelSource === "string" ? labelSource : "";
    if (!value || !label) return [];
    return [{ value, label, secondary: typeof record.internalCode === "string" ? record.internalCode : undefined }];
  });
}

export function productOptionFromWorkspace(payload: unknown) {
  if (!payload || typeof payload !== "object") return null;
  const product = (payload as { product?: unknown }).product;
  if (!product || typeof product !== "object") return null;
  const record = product as Record<string, unknown>;
  const value = typeof record.id === "string" ? record.id : "";
  const labelSource = record.displayName ?? record.defaultName ?? record.name;
  const label = typeof labelSource === "string" ? labelSource : "";
  if (!value || !label) return null;
  return { value, label, secondary: typeof record.internalCode === "string" ? record.internalCode : undefined };
}
