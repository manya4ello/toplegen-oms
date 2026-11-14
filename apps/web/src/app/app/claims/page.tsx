import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type { ClaimsWorkspace } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { SavedViews } from '@/components/saved-views';
import { getServerLocale } from '@/lib/server-locale';
import { CreateClaimButton } from './create-claim-button';
import { RouteEmptyState } from '@/components/empty-state';
import { ClaimsTable } from './claims-table';

export const metadata = { title: 'Claims | Toplegen' };

export default async function ClaimsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const { t, locale } = await getServerLocale();
  const p = t.pages.claims;

  const { q } = await searchParams;
  const queryString = q ? `?q=${encodeURIComponent(q)}` : '';

  let workspace: ClaimsWorkspace;
  try {
    workspace = await apiFetch<ClaimsWorkspace>(`/claims${queryString}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

  const { summary, items } = workspace;

  return (
    <main className="min-h-screen px-6 py-6" style={{ background: 'var(--bg-canvas)', color: 'var(--text-1)' }}>
      <section className="mx-auto flex max-w-[1400px] flex-col gap-5">
        <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.22em]" style={{ color: 'var(--text-3)' }}>
              {p.eyebrow}
            </p>
            <h1 className="mt-1 text-3xl font-semibold tracking-tight" style={{ color: 'var(--text-1)' }}>
              {p.heading}
            </h1>
            <p className="mt-1 max-w-2xl text-sm" style={{ color: 'var(--text-3)' }}>{p.subtitle}</p>
          </div>
        </header>

        {/* Summary tiles */}
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <SummaryTile label={p.summaryTotal} value={summary.total} tone="neutral" />
          <SummaryTile label={p.summaryOpen} value={summary.open} tone="info" />
          <SummaryTile label={p.summaryUnderReview} value={summary.underReview} tone="attention" />
          <SummaryTile label={p.summaryOverdue} value={summary.overdue} tone={summary.overdue > 0 ? 'critical' : 'neutral'} />
        </div>

        <SavedViews entityType="claims" basePath="/app/claims" />

        <ClaimsTable
          rows={items}
          searchValue={q}
          primaryAction={<CreateClaimButton />}
          empty={<RouteEmptyState route="claims" />}
          emptyFiltered={<span className="text-sm">{p.noClaims}</span>}
          labels={{
            copy: p,
            locale,
            statusHeader: t.common.status,
            totalLabel: t.common.total,
            due: p.due,
            owner: p.owner,
            overdueTag: p.overdueTag,
            searchPlaceholder: p.searchPlaceholder,
            typeLabels: {
              from_customer: p.typeFromCustomer,
              to_supplier: p.typeToSupplier,
            },
            causeLabels: {
              defect: p.causeDefect,
              short_delivery: p.causeShortDelivery,
              wrong_item: p.causeWrongItem,
              quality: p.causeQuality,
              delay: p.causeDelay,
              other: p.causeOther,
            },
          }}
        />
      </section>
    </main>
  );
}

function SummaryTile({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone: 'neutral' | 'info' | 'attention' | 'critical';
}) {
  return (
    <div
      className="rounded-lg p-4"
      style={{
        background: 'var(--bg-surface)',
        border: '1px solid var(--border-1)',
        borderTop: `2px solid var(--tone-${tone}-fg)`,
      }}
    >
      <p className="font-mono text-[10px] uppercase tracking-[0.18em]" style={{ color: 'var(--text-3)' }}>{label}</p>
      <p
        className="mt-1 text-2xl font-semibold tracking-tight tabular-nums"
        style={{ color: tone === 'neutral' ? 'var(--text-1)' : `var(--tone-${tone}-fg)` }}
      >
        {value}
      </p>
    </div>
  );
}
