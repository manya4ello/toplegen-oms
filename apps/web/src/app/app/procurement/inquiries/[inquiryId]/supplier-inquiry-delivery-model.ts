import type {
  SupplierInquiryDeliveryAttempt,
  SupplierInquiryDeliveryContext,
  SupplierInquiryDeliveryRequest,
  SupplierInquiryDeliveryState,
} from "@/lib/domain";

export type DeliveryLanguage = "en" | "ru" | "he";

export interface SupplierInquiryDeliveryDraft {
  recipientCandidateId: string;
  senderIdentityId: string;
  language: DeliveryLanguage;
  note: string;
  retryOfDeliveryId: string | null;
  confirmDuplicateRisk: boolean;
}

export interface DeliverySubmissionIdentity {
  key: string;
  payloadFingerprint: string;
}

export interface StoredSupplierInquiryDeliveryDraft {
  version: 1;
  draft: SupplierInquiryDeliveryDraft;
  submission: DeliverySubmissionIdentity | null;
  savedAt: string;
}

export type SupplierInquiryResolutionDecision =
  | "confirmed_delivered"
  | "confirmed_not_delivered";

export interface SupplierInquiryResolutionPayload {
  decision: SupplierInquiryResolutionDecision;
  evidenceNote: string;
}

export interface StoredSupplierInquiryResolution {
  version: 1;
  deliveryId: string;
  intent: "resolve";
  payload: SupplierInquiryResolutionPayload;
  submission: DeliverySubmissionIdentity;
  savedAt: string;
}

export type DeliveryStatusTone =
  | "neutral"
  | "info"
  | "success"
  | "warning"
  | "critical";

export function deliveryDraftStorageKey(
  tenantId: string,
  userId: string,
  inquiryId: string,
) {
  return `toplegen:supplier-inquiry-delivery:v1:${encodeURIComponent(tenantId)}:${encodeURIComponent(userId)}:${encodeURIComponent(inquiryId)}`;
}

export function deliveryResolutionStorageKey(
  tenantId: string,
  userId: string,
  inquiryId: string,
  deliveryId: string,
) {
  return `${deliveryDraftStorageKey(tenantId, userId, inquiryId)}:${encodeURIComponent(deliveryId)}:resolve`;
}

export function defaultDeliveryDraft(
  context: SupplierInquiryDeliveryContext,
): SupplierInquiryDeliveryDraft {
  const recipient =
    context.recipients.find((candidate) => candidate.isRecommended) ??
    context.recipients[0];

  return {
    recipientCandidateId: recipient?.id ?? "",
    senderIdentityId: "",
    language: context.defaultLanguage,
    note: "",
    retryOfDeliveryId: null,
    confirmDuplicateRisk: false,
  };
}

function isLanguage(value: unknown): value is DeliveryLanguage {
  return value === "en" || value === "ru" || value === "he";
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

export function parseStoredDeliveryDraft(
  value: string | null,
): StoredSupplierInquiryDeliveryDraft | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    const draft = parsed.draft as Record<string, unknown> | undefined;
    const submission = parsed.submission as Record<string, unknown> | null;
    if (
      parsed.version !== 1 ||
      !draft ||
      !isString(draft.recipientCandidateId) ||
      !isString(draft.senderIdentityId) ||
      !isLanguage(draft.language) ||
      !isString(draft.note) ||
      !(
        draft.retryOfDeliveryId === null ||
        isString(draft.retryOfDeliveryId)
      ) ||
      typeof draft.confirmDuplicateRisk !== "boolean" ||
      !isString(parsed.savedAt)
    ) {
      return null;
    }
    if (
      submission !== null &&
      (!submission ||
        !isString(submission.key) ||
        !isString(submission.payloadFingerprint))
    ) {
      return null;
    }
    return parsed as unknown as StoredSupplierInquiryDeliveryDraft;
  } catch {
    return null;
  }
}

export function parseStoredResolution(
  value: string | null,
): StoredSupplierInquiryResolution | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    const payload = parsed.payload as Record<string, unknown> | undefined;
    const submission = parsed.submission as Record<string, unknown> | undefined;
    if (
      parsed.version !== 1 ||
      parsed.intent !== "resolve" ||
      !isString(parsed.deliveryId) ||
      !isString(parsed.savedAt) ||
      !payload ||
      (payload.decision !== "confirmed_delivered" &&
        payload.decision !== "confirmed_not_delivered") ||
      !isString(payload.evidenceNote) ||
      !submission ||
      !isString(submission.key) ||
      !isString(submission.payloadFingerprint)
    ) {
      return null;
    }
    return parsed as unknown as StoredSupplierInquiryResolution;
  } catch {
    return null;
  }
}

export function reconcileStoredDraft(
  stored: StoredSupplierInquiryDeliveryDraft | null,
  context: SupplierInquiryDeliveryContext,
) {
  const fallback = defaultDeliveryDraft(context);
  if (!stored) return { draft: fallback, submission: null };

  const draft = reconcileDeliveryDraft(stored.draft, context);
  const retryLineageChanged =
    draft.retryOfDeliveryId !== stored.draft.retryOfDeliveryId ||
    draft.confirmDuplicateRisk !== stored.draft.confirmDuplicateRisk;

  return {
    draft,
    submission: retryLineageChanged ? null : stored.submission,
  };
}

function latestDelivery(context: SupplierInquiryDeliveryContext) {
  return [...context.deliveries].sort(
    (left, right) => right.revision - left.revision,
  )[0] ?? null;
}

