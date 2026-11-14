import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type {
  BalanceAdjustmentsResponse,
  BalancesWorkspace,
  BalanceEntryListItem,
  CompanyListItem,
  LiquidityPicture,
  VatRecoveryPicture,
} from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { StatusBadge } from '@/components/status-badge';
import { RECONCILIATION_STATE_LABEL, RESOLUTION_OUTCOME_LABEL } from '@/lib/labels';
import { BalanceEntryStatusForm } from './balance-entry-status-form';
import { getServerLocale } from '@/lib/server-locale';
import { FinanceStatePanel } from './finance-state-panel';
import { BalanceAdjustmentsPanel } from './balance-adjustments-panel';
import { Error403 } from '@/components/error-page';
import { formatIlsEquivalent } from '@/lib/finance-presentation';

export const metadata = { title: 'Balances | Toplegen' };

type KpiTone = 'neutral' | 'success' | 'attention' | 'critical';
type CurrencyLine = BalancesWorkspace['summary']['arByCurrency'][number];

const panelClass =
  'rounded-card border border-border-1 bg-surface p-6 text-text-1 shadow-flat';
const eyebrowClass = 'font-mono text-xs uppercase text-text-3';
const secondaryButtonClass =
  'inline-flex min-h-8 items-center justify-center rounded-input border border-border-2 bg-surface px-4 py-2 text-sm font-medium text-text-2 transition hover:border-text-1 hover:text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border';
const primaryButtonClass =
  'inline-flex min-h-8 items-center justify-center rounded-input border border-accent bg-accent px-4 py-2 text-sm font-medium text-text-inverse transition hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border';

const toneTextClass: Record<Exclude<KpiTone, 'neutral'>, string> = {
  success: 'text-tone-success-fg',
  attention: 'text-tone-attention-fg',
  critical: 'text-tone-critical-fg',
};

const kpiToneClass: Record<KpiTone, { card: string; label: string; value: string }> = {
  neutral: {
    card: 'border-border-1 bg-surface',
    label: 'text-text-3',
    value: 'text-text-1',
  },
  success: {
    card: 'border-tone-success-bd bg-tone-success-bg',
    label: 'text-tone-success-fg',
    value: 'text-tone-success-fg',
  },
  attention: {
    card: 'border-tone-attention-bd bg-tone-attention-bg',
    label: 'text-tone-attention-fg',
    value: 'text-tone-attention-fg',
  },
  critical: {
    card: 'border-tone-critical-bd bg-tone-critical-bg',
    label: 'text-tone-critical-fg',
    value: 'text-tone-critical-fg',
  },
};

function KpiCard({
  label,
  value,
  tone = 'neutral',
}: {
  label: string;
  value: number | string;
  tone?: KpiTone;
}) {
  const classes = kpiToneClass[tone];
  const displayValue = typeof value === 'number' ? value.toLocaleString('en-US') : value;

  return (
    <article className={`min-w-0 rounded-card border p-4 shadow-flat ${classes.card}`}>
      <p className={`break-words font-mono text-[11px] uppercase ${classes.label}`}>{label}</p>
      <p className={`mt-2 break-words text-2xl font-semibold tnum ${classes.value}`}>
        {displayValue}
      </p>
    </article>
  );
}

