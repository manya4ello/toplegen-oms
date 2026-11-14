"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { Button } from "@/components/button";
import type {
  SupplierInquiryDeliveryAttempt,
  SupplierInquiryDeliveryContext,
  SupplierInquiryDeliveryResult,
  SupplierInquiryDeliveryState,
} from "@/lib/domain";
import type { Dict, Locale } from "@/lib/i18n";
import {
  buildDeliveryRequest,
  canSafelyRetryDelivery,
  defaultDeliveryDraft,
  deliveryDraftStorageKey,
  deliveryResolutionStorageKey,
  deliveryRetryDraft,
  deliveryStatusTone,
  isDeliveryDraftValid,
  parseStoredDeliveryDraft,
  parseStoredResolution,
  prepareDeliverySubmission,
  prepareResolutionSubmission,
  reconcileDeliveryDraft,
  reconcileStoredDraft,
  requiresUnknownResolution,
  retryPreparationRequired,
  unknownResolutionReady,
  type DeliverySubmissionIdentity,
  type StoredSupplierInquiryDeliveryDraft,
  type StoredSupplierInquiryResolution,
  type SupplierInquiryDeliveryDraft,
  type SupplierInquiryResolutionDecision,
  type SupplierInquiryResolutionPayload,
} from "./supplier-inquiry-delivery-model";

type Copy = Dict["pages"]["procurementInquiryDelivery"];

const STATUS_CLASS = {
  neutral: "border-border-2 bg-surface-2 text-text-2",
  info: "border-accent-border bg-accent-tint text-accent",
  success:
    "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-900/70 dark:bg-emerald-950/30 dark:text-emerald-200",
  warning:
    "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-900/70 dark:bg-amber-950/30 dark:text-amber-200",
  critical:
    "border-red-300 bg-red-50 text-red-900 dark:border-red-900/70 dark:bg-red-950/30 dark:text-red-200",
} as const;

