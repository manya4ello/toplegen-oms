"use client";

import Link from "next/link";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { Button } from "@/components/button";
import type {
  CorrectSupplierOfferRevisionRequest,
  ManualSupplierResponseResult,
  ReviewSupplierOfferRevisionResult,
  SupplierInquiryDeliveryContext,
  SupplierInquiryResponseRecovery,
  SupplierOfferContextResult,
  SupplierOfferInquiryCandidate,
  SupplierOfferRevision,
} from "@/lib/domain";
import type { Dict, Locale } from "@/lib/i18n";
import {
  ReviewWorkspace,
  type SupplierOfferReviewCopy,
} from "../../../inbox/[threadId]/parse-supplier-offer-button";
import {
  isStaleRevisionConflict,
  operationIdentity,
  prepareCorrectionForSubmission,
  revisionToCorrection,
  staleRevisionFromConflict,
  structuredErrorCode,
  validateCorrection,
  type ReviewIssue,
} from "../../../inbox/[threadId]/supplier-offer-review-model";
import {
  defaultManualResponseDraft,
  manualResponseStorageKey,
  parseStoredManualResponseDraft,
  prepareManualResponseSubmission,
  validateManualSourceDraft,
  type ManualResponseDraft,
  type ManualResponseIssue,
  type ManualResponseSubmissionIdentity,
  type StoredManualResponseDraft,
} from "./manual-supplier-response-model";

type Copy = Dict["pages"]["procurementInquiryDelivery"]["manualResponse"];
type Busy = "capture" | "save" | "review" | null;

const inputClass =
  "h-8 w-full rounded-md border border-border-1 bg-surface px-2.5 text-xs text-text-1 outline-none focus:ring-2 focus:ring-[var(--accent-border)] disabled:opacity-60";

class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly payload: unknown,
  ) {
    super(String(status));
  }
}

