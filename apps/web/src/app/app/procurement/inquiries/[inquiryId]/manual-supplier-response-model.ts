import type {
  CorrectSupplierOfferRevisionRequest,
  CreateManualSupplierResponseRequest,
  ManualSupplierResponseResult,
  SupplierInquiryDeliveryLine,
  SupplierOfferRevision,
} from "@/lib/domain";

export interface ManualResponseInquiry {
  id: string;
  inquiryNo: string;
  supplierCompanyName: string;
  lines: SupplierInquiryDeliveryLine[];
}

export type ManualResponseDraft = CreateManualSupplierResponseRequest;

export type ManualResponseIssueCode =
  | "SENDER_REQUIRED"
  | "ATTESTATION_REQUIRED"
  | "RESPONSE_TEXT_REQUIRED"
  | "SOURCE_DATE_REQUIRED"
  | "UNRESOLVED"
  | "MAPPING_REQUIRED"
  | "DUPLICATE_MAPPING"
  | "MISSING_RESPONSE"
  | "INVALID_PRICE"
  | "INVALID_QUANTITY"
  | "UOM_REQUIRED"
  | "CURRENCY_REQUIRED"
  | "LEAD_TIME_REQUIRED";

export interface ManualResponseIssue {
  path: string;
  code: ManualResponseIssueCode;
}

export interface ManualResponseSubmissionIdentity {
  fingerprint: string;
  key: string;
}

export interface StoredManualResponseDraft {
  version: 1;
  draft: ManualResponseDraft;
  submission: ManualResponseSubmissionIdentity | null;
  editSubmission: ManualResponseSubmissionIdentity | null;
  reviewSubmission: ManualResponseSubmissionIdentity | null;
  capture: ManualSupplierResponseResult | null;
  latestRevision: SupplierOfferRevision | null;
  pendingCorrection: CorrectSupplierOfferRevisionRequest | null;
  savedAt: string;
}

export function defaultManualResponseDraft(
  inquiry: ManualResponseInquiry,
  occurredAt = new Date().toISOString(),
): ManualResponseDraft {
  return {
    sourceChannel: "phone",
    sourceOccurredAt: occurredAt,
    sourceExternalId: null,
    senderSnapshot: "",
    attestationNote: "",
    responseText: "",
    supplierReference: null,
    currencyCode: null,
    validUntil: null,
    leadTimeDays: null,
    paymentTerms: null,
    incoterm: null,
    notes: null,
    lines: inquiry.lines.map((line) => ({
      inquiryLineId: line.id,
      disposition: "unresolved",
      description: line.requestedText,
      supplierProductCode: line.supplierProductCode,
      quotedQty: String(line.quantity),
      uom: line.uom,
      unitPrice: null,
      currencyCode: null,
      leadTimeDays: null,
      moq: null,
      qtyMultiple: null,
      validUntil: null,
      alternativeProductId: null,
      supplierNote: null,
    })),
  };
}

