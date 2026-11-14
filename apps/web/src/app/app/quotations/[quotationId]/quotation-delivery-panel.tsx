'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/button';
import { AiEmailDraftControls } from '@/components/ai-email-draft-controls';
import type {
  QuotationDeliveryContext,
  QuotationDeliveryLookupResult,
  QuotationDeliveryResult,
} from '@/lib/domain';
import { getDir, type Dict, type Locale } from '@/lib/i18n';
import {
  buildQuotationDeliveryRequest,
  browserStorage,
  clearResolvedQuotationOperations,
  currentQuotationDeliveryLookup,
  defaultQuotationDeliveryDraft,
  parseQuotationDeliveryOperation,
  prepareQuotationDeliveryOperation,
  prepareQuotationResolutionOperation,
  quotationDeliveryDraftValid,
  reconcileQuotationDeliverySender,
  runDurableOperation,
  safeStorageGet,
  safeStorageRemove,
  shouldClearQuotationSendOperation,
  type QuotationDeliveryOperation,
} from './quotation-delivery-model';
import { orderDeliveryBlockers } from './delivery-blockers';

type Copy = Dict['pages']['quotationDetail']['delivery'];
type Decision = 'confirmed_delivered' | 'confirmed_not_delivered';

const FIELD = 'mt-1 w-full rounded-input border border-border-2 bg-surface px-3 py-2 text-sm text-text-1 outline-none transition focus:border-accent focus:ring-2 focus:ring-accent/20 disabled:cursor-not-allowed disabled:opacity-60';
const STATUS_TONE = {
  sending: 'border-accent-border bg-accent-tint text-accent',
  sent: 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-900/70 dark:bg-emerald-950/30 dark:text-emerald-200',
  failed_before_send: 'border-red-300 bg-red-50 text-red-900 dark:border-red-900/70 dark:bg-red-950/30 dark:text-red-200',
  outcome_unknown: 'border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-900/70 dark:bg-amber-950/30 dark:text-amber-200',
  confirmed_not_delivered: 'border-red-300 bg-red-50 text-red-900 dark:border-red-900/70 dark:bg-red-950/30 dark:text-red-200',
  confirmed_delivered: 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-900/70 dark:bg-emerald-950/30 dark:text-emerald-200',
} as const;