export function reconcileDeliveryDraft(
  draft: SupplierInquiryDeliveryDraft,
  context: SupplierInquiryDeliveryContext,
): SupplierInquiryDeliveryDraft {
  const fallback = defaultDeliveryDraft(context);

  const recipientExists = context.recipients.some(
    (candidate) => candidate.id === draft.recipientCandidateId,
  );
  const senderIsReady = context.senderIdentities.some(
    (identity) => identity.id === draft.senderIdentityId && identity.ready,
  );
  const languageExists = context.languages.includes(draft.language);
  const latest = latestDelivery(context);
  const lineageIsCurrent =
    canSafelyRetryDelivery(context.inquiry.deliveryState) &&
    latest !== null &&
    draft.retryOfDeliveryId === latest.id;
  const retry = lineageIsCurrent
    ? deliveryRetryDraft(draft, latest)
    : {
        ...draft,
        retryOfDeliveryId: null,
        confirmDuplicateRisk: false,
      };

  return {
    ...retry,
    recipientCandidateId: recipientExists
      ? draft.recipientCandidateId
      : fallback.recipientCandidateId,
    senderIdentityId: senderIsReady ? draft.senderIdentityId : "",
    language: languageExists ? draft.language : fallback.language,
  };
}

export function buildDeliveryRequest(
  draft: SupplierInquiryDeliveryDraft,
  expectedVersion: string,
): SupplierInquiryDeliveryRequest {
  return {
    expectedVersion,
    recipientCandidateId: draft.recipientCandidateId,
    senderIdentityId: draft.senderIdentityId,
    language: draft.language,
    ...(draft.note.trim() ? { note: draft.note.trim() } : {}),
    ...(draft.retryOfDeliveryId
      ? { retryOfDeliveryId: draft.retryOfDeliveryId }
      : {}),
    confirmDuplicateRisk: draft.confirmDuplicateRisk,
  };
}

export function deliveryRetryDraft(
  current: SupplierInquiryDeliveryDraft,
  attempt: SupplierInquiryDeliveryAttempt,
): SupplierInquiryDeliveryDraft {
  return {
    ...current,
    retryOfDeliveryId: attempt.id,
    confirmDuplicateRisk:
      attempt.status === "outcome_unknown" ||
      attempt.status === "confirmed_not_delivered",
  };
}

export function deliveryPayloadFingerprint(
  payload: SupplierInquiryDeliveryRequest,
) {
  return JSON.stringify([
    payload.expectedVersion,
    payload.recipientCandidateId,
    payload.senderIdentityId,
    payload.language,
    payload.note ?? null,
    payload.retryOfDeliveryId ?? null,
    payload.confirmDuplicateRisk ?? false,
  ]);
}

export function prepareDeliverySubmission(
  current: DeliverySubmissionIdentity | null,
  payload: SupplierInquiryDeliveryRequest,
  createKey: () => string,
  allowNewRevision = false,
):
  | { ok: true; submission: DeliverySubmissionIdentity; replay: boolean }
  | { ok: false; reason: "revision_required" } {
  const payloadFingerprint = deliveryPayloadFingerprint(payload);
  if (current?.payloadFingerprint === payloadFingerprint) {
    return { ok: true, submission: current, replay: true };
  }
  if (current && !allowNewRevision) {
    return { ok: false, reason: "revision_required" };
  }
  return {
    ok: true,
    submission: { key: createKey(), payloadFingerprint },
    replay: false,
  };
}

export function resolutionPayloadFingerprint(
  deliveryId: string,
  payload: SupplierInquiryResolutionPayload,
) {
  return JSON.stringify([
    "resolve",
    deliveryId,
    payload.decision,
    payload.evidenceNote.trim(),
  ]);
}

export function prepareResolutionSubmission(
  current: DeliverySubmissionIdentity | null,
  deliveryId: string,
  payload: SupplierInquiryResolutionPayload,
  createKey: () => string,
) {
  const payloadFingerprint = resolutionPayloadFingerprint(deliveryId, payload);
  if (current?.payloadFingerprint === payloadFingerprint) {
    return { submission: current, replay: true };
  }
  return {
    submission: { key: createKey(), payloadFingerprint },
    replay: false,
  };
}

export function isDeliveryDraftValid(
  draft: SupplierInquiryDeliveryDraft,
  context: SupplierInquiryDeliveryContext,
) {
  const recipientValid = context.recipients.some(
    (candidate) => candidate.id === draft.recipientCandidateId,
  );
  const senderValid = context.senderIdentities.some(
    (identity) => identity.id === draft.senderIdentityId && identity.ready,
  );
  return recipientValid && senderValid && context.languages.includes(draft.language);
}

export function canSafelyRetryDelivery(state: SupplierInquiryDeliveryState) {
  return state === "failed_before_send" || state === "confirmed_not_delivered";
}

export function retryPreparationRequired(
  draft: SupplierInquiryDeliveryDraft,
  context: SupplierInquiryDeliveryContext,
) {
  if (!canSafelyRetryDelivery(context.inquiry.deliveryState)) return false;
  const latest = latestDelivery(context);
  return latest === null || draft.retryOfDeliveryId !== latest.id;
}

export function requiresUnknownResolution(state: SupplierInquiryDeliveryState) {
  return state === "outcome_unknown";
}

export function unknownResolutionReady(
  decision: "confirmed_delivered" | "confirmed_not_delivered",
  evidenceNote: string,
  duplicateRiskAccepted: boolean,
) {
  return (
    evidenceNote.trim().length > 0 &&
    (decision === "confirmed_delivered" || duplicateRiskAccepted)
  );
}

export function deliveryStatusTone(
  state: SupplierInquiryDeliveryState,
): DeliveryStatusTone {
  if (state === "sent" || state === "confirmed_delivered") return "success";
  if (state === "failed_before_send" || state === "confirmed_not_delivered")
    return "critical";
  if (state === "outcome_unknown" || state === "legacy_unverified")
    return "warning";
  if (state === "reserved" || state === "sending") return "info";
  return "neutral";
}
