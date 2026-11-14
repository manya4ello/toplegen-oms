import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type { RfqListItem } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { StatusChips } from '@/components/status-chips';
import { SavedViews } from '@/components/saved-views';
import { RouteEmptyState } from '@/components/empty-state';
import { getServerLocale } from '@/lib/server-locale';
import { CreateRfqButton } from './create-rfq-button';
import { RfqsKanban } from './rfqs-kanban';
import { RfqsTable } from './rfqs-table';

export const metadata = { title: 'RFQs | Toplegen' };

const LIMIT = 50;

interface RfqsResponse {
  items: RfqListItem[];
  total: number;
  limit: number;
  offset: number;
}

export default async function RfqsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; status?: string; page?: string; view?: string }>;
}) {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const { t } = await getServerLocale();
  const p = t.pages.rfqs;
  const statusLabels = p.statuses as Record<string, string>;
  const STATUS_OPTIONS = Object.entries(statusLabels).map(([value, label]) => ({ value, label }));

  const { q, status, page, view } = await searchParams;
  const isBoard = view === 'board';
  const currentPage = Math.max(1, parseInt(page ?? '1', 10) || 1);
  const offset = (currentPage - 1) * LIMIT;

  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (status && !isBoard) params.set('status', status);  // status filter doesn't apply to board view (board shows all statuses as columns)
  params.set('limit', String(isBoard ? 500 : LIMIT));    // bump limit for board view to show whole pipeline
  params.set('offset', String(isBoard ? 0 : offset));

  let rfqs: RfqsResponse;
  try {
    rfqs = await apiFetch<RfqsResponse>(`/rfqs?${params.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

  const emptyFilteredText = status
    ? p.noRfqsWithStatus.replace('{status}', statusLabels[status] ?? status)
    : p.noRfqs;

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
            <p className="mt-1 text-sm" style={{ color: 'var(--text-3)' }}>{p.subtitle}</p>
          </div>
          {/* List | Board toggle (FEAT-077) */}
          <div
            className="inline-flex items-center rounded-md p-0.5"
            style={{ background: 'var(--bg-surface-2)', border: '1px solid var(--border-1)' }}
          >
            {[
              { id: 'list',  label: 'List',  href: buildViewHref(q, status, undefined) },
              { id: 'board', label: 'Board', href: buildViewHref(q, undefined, 'board') },
            ].map((tab) => {
              const active = (isBoard ? 'board' : 'list') === tab.id;
              return (
                <Link
                  key={tab.id}
                  href={tab.href}
                  scroll={false}
                  className="h-7 px-3 text-[12px] font-medium rounded inline-flex items-center"
                  style={{
                    background: active ? 'var(--bg-surface)' : 'transparent',
                    color: active ? 'var(--text-1)' : 'var(--text-3)',
                    boxShadow: active ? 'var(--shadow-1)' : undefined,
                  }}
                >
                  {tab.label}
                </Link>
              );
            })}
          </div>
        </header>

        {/* Saved views (FEAT-082) — user-named filter+sort combinations as tabs.
            Hidden in board view since the board shows all statuses at once. */}
        {!isBoard && <SavedViews entityType="rfqs" basePath="/app/rfqs" />}

        {/* Quick status filter chips — only meaningful in list view. */}
        {!isBoard && (
          <StatusChips basePath="/app/rfqs" q={q} current={status} options={STATUS_OPTIONS} />
        )}

        {isBoard ? (
          <RfqsKanban rfqs={rfqs.items} statusLabels={statusLabels} />
        ) : (
          <RfqsTable
            rows={rfqs.items}
            total={rfqs.total}
            limit={rfqs.limit}
            offset={rfqs.offset}
            searchValue={q}
            primaryAction={<CreateRfqButton />}
            empty={<RouteEmptyState route="rfqs" />}
            emptyFiltered={<span className="text-sm">{emptyFilteredText}</span>}
            labels={{
              statusHeader: t.common.status,
              totalLabel: t.common.total,
              date: t.common.date,
              lines: p.lines,
              owner: p.owner,
              searchPlaceholder: p.searchPlaceholder,
              statusLabels,
            }}
          />
        )}
      </section>
    </main>
  );
}

function buildViewHref(q: string | undefined, status: string | undefined, view: string | undefined) {
  const u = new URLSearchParams();
  if (q) u.set('q', q);
  if (status) u.set('status', status);
  if (view) u.set('view', view);
  const qs = u.toString();
  return qs ? `/app/rfqs?${qs}` : '/app/rfqs';
}