function createKey() {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `quotation-delivery-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

class DeliveryResponseError extends Error {}

function safeServerMessage(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 1000) return null;
  return /[<>\u0000-\u001f\u007f]/.test(value) ? null : value;
}

const DELIVERY_ERROR_COPY: Record<string, keyof Copy> = {
  CUSTOMER_COMPANY_REQUIRED: 'blockerCustomerCompany',
  RECIPIENT_NOT_AVAILABLE: 'blockerRecipient',
  SENDER_IDENTITY_NOT_AVAILABLE: 'blockerSender',
  CURRENT_REVISION_PDF_REQUIRED: 'blockerPdf',
  CURRENT_REVISION_APPROVAL_REQUIRED: 'blockerApproval',
  QUOTATION_NOT_SENDABLE: 'blockerNotSendable',
  DELIVERY_IN_PROGRESS: 'blockerDeliveryInProgress',
  DELIVERY_OUTCOME_UNKNOWN: 'blockerOutcomeUnknown',
  QUOTATION_REVISION_CHANGED: 'revisionChanged',
  QUOTATION_DOCUMENT_CHANGED: 'documentChanged',
  IDEMPOTENCY_KEY_CONFLICT: 'operationConflict',
  DELIVERY_RESOLUTION_CONTRADICTS_PROVIDER: 'resolutionConflict',
  DELIVERY_NOT_UNKNOWN: 'deliveryNotUnknown',
};

export function localizedDeliveryError(
  payload: unknown,
  status: number,
  locale: Locale,
  copy: Copy,
): string {
  const record =
    payload && typeof payload === 'object'
      ? (payload as Record<string, unknown>)
      : null;
  const code = typeof record?.code === 'string' ? record.code : null;
  const copyKey = code ? DELIVERY_ERROR_COPY[code] : null;
  if (copyKey) return copy[copyKey] as string;
  if (status === 401) return copy.sessionExpired;
  if (status === 403) return copy.forbidden;
  const englishFallback = locale === 'en' ? safeServerMessage(record?.message) : null;
  return englishFallback ?? copy.actionFailed;
}

export function localizedDeliveryBlocker(
  blocker: { code: string; message: string },
  locale: Locale,
  copy: Copy,
): string {
  const copyKey = DELIVERY_ERROR_COPY[blocker.code];
  if (copyKey) return copy[copyKey] as string;
  const englishFallback = locale === 'en' ? safeServerMessage(blocker.message) : null;
  return englishFallback ?? copy.blockerUnknown;
}

function providerEvidence(
  result: QuotationDeliveryLookupResult,
  copy: Copy,
): string {
  const statusLabel =
    result.status === 'unknown'
      ? copy.providerUnknown
      : copy.status[result.status];
  return copy.providerEvidence
    .replace('{checkedAt}', result.checkedAt)
    .replace('{status}', statusLabel)
    .replace(
      '{messageId}',
      result.providerMessageId ? ` (${result.providerMessageId})` : '',
    );
}

function storageKey(userId: string, quotationId: string) {
  return `toplegen:quotation-delivery:v1:${encodeURIComponent(userId)}:${encodeURIComponent(quotationId)}`;
}

function resolutionStorageKey(userId: string, deliveryId: string) {
  return `toplegen:quotation-delivery-resolution:v1:${encodeURIComponent(userId)}:${encodeURIComponent(deliveryId)}`;
}

export function QuotationDeliveryPanel({
  context: initialContext,
  locale,
  copy,
  userId,
}: {
  context: QuotationDeliveryContext;
  locale: Locale;
  copy: Copy;
  userId: string;
}) {
  const router = useRouter();
  const [context, setContext] = useState(initialContext);
  const [draft, setDraft] = useState(() => defaultQuotationDeliveryDraft(initialContext));
  const [sendOperation, setSendOperation] = useState<QuotationDeliveryOperation | null>(null);
  const [busy, setBusy] = useState<'send' | 'lookup' | 'resolve' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lookup, setLookup] = useState<QuotationDeliveryLookupResult | null>(null);
  const [decision, setDecision] = useState<Decision>('confirmed_delivered');
  const [evidenceNote, setEvidenceNote] = useState('');
  const [resolutionStateDeliveryId, setResolutionStateDeliveryId] = useState<string | null>(null);
  const [resolveOperation, setResolveOperation] = useState<QuotationDeliveryOperation | null>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const pendingRef = useRef(false);
  const sendKey = useMemo(() => storageKey(userId, initialContext.quotation.id), [initialContext.quotation.id, userId]);
  const unknownDelivery = useMemo(
    () => context.deliveries.find((item) => item.status === 'outcome_unknown') ?? null,
    [context.deliveries],
  );
  const resolveKey = unknownDelivery ? resolutionStorageKey(userId, unknownDelivery.id) : null;
  const currentLookup = currentQuotationDeliveryLookup(
    lookup,
    unknownDelivery?.id ?? null,
  );
  const currentEvidenceNote =
    resolutionStateDeliveryId === unknownDelivery?.id ? evidenceNote : '';
  const currentDecision =
    resolutionStateDeliveryId === unknownDelivery?.id
      ? decision
      : 'confirmed_delivered';

  useEffect(() => {
    setContext(initialContext);
    setDraft((current) => {
      const document = initialContext.generatedDocuments.find((item) => item.id === current.generatedDocumentId);
      const next = document ? current : defaultQuotationDeliveryDraft(initialContext);
      return reconcileQuotationDeliverySender(initialContext, next);
    });
  }, [initialContext]);

  useEffect(() => {
    setSendOperation(
      parseQuotationDeliveryOperation(
        safeStorageGet(browserStorage(), sendKey),
      ),
    );
  }, [sendKey]);

  useEffect(() => {
    setLookup(null);
    setEvidenceNote('');
    setDecision('confirmed_delivered');
    setResolveOperation(null);
    setResolutionStateDeliveryId(unknownDelivery?.id ?? null);
  }, [unknownDelivery?.id]);

  useEffect(() => {
    setResolveOperation(
      resolveKey
        ? parseQuotationDeliveryOperation(
            safeStorageGet(browserStorage(), resolveKey),
          )
        : null,
    );
  }, [resolveKey]);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  const refreshContext = useCallback(async (language = draft.language) => {
    const response = await fetch(`/api/quotations/${encodeURIComponent(initialContext.quotation.id)}/delivery-context?language=${encodeURIComponent(language)}`, { credentials: 'include', cache: 'no-store' });
    if (!response.ok) throw new Error('context');
    const next = (await response.json()) as QuotationDeliveryContext;
    setContext(next);
    setDraft((current) => reconcileQuotationDeliverySender(next, current));
    router.refresh();
    return next;
  }, [draft.language, initialContext.quotation.id, router]);

  const changeDocument = async (documentId: string) => {
    const document = context.generatedDocuments.find((item) => item.id === documentId);
    if (!document) return;
    setDraft((current) => ({ ...current, generatedDocumentId: document.id, language: document.language }));
    if (document.language === context.draft.language) return;
    try {
      const next = await refreshContext(document.language);
      setDraft((current) => ({ ...current, subject: next.draft.subject, bodyText: next.draft.bodyText }));
    } catch {
      setError(copy.actionFailed);
    }
  };

  async function submitSend(event: FormEvent) {
    event.preventDefault();
    if (!context.actions.canSend || !quotationDeliveryDraftValid(context, draft) || busy || pendingRef.current) return;
    const operation = prepareQuotationDeliveryOperation(sendOperation, context, draft, createKey);
    setSendOperation(operation);
    setError(null);
    setNotice(null);
    try {
      const execution = await runDurableOperation({
        storage: browserStorage(),
        storageKey: sendKey,
        operation,
        setPending: (pending) => {
          pendingRef.current = pending;
          setBusy(pending ? 'send' : null);
        },
        request: async () => {
          const response = await fetch(`/api/quotations/${encodeURIComponent(context.quotation.id)}/send`, {
            method: 'POST', credentials: 'include',
            headers: { 'content-type': 'application/json', 'Idempotency-Key': operation.key },
            body: JSON.stringify(buildQuotationDeliveryRequest(context, draft)),
          });
          const payload = (await response.json().catch(() => null)) as QuotationDeliveryResult | Record<string, unknown> | null;
          if (!response.ok) {
            throw new DeliveryResponseError(
              localizedDeliveryError(payload, response.status, locale, copy),
            );
          }
          return payload as QuotationDeliveryResult;
        },
      });
      if (!execution.started) {
        setError(copy.storageSafetyError);
        return;
      }
      const result = execution.value;
      if (shouldClearQuotationSendOperation(result.status)) {
        safeStorageRemove(browserStorage(), sendKey);
        setSendOperation(null);
      }
      setNotice(result.status === 'sent' || result.status === 'confirmed_delivered' ? copy.sentSuccess : result.status === 'failed_before_send' ? copy.failedBeforeSend : copy.outcomeUnknown);
      await refreshContext();
      // Delivery changes the quotation/revision lifecycle and actions outside
      // this client panel. Reload after the durable result so the whole page
      // reflects Sent, failure, or outcome-unknown state consistently.
      window.location.reload();
    } catch (caught) {
      setError(
        caught instanceof DeliveryResponseError
          ? caught.message
          : copy.networkError,
      );
      try { await refreshContext(); } catch { router.refresh(); }
    }
  }

  async function lookupProvider() {
    if (!unknownDelivery || !context.actions.canLookupProvider || !context.actions.canResolveUnknown || busy || pendingRef.current) return;
    pendingRef.current = true;
    setBusy('lookup'); setError(null); setNotice(null);
    try {
      const response = await fetch(`/api/quotations/deliveries/${encodeURIComponent(unknownDelivery.id)}/lookup`, { credentials: 'include', cache: 'no-store' });
      const payload = (await response.json().catch(() => null)) as QuotationDeliveryLookupResult | Record<string, unknown> | null;
      if (!response.ok) {
        throw new DeliveryResponseError(
          localizedDeliveryError(payload, response.status, locale, copy),
        );
      }
      const result = payload as QuotationDeliveryLookupResult;
      setLookup(result);
      setResolutionStateDeliveryId(unknownDelivery.id);
      if (result.status !== 'unknown') {
        setDecision(result.status);
        setEvidenceNote(providerEvidence(result, copy));
      }
      setNotice(result.status === 'confirmed_delivered' ? copy.providerDelivered : result.status === 'confirmed_not_delivered' ? copy.providerNotDelivered : copy.providerUnknown);
    } catch (caught) {
      setError(
        caught instanceof DeliveryResponseError
          ? caught.message
          : copy.networkError,
      );
    } finally { pendingRef.current = false; setBusy(null); }
  }

  async function resolveUnknown(nextDecision: Decision) {
    if (!unknownDelivery || !resolveKey || !context.actions.canResolveUnknown || (context.actions.canLookupProvider && !currentLookup) || !currentEvidenceNote.trim() || busy || pendingRef.current) return;
    if (currentLookup && currentLookup.status !== 'unknown' && currentLookup.status !== nextDecision) return;
    setDecision(nextDecision);
    setResolutionStateDeliveryId(unknownDelivery.id);
    const operation = prepareQuotationResolutionOperation(resolveOperation, unknownDelivery.id, nextDecision, currentEvidenceNote, createKey);
    setResolveOperation(operation);
    setError(null); setNotice(null);
    try {
      const execution = await runDurableOperation({
        storage: browserStorage(),
        storageKey: resolveKey,
        operation,
        setPending: (pending) => {
          pendingRef.current = pending;
          setBusy(pending ? 'resolve' : null);
        },
        request: async () => {
          const response = await fetch(`/api/quotations/deliveries/${encodeURIComponent(unknownDelivery.id)}/resolve`, {
            method: 'POST', credentials: 'include',
            headers: { 'content-type': 'application/json', 'Idempotency-Key': operation.key },
            body: JSON.stringify({ decision: nextDecision, evidenceNote: currentEvidenceNote.trim() }),
          });
          const payload = (await response.json().catch(() => null)) as QuotationDeliveryResult | Record<string, unknown> | null;
          if (!response.ok) {
            throw new DeliveryResponseError(
              localizedDeliveryError(payload, response.status, locale, copy),
            );
          }
          return payload as QuotationDeliveryResult;
        },
      });
      if (!execution.started) {
        setError(copy.storageSafetyError);
        return;
      }
      const cleared = clearResolvedQuotationOperations(
        browserStorage(),
        sendKey,
        resolveKey,
      );
      setSendOperation(cleared.sendOperation);
      setResolveOperation(cleared.resolveOperation);
      setNotice(execution.value.status === 'confirmed_delivered' ? copy.manualResolutionDelivered : copy.manualResolutionNotDelivered);
      await refreshContext();
      window.location.reload();
    } catch (caught) {
      setError(
        caught instanceof DeliveryResponseError
          ? caught.message
          : copy.networkError,
      );
      try { await refreshContext(); } catch { router.refresh(); }
    }
  }

  const valid = quotationDeliveryDraftValid(context, draft);
  const orderedBlockers = orderDeliveryBlockers(context.blockers);
  const deliveryCompleted =
    context.quotation.deliveryState === 'sent' ||
    context.quotation.deliveryState === 'confirmed_delivered';
  return (
    <article dir={getDir(locale)} className="card-surface rounded-card border p-5">
      <header className="border-b border-border-1 pb-4">
        <h2 className="text-base font-semibold text-text-1">{copy.heading}</h2>
        <p className="mt-1 text-sm leading-5 text-text-2">{copy.subheading}</p>
      </header>

      <div ref={errorRef} tabIndex={-1} aria-live="assertive" className={error ? 'mt-4 rounded-input border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900 dark:border-red-900/70 dark:bg-red-950/30 dark:text-red-200' : 'sr-only'}>{error}</div>
      <div aria-live="polite" className={notice ? 'mt-4 rounded-input border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-900 dark:border-emerald-900/70 dark:bg-emerald-950/30 dark:text-emerald-200' : 'sr-only'}>{notice}</div>

      {deliveryCompleted ? (
        <section className="mt-4 rounded-input border border-emerald-300 bg-emerald-50 px-3 py-3 text-sm text-emerald-900 dark:border-emerald-900/70 dark:bg-emerald-950/30 dark:text-emerald-200">
          <h3 className="font-medium">{copy.completedHeading}</h3>
          <p className="mt-1">{copy.completedBody}</p>
        </section>
      ) : orderedBlockers.primary && (
        <section className="mt-4 rounded-input border border-amber-300 bg-amber-50 px-3 py-3 text-sm text-amber-950 dark:border-amber-900/70 dark:bg-amber-950/30 dark:text-amber-200">
          <h3 className="font-medium text-text-1">{copy.blockedHeading}</h3>
          {/* One next step, named. The rest are still true and still listed,
              but they follow from this one rather than competing with it. */}
          <p className="mt-1">
            <span className="text-text-3">{copy.blockedNext} </span>
            <strong className="font-medium">{localizedDeliveryBlocker(orderedBlockers.primary, locale, copy)}</strong>
          </p>
          {orderedBlockers.remaining.length > 0 && (
            <>
              <p className="mt-2 text-text-3">{copy.blockedRemaining}</p>
              <ul className="mt-1 list-disc space-y-1 ps-5">{orderedBlockers.remaining.map((blocker) => <li key={blocker.code}>{localizedDeliveryBlocker(blocker, locale, copy)}</li>)}</ul>
            </>
          )}
        </section>
      )}

      {unknownDelivery ? (
        <section className="mt-5 space-y-4" aria-labelledby="unknown-delivery-heading">
          <div className={`rounded-input border px-3 py-3 text-sm ${STATUS_TONE.outcome_unknown}`}>
            <h3 id="unknown-delivery-heading" className="font-semibold">{copy.outcomeUnknown}</h3>
            <p className="mt-1 leading-5">{!context.actions.canResolveUnknown ? copy.noRecoveryPermission : context.actions.canLookupProvider ? copy.unknownWarning : copy.manualOverrideWarning}</p>
          </div>
          {context.actions.canResolveUnknown && (
            <>
              {context.actions.canLookupProvider && <Button onClick={() => void lookupProvider()} disabled={busy !== null}>{busy === 'lookup' ? copy.lookingUp : copy.lookup}</Button>}
              <fieldset disabled={(context.actions.canLookupProvider && !currentLookup) || busy !== null} className="space-y-3 disabled:opacity-60">
                <legend className="text-sm font-medium text-text-1">{copy.resolveWarning}</legend>
                <label className="block text-sm text-text-2">{copy.evidenceNote}<textarea className={`${FIELD} min-h-24 resize-y`} maxLength={4000} value={currentEvidenceNote} onChange={(event) => { setResolutionStateDeliveryId(unknownDelivery.id); setEvidenceNote(event.target.value); setResolveOperation(null); }} placeholder={copy.evidencePlaceholder} required /></label>
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => void resolveUnknown('confirmed_delivered')} disabled={(context.actions.canLookupProvider && !currentLookup) || currentLookup?.status === 'confirmed_not_delivered' || !currentEvidenceNote.trim() || busy !== null} variant="primary">{busy === 'resolve' && currentDecision === 'confirmed_delivered' ? copy.resolving : copy.markDelivered}</Button>
                  <Button onClick={() => void resolveUnknown('confirmed_not_delivered')} disabled={(context.actions.canLookupProvider && !currentLookup) || currentLookup?.status === 'confirmed_delivered' || !currentEvidenceNote.trim() || busy !== null} destructive>{busy === 'resolve' && currentDecision === 'confirmed_not_delivered' ? copy.resolving : copy.markNotDelivered}</Button>
                </div>
              </fieldset>
            </>
          )}
        </section>
      ) : (
        <form className="mt-5 grid gap-4" onSubmit={submitSend}>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="text-sm text-text-2">{copy.recipient}<select className={FIELD} value={draft.recipientCandidateId} onChange={(event) => setDraft((current) => ({ ...current, recipientCandidateId: event.target.value }))}>{context.recipients.map((item) => <option key={item.id} value={item.id}>{item.displayName ? `${item.displayName} — ` : ''}{item.email}{item.isRecommended ? ` · ${copy.recommended}` : ''}</option>)}</select></label>
            <label className="text-sm text-text-2">{copy.sender}<select className={FIELD} value={draft.senderIdentityId} onChange={(event) => setDraft((current) => ({ ...current, senderIdentityId: event.target.value }))}><option value="">— {copy.sender} —</option>{context.senderIdentities.map((item) => <option key={item.id} value={item.id} disabled={!item.ready}>{item.displayName ? `${item.displayName} — ` : ''}{item.fromEmail}{!item.ready ? ` · ${copy.notReady}` : ''}</option>)}</select></label>
          </div>
          <label className="text-sm text-text-2">{copy.document}<select className={FIELD} value={draft.generatedDocumentId} onChange={(event) => void changeDocument(event.target.value)}>{context.generatedDocuments.map((item) => <option key={item.id} value={item.id}>{item.title} · {copy.language}: {item.language.toUpperCase()} · {copy.documentRevision} R{item.sourceRevisionNo}</option>)}</select></label>
          <AiEmailDraftControls source={{ entityType: 'quotation', entityId: context.quotation.id, revisionId: context.quotation.currentRevision.revisionId, revisionNo: context.quotation.currentRevision.revisionNo, revisionSnapshotHash: context.quotation.currentRevision.snapshotHash }}
            recipient={context.recipients.find(item => item.id === draft.recipientCandidateId)?.email ?? ''} senderIdentityId={draft.senderIdentityId}
            subject={draft.subject} body={draft.bodyText} disabled={busy !== null || sendOperation !== null}
            onApply={(subject, bodyText) => setDraft(current => ({ ...current, subject, bodyText }))} />
          <label className="text-sm text-text-2">{copy.subject}<input className={FIELD} maxLength={300} value={draft.subject} onChange={(event) => setDraft((current) => ({ ...current, subject: event.target.value }))} required /></label>
          <label className="text-sm text-text-2">{copy.message}<textarea className={`${FIELD} min-h-32 resize-y`} maxLength={200000} value={draft.bodyText} onChange={(event) => setDraft((current) => ({ ...current, bodyText: event.target.value }))} required /></label>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="primary" size="lg" disabled={!context.actions.canSend || !valid || busy !== null}>{busy === 'send' ? copy.sending : copy.send}</Button>
            {sendOperation && <p className="text-xs text-text-3">{copy.retryHint}</p>}
          </div>
        </form>
      )}

      <section className="mt-5 border-t border-border-1 pt-4">
        <h3 className="text-sm font-semibold text-text-1">{copy.recentDeliveries}</h3>
        {context.deliveries.length === 0 ? <p className="mt-2 text-sm text-text-3">{copy.noDeliveries}</p> : <ul className="mt-2 divide-y divide-border-1">{context.deliveries.slice(0, 5).map((item) => <li key={item.id} className="flex flex-col gap-1 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"><div><p className="font-medium text-text-1">{item.recipientEmail}</p><p className="text-text-3">{item.senderFromEmail} · R{item.revisionNo}</p></div><span className={`w-fit rounded-full border px-2 py-1 text-xs font-medium ${STATUS_TONE[item.status]}`}>{copy.status[item.status]}</span></li>)}</ul>}
      </section>
    </article>
  );
}