export function validateManualResponseDraft(
  draft: ManualResponseDraft,
  inquiry: ManualResponseInquiry,
): ManualResponseIssue[] {
  const issues: ManualResponseIssue[] = [];
  if (!draft.sourceOccurredAt || Number.isNaN(Date.parse(draft.sourceOccurredAt))) {
    issues.push({ path: "sourceOccurredAt", code: "SOURCE_DATE_REQUIRED" });
  }
  if (!draft.senderSnapshot.trim()) {
    issues.push({ path: "senderSnapshot", code: "SENDER_REQUIRED" });
  }
  if (!draft.attestationNote.trim()) {
    issues.push({ path: "attestationNote", code: "ATTESTATION_REQUIRED" });
  }
  if (!draft.responseText.trim()) {
    issues.push({ path: "responseText", code: "RESPONSE_TEXT_REQUIRED" });
  }

  const mappings = new Map<string, number>();
  draft.lines.forEach((line, index) => {
    const path = `lines.${index}`;
    if (line.disposition === "unresolved") {
      issues.push({ path: `${path}.disposition`, code: "UNRESOLVED" });
    }
    if (!line.inquiryLineId) {
      issues.push({ path: `${path}.inquiryLineId`, code: "MAPPING_REQUIRED" });
    } else {
      mappings.set(
        line.inquiryLineId,
        (mappings.get(line.inquiryLineId) ?? 0) + 1,
      );
    }
    if (line.disposition === "quoted") {
      if (!positive(line.unitPrice)) {
        issues.push({ path: `${path}.unitPrice`, code: "INVALID_PRICE" });
      }
      if (!positive(line.quotedQty)) {
        issues.push({ path: `${path}.quotedQty`, code: "INVALID_QUANTITY" });
      }
      if (!line.uom?.trim()) {
        issues.push({ path: `${path}.uom`, code: "UOM_REQUIRED" });
      }
      if (!/^[A-Z]{3}$/.test(line.currencyCode?.trim().toUpperCase() ?? "")) {
        issues.push({ path: `${path}.currencyCode`, code: "CURRENCY_REQUIRED" });
      }
      if (
        line.leadTimeDays == null &&
        draft.leadTimeDays == null
      ) {
        issues.push({ path: `${path}.leadTimeDays`, code: "LEAD_TIME_REQUIRED" });
      }
    }
  });
  for (const [lineId, count] of mappings) {
    if (count > 1) {
      issues.push({ path: `mapping.${lineId}`, code: "DUPLICATE_MAPPING" });
    }
  }
  inquiry.lines.forEach((line) => {
    if (!mappings.has(line.id)) {
      issues.push({ path: `mapping.${line.id}`, code: "MISSING_RESPONSE" });
    }
  });
  return issues;
}

export function validateManualSourceDraft(
  draft: ManualResponseDraft,
): ManualResponseIssue[] {
  return validateManualResponseDraft(draft, {
    id: "source-only",
    inquiryNo: "",
    supplierCompanyName: "",
    lines: [],
  }).filter((issue) =>
    [
      "SENDER_REQUIRED",
      "ATTESTATION_REQUIRED",
      "RESPONSE_TEXT_REQUIRED",
      "SOURCE_DATE_REQUIRED",
    ].includes(issue.code),
  );
}

export function manualResponseStorageKey(
  tenantId: string,
  userId: string,
  inquiryId: string,
) {
  return `toplegen:manual-supplier-response:v1:${tenantId}:${userId}:${inquiryId}`;
}

export function prepareManualResponseSubmission(
  previous: ManualResponseSubmissionIdentity | null,
  payload: ManualResponseDraft,
  createKey: () => string,
): ManualResponseSubmissionIdentity {
  const fingerprint = JSON.stringify(canonical(payload));
  return previous?.fingerprint === fingerprint
    ? previous
    : { fingerprint, key: createKey() };
}

export function parseStoredManualResponseDraft(
  value: string | null,
): StoredManualResponseDraft | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as Partial<StoredManualResponseDraft>;
    if (
      parsed.version !== 1 ||
      !parsed.draft ||
      !Array.isArray(parsed.draft.lines) ||
      typeof parsed.savedAt !== "string"
    ) {
      return null;
    }
    const capture = parsed.capture
      ? { ...parsed.capture, reviewed: parsed.capture.reviewed ?? null }
      : null;
    return {
      version: 1,
      draft: parsed.draft,
      submission: parsed.submission ?? null,
      editSubmission: parsed.editSubmission ?? null,
      reviewSubmission: parsed.reviewSubmission ?? null,
      capture,
      latestRevision: parsed.latestRevision ?? capture?.revision ?? null,
      pendingCorrection: parsed.pendingCorrection ?? null,
      savedAt: parsed.savedAt,
    } as StoredManualResponseDraft;
  } catch {
    return null;
  }
}

function positive(value: string | number | null | undefined) {
  if (value === null || value === undefined || value === "") return false;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, canonical(child)]),
    );
  }
  return value;
}
