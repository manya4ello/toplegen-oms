'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { useLocale } from '@/components/providers';
import { StatusBadge } from '@/components/status-badge';
import { proxyPost, ProxyError } from '@/lib/proxy-api';
import type {
  BalanceEntryListItem,
  BalanceEntryStatus,
  BalanceFollowUpPriority,
  BalanceResolutionOutcome,
  BalanceResolutionReason,
} from '@/lib/domain';

const BALANCE_STATUSES: { value: BalanceEntryStatus; label: string }[] = [
  { value: 'current', label: 'Current' },
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'overdue', label: 'Overdue' },
];

const CANCELLED_OBLIGATION_LABELS = {
  ru: { cancelled: 'Обязательство аннулировано' },
  en: { cancelled: 'Obligation cancelled' },
  he: { cancelled: 'ההתחייבות בוטלה' },
};

const FOLLOW_UP_PRIORITIES: { value: BalanceFollowUpPriority; label: string }[] = [
  { value: 'normal', label: 'Normal' },
  { value: 'attention', label: 'Attention Needed' },
  { value: 'critical', label: 'Critical — Escalate' },
];

const RESOLUTION_OUTCOMES: { value: BalanceResolutionOutcome; label: string }[] = [
  { value: 'paid', label: 'Paid in Full' },
  { value: 'written_off', label: 'Written Off' },
  { value: 'credit_note_pending', label: 'Credit Note Pending' },
  { value: 'rescheduled_agreement', label: 'Rescheduled by Agreement' },
];

const RESOLUTION_REASONS: { value: BalanceResolutionReason; label: string }[] = [
  { value: 'customer_payment_received', label: 'Customer Payment Received' },
  { value: 'supplier_payment_sent', label: 'Supplier Payment Sent' },
  { value: 'commercial_writeoff', label: 'Commercial Write-off' },
  { value: 'credit_note_expected', label: 'Credit Note Expected' },
  { value: 'payment_plan_confirmed', label: 'Payment Plan Confirmed' },
];

type DiscrepancyType =
  | 'amount'
  | 'currency'
  | 'payment_evidence'
  | 'document'
  | 'counterparty'
  | 'other';

const DISCREPANCY_TYPES: Array<{ value: DiscrepancyType; label: string }> = [
  { value: 'amount', label: 'Amount' },
  { value: 'currency', label: 'Currency' },
  { value: 'payment_evidence', label: 'Payment evidence' },
  { value: 'document', label: 'Document' },
  { value: 'counterparty', label: 'Counterparty' },
  { value: 'other', label: 'Other' },
];

export const BALANCE_DISCREPANCY_COPY = {
  ru: {
    heading: 'Расхождения сверки',
    helper: 'Ответственный, подтверждения и решение остаются связанными с балансом.',
    owner: 'Ответственный',
    revision: 'ревизия',
    resolution: 'Решение',
    resolve: 'Закрыть с подтверждением',
    ownerPlaceholder: 'Ответственный за устранение',
    descriptionPlaceholder: 'Что именно не сходится?',
    resolutionPlaceholder: 'Решение о закрытии с выбранным документом',
    open: 'Открыть расхождение',
  },
  en: {
    heading: 'Reconciliation discrepancies',
    helper: 'Keep the owner, evidence and closure decision attached to the balance.',
    owner: 'Owner',
    revision: 'revision',
    resolution: 'Resolution',
    resolve: 'Resolve with evidence',
    ownerPlaceholder: 'Resolution owner',
    descriptionPlaceholder: 'What does not reconcile?',
    resolutionPlaceholder: 'Closure decision using the selected supporting document',
    open: 'Open discrepancy',
  },
  he: {
    heading: 'פערי התאמה',
    helper: 'האחראי, הראיות והחלטת הסגירה נשארים מקושרים ליתרה.',
    owner: 'אחראי',
    revision: 'גרסה',
    resolution: 'פתרון',
    resolve: 'סגירה עם ראיה',
    ownerPlaceholder: 'אחראי לטיפול',
    descriptionPlaceholder: 'מה אינו תואם?',
    resolutionPlaceholder: 'החלטת סגירה עם המסמך התומך שנבחר',
    open: 'פתיחת פער',
  },
};

