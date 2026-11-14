import { notFound, redirect } from 'next/navigation';
import Link from 'next/link';
import { ApiError, apiFetch } from '@/lib/api';
import type { SalesOrderListItem } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { StatusChips } from '@/components/status-chips';
import { SavedViews } from '@/components/saved-views';
import { SALES_ORDER_STATUS_LABEL } from '@/lib/labels';
import { getServerLocale } from '@/lib/server-locale';
import { CreateSalesOrderButton } from './create-sales-order-button';
import { RouteEmptyState } from '@/components/empty-state';
import { SalesOrdersTable } from './sales-orders-table';
import { SALES_ORDER_DRAFT_COPY, type SalesOrderWorkSummary } from '@/lib/sales-order-draft-copy';

export const metadata = { title: 'Sales Orders | Toplegen' };

const STATUS_OPTIONS = Object.entries(SALES_ORDER_STATUS_LABEL).map(([value, label]) => ({ value, label }));
const LIMIT = 50;

interface SalesOrdersResponse {
  items: SalesOrderListItem[];
  total: number;
  limit: number;
  offset: number;
  summary?: SalesOrderWorkSummary;
}

interface TenantCurrencyProfile {
  tenant: {
    defaultCurrency: string;
    activeCurrencies: string[];
  };
}

export default async function SalesOrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; status?: string; page?: string }>;
}) {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const { t, locale } = await getServerLocale();
  const draftCopy = SALES_ORDER_DRAFT_COPY[locale];
  const p = t.pages.salesOrders;

  const { q, status, page } = await searchParams;
  const currentPage = Math.max(1, parseInt(page ?? '1', 10) || 1);
  const offset = (currentPage - 1) * LIMIT;

  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (status) params.set('status', status);
  params.set('limit', String(LIMIT));
  params.set('offset', String(offset));

  const [ordersResult, currencyResult] = await Promise.allSettled([
    apiFetch<SalesOrdersResponse>(`/sales-orders?${params.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    }),
    apiFetch<TenantCurrencyProfile>('/tenants/me', {
      headers: { Authorization: `Bearer ${token}` },
    }),
  ]);
  if (ordersResult.status === 'rejected') {
    const error = ordersResult.reason;
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  if (currencyResult.status === 'rejected') throw currencyResult.reason;
  const orders = ordersResult.value;
  const currencyProfile = currencyResult.value;

  const displayStatus = status === 'open' ? draftCopy.open : status === 'draft_overdue' ? draftCopy.overdue : SALES_ORDER_STATUS_LABEL[status ?? ''] ?? status;
  const statusHref = (value: string) => `/app/sales-orders?${new URLSearchParams({ status: value, ...(q ? { q } : {}) }).toString()}`;
  const emptyFilteredText = status
    ? p.noOrdersWithStatus.replace('{status}', displayStatus ?? status)
    : p.noOrders;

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

        <SavedViews entityType="sales-orders" basePath="/app/sales-orders" />
        <nav aria-label={p.heading} className="flex flex-wrap items-center gap-3 rounded-input border border-border-1 bg-surface p-3 text-sm">
          <Link href={statusHref('open')} aria-current={status === 'open' ? 'page' : undefined} className="font-medium text-accent hover:underline">{draftCopy.open}{orders.summary ? ` · ${orders.summary.open}` : ''}</Link>
          <Link href={statusHref('draft')} aria-current={status === 'draft' ? 'page' : undefined} className="font-medium text-accent hover:underline">{draftCopy.drafts}{orders.summary ? ` · ${orders.summary.drafts}` : ''}</Link>
          <Link href={statusHref('draft_overdue')} aria-current={status === 'draft_overdue' ? 'page' : undefined} className="font-medium text-accent hover:underline">{draftCopy.overdue}{orders.summary ? ` · ${orders.summary.overdueDrafts}` : ''}</Link>
        </nav>
        {status === 'draft' || status === 'draft_overdue' ? <p className="text-sm text-text-2">{draftCopy.review}</p> : null}
        <StatusChips basePath="/app/sales-orders" q={q} current={status} options={STATUS_OPTIONS} />

        <SalesOrdersTable
          rows={orders.items}
          total={orders.total}
          limit={orders.limit}
          offset={orders.offset}
          searchValue={q}
          primaryAction={
            <div className="flex flex-wrap items-center gap-2">
              <CreateSalesOrderButton
                defaultCurrency={currencyProfile.tenant.defaultCurrency}
                activeCurrencies={currencyProfile.tenant.activeCurrencies}
              />
              <Link
                href="/app/sales-orders/customer-po-import"
                className="inline-flex min-h-10 items-center rounded-full border border-border-1 px-4 py-2 text-sm font-semibold text-text-2 transition hover:border-text-1 hover:text-text-1"
              >
                {p.customerPoImport.launch}
              </Link>
            </div>
          }
          empty={<RouteEmptyState route="salesOrders" />}
          emptyFiltered={<span className="text-sm">{emptyFilteredText}</span>}
          labels={{
            statusHeader: t.common.status,
            totalLabel: t.common.total,
            promisedDateHeader: p.promisedDate,
            quotePrefix: p.quote,
            searchPlaceholder: p.searchPlaceholder,
          }}
        />
      </section>
    </main>
  );
}