function operationKey() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `delivery-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function deliveryStatusLabel(copy: Copy, state: SupplierInquiryDeliveryState) {
  return copy.status[state];
}

export function deliveryBlockerLabel(
  copy: Copy,
  blocker: { code: string; message: string },
) {
  const localized = copy.blockers[
    blocker.code as keyof typeof copy.blockers
  ];
  return typeof localized === "string" ? localized : blocker.message;
}

function safeErrorCode(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;
  if (typeof record.code === "string") return record.code;
  if (record.message && typeof record.message === "object") {
    const message = record.message as Record<string, unknown>;
    if (typeof message.code === "string") return message.code;
  }
  return null;
}

function saveLocalDraft(
  storageKey: string,
  draft: SupplierInquiryDeliveryDraft,
  submission: DeliverySubmissionIdentity | null,
) {
  const value: StoredSupplierInquiryDeliveryDraft = {
    version: 1,
    draft,
    submission,
    savedAt: new Date().toISOString(),
  };
  localStorage.setItem(storageKey, JSON.stringify(value));
}

function saveLocalResolution(
  storageKey: string,
  deliveryId: string,
  payload: SupplierInquiryResolutionPayload,
  submission: DeliverySubmissionIdentity,
) {
  const value: StoredSupplierInquiryResolution = {
    version: 1,
    deliveryId,
    intent: "resolve",
    payload,
    submission,
    savedAt: new Date().toISOString(),
  };
  localStorage.setItem(storageKey, JSON.stringify(value));
}

function latestAttempt(context: SupplierInquiryDeliveryContext) {
  return [...context.deliveries].sort(
    (a, b) => b.revision - a.revision,
  )[0] ?? null;
}

export function SupplierInquiryDeliveryWorkspace({
  initialContext,
  locale,
  copy,
  canSend,
  storageScope,
}: {
  initialContext: SupplierInquiryDeliveryContext;
  locale: Locale;
  copy: Copy;
  canSend: boolean;
  storageScope: { tenantId: string; userId: string };
}) {
  const [context, setContext] = useState(initialContext);
  const [draft, setDraft] = useState(() => defaultDeliveryDraft(initialContext));
  const [submission, setSubmission] =
    useState<DeliverySubmissionIdentity | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showNewRevision, setShowNewRevision] = useState(false);
  const [resolutionDecision, setResolutionDecision] =
    useState<SupplierInquiryResolutionDecision>("confirmed_delivered");
  const [resolutionEvidence, setResolutionEvidence] = useState("");
  const [resolutionSubmission, setResolutionSubmission] =
    useState<DeliverySubmissionIdentity | null>(null);
  const [duplicateRiskAccepted, setDuplicateRiskAccepted] = useState(false);
  const errorRef = useRef<HTMLDivElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);

  const storageKey = useMemo(
    () =>
      deliveryDraftStorageKey(
        storageScope.tenantId,
        storageScope.userId,
        initialContext.inquiry.id,
      ),
    [initialContext.inquiry.id, storageScope.tenantId, storageScope.userId],
  );
  const state = context.inquiry.deliveryState;
  const attempt = useMemo(() => latestAttempt(context), [context]);
  const resolutionStorageKey = useMemo(
    () =>
      attempt
        ? deliveryResolutionStorageKey(
            storageScope.tenantId,
            storageScope.userId,
            initialContext.inquiry.id,
            attempt.id,
          )
        : null,
    [
      attempt,
      initialContext.inquiry.id,
      storageScope.tenantId,
      storageScope.userId,
    ],
  );

  const refreshContext = useCallback(
    async (language = draft.language) => {
      const response = await fetch(
        `/api/proxy/procurement/inquiries/${encodeURIComponent(initialContext.inquiry.id)}/delivery-context?language=${encodeURIComponent(language)}`,
        { credentials: "include", cache: "no-store" },
      );
      if (!response.ok) throw new Error("context");
      const next = (await response.json()) as SupplierInquiryDeliveryContext;
      setContext(next);
      return next;
    },
    [draft.language, initialContext.inquiry.id],
  );

  useEffect(() => {
    const stored = parseStoredDeliveryDraft(localStorage.getItem(storageKey));
    const reconciled = reconcileStoredDraft(stored, initialContext);
    setDraft(reconciled.draft);
    setSubmission(reconciled.submission);
    setHydrated(true);
  }, [initialContext, storageKey]);

  useEffect(() => {
    if (
      state !== "outcome_unknown" ||
      !attempt ||
      !resolutionStorageKey
    ) {
      setResolutionSubmission(null);
      return;
    }
    const stored = parseStoredResolution(
      localStorage.getItem(resolutionStorageKey),
    );
    if (!stored || stored.deliveryId !== attempt.id) {
      setResolutionSubmission(null);
      return;
    }
    setResolutionDecision(stored.payload.decision);
    setResolutionEvidence(stored.payload.evidenceNote);
    setResolutionSubmission(stored.submission);
  }, [attempt, resolutionStorageKey, state]);

  useEffect(() => {
    if (!hydrated) return;
    if (
      context.inquiry.deliveryState === "sent" ||
      context.inquiry.deliveryState === "confirmed_delivered"
    ) {
      localStorage.removeItem(storageKey);
      setSubmission(null);
      return;
    }
    saveLocalDraft(storageKey, draft, submission);
  }, [context.inquiry.deliveryState, draft, hydrated, storageKey, submission]);

  useEffect(() => {
    if (!hydrated) return;
    setDraft((current) => {
      const reconciled = reconcileDeliveryDraft(current, context);
      if (current.retryOfDeliveryId !== reconciled.retryOfDeliveryId) {
        setSubmission(null);
        setShowNewRevision(false);
      }
      return reconciled;
    });
  }, [context, hydrated]);

  useEffect(() => {
    if (draft.language === context.preview.language) return;
    let active = true;
    setPreviewBusy(true);
    void refreshContext(draft.language)
      .catch(() => {
        if (active) setError(copy.previewError);
      })
      .finally(() => {
        if (active) setPreviewBusy(false);
      });
    return () => {
      active = false;
    };
  }, [context.preview.language, copy.previewError, draft.language, refreshContext]);

  useEffect(() => {
    if (!error) return;
    const frame = window.requestAnimationFrame(() => errorRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [error]);

  useEffect(() => {
    if (!notice) return;
    const frame = window.requestAnimationFrame(() => statusRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [notice]);

  const formLocked = submission !== null && !showNewRevision;
  const serverAllowsSend = context.actions.canSend;
  const valid = isDeliveryDraftValid(draft, context);
  const retryNeedsPreparation = retryPreparationRequired(draft, context);
  const normalSendBlocked =
    busy ||
    previewBusy ||
    !canSend ||
    !serverAllowsSend ||
    !valid ||
    retryNeedsPreparation ||
    requiresUnknownResolution(state) ||
    state === "sent" ||
    state === "confirmed_delivered" ||
    state === "reserved" ||
    state === "sending";

  function patchDraft(patch: Partial<SupplierInquiryDeliveryDraft>) {
    setDraft((current) => ({ ...current, ...patch }));
    setError(null);
    setNotice(null);
  }

  function beginNewRevision() {
    setSubmission(null);
    setShowNewRevision(true);
    setError(null);
    setNotice(copy.newRevisionReady);
  }

  function beginRetry(retryAttempt: SupplierInquiryDeliveryAttempt) {
    setSubmission(null);
    setShowNewRevision(true);
    setDraft((current) => deliveryRetryDraft(current, retryAttempt));
    setError(null);
    setNotice(copy.retryReady);
  }

  async function submitDelivery(event: FormEvent) {
    event.preventDefault();
    if (normalSendBlocked) return;
    const payload = buildDeliveryRequest(draft, context.inquiry.updatedAt);
    const prepared = prepareDeliverySubmission(
      submission,
      payload,
      operationKey,
      showNewRevision,
    );
    if (!prepared.ok) {
      setError(copy.revisionRequired);
      return;
    }

    setSubmission(prepared.submission);
    setShowNewRevision(false);
    saveLocalDraft(storageKey, draft, prepared.submission);
    setBusy(true);
    setError(null);
    setNotice(copy.sending);

    try {
      const response = await fetch(
        `/api/proxy/procurement/inquiries/${encodeURIComponent(context.inquiry.id)}/deliveries`,
        {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": prepared.submission.key,
          },
          body: JSON.stringify(payload),
        },
      );
      const responseBody = (await response.json().catch(() => null)) as
        | SupplierInquiryDeliveryResult
        | unknown;
      if (!response.ok) {
        const code = safeErrorCode(responseBody);
        throw new Error(code ?? "DELIVERY_FAILED");
      }
      const next = await refreshContext(draft.language);
      setNotice(
        next.inquiry.deliveryState === "sent" ||
          next.inquiry.deliveryState === "confirmed_delivered"
          ? copy.sentNotice
          : copy.authoritativeStatusNotice,
      );
    } catch (caught) {
      const code = caught instanceof Error ? caught.message : "DELIVERY_FAILED";
      try {
        const reconciled = await refreshContext(draft.language);
        if (
          reconciled.inquiry.deliveryState === "sent" ||
          reconciled.inquiry.deliveryState === "confirmed_delivered"
        ) {
          setError(null);
          setNotice(copy.sentNotice);
        } else {
          setError(
            code === "context"
              ? copy.refreshError
              : `${copy.sendError} (${code})`,
          );
          setNotice(copy.lostResponseHint);
        }
      } catch {
        setError(
          code === "context"
            ? copy.refreshError
            : `${copy.sendError} (${code})`,
        );
        setNotice(copy.lostResponseHint);
      }
    } finally {
      setBusy(false);
    }
  }

  async function resolveUnknown(event: FormEvent) {
    event.preventDefault();
    if (
      !attempt ||
      busy ||
      !unknownResolutionReady(
        resolutionDecision,
        resolutionEvidence,
        duplicateRiskAccepted,
      )
    )
      return;
    if (!resolutionStorageKey) return;
    const payload: SupplierInquiryResolutionPayload = {
      decision: resolutionDecision,
      evidenceNote: resolutionEvidence.trim(),
    };
    const prepared = prepareResolutionSubmission(
      resolutionSubmission,
      attempt.id,
      payload,
      operationKey,
    );
    setResolutionSubmission(prepared.submission);
    saveLocalResolution(
      resolutionStorageKey,
      attempt.id,
      payload,
      prepared.submission,
    );
    setBusy(true);
    setError(null);
    setNotice(copy.resolving);

    const applyReconciledResolution = (
      next: SupplierInquiryDeliveryContext,
    ) => {
      localStorage.removeItem(resolutionStorageKey);
      setResolutionSubmission(null);
      setResolutionEvidence("");
      setDuplicateRiskAccepted(false);
      setNotice(copy.resolvedNotice);
      if (
        next.inquiry.deliveryState === "confirmed_not_delivered" &&
        next.deliveries.length > 0
      ) {
        beginRetry(latestAttempt(next) ?? attempt);
      }
    };

    try {
      const response = await fetch(
        `/api/proxy/procurement/inquiry-deliveries/${encodeURIComponent(attempt.id)}/resolve`,
        {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": prepared.submission.key,
          },
          body: JSON.stringify(payload),
        },
      );
      const responseBody = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(safeErrorCode(responseBody) ?? "RESOLUTION_FAILED");
      }
      const next = await refreshContext(draft.language);
      if (next.inquiry.deliveryState === "outcome_unknown") {
        throw new Error("RESOLUTION_NOT_APPLIED");
      }
      applyReconciledResolution(next);
    } catch (caught) {
      const code = caught instanceof Error ? caught.message : "RESOLUTION_FAILED";
      try {
        const reconciled = await refreshContext(draft.language);
        if (reconciled.inquiry.deliveryState !== "outcome_unknown") {
          setError(null);
          applyReconciledResolution(reconciled);
        } else {
          setError(`${copy.resolveError} (${code})`);
          setNotice(copy.resolutionLostResponseHint);
        }
      } catch {
        setError(`${copy.resolveError} (${code})`);
        setNotice(copy.resolutionLostResponseHint);
      }
    } finally {
      setBusy(false);
    }
  }

  function beginNewResolutionIntent() {
    if (resolutionStorageKey) localStorage.removeItem(resolutionStorageKey);
    setResolutionSubmission(null);
    setError(null);
    setNotice(copy.newResolutionIntentReady);
  }

  const dateFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }),
    [locale],
  );
  const numberFormatter = useMemo(
    () => new Intl.NumberFormat(locale, { maximumFractionDigits: 6 }),
    [locale],
  );

  return (
    <div className="grid gap-4 sm:gap-6">
      <section
        aria-labelledby="delivery-status-heading"
        className="card-surface rounded-lg border border-border-1 p-4 sm:p-5"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h2 id="delivery-status-heading" className="text-base font-semibold text-text-1">
              {copy.deliveryStatus}
            </h2>
            <p className="mt-1 text-sm text-text-2">{copy.authoritativeStatusHint}</p>
          </div>
          <span
            className={`inline-flex w-fit items-center rounded-full border px-2.5 py-1 text-xs font-medium ${STATUS_CLASS[deliveryStatusTone(state)]}`}
          >
            {deliveryStatusLabel(copy, state)}
          </span>
        </div>
        {context.blockers.length > 0 ? (
          <ul className="mt-3 grid gap-1 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900/70 dark:bg-amber-950/30 dark:text-amber-200">
            {context.blockers.map((blocker) => (
              <li key={blocker.code}>{deliveryBlockerLabel(copy, blocker)}</li>
            ))}
          </ul>
        ) : null}
        {!canSend ? (
          <p className="mt-3 rounded-md border border-border-1 bg-surface-2 p-3 text-sm text-text-2">
            {copy.readOnlyHint}
          </p>
        ) : null}
      </section>

      {error ? (
        <div
          ref={errorRef}
          role="alert"
          tabIndex={-1}
          className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900 outline-none focus-visible:ring-2 focus-visible:ring-red-500 dark:border-red-900/70 dark:bg-red-950/30 dark:text-red-200"
        >
          {error}
        </div>
      ) : null}
      <div
        ref={statusRef}
        role="status"
        aria-live="polite"
        tabIndex={-1}
        className="min-h-5 text-sm text-text-2 outline-none"
      >
        {notice}
      </div>

      {requiresUnknownResolution(state) && attempt ? (
        <section
          aria-labelledby="unknown-resolution-heading"
          className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-amber-950 dark:border-amber-900/70 dark:bg-amber-950/30 dark:text-amber-100 sm:p-5"
        >
          <h2 id="unknown-resolution-heading" className="text-base font-semibold">
            {copy.unknownHeading}
          </h2>
          <p className="mt-1 max-w-3xl text-sm leading-5">{copy.unknownDescription}</p>
          <form onSubmit={resolveUnknown} className="mt-4 grid max-w-2xl gap-3">
            <fieldset className="grid gap-2">
              <legend className="text-sm font-medium">{copy.resolutionDecision}</legend>
              <label className="flex min-h-11 items-center gap-2 rounded-md border border-amber-300 bg-white/70 px-3 text-sm dark:border-amber-900/70 dark:bg-black/10">
                <input
                  type="radio"
                  name="resolution"
                  checked={resolutionDecision === "confirmed_delivered"}
                  onChange={() => {
                    setResolutionDecision("confirmed_delivered");
                    setDuplicateRiskAccepted(false);
                  }}
                />
                {copy.confirmedDelivered}
              </label>
              <label className="flex min-h-11 items-center gap-2 rounded-md border border-amber-300 bg-white/70 px-3 text-sm dark:border-amber-900/70 dark:bg-black/10">
                <input
                  type="radio"
                  name="resolution"
                  checked={resolutionDecision === "confirmed_not_delivered"}
                  onChange={() => setResolutionDecision("confirmed_not_delivered")}
                />
                {copy.confirmedNotDelivered}
              </label>
            </fieldset>
            <label className="grid gap-1 text-sm font-medium" htmlFor="delivery-resolution-evidence">
              {copy.evidenceNote}
              <textarea
                id="delivery-resolution-evidence"
                value={resolutionEvidence}
                onChange={(event) => setResolutionEvidence(event.target.value)}
                rows={3}
                required
                className="rounded-md border border-amber-400 bg-white px-3 py-2 text-sm text-text-1 outline-none focus:ring-2 focus:ring-accent-border dark:bg-surface"
              />
            </label>
            {resolutionDecision === "confirmed_not_delivered" ? (
              <label className="flex min-h-11 items-start gap-2 rounded-md border border-amber-300 bg-white/70 px-3 py-2 text-sm dark:border-amber-900/70 dark:bg-black/10">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={duplicateRiskAccepted}
                  onChange={(event) =>
                    setDuplicateRiskAccepted(event.target.checked)
                  }
                />
                <span>{copy.duplicateRiskAcknowledgement}</span>
              </label>
            ) : null}
            <Button
              type="submit"
              variant="primary"
              disabled={
                busy ||
                !canSend ||
                !context.actions.canResolveUnknown ||
                !unknownResolutionReady(
                  resolutionDecision,
                  resolutionEvidence,
                  duplicateRiskAccepted,
                )
              }
              className="w-full sm:w-fit"
            >
              {busy
                ? copy.resolving
                : resolutionSubmission
                  ? copy.retrySameResolution
                  : copy.saveResolution}
            </Button>
            {resolutionSubmission ? (
              <Button
                type="button"
                onClick={beginNewResolutionIntent}
                disabled={busy}
                className="w-full sm:w-fit"
              >
                {copy.newResolutionIntent}
              </Button>
            ) : null}
          </form>
        </section>
      ) : null}

      <form onSubmit={submitDelivery} className="grid gap-4 sm:gap-6">
        <div className="grid gap-4 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:items-start">
          <section
            aria-labelledby="delivery-routing-heading"
            className="card-surface rounded-lg border border-border-1 p-4 sm:p-5"
          >
            <h2 id="delivery-routing-heading" className="text-base font-semibold text-text-1">
              {copy.routingHeading}
            </h2>
            <div className="mt-4 grid gap-4">
              <label className="grid gap-1.5 text-sm font-medium text-text-2" htmlFor="delivery-recipient">
                {copy.recipient}
                <select
                  id="delivery-recipient"
                  dir="ltr"
                  value={draft.recipientCandidateId}
                  onChange={(event) => patchDraft({ recipientCandidateId: event.target.value })}
                  disabled={formLocked || busy || context.recipients.length === 0}
                  className="min-h-10 rounded-md border border-border-2 bg-surface px-3 text-sm text-text-1 outline-none focus:ring-2 focus:ring-accent-border disabled:opacity-60"
                >
                  {context.recipients.length === 0 ? <option value="">{copy.noRecipient}</option> : null}
                  {context.recipients.map((recipient) => (
                    <option key={recipient.id} value={recipient.id}>
                      {recipient.displayName ? `${recipient.displayName} · ` : ""}{recipient.email}
                    </option>
                  ))}
                </select>
              </label>

              <label className="grid gap-1.5 text-sm font-medium text-text-2" htmlFor="delivery-sender">
                {copy.sender}
                <select
                  id="delivery-sender"
                  dir="ltr"
                  value={draft.senderIdentityId}
                  onChange={(event) => patchDraft({ senderIdentityId: event.target.value })}
                  disabled={formLocked || busy || context.senderIdentities.length === 0}
                  className="min-h-10 rounded-md border border-border-2 bg-surface px-3 text-sm text-text-1 outline-none focus:ring-2 focus:ring-accent-border disabled:opacity-60"
                >
                  <option value="">
                    {context.senderIdentities.length === 0 ? copy.noSender : `— ${copy.sender} —`}
                  </option>
                  {context.senderIdentities.map((identity) => (
                    <option key={identity.id} value={identity.id} disabled={!identity.ready}>
                      {identity.displayName ? `${identity.displayName} · ` : ""}{identity.fromEmail}{identity.ready ? "" : ` · ${identity.reason ?? copy.unavailable}`}
                    </option>
                  ))}
                </select>
              </label>

              <label className="grid gap-1.5 text-sm font-medium text-text-2" htmlFor="delivery-language">
                {copy.language}
                <select
                  id="delivery-language"
                  value={draft.language}
                  onChange={(event) => patchDraft({ language: event.target.value as "en" | "ru" | "he" })}
                  disabled={formLocked || busy}
                  className="min-h-10 rounded-md border border-border-2 bg-surface px-3 text-sm text-text-1 outline-none focus:ring-2 focus:ring-accent-border disabled:opacity-60"
                >
                  {context.languages.map((language) => (
                    <option key={language} value={language}>{copy.languages[language]}</option>
                  ))}
                </select>
              </label>

              <label className="grid gap-1.5 text-sm font-medium text-text-2" htmlFor="delivery-note">
                {copy.note}
                <textarea
                  id="delivery-note"
                  value={draft.note}
                  onChange={(event) => patchDraft({ note: event.target.value })}
                  disabled={formLocked || busy}
                  rows={4}
                  maxLength={2000}
                  placeholder={copy.notePlaceholder}
                  className="rounded-md border border-border-2 bg-surface px-3 py-2 text-sm text-text-1 outline-none placeholder:text-text-3 focus:ring-2 focus:ring-accent-border disabled:opacity-60"
                />
              </label>
            </div>
          </section>

          <section
            aria-labelledby="delivery-lines-heading"
            className="card-surface rounded-lg border border-border-1 p-4 sm:p-5"
          >
            <div className="flex items-baseline justify-between gap-3">
              <h2 id="delivery-lines-heading" className="text-base font-semibold text-text-1">
                {copy.linesHeading}
              </h2>
              <span className="font-mono text-xs text-text-3">
                {numberFormatter.format(context.inquiry.lines.length)} {copy.linesCount}
              </span>
            </div>
            <p className="mt-1 text-sm text-text-2">{copy.linesImmutableHint}</p>
            <ol className="mt-4 divide-y divide-border-1 rounded-md border border-border-1 bg-surface">
              {context.inquiry.lines.map((line) => (
                <li
                  key={line.id}
                  className="grid gap-2 p-3 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-start"
                >
                  <span className="font-mono text-xs text-text-3">{line.lineNo}</span>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-text-1">{line.requestedText}</p>
                    {line.supplierProductCode ? (
                      <p className="mt-0.5 font-mono text-xs text-text-3" dir="ltr">
                        {copy.supplierCode}: {line.supplierProductCode}
                      </p>
                    ) : null}
                    {line.requestedDueDate ? (
                      <p className="mt-0.5 text-xs text-text-3">
                        {copy.requestedDue}: {dateFormatter.format(new Date(line.requestedDueDate))}
                      </p>
                    ) : null}
                  </div>
                  <span className="text-sm font-medium text-text-1 sm:text-end">
                    {numberFormatter.format(Number(line.quantity))} {line.uom}
                  </span>
                </li>
              ))}
            </ol>
          </section>
        </div>

        <section
          aria-labelledby="delivery-preview-heading"
          className="card-surface rounded-lg border border-border-1 p-4 sm:p-5"
          aria-busy={previewBusy}
        >
          <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between">
            <h2 id="delivery-preview-heading" className="text-base font-semibold text-text-1">
              {copy.previewHeading}
            </h2>
            <span className="font-mono text-xs text-text-3">
              {copy.templateVersion}: {context.preview.templateVersion}
            </span>
          </div>
          <p className="mt-1 text-sm text-text-2">{copy.previewReadOnlyHint}</p>
          {previewBusy ? (
            <p className="mt-4 text-sm text-text-2">{copy.previewLoading}</p>
          ) : (
            <div className="mt-4 grid gap-3">
              <div className="rounded-md border border-border-1 bg-surface-2 p-3">
                <p className="text-xs font-medium text-text-3">{copy.subject}</p>
                <p className="mt-1 text-sm font-medium text-text-1">{context.preview.subject}</p>
              </div>
              <div className="rounded-md border border-border-1 bg-surface-2 p-3">
                <p className="text-xs font-medium text-text-3">{copy.body}</p>
                <pre className="mt-2 whitespace-pre-wrap font-sans text-sm leading-6 text-text-1">
                  {context.preview.bodyText}
                </pre>
                {draft.note.trim() ? (
                  <div className="mt-3 border-t border-border-1 pt-3">
                    <p className="text-xs font-medium text-text-3">{copy.additionalNotePreview}</p>
                    <p className="mt-1 whitespace-pre-wrap text-sm text-text-1">{draft.note.trim()}</p>
                  </div>
                ) : null}
              </div>
            </div>
          )}
        </section>

        <section className="card-surface rounded-lg border border-border-1 p-4 sm:p-5">
          <div id="delivery-submit-help" className="text-sm text-text-2">
            {requiresUnknownResolution(state)
              ? copy.resolveBeforeSend
              : retryNeedsPreparation
                ? copy.prepareRetryHint
              : !canSend
                ? copy.readOnlyHint
                : !serverAllowsSend
                  ? copy.serverBlockedHint
                  : !valid
                    ? copy.completeRoutingHint
                    : copy.sendCommitmentHint}
          </div>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
            <Button
              type="submit"
              variant="primary"
              size="lg"
              disabled={normalSendBlocked}
              aria-describedby="delivery-submit-help"
              className="w-full sm:w-auto"
            >
              {busy
                ? copy.sending
                : submission && !showNewRevision
                  ? copy.retrySameSubmission
                  : canSafelyRetryDelivery(state)
                    ? copy.retrySend
                    : copy.send}
            </Button>
            {submission && !showNewRevision ? (
              <Button type="button" size="lg" onClick={beginNewRevision} disabled={busy} className="w-full sm:w-auto">
                {copy.editNewRevision}
              </Button>
            ) : null}
            {canSafelyRetryDelivery(state) && attempt && retryNeedsPreparation ? (
              <Button type="button" size="lg" onClick={() => beginRetry(attempt)} disabled={busy} className="w-full sm:w-auto">
                {copy.prepareRetry}
              </Button>
            ) : null}
          </div>
        </section>
      </form>

      <section
        aria-labelledby="delivery-history-heading"
        className="card-surface rounded-lg border border-border-1 p-4 sm:p-5"
      >
        <h2 id="delivery-history-heading" className="text-base font-semibold text-text-1">
          {copy.historyHeading}
        </h2>
        <p className="mt-1 text-sm text-text-2">{copy.historyHint}</p>
        {context.deliveries.length === 0 ? (
          <p className="mt-4 rounded-md border border-border-1 bg-surface-2 p-3 text-sm text-text-2">
            {copy.noHistory}
          </p>
        ) : (
          <ol className="mt-4 divide-y divide-border-1 rounded-md border border-border-1">
            {[...context.deliveries]
              .sort((a, b) => b.revision - a.revision)
              .map((delivery) => (
                <li key={delivery.id} className="grid gap-3 p-3 sm:grid-cols-[auto_minmax(0,1fr)] sm:p-4">
                  <span className="font-mono text-xs text-text-3">#{delivery.revision}</span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${STATUS_CLASS[deliveryStatusTone(delivery.status)]}`}>
                        {deliveryStatusLabel(copy, delivery.status)}
                      </span>
                      <time className="text-xs text-text-3">{dateFormatter.format(new Date(delivery.updatedAt))}</time>
                    </div>
                    <dl className="mt-2 grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
                      <div><dt className="inline text-text-3">{copy.from}: </dt><dd className="inline text-text-1" dir="ltr">{delivery.senderFromEmail}</dd></div>
                      <div><dt className="inline text-text-3">{copy.to}: </dt><dd className="inline text-text-1" dir="ltr">{delivery.recipientEmail}</dd></div>
                      <div className="sm:col-span-2"><dt className="inline text-text-3">{copy.subject}: </dt><dd className="inline text-text-1">{delivery.subjectSnapshot}</dd></div>
                      {delivery.providerMessageId || delivery.rfcMessageId ? (
                        <div className="sm:col-span-2" dir="ltr"><dt className="inline text-text-3">{copy.messageId}: </dt><dd className="inline break-all font-mono text-xs text-text-1">{delivery.providerMessageId ?? delivery.rfcMessageId}</dd></div>
                      ) : null}
                    </dl>
                    {delivery.failureDetail ? (
                      <p className="mt-2 text-sm text-tone-critical-fg">{delivery.failureDetail}</p>
                    ) : null}
                  </div>
                </li>
              ))}
          </ol>
        )}
      </section>
    </div>
  );
}
