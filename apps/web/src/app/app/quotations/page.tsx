import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type { QuotationListItem } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { StatusChips } from '@/components/status-chips';
import { SavedViews } from '@/components/saved-views';
import { QUOTATION_STATUS_LABEL } from '@/lib/labels';
import { getServerLocale } from '@/lib/server-locale';
import { CreateQuotationButton } from './create-quotation-button';
import { RouteEmptyState } from '@/components/empty-state';
import { QuotationsTable } from './quotations-table';

export const metadata = { title: 'Quotations | Toplegen' };

const STATUS_OPTIONS = Object.entries(QUOTATION_STATUS_LABEL).map(([value, label]) => ({ value, label }));
const LIMIT = 50;

interface QuotationsResponse {
  items: QuotationListItem[];
  total: number;
  limit: number;
  offset: number;
}

export default async function QuotationsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; status?: string; page?: string }>;
}) {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const { t } = await getServerLocale();
  const p = t.pages.quotations;

  const { q, status, page } = await searchParams;
  const currentPage = Math.max(1, parseInt(page ?? '1', 10) || 1);
  const offset = (currentPage - 1) * LIMIT;

  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (status) params.set('status', status);
  params.set('limit', String(LIMIT));
  params.set('offset', String(offset));

  let quotations: QuotationsResponse;
  try {
    quotations = await apiFetch<QuotationsResponse>(`/quotations?${params.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    // BUG-161: only a real 404 is "not found"; a 500/timeout/deploy blip must
    // surface in the error boundary (with retry), not masquerade as "Not found".
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

  const emptyFilteredText = status
    ? p.noQuotationsWithStatus.replace('{status}', QUOTATION_STATUS_LABEL[status] ?? status)
    : p.noQuotations;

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
        </header>

        <SavedViews entityType="quotations" basePath="/app/quotations" />
        <StatusChips basePath="/app/quotations" q={q} current={status} options={STATUS_OPTIONS} />

        <QuotationsTable
          rows={quotations.items}
          total={quotations.total}
          limit={quotations.limit}
          offset={quotations.offset}
          searchValue={q}
          primaryAction={<CreateQuotationButton />}
          empty={<RouteEmptyState route="quotations" />}
          emptyFiltered={<span className="text-sm">{emptyFilteredText}</span>}
          labels={{
            statusHeader: t.common.status,
            totalLabel: t.common.total,
            validUntilHeader: p.validUntil,
            rfqPrefix: p.rfq,
            searchPlaceholder: p.searchPlaceholder,
          }}
        />
      </section>
    </main>
  );
}