function AmountSummaryCard({
  label,
  amount,
  note,
  emptyNote,
  lines,
  tone,
}: {
  label: string;
  amount: string;
  note: string;
  /** Shown instead of `note` when the roll-up has no source rows behind it, so
   *  an empty balance store is not read as "nothing is owed" (BUG-193). */
  emptyNote?: string;
  lines?: CurrencyLine[];
  tone: Exclude<KpiTone, 'neutral'>;
}) {
  const isEmpty = !lines || lines.length === 0;
  return (
    <article className="min-w-0 rounded-card border border-border-1 bg-surface p-5 text-text-1 shadow-flat">
      <p className={`break-words font-mono text-xs uppercase ${toneTextClass[tone]}`}>{label}</p>
      <p className={`mt-3 break-words text-2xl font-semibold tnum ${toneTextClass[tone]}`}>{amount}</p>
      <p className="mt-1 break-words text-xs text-text-3">{isEmpty && emptyNote ? emptyNote : note}</p>
      {lines && lines.length > 0 ? (
        <div className="mt-3 grid gap-1 border-t border-border-1 pt-3">
          {lines.map((line) => (
            <div key={line.currency} className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-text-2">
              <span className="font-mono font-medium text-text-1">{line.currency}</span>
              <span className="break-words text-end tnum">
                {line.native.toLocaleString('en-US')} → {line.ils.toLocaleString('en-US')} ILS
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </article>
  );
}

function BalanceCard({
  entry,
  tone,
  labels,
}: {
  entry: BalanceEntryListItem;
  tone: 'overdue' | 'neutral';
  labels: {
    assignedTo: string;
    priority: string;
    nextFollowUp: string;
    linkedEvidence: string;
    matchingCandidates: string;
    reconciliationTrail: string;
    supportingDoc: string;
    decision: string;
    dueDate: string;
    lastAction: string;
    flags: string;
  };
}) {
  const isOverdue = tone === 'overdue';
  const wrapperClass =
    `overflow-hidden rounded-card border bg-surface px-4 py-3 text-sm shadow-flat ${
      isOverdue ? 'border-tone-critical-bd' : 'border-border-1'
    }`;
  const titleClass = `break-words font-medium ${
    isOverdue ? 'text-tone-critical-fg' : 'text-text-1'
  }`;
  const historyClass =
    'mt-2 overflow-hidden rounded-card border border-border-1 bg-surface-2 px-3 py-3 text-text-2';

  return (
    <div className={wrapperClass}>
      <p className={titleClass}>
        {isOverdue ? entry.companyName : entry.referenceNo}
      </p>
      <p className="break-words text-text-2">
        {isOverdue
          ? `${entry.referenceNo} | ${entry.amount}`
          : `${entry.companyName} | ${entry.amount}`}
      </p>
      <p className="break-words text-text-2">{isOverdue ? `${labels.dueDate}: ${new Date(entry.dueDate).toLocaleDateString('en-GB')}` : entry.note}</p>
      <p className="break-words text-text-2">
        {labels.assignedTo}: {entry.followUpOwner ?? '—'} ·{' '}
        {labels.priority}: {entry.followUpPriority ?? '—'} ·{' '}
        {labels.nextFollowUp}: {entry.nextFollowUpAt ?? '—'}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge value={entry.reconciliationState} labelMap={RECONCILIATION_STATE_LABEL} />
        {entry.resolutionOutcome ? <StatusBadge value={entry.resolutionOutcome} labelMap={RESOLUTION_OUTCOME_LABEL} /> : null}
        <span className="break-words text-xs text-text-3">{entry.resolutionReason ?? '—'}</span>
      </div>
      {entry.resolutionDocumentNo ? (
        <p className="break-words text-text-2">{labels.supportingDoc}: {entry.resolutionDocumentNo}</p>
      ) : null}
      {entry.decisionSummary ? <p className="break-words text-text-2">{labels.decision}: {entry.decisionSummary}</p> : null}
      {entry.recommendedNextAction ? <p className="break-words text-text-2">{entry.recommendedNextAction}</p> : null}
      {entry.reconciliationFlags.length > 0 ? (
        <p className="break-words text-text-2">{labels.flags}: {entry.reconciliationFlags.join(', ')}</p>
      ) : null}
      {entry.resolutionDocuments.length > 0 ? (
        <div className="mt-2 rounded-card border border-border-1 bg-surface-2 px-3 py-3 text-xs text-text-2">
          <p className="font-mono uppercase text-text-3">
            {labels.linkedEvidence}
          </p>
          <div className="mt-2 grid gap-1">
            {entry.resolutionDocuments.map((document) => (
              <div key={document.id} className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="break-words">{document.documentNo}</span>
                <StatusBadge value={document.status} />
                <span className="min-w-0 break-words">{document.title}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
      {entry.matchingCandidates.length > 0 ? (
        <div className="mt-2 rounded-card border border-tone-attention-bd bg-tone-attention-bg px-3 py-3 text-xs text-tone-attention-fg">
          <p className="font-mono uppercase">
            {labels.matchingCandidates}
          </p>
          <div className="mt-2 grid gap-1">
            {entry.matchingCandidates.map((document) => (
              <p key={document.id} className="break-words">
                {document.documentNo} | {document.entityType} | score {document.matchScore} |{' '}
                {document.matchReason}
              </p>
            ))}
          </div>
        </div>
      ) : null}
      <p className="break-words text-text-2">
        {labels.lastAction}: {entry.lastActionBy ?? '—'} · {entry.lastActionAt ? new Date(entry.lastActionAt).toLocaleDateString('en-GB') : '—'}
      </p>
      <div className={historyClass}>
        <p className="font-mono text-[11px] uppercase text-text-3">
          {labels.reconciliationTrail}
        </p>
        <div className="mt-2 grid gap-2">
          {entry.reconciliationHistory.slice(0, 3).map((event) => (
            <div key={event.id} className="text-xs text-text-2">
              <p className="break-words font-medium text-text-1">{event.summary}</p>
              <p className="break-words">
                {event.actor} | {new Date(event.at).toLocaleDateString('en-GB')}
              </p>
            </div>
          ))}
        </div>
      </div>
      <BalanceEntryStatusForm entry={entry} />
    </div>
  );
}

export default async function BalancesPage() {
  const token = await getSessionToken();

  if (!token) {
    redirect('/login');
  }

  const { t } = await getServerLocale();
  const p = t.pages.balances;

  let workspace: BalancesWorkspace;
  let liquidity: LiquidityPicture = {
    baseCurrencyCode: 'ILS',
    totalBaseAmount: null,
    state: 'unavailable',
    accounts: [],
    generatedAt: '',
  };
  let vat: VatRecoveryPicture = {
    items: [],
    availableSources: [],
    generatedAt: '',
  };

  try {
    workspace = await apiFetch<BalancesWorkspace>('/balances/workspace', {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      return <Error403 permission="balances.read" />;
    }
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

  const [liquidityResult, vatResult, adjustmentsResult, companiesResult, meResult] =
    await Promise.allSettled([
      apiFetch<LiquidityPicture>('/balances/liquidity', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      apiFetch<VatRecoveryPicture>('/vat-rules/recoveries', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      // FEAT-135: corrections are read separately and rendered beside the
      // roll-up; they deliberately do not enter the workspace summary.
      apiFetch<BalanceAdjustmentsResponse>('/balances/adjustments', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      apiFetch<{ items: CompanyListItem[] }>('/companies?limit=500', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      apiFetch<{ user: { permissions: string[] } }>('/auth/me', {
        headers: { Authorization: `Bearer ${token}` },
      }),
    ]);
  if (liquidityResult.status === 'fulfilled') liquidity = liquidityResult.value;
  if (vatResult.status === 'fulfilled') vat = vatResult.value;
  const adjustments =
    adjustmentsResult.status === 'fulfilled'
      ? adjustmentsResult.value
      : { items: [], totals: [] };
  const adjustmentCompanies =
    companiesResult.status === 'fulfilled' ? companiesResult.value.items : [];
  const canWriteBalances =
    meResult.status === 'fulfilled' &&
    meResult.value.user.permissions.includes('balances.write');
  const liquidityLoadFailed = liquidityResult.status === 'rejected';
  const vatLoadFailed = vatResult.status === 'rejected';

  const cardLabels = {
    assignedTo: p.assignedTo,
    priority: p.priority,
    nextFollowUp: p.nextFollowUp,
    linkedEvidence: p.linkedEvidence,
    matchingCandidates: p.matchingCandidates,
    reconciliationTrail: p.reconciliationTrail,
    supportingDoc: p.supportingDoc,
    decision: p.decision,
    dueDate: p.dueDate,
    lastAction: p.lastAction,
    flags: p.flags,
  };

  return (
    <main className="min-h-screen bg-canvas px-4 py-6 text-text-1 sm:px-6 lg:px-8">
      <section className="mx-auto grid max-w-7xl gap-6">
        <header className={`${panelClass} flex flex-col gap-4 md:flex-row md:items-end md:justify-between`}>
          <div className="min-w-0 space-y-2">
            <p className={eyebrowClass}>{p.eyebrow}</p>
            <h1 className="break-words text-3xl font-semibold">{p.heading}</h1>
            <p className="max-w-2xl break-words text-sm leading-6 text-text-2">{p.subtitle}</p>
          </div>
          <div className="flex gap-2">
            <Link href="/app/reports" className={secondaryButtonClass}>{p.reportsLink}</Link>
          </div>
        </header>

        <section className="grid gap-6 md:grid-cols-3">
          <AmountSummaryCard
            label={p.arLabel}
            amount={formatIlsEquivalent(workspace.summary.totalArIls)}
            note={p.ilsEquivalent}
            emptyNote={p.noAmountsNote}
            lines={workspace.summary.arByCurrency}
            tone="success"
          />
          <AmountSummaryCard
            label={p.apLabel}
            amount={formatIlsEquivalent(workspace.summary.totalApIls)}
            note={p.ilsEquivalent}
            emptyNote={p.noAmountsNote}
            lines={workspace.summary.apByCurrency}
            tone="attention"
          />
          <AmountSummaryCard
            label={p.netPosition}
            amount={`${workspace.summary.netPositionIls >= 0 ? '+' : ''}${workspace.summary.netPositionIls.toLocaleString('en-US')} ILS`}
            note={p.arMinusAp}
            tone={workspace.summary.netPositionIls >= 0 ? 'success' : 'critical'}
          />
        </section>

        <BalanceAdjustmentsPanel
          items={adjustments.items}
          totals={adjustments.totals}
          companies={adjustmentCompanies}
          canWrite={canWriteBalances}
        />

        <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 2xl:grid-cols-10">
          <KpiCard label={p.receivables} value={workspace.summary.receivables} />
          <KpiCard label={p.payables} value={workspace.summary.payables} />
          <KpiCard label={p.advancesIn} value={workspace.summary.advancesReceived} />
          <KpiCard label={p.advancesOut} value={workspace.summary.advancesIssued} />
          <KpiCard label={p.overdue} value={workspace.summary.overdueCount} tone="critical" />
          <KpiCard label={p.followUps} value={workspace.summary.itemsWithFollowUp} />
          <KpiCard label={p.criticalFollowUps} value={workspace.summary.criticalFollowUps} tone="critical" />
          <KpiCard label={p.evidencePending} value={workspace.summary.evidencePendingCount} tone="attention" />
          <KpiCard label={p.readyToResolve} value={workspace.summary.readyForResolutionCount} tone="success" />
          <KpiCard label={p.candidateMatches} value={workspace.summary.candidateMatchCount} />
        </section>

        <FinanceStatePanel
          liquidity={liquidity}
          vat={vat}
          liquidityLoadFailed={liquidityLoadFailed}
          vatLoadFailed={vatLoadFailed}
        />

        <section className="grid gap-6 xl:grid-cols-[0.85fr_1.15fr]">
          <article className={panelClass}>
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className={eyebrowClass}>{p.companySnapshots}</p>
                <p className="mt-2 break-words text-sm text-text-2">{p.noNettingNote}</p>
              </div>
            </div>
            <div className="mt-4 grid gap-4">
              {workspace.companySnapshots.map((company) => (
                <div key={company.companyId} className="overflow-hidden rounded-card border border-border-1 bg-surface-2 px-5 py-5">
                  <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                    <div className="min-w-0">
                      <p className="break-words text-lg font-semibold text-text-1">{company.companyName}</p>
                      <div className="mt-3 grid gap-2 text-sm text-text-2 md:grid-cols-2">
                        <p className="break-words">{p.receivablesLabel}: {company.receivables}</p>
                        <p className="break-words">{p.payablesLabel}: {company.payables}</p>
                        <p className="break-words">{p.advancesLabel}: {company.advances}</p>
                        <p className="break-words">{p.overdueItems}: {company.overdueCount}</p>
                      </div>
                    </div>
                    <Link href={`/app/companies/${company.companyId}`} className={`${primaryButtonClass} w-fit shrink-0`}>{p.openCompany}</Link>
                  </div>
                </div>
              ))}
            </div>
          </article>

          <div className="grid gap-6">
            <article className={panelClass}>
              <p className={eyebrowClass}>{p.pendingFollowUps}</p>
              <div className="mt-4 grid gap-3 text-sm text-text-2">
                {workspace.followUpQueue.map((item) => (
                  <div key={item.id} className="overflow-hidden rounded-card border border-border-1 bg-surface-2 px-4 py-3">
                    <p className="break-words font-medium text-text-1">{item.referenceNo}</p>
                    <p className="break-words">{item.companyName} · {item.amount}</p>
                    <p className="break-words">
                      {p.assignedTo}: {item.followUpOwner ?? p.notAssigned} · {p.priority}: {item.followUpPriority ?? '—'} · {p.nextFollowUp}: {item.nextFollowUpAt ?? '—'}
                    </p>
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <StatusBadge value={item.reconciliationState} labelMap={RECONCILIATION_STATE_LABEL} />
                      {item.resolutionDocumentNo ? <span className="break-words">{p.doc}: {item.resolutionDocumentNo}</span> : null}
                    </div>
                    {item.decisionSummary ? <p className="break-words">{p.decision}: {item.decisionSummary}</p> : null}
                    {item.recommendedNextAction ? <p className="break-words">{item.recommendedNextAction}</p> : null}
                    {item.reconciliationFlags.length > 0 ? <p className="break-words">{p.flags}: {item.reconciliationFlags.join(', ')}</p> : null}
                    {item.matchingCandidates.length > 0 ? <p className="break-words text-tone-attention-fg">{item.matchingCandidates.length} {p.matchCandidates}</p> : null}
                    <BalanceEntryStatusForm entry={item} />
                  </div>
                ))}
              </div>
            </article>
            <article className={panelClass}>
              <p className={eyebrowClass}>{p.overduePayments}</p>
              <div className="mt-4 grid gap-3">
                {workspace.overdueItems.map((item) => <BalanceCard key={item.id} entry={item} tone="overdue" labels={cardLabels} />)}
              </div>
            </article>
            <article className={panelClass}>
              <p className={eyebrowClass}>{p.goodsPendingReceipt}</p>
              <div className="mt-4 grid gap-3">
                {workspace.goodsObligations.map((item) => <BalanceCard key={item.id} entry={item} tone="neutral" labels={cardLabels} />)}
              </div>
            </article>
          </div>
        </section>
      </section>
    </main>
  );
}
