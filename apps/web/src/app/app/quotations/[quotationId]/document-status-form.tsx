'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { StatusBadge } from '@/components/status-badge';
import { getDir, type Dict, type Locale } from '@/lib/i18n';
import type {
  DocumentAcceptanceMethod,
  DocumentLegalStatus,
  DocumentLegalStatusInfo,
  LinkedDocumentSummary,
} from '@/lib/domain';
import type { RevisionProof } from '@/lib/transaction-participants';
import { formatQuotationDate } from './quotation-page-localization';

type Copy = Dict['pages']['quotationDetail']['documentStatus'];

// ── Linked-document status form (original, used in the linked-documents panel) ─

type DocumentStatus = LinkedDocumentSummary['status'];

const DOCUMENT_STATUSES: DocumentStatus[] = ['draft', 'issued', 'received'];

export function DocumentStatusForm({
  document,
  canEdit,
  copy,
}: {
  document: LinkedDocumentSummary;
  canEdit: boolean;
  copy: Copy;
}) {
  const router = useRouter();
  const [status, setStatus] = useState<DocumentStatus>(document.status);
  const [title, setTitle] = useState(document.title);
  const [fileCount, setFileCount] = useState(String(document.fileCount));
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);
  const fieldId = useId();
  const statusId = `${fieldId}-status`;
  const titleId = `${fieldId}-title`;
  const fileCountId = `${fieldId}-file-count`;

  async function handleSubmit() {
    setIsPending(true);
    setError(null);

    const normalizedFileCount = Number(fileCount);

    const response = await fetch(`/api/documents/${document.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        status,
        title,
        fileCount: Number.isNaN(normalizedFileCount)
          ? document.fileCount
          : normalizedFileCount,
      }),
    });

    const payload = (await response.json().catch(() => null)) as
      | { ok?: boolean; message?: string }
      | null;

    if (!response.ok || !payload?.ok) {
      setError(copy.updateFailed);
      setIsPending(false);
      return;
    }

    router.refresh();
    setIsPending(false);
  }

  if (!canEdit) return null;

  return (
    <div className="mt-3 grid gap-2">
      <div className="grid gap-2">
        <label htmlFor={statusId} className="text-xs font-medium text-text-2">
          {copy.updateStatus}
        </label>
        <select
          id={statusId}
          value={status}
          onChange={(event) => setStatus(event.target.value as DocumentStatus)}
          className="rounded-lg border border-border-2 bg-surface px-4 py-3 text-sm text-text-1"
        >
          {DOCUMENT_STATUSES.map((item) => (
            <option key={item} value={item}>
              {copy[item]}
            </option>
          ))}
        </select>
        <label htmlFor={titleId} className="text-xs font-medium text-text-2">
          {copy.title}
        </label>
        <input
          id={titleId}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder={copy.title}
          className="rounded-lg border border-border-2 bg-surface px-4 py-3 text-sm text-text-1"
        />
        <label htmlFor={fileCountId} className="text-xs font-medium text-text-2">
          {copy.filesCount}
        </label>
        <input
          id={fileCountId}
          value={fileCount}
          onChange={(event) => setFileCount(event.target.value)}
          inputMode="numeric"
          placeholder={copy.filesCount}
          className="rounded-lg border border-border-2 bg-surface px-4 py-3 text-sm text-text-1"
        />
      </div>
      <button
        type="button"
        disabled={isPending}
        onClick={handleSubmit}
        className="w-fit rounded-full bg-accent px-4 py-2 text-sm font-medium text-text-inverse transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-60"
      >
        {isPending ? copy.updating : copy.updateDocument}
      </button>
      {error ? <p className="text-sm text-tone-critical-fg">{error}</p> : null}
    </div>
  );
}

// ── Quotation legal (commercial) document status form ────────────────────────

const LEGAL_STATUS_VARIANT: Record<
  DocumentLegalStatus,
  'neutral' | 'blue' | 'purple' | 'info' | 'success' | 'warning'
> = {
  draft: 'neutral',
  issued: 'blue',
  sent: 'purple',
  accepted: 'success',
  superseded: 'warning',
};

/** Allowed forward transitions from each status. Terminal states map to []. */
const ALLOWED_TRANSITIONS: Record<DocumentLegalStatus, DocumentLegalStatus[]> = {
  draft: ['issued'],
  issued: ['sent'],
  sent: ['accepted'],
  accepted: [],
  superseded: [],
};

const ACCEPTANCE_METHODS: DocumentAcceptanceMethod[] = [
  'email_reply',
  'portal_click',
  'signed_document',
  'verbal_confirmed',
];

function formatDate(iso: string | undefined, locale: Locale): string | null {
  if (!iso) return null;
  return formatQuotationDate(iso, locale);
}

interface QuotationLegalStatusFormProps {
  quotationId: string;
  revision: RevisionProof;
  actorScope: string;
  currentStatus: DocumentLegalStatusInfo;
  canEdit: boolean;
  locale: Locale;
  copy: Copy;
}

export function QuotationLegalStatusForm({
  quotationId,
  revision,
  actorScope,
  currentStatus,
  canEdit,
  locale,
  copy,
}: QuotationLegalStatusFormProps) {
  const router = useRouter();
  const marker = 'quotation-legal-status:' + actorScope + ':' + quotationId;
  const lock = useRef(false);
  const [unknown, setUnknown] = useState(true);
  useEffect(() => { try { setUnknown(sessionStorage.getItem(marker) !== null); } catch { setUnknown(true); } }, [marker]);
  const unknownCopy = { en: 'Result unconfirmed. Refresh to read current state; ask an administrator to reconcile before another change.', ru: 'Результат не подтверждён. Обновите страницу для чтения состояния; перед новым изменением нужна сверка администратором.', he: 'התוצאה לא אושרה. רעננו לקריאת המצב; נדרש בירור מנהל לפני שינוי נוסף.' }[locale];
  const current = currentStatus.documentStatusLegal;
  // BUG-104: defensive ?? [] — legacy data may carry a documentStatusLegal
  // value that isn't a key in ALLOWED_TRANSITIONS, which would otherwise
  // make transitions undefined and crash transitions.map / .length below.
  const transitions = ALLOWED_TRANSITIONS[current] ?? [];

  const [nextStatus, setNextStatus] = useState<DocumentLegalStatus | ''>(
    transitions[0] ?? '',
  );
  const [acceptedBy, setAcceptedBy] = useState('');
  const [acceptanceMethod, setAcceptanceMethod] =
    useState<DocumentAcceptanceMethod>('email_reply');
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);
  const fieldId = useId();
  const nextStatusId = `${fieldId}-next-status`;
  const acceptedById = `${fieldId}-accepted-by`;
  const acceptanceMethodId = `${fieldId}-acceptance-method`;

  const isAcceptedTransition = nextStatus === 'accepted';

  async function handleSubmit() {
    if (!nextStatus || unknown || lock.current) return;
    lock.current = true; setIsPending(true); setError(null);
    const body: Record<string, unknown> = { documentStatusLegal: nextStatus };
    if (isAcceptedTransition) {
      Object.assign(body, revision);
      if (acceptedBy.trim()) body.documentAcceptedBy = acceptedBy.trim();
      body.documentAcceptanceMethod = acceptanceMethod;
    }
    try {
      sessionStorage.setItem(marker, 'pending');
      if (sessionStorage.getItem(marker) !== 'pending') throw new Error();
      const response = await fetch('/api/quotations/' + quotationId + '/document-status', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(40_000),
      });
      const payload = await response.json() as { ok?: boolean };
      if (!response.ok || !payload?.ok) {
        if (response.status >= 500 || [408, 429].includes(response.status)) { setUnknown(true); setError(unknownCopy); }
        else { sessionStorage.removeItem(marker); setError(copy.updateFailed); }
        return;
      }
      sessionStorage.removeItem(marker); router.refresh();
    } catch { setUnknown(true); setError(unknownCopy); }
    finally { lock.current = false; setIsPending(false); }
  }

  return (
    <article dir={getDir(locale)} className="card-surface rounded-card border p-6">
      <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">
        {copy.legalHeading}
      </p>

      {unknown && <p role="status" className="mt-3 text-sm">{unknownCopy} <button type="button" className="underline" onClick={() => window.location.reload()}>{{ en: 'Refresh', ru: 'Обновить', he: 'רענון' }[locale]}</button></p>}
      {/* Current status badge + timestamps */}
      <div className="mt-4 flex flex-col gap-2">
        <StatusBadge
          value={current}
          labelMap={copy}
          variant={LEGAL_STATUS_VARIANT[current]}
        />
        <div className="grid gap-1 text-xs text-text-3">
          {currentStatus.documentIssuedAt ? (
            <p>{copy.issuedAt}: {formatDate(currentStatus.documentIssuedAt, locale)}</p>
          ) : null}
          {currentStatus.documentSentAt ? (
            <p>{copy.sentAt}: {formatDate(currentStatus.documentSentAt, locale)}</p>
          ) : null}
          {currentStatus.documentAcceptedAt ? (
            <p>{copy.acceptedAt}: {formatDate(currentStatus.documentAcceptedAt, locale)}</p>
          ) : null}
          {currentStatus.documentAcceptedBy ? (
            <p>{copy.acceptedBy}: {currentStatus.documentAcceptedBy}</p>
          ) : null}
          {currentStatus.documentAcceptanceMethod ? (
            <p>
              {copy.method}:{' '}
              {acceptanceMethodLabel(currentStatus.documentAcceptanceMethod, copy)}
            </p>
          ) : null}
        </div>
      </div>

      {/* Transition controls — hidden when terminal */}
      {canEdit ? (
        transitions.length > 0 ? (
          <div className="mt-5 grid gap-3">
          <div className="grid gap-2">
            <label
              htmlFor={nextStatusId}
              className="text-xs font-medium text-text-2"
            >
              {copy.moveTo}
            </label>
            <select
              id={nextStatusId}
              value={nextStatus}
              onChange={(e) =>
                setNextStatus(e.target.value as DocumentLegalStatus)
              }
              className="rounded-lg border border-border-2 bg-surface px-4 py-2.5 text-sm text-text-1 focus:outline-none focus:ring-2 focus:ring-accent"
            >
              {transitions.map((s) => (
                <option key={s} value={s}>
                  {copy[s]}
                </option>
              ))}
            </select>
          </div>

          {isAcceptedTransition ? (
            <>
              <div className="grid gap-2">
                <label
                  htmlFor={acceptedById}
                  className="text-xs font-medium text-text-2"
                >
                  {copy.acceptedByField}
                </label>
                <input
                  id={acceptedById}
                  type="text"
                  value={acceptedBy}
                  onChange={(e) => setAcceptedBy(e.target.value)}
                  placeholder={copy.acceptedByPlaceholder}
                  className="rounded-lg border border-border-2 bg-surface px-4 py-2.5 text-sm text-text-1 placeholder:text-text-3 focus:outline-none focus:ring-2 focus:ring-accent"
                />
              </div>
              <div className="grid gap-2">
                <label
                  htmlFor={acceptanceMethodId}
                  className="text-xs font-medium text-text-2"
                >
                  {copy.acceptanceMethod}
                </label>
                <select
                  id={acceptanceMethodId}
                  value={acceptanceMethod}
                  onChange={(e) =>
                    setAcceptanceMethod(
                      e.target.value as DocumentAcceptanceMethod,
                    )
                  }
                  className="rounded-lg border border-border-2 bg-surface px-4 py-2.5 text-sm text-text-1 focus:outline-none focus:ring-2 focus:ring-accent"
                >
                  {ACCEPTANCE_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {acceptanceMethodLabel(m, copy)}
                    </option>
                  ))}
                </select>
              </div>
            </>
          ) : null}

          <button
            type="button"
            disabled={unknown || isPending || !nextStatus}
            onClick={handleSubmit}
            className="w-fit rounded-full bg-accent px-4 py-2 text-sm font-medium text-text-inverse transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isPending ? copy.updating : copy.updateStatus}
          </button>

          {error ? <p className="text-sm text-tone-critical-fg">{error}</p> : null}
          </div>
        ) : (
          <p className="mt-3 text-xs text-text-3">{copy.finalStatus}</p>
        )
      ) : null}
    </article>
  );
}

function acceptanceMethodLabel(
  method: DocumentAcceptanceMethod,
  copy: Copy,
): string {
  if (method === 'email_reply') return copy.methodEmailReply;
  if (method === 'portal_click') return copy.methodPortalClick;
  if (method === 'signed_document') return copy.methodSignedDocument;
  return copy.methodVerbalConfirmed;
}
