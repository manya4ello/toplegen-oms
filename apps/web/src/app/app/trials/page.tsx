import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type { TrialCasesWorkspace } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { SavedViews } from '@/components/saved-views';
import { getServerLocale } from '@/lib/server-locale';
import { CreateTrialButton } from './create-trial-button';
import { RouteEmptyState } from '@/components/empty-state';
import { TrialsTable } from './trials-table';

export const metadata = { title: 'Trials | Toplegen' };

export default async function TrialsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const { t, locale } = await getServerLocale();
  const p = t.pages.trials;

  const { q } = await searchParams;
  const queryString = q ? `?q=${encodeURIComponent(q)}` : '';

  let workspace: TrialCasesWorkspace;
  try {
    workspace = await apiFetch<TrialCasesWorkspace>(`/trials${queryString}`, {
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

        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <SummaryTile label={p.summaryTotal} value={summary.total} tone="neutral" />
          <SummaryTile label={p.summaryOpen} value={summary.open} tone="info" />
          <SummaryTile label={p.summaryAwaitingReport} value={summary.awaitingReport} tone="attention" />
          <SummaryTile label={p.summaryOverdue} value={summary.overdue} tone={summary.overdue > 0 ? 'critical' : 'neutral'} />
        </div>

        <SavedViews entityType="trials" basePath="/app/trials" />

        <TrialsTable
          rows={items}
          searchValue={q}
          primaryAction={<CreateTrialButton />}
          empty={<RouteEmptyState route="trials" />}
          emptyFiltered={<span className="text-sm">{p.noCases}</span>}
          labels={{
            copy: p,
            locale,
            statusHeader: t.common.status,
            totalLabel: t.common.total,
            items: p.items,
            issued: p.issued,
            due: p.due,
            owner: p.owner,
            overdueTag: p.overdueTag,
            searchPlaceholder: p.searchPlaceholder,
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