function createKey() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `manual-response-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

async function jsonRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { credentials: "include", ...init });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new HttpError(response.status, payload);
  }
  return (await response.json()) as T;
}

function saveDraft(
  key: string,
  draft: ManualResponseDraft,
  submission: ManualResponseSubmissionIdentity | null,
  editSubmission: ManualResponseSubmissionIdentity | null,
  reviewSubmission: ManualResponseSubmissionIdentity | null,
  capture: ManualSupplierResponseResult | null,
  latestRevision: SupplierOfferRevision | null,
  pendingCorrection: CorrectSupplierOfferRevisionRequest | null,
) {
  const value: StoredManualResponseDraft = {
    version: 1,
    draft,
    submission,
    editSubmission,
    reviewSubmission,
    capture,
    latestRevision,
    pendingCorrection,
    savedAt: new Date().toISOString(),
  };
  localStorage.setItem(key, JSON.stringify(value));
}

function toLocalDateTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

function fromLocalDateTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

function issueText(
  issue: ManualResponseIssue | ReviewIssue,
  copy: Copy,
  reviewCopy: SupplierOfferReviewCopy,
) {
  if (issue.code in copy.issues) {
    return copy.issues[issue.code as keyof typeof copy.issues];
  }
  const reviewLabels: Record<ReviewIssue["code"], string> = {
    UNRESOLVED: reviewCopy.issueUnresolved,
    MAPPING_REQUIRED: reviewCopy.issueMapping,
    DUPLICATE_MAPPING: reviewCopy.issueDuplicate,
    INVALID_PRICE: reviewCopy.issuePrice,
    INVALID_QUANTITY: reviewCopy.issueQuantity,
    INVALID_DATE: reviewCopy.issueDate,
    INVALID_ALTERNATIVE_PRODUCT: reviewCopy.issueAlternativeProduct,
    MISSING_RESPONSE: reviewCopy.issueMissing,
  };
  return reviewLabels[issue.code as ReviewIssue["code"]] ?? issue.path;
}

export function ManualSupplierResponseWorkspace({
  inquiryContext,
  locale,
  copy,
  reviewCopy,
  canCapture,
  storageScope,
  initialRecovery = null,
}: {
  inquiryContext: SupplierInquiryDeliveryContext["inquiry"];
  locale: Locale;
  copy: Copy;
  reviewCopy: SupplierOfferReviewCopy;
  canCapture: boolean;
  storageScope: { tenantId: string; userId: string };
  initialRecovery?: Extract<
    SupplierInquiryResponseRecovery,
    { kind: "manual" }
  > | null;
}) {
  const inquiry = useMemo<SupplierOfferInquiryCandidate>(
    () => ({
      id: inquiryContext.id,
      inquiryNo: inquiryContext.inquiryNo,
      status: inquiryContext.status,
      requestedAt: inquiryContext.updatedAt,
      demandGroupId: null,
      lines: inquiryContext.lines.map((line) => ({
        ...line,
        quantity: String(line.quantity),
      })),
    }),
    [inquiryContext],
  );
  const storageKey = useMemo(
    () =>
      manualResponseStorageKey(
        storageScope.tenantId,
        storageScope.userId,
        inquiry.id,
      ),
    [inquiry.id, storageScope.tenantId, storageScope.userId],
  );
  const [expanded, setExpanded] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [draft, setDraft] = useState<ManualResponseDraft>(() =>
    initialRecovery?.draft ??
    defaultManualResponseDraft({
      id: inquiryContext.id,
      inquiryNo: inquiryContext.inquiryNo,
      supplierCompanyName: inquiryContext.supplierCompanyName,
      lines: inquiryContext.lines,
    }),
  );
  const [submission, setSubmission] =
    useState<ManualResponseSubmissionIdentity | null>(null);
  const [capture, setCapture] = useState<ManualSupplierResponseResult | null>(
    initialRecovery?.capture ?? null,
  );
  const [revision, setRevision] = useState<SupplierOfferRevision | null>(
    initialRecovery?.capture.revision ?? null,
  );
  const [form, setForm] = useState<CorrectSupplierOfferRevisionRequest | null>(
    initialRecovery
      ? revisionToCorrection(initialRecovery.capture.revision)
      : null,
  );
  const [reviewed, setReviewed] =
    useState<ReviewSupplierOfferRevisionResult | null>(
      initialRecovery?.capture.reviewed ?? null,
    );
  const [issues, setIssues] = useState<Array<ManualResponseIssue | ReviewIssue>>(
    [],
  );
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const [lostResponse, setLostResponse] = useState(false);
  const editOperationRef = useRef<{ fingerprint: string; key: string } | null>(
    null,
  );
  const reviewOperationRef = useRef<{
    fingerprint: string;
    key: string;
  } | null>(null);
  const alertRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const stored = parseStoredManualResponseDraft(
      localStorage.getItem(storageKey),
    );
    if (initialRecovery) {
      const recoveredRevision = initialRecovery.capture.revision;
      const matchingStoredRevision =
        stored?.capture?.responseId === initialRecovery.capture.responseId &&
        stored.latestRevision?.id === recoveredRevision.id &&
        stored.latestRevision.version === recoveredRevision.version;
      setDraft(initialRecovery.draft);
      setCapture(initialRecovery.capture);
      setRevision(recoveredRevision);
      setReviewed(initialRecovery.capture.reviewed);
      setSubmission(matchingStoredRevision ? (stored?.submission ?? null) : null);
      editOperationRef.current = matchingStoredRevision
        ? (stored?.editSubmission ?? null)
        : null;
      reviewOperationRef.current = matchingStoredRevision
        ? (stored?.reviewSubmission ?? null)
        : null;
      setForm(
        matchingStoredRevision &&
          stored?.pendingCorrection?.expectedVersion ===
            recoveredRevision.version
          ? stored.pendingCorrection
          : revisionToCorrection(recoveredRevision),
      );
      if (initialRecovery.capture.reviewed) {
        localStorage.removeItem(storageKey);
      }
    } else if (stored) {
      setDraft(stored.draft);
      setSubmission(stored.submission);
      editOperationRef.current = stored.editSubmission;
      reviewOperationRef.current = stored.reviewSubmission;
      if (stored.capture && stored.latestRevision) {
        setCapture(stored.capture);
        setRevision(stored.latestRevision);
        setReviewed(stored.capture.reviewed);
        setForm(
          stored.pendingCorrection?.expectedVersion ===
            stored.latestRevision.version
            ? stored.pendingCorrection
            : revisionToCorrection(stored.latestRevision),
        );
      }
    }
    setHydrated(true);
  }, [initialRecovery, storageKey]);

  useEffect(() => {
    if (!hydrated || reviewed) return;
    saveDraft(
      storageKey,
      draft,
      submission,
      editOperationRef.current,
      reviewOperationRef.current,
      capture,
      revision,
      form,
    );
  }, [capture, draft, form, hydrated, reviewed, revision, storageKey, submission]);

  useEffect(() => {
    if (!error && issues.length === 0) return;
    const frame = requestAnimationFrame(() => alertRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [error, issues]);

  function patchDraft(patch: Partial<ManualResponseDraft>) {
    setDraft((current) => ({ ...current, ...patch }));
    setSubmission(null);
    editOperationRef.current = null;
    reviewOperationRef.current = null;
    setIssues([]);
    setError(null);
    setLostResponse(false);
  }

  async function captureResponse(event: FormEvent) {
    event.preventDefault();
    if (!canCapture || busy) return;
    const nextIssues = validateManualSourceDraft(draft);
    setIssues(nextIssues);
    if (nextIssues.length) return;
    const prepared = prepareManualResponseSubmission(
      submission,
      draft,
      createKey,
    );
    setSubmission(prepared);
    saveDraft(
      storageKey,
      draft,
      prepared,
      editOperationRef.current,
      reviewOperationRef.current,
      capture,
      revision,
      form,
    );
    setBusy("capture");
    setError(null);
    setLostResponse(false);
    try {
      const result = await jsonRequest<ManualSupplierResponseResult>(
        `/api/proxy/supplier-inquiries/${encodeURIComponent(inquiry.id)}/manual-responses`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": prepared.key,
          },
          body: JSON.stringify(draft),
        },
      );
      setCapture(result);
      setRevision(result.revision);
      setForm(revisionToCorrection(result.revision));
      setReviewed(result.reviewed);
      if (result.reviewed) localStorage.removeItem(storageKey);
      setIssues([]);
    } catch (caught) {
      setLostResponse(!(caught instanceof HttpError));
      const code =
        caught instanceof HttpError ? structuredErrorCode(caught.payload) : null;
      setError(code ? `${copy.error} (${code})` : copy.error);
    } finally {
      setBusy(null);
    }
  }

  async function saveCorrection() {
    if (!form || !revision || busy) return;
    const prepared = prepareCorrectionForSubmission(form);
    const nextIssues = validateCorrection(prepared, inquiry);
    setIssues(nextIssues);
    if (nextIssues.length) return;
    const identity = operationIdentity(
      editOperationRef.current,
      "manual-save",
      prepared,
      createKey,
    );
    editOperationRef.current = identity;
    saveDraft(
      storageKey,
      draft,
      submission,
      identity,
      reviewOperationRef.current,
      capture,
      revision,
      prepared,
    );
    setBusy("save");
    setError(null);
    try {
      const saved = await jsonRequest<SupplierOfferRevision>(
        `/api/proxy/supplier-offer-revisions/${encodeURIComponent(revision.id)}`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": identity.key,
          },
          body: JSON.stringify(prepared),
        },
      );
      setRevision(saved);
      setForm(revisionToCorrection(saved));
      setIssues([]);
    } catch (caught) {
      if (
        caught instanceof HttpError &&
        isStaleRevisionConflict(caught.status, caught.payload)
      ) {
        const latest = staleRevisionFromConflict(caught.payload);
        if (latest) {
          editOperationRef.current = null;
          reviewOperationRef.current = null;
          setRevision(latest);
          setForm(revisionToCorrection(latest));
          setError(reviewCopy.staleReloaded);
        } else {
          setError(`${reviewCopy.saveError} (STALE_SUPPLIER_OFFER_REVISION)`);
        }
      } else {
        const code =
          caught instanceof HttpError
            ? structuredErrorCode(caught.payload)
            : null;
        setError(code ? `${reviewCopy.saveError} (${code})` : reviewCopy.saveError);
      }
    } finally {
      setBusy(null);
    }
  }

  async function approve() {
    if (!form || !revision || busy) return;
    const nextIssues = validateCorrection(form, inquiry);
    setIssues(nextIssues);
    if (nextIssues.length) return;
    const identity = operationIdentity(
      reviewOperationRef.current,
      "manual-review",
      { revisionId: revision.id, version: revision.version },
      createKey,
    );
    reviewOperationRef.current = identity;
    saveDraft(
      storageKey,
      draft,
      submission,
      editOperationRef.current,
      identity,
      capture,
      revision,
      form,
    );
    setBusy("review");
    setError(null);
    try {
      const result = await jsonRequest<ReviewSupplierOfferRevisionResult>(
        `/api/proxy/supplier-offer-revisions/${encodeURIComponent(revision.id)}/review`,
        {
          method: "POST",
          headers: { "Idempotency-Key": identity.key },
        },
      );
      setReviewed(result);
      localStorage.removeItem(storageKey);
    } catch (caught) {
      const code =
        caught instanceof HttpError ? structuredErrorCode(caught.payload) : null;
      setError(
        code ? `${copy.reviewError} (${code})` : copy.reviewError,
      );
    } finally {
      setBusy(null);
    }
  }

  function updateHeader<K extends keyof CorrectSupplierOfferRevisionRequest>(
    key: K,
    value: CorrectSupplierOfferRevisionRequest[K],
  ) {
    setForm((current) => (current ? { ...current, [key]: value } : current));
    setIssues([]);
  }

  function updateLine(index: number, key: string, value: unknown) {
    setForm((current) =>
      current
        ? {
            ...current,
            lines: current.lines.map((line, lineIndex) =>
              lineIndex === index ? { ...line, [key]: value } : line,
            ),
          }
        : current,
    );
    setIssues([]);
  }

  const reviewContext = useMemo<SupplierOfferContextResult | null>(() => {
    if (!capture) return null;
    return {
      thread: {
        id: capture.responseId,
        companyId: inquiryContext.supplierCompanyId,
        companyName: inquiryContext.supplierCompanyName,
        subject: copy.heading,
        senderText: draft.senderSnapshot,
      },
      inquiryCandidates: [inquiry],
      sourcePreview: [
        {
          messageId: capture.responseId,
          senderText: draft.senderSnapshot,
          bodyText: draft.responseText,
          receivedAt: draft.sourceOccurredAt,
        },
      ],
      parseHistory: [],
    };
  }, [capture, copy.heading, draft, inquiry, inquiryContext]);

  const issueItems = issues.map((issue, index) => (
    <li key={`${issue.path}-${index}`}>
      {issueText(issue, copy, reviewCopy)}
    </li>
  ));

  return (
    <section className="card-surface rounded-lg border border-border-1 p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-3xl">
          <h2 className="text-base font-semibold text-text-1">{copy.heading}</h2>
          <p className="mt-1 text-sm leading-6 text-text-2">{copy.description}</p>
        </div>
        {!capture && canCapture ? (
          <Button variant="secondary" onClick={() => setExpanded((value) => !value)}>
            {expanded ? copy.close : copy.open}
          </Button>
        ) : null}
      </div>

      {!canCapture ? (
        <p className="mt-3 rounded-md border border-border-1 bg-surface-2 p-3 text-sm text-text-2">
          {copy.readOnly}
        </p>
      ) : null}

      {(error || issues.length > 0) ? (
        <div
          ref={alertRef}
          role="alert"
          tabIndex={-1}
          className="mt-4 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900 outline-none focus:ring-2 focus:ring-red-500 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200"
        >
          <p className="font-medium">
            {issues.length ? copy.validationTitle : error}
          </p>
          {issues.length ? <ul className="mt-2 list-disc ps-5">{issueItems}</ul> : null}
          {lostResponse ? <p className="mt-2">{copy.lostResponse}</p> : null}
        </div>
      ) : null}

      {!capture && expanded ? (
        <form className="mt-5 grid gap-5" onSubmit={captureResponse}>
          <fieldset className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <legend className="sr-only">{copy.heading}</legend>
            <Field label={copy.channel}>
              <select
                className={inputClass}
                value={draft.sourceChannel}
                onChange={(event) =>
                  patchDraft({
                    sourceChannel: event.target
                      .value as ManualResponseDraft["sourceChannel"],
                  })
                }
              >
                <option value="phone">{copy.channels.phone}</option>
                <option value="whatsapp">{copy.channels.whatsapp}</option>
                <option value="manual">{copy.channels.manual}</option>
              </select>
            </Field>
            <Field label={copy.occurredAt}>
              <input
                className={inputClass}
                type="datetime-local"
                value={toLocalDateTime(draft.sourceOccurredAt)}
                onChange={(event) =>
                  patchDraft({
                    sourceOccurredAt: fromLocalDateTime(event.target.value),
                  })
                }
              />
            </Field>
            <Field label={copy.sender} className="sm:col-span-2">
              <input
                className={inputClass}
                value={draft.senderSnapshot}
                placeholder={copy.senderPlaceholder}
                onChange={(event) =>
                  patchDraft({ senderSnapshot: event.target.value })
                }
              />
            </Field>
            <Field label={copy.externalId} className="sm:col-span-2">
              <input
                className={inputClass}
                value={draft.sourceExternalId ?? ""}
                onChange={(event) =>
                  patchDraft({ sourceExternalId: event.target.value || null })
                }
              />
              <span className="mt-1 block text-xs text-text-3">
                {copy.externalIdHint}
              </span>
            </Field>
            <Field label={copy.attestation} className="sm:col-span-2">
              <textarea
                className="min-h-20 w-full rounded-md border border-border-1 bg-surface p-2.5 text-xs text-text-1 outline-none focus:ring-2 focus:ring-[var(--accent-border)]"
                value={draft.attestationNote}
                placeholder={copy.attestationPlaceholder}
                onChange={(event) =>
                  patchDraft({ attestationNote: event.target.value })
                }
              />
            </Field>
            <Field label={copy.responseText} className="sm:col-span-2 lg:col-span-4">
              <textarea
                className="min-h-28 w-full rounded-md border border-border-1 bg-surface p-2.5 text-xs leading-5 text-text-1 outline-none focus:ring-2 focus:ring-[var(--accent-border)]"
                value={draft.responseText}
                placeholder={copy.responseTextPlaceholder}
                onChange={(event) =>
                  patchDraft({ responseText: event.target.value })
                }
              />
            </Field>
          </fieldset>
          <div className="flex flex-col gap-2 border-t border-border-1 pt-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs leading-5 text-text-2">{copy.captureHint}</p>
            <Button type="submit" variant="primary" disabled={busy !== null}>
              {busy === "capture"
                ? copy.saving
                : submission
                  ? copy.retrySame
                  : copy.save}
            </Button>
          </div>
        </form>
      ) : null}

      {canCapture && capture && revision && form && reviewContext && !reviewed ? (
        <div className="mt-5 grid gap-4">
          <div
            role="status"
            className="rounded-md border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200"
          >
            <p className="font-medium">{copy.captured}</p>
            <dl className="mt-2 grid gap-1 text-xs sm:grid-cols-2">
              <div><dt className="inline text-emerald-800/80 dark:text-emerald-200/80">{copy.taskId}: </dt><dd className="inline font-mono">{capture.taskId}</dd></div>
              <div><dt className="inline text-emerald-800/80 dark:text-emerald-200/80">{copy.evidence}: </dt><dd className="inline break-all font-mono">{capture.evidenceManifestHash}</dd></div>
            </dl>
          </div>
          <ReviewWorkspace
            context={reviewContext}
            inquiry={inquiry}
            revision={revision}
            form={form}
            copy={reviewCopy}
            locale={locale}
            busy={busy === "capture" ? null : busy}
            updateHeader={updateHeader}
            updateLine={updateLine}
            save={() => void saveCorrection()}
            approve={() => void approve()}
          />
        </div>
      ) : null}

      {reviewed ? (
        <div
          role="status"
          tabIndex={-1}
          className="mt-5 rounded-md border border-emerald-300 bg-emerald-50 p-4 text-sm text-emerald-950 outline-none focus:ring-2 focus:ring-emerald-500 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200"
        >
          <p className="font-semibold">{copy.reviewed}</p>
          <Link
            className="mt-3 inline-flex h-8 items-center rounded-md bg-[var(--accent)] px-3 text-xs font-medium text-white outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
            href={
              reviewed.offer.demandGroupId
                ? `/app/procurement/comparison/${encodeURIComponent(reviewed.offer.demandGroupId)}`
                : "/app/procurement"
            }
          >
            {reviewCopy.openComparison}
          </Link>
        </div>
      ) : null}
    </section>
  );
}

function Field({
  label,
  className = "",
  children,
}: {
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <label className={`text-xs font-medium text-text-2 ${className}`}>
      {label}
      <span className="mt-1 block">{children}</span>
    </label>
  );
}