export function BalanceEntryStatusForm({
  entry,
}: {
  entry: BalanceEntryListItem;
}) {
  const { locale } = useLocale();
  const discrepancyCopy = BALANCE_DISCREPANCY_COPY[locale];
  const router = useRouter();
  const [status, setStatus] = useState<BalanceEntryStatus>(entry.status);
  const [note, setNote] = useState(entry.note);
  const [dueDate, setDueDate] = useState(entry.dueDate);
  const [remainingAmount, setRemainingAmount] = useState(entry.amount);
  const [followUpOwner, setFollowUpOwner] = useState(entry.followUpOwner ?? '');
  const [followUpPriority, setFollowUpPriority] =
    useState<BalanceFollowUpPriority>(entry.followUpPriority ?? 'normal');
  const [nextFollowUpAt, setNextFollowUpAt] = useState(
    entry.nextFollowUpAt ?? '',
  );
  const [resolutionOutcome, setResolutionOutcome] =
    useState<BalanceResolutionOutcome>(entry.resolutionOutcome ?? 'paid');
  const [resolutionReason, setResolutionReason] =
    useState<BalanceResolutionReason>(
      entry.resolutionReason ?? 'customer_payment_received',
    );
  const [resolutionDocumentId, setResolutionDocumentId] = useState(
    entry.resolutionDocumentId ?? '',
  );
  const [discrepancyType, setDiscrepancyType] =
    useState<DiscrepancyType>('amount');
  const [discrepancyDescription, setDiscrepancyDescription] = useState('');
  const [discrepancyOwner, setDiscrepancyOwner] = useState(
    entry.followUpOwner ?? '',
  );
  const [discrepancyResolution, setDiscrepancyResolution] = useState('');
  const [discrepancies, setDiscrepancies] = useState(
    entry.discrepancies ?? [],
  );
  const [entryRevision, setEntryRevision] = useState(entry.revision ?? 0);
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);
  const [showSettleConfirm, setShowSettleConfirm] = useState(false);
  const operationKeys = useRef(new Map<string, string>());

  if (entry.status === 'cancelled') {
    return (
      <StatusBadge value={entry.status} labelMap={CANCELLED_OBLIGATION_LABELS[locale]} variant="neutral" />
    );
  }

  const outcomeLabel = RESOLUTION_OUTCOMES.find((o) => o.value === resolutionOutcome)?.label ?? resolutionOutcome;

  async function postAction(path: string, body: Record<string, unknown>) {
    setIsPending(true);
    setError(null);
    const payload = { ...body, expectedRevision: entryRevision };
    const fingerprint = `${path}:${JSON.stringify(payload)}`;
    const operationKey =
      operationKeys.current.get(fingerprint) ?? crypto.randomUUID();
    operationKeys.current.set(fingerprint, operationKey);

    try {
      const result = await proxyPost<{
        ok: boolean;
        data?: { entry?: BalanceEntryListItem };
      }>(path, payload, { idempotencyKey: operationKey });
      operationKeys.current.delete(fingerprint);
      if (result.data?.entry) {
        setEntryRevision(result.data.entry.revision ?? entryRevision);
        setDiscrepancies(result.data.entry.discrepancies ?? []);
      }
      if (path.endsWith('/discrepancies')) {
        setDiscrepancyDescription('');
      }
      router.refresh();
    } catch (err) {
      setError(err instanceof ProxyError ? err.message : 'Unable to update balance entry');
    } finally {
      setIsPending(false);
    }
  }

  return (
    <div className="mt-3 grid gap-2">
      <div className="grid gap-2 md:grid-cols-[0.28fr_0.72fr]">
        <select
          value={status}
          onChange={(event) =>
            setStatus(event.target.value as BalanceEntryStatus)
          }
          className="rounded-lg border border-slate-300 px-4 py-3 text-sm"
        >
          {BALANCE_STATUSES.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </select>
        <input
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder="Notes (e.g., payment received, invoice matched, customer called)"
          className="rounded-lg border border-slate-300 px-4 py-3 text-sm"
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={isPending}
          onClick={() => postAction(`/api/balances/${entry.id}/status`, { status, note })}
          className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isPending ? 'Saving...' : 'Update status'}
        </button>
      </div>
      <div className="grid gap-2 md:grid-cols-[0.38fr_0.62fr]">
        <input
          value={dueDate}
          onChange={(event) => setDueDate(event.target.value)}
          placeholder="New due date (YYYY-MM-DD)"
          className="rounded-lg border border-slate-300 px-4 py-3 text-sm"
        />
        <button
          type="button"
          disabled={isPending}
          onClick={() =>
            postAction(`/api/balances/${entry.id}/reschedule`, { dueDate, note })
          }
          className="w-fit rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950 disabled:cursor-not-allowed disabled:opacity-60"
        >
          Reschedule payment
        </button>
      </div>
      <div className="grid gap-2 md:grid-cols-3">
        <input
          value={remainingAmount}
          onChange={(event) => setRemainingAmount(event.target.value)}
          placeholder="Outstanding amount to settle"
          className="rounded-lg border border-slate-300 px-4 py-3 text-sm"
        />
        <select
          value={resolutionOutcome}
          onChange={(event) =>
            setResolutionOutcome(event.target.value as BalanceResolutionOutcome)
          }
          className="rounded-lg border border-slate-300 px-4 py-3 text-sm"
        >
          {RESOLUTION_OUTCOMES.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </select>
        <select
          value={resolutionReason}
          onChange={(event) =>
            setResolutionReason(event.target.value as BalanceResolutionReason)
          }
          className="rounded-lg border border-slate-300 px-4 py-3 text-sm"
        >
          {RESOLUTION_REASONS.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </select>
      </div>
      <div className="grid gap-2 md:grid-cols-[0.58fr_0.42fr]">
        <select
          value={resolutionDocumentId}
          onChange={(event) => setResolutionDocumentId(event.target.value)}
          className="rounded-lg border border-slate-300 px-4 py-3 text-sm"
        >
          <option value="">No supporting document selected</option>
          {entry.resolutionDocuments.map((document) => (
            <option key={document.id} value={document.id}>
              {document.documentNo} · {document.status} · {document.title}
            </option>
          ))}
        </select>
        <ConfirmDialog
          open={showSettleConfirm}
          title="Settle this balance entry?"
          body={`Outcome: ${outcomeLabel}. Outstanding amount: ${remainingAmount}. This will close the entry and record the resolution.`}
          confirmLabel="Settle"
          cancelLabel="Cancel"
          onConfirm={() => {
            setShowSettleConfirm(false);
            void postAction(`/api/balances/${entry.id}/settle`, {
              remainingAmount,
              outcome: resolutionOutcome,
              reason: resolutionReason,
              resolutionDocumentId: resolutionDocumentId || undefined,
              note,
            });
          }}
          onCancel={() => setShowSettleConfirm(false)}
        />
        <button
          type="button"
          disabled={isPending}
          onClick={() => setShowSettleConfirm(true)}
          className="w-fit rounded-full border border-emerald-300 bg-emerald-50 px-4 py-2 text-sm font-medium text-emerald-900 transition hover:border-emerald-500 disabled:cursor-not-allowed disabled:opacity-60"
        >
          Settle balance
        </button>
      </div>
      {entry.matchingCandidates.length > 0 ? (
        <div className="grid gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-4">
          <p className="font-mono text-xs uppercase tracking-[0.18em] text-amber-900">
            Suggested matches — confirm to reconcile
          </p>
          {entry.matchingCandidates.map((candidate) => (
            <div
              key={candidate.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/80 bg-white/80 px-4 py-3 text-sm text-slate-700"
            >
              <div>
                <p className="font-medium text-slate-950">
                  {candidate.documentNo} · {candidate.entityType}
                </p>
                <p>
                  Match score: {candidate.matchScore} · {candidate.matchReason}
                </p>
              </div>
              <button
                type="button"
                disabled={isPending}
                onClick={() =>
                  postAction(`/api/balances/${entry.id}/confirm-match`, {
                    candidateDocumentId: candidate.id,
                    remainingAmount,
                    outcome: resolutionOutcome,
                    reason: resolutionReason,
                    note,
                  })
                }
                className="rounded-full border border-amber-300 bg-amber-100 px-4 py-2 text-sm font-medium text-amber-950 transition hover:border-amber-500 disabled:cursor-not-allowed disabled:opacity-60"
              >
                Confirm match
              </button>
            </div>
          ))}
        </div>
      ) : null}
      <section className="grid gap-3 rounded-card border border-border-1 bg-surface-2 p-4">
        <div>
          <p className="font-mono text-[11px] uppercase text-text-3">
            {discrepancyCopy.heading}
          </p>
          <p className="mt-1 text-xs text-text-2">
            {discrepancyCopy.helper}
          </p>
        </div>
        {discrepancies.map((discrepancy) => (
          <div
            key={discrepancy.id}
            className="rounded-card border border-border-1 bg-surface p-3 text-xs text-text-2"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-medium text-text-1">
                  {discrepancy.discrepancyType} · {discrepancy.status}
                </p>
                <p className="mt-1 break-words">{discrepancy.description}</p>
                <p className="mt-1 break-words">
                  {discrepancyCopy.owner}: {discrepancy.owner} · {discrepancyCopy.revision} {discrepancy.revision}
                </p>
                {discrepancy.resolution ? (
                  <p className="mt-1 break-words">{discrepancyCopy.resolution}: {discrepancy.resolution}</p>
                ) : null}
              </div>
              {discrepancy.status === 'open' ? (
                <button
                  type="button"
                  disabled={
                    isPending ||
                    !discrepancyResolution.trim() ||
                    !resolutionDocumentId
                  }
                  onClick={() =>
                    postAction(
                      `/api/balances/${entry.id}/discrepancies/${discrepancy.id}/resolve`,
                      {
                        resolution: discrepancyResolution,
                        evidenceDocumentId: resolutionDocumentId,
                        expectedDiscrepancyRevision: discrepancy.revision,
                      },
                    )
                  }
                  className="rounded-input border border-tone-success-bd bg-tone-success-bg px-3 py-2 font-medium text-tone-success-fg disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {discrepancyCopy.resolve}
                </button>
              ) : null}
            </div>
          </div>
        ))}
        <div className="grid gap-2 lg:grid-cols-[0.25fr_0.35fr_0.4fr]">
          <select
            value={discrepancyType}
            onChange={(event) =>
              setDiscrepancyType(event.target.value as DiscrepancyType)
            }
            className="rounded-input border border-border-2 bg-surface px-3 py-2 text-sm text-text-1"
          >
            {DISCREPANCY_TYPES.map((item) => (
              <option key={item.value} value={item.value}>{item.label}</option>
            ))}
          </select>
          <input
            value={discrepancyOwner}
            onChange={(event) => setDiscrepancyOwner(event.target.value)}
            placeholder={discrepancyCopy.ownerPlaceholder}
            className="rounded-input border border-border-2 bg-surface px-3 py-2 text-sm text-text-1"
          />
          <input
            value={discrepancyDescription}
            onChange={(event) => setDiscrepancyDescription(event.target.value)}
            placeholder={discrepancyCopy.descriptionPlaceholder}
            className="rounded-input border border-border-2 bg-surface px-3 py-2 text-sm text-text-1"
          />
        </div>
        <div className="grid gap-2 lg:grid-cols-[1fr_auto]">
          <input
            value={discrepancyResolution}
            onChange={(event) => setDiscrepancyResolution(event.target.value)}
            placeholder={discrepancyCopy.resolutionPlaceholder}
            className="rounded-input border border-border-2 bg-surface px-3 py-2 text-sm text-text-1"
          />
          <button
            type="button"
            disabled={
              isPending ||
              !discrepancyDescription.trim() ||
              !discrepancyOwner.trim()
            }
            onClick={() =>
              postAction(`/api/balances/${entry.id}/discrepancies`, {
                discrepancyType,
                description: discrepancyDescription,
                owner: discrepancyOwner,
              })
            }
            className="rounded-input border border-tone-attention-bd bg-tone-attention-bg px-4 py-2 text-sm font-medium text-tone-attention-fg disabled:cursor-not-allowed disabled:opacity-50"
          >
            {discrepancyCopy.open}
          </button>
        </div>
      </section>
      <div className="grid gap-2 md:grid-cols-[0.38fr_0.24fr_0.38fr]">
        <input
          value={followUpOwner}
          onChange={(event) => setFollowUpOwner(event.target.value)}
          placeholder="Assigned to (name or email)"
          className="rounded-lg border border-slate-300 px-4 py-3 text-sm"
        />
        <select
          value={followUpPriority}
          onChange={(event) =>
            setFollowUpPriority(event.target.value as BalanceFollowUpPriority)
          }
          className="rounded-lg border border-slate-300 px-4 py-3 text-sm"
        >
          {FOLLOW_UP_PRIORITIES.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </select>
        <input
          value={nextFollowUpAt}
          onChange={(event) => setNextFollowUpAt(event.target.value)}
          placeholder="Next follow-up date (YYYY-MM-DD)"
          className="rounded-lg border border-slate-300 px-4 py-3 text-sm"
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={isPending}
          onClick={() =>
            postAction(`/api/balances/${entry.id}/follow-up`, {
              owner: followUpOwner,
              priority: followUpPriority,
              nextFollowUpAt,
              note,
            })
          }
          className="rounded-full border border-sky-300 bg-sky-50 px-4 py-2 text-sm font-medium text-sky-900 transition hover:border-sky-500 disabled:cursor-not-allowed disabled:opacity-60"
        >
          Assign follow-up
        </button>
      </div>
      {entry.decisionSummary ? (
        <p className="text-xs leading-5 text-slate-500">
          Decision summary: {entry.decisionSummary}
        </p>
      ) : null}
      {entry.recommendedNextAction ? (
        <p className="text-xs leading-5 text-slate-500">
          Recommended action: {entry.recommendedNextAction}
        </p>
      ) : null}
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
    </div>
  );
}
