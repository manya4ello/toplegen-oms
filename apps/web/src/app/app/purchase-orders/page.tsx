import { intakeCopy } from '@/lib/external-intake-copy';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type { PurchaseOrderListItem } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { StatusChips } from '@/components/status-chips';
import { SavedViews } from '@/components/saved-views';
import { PURCHASE_ORDER_STATUS_LABEL } from '@/lib/labels';
import { getServerLocale } from '@/lib/server-locale';
import { PurchaseOrdersTable } from './purchase-orders-table';

export const metadata = { title: 'Purchase Orders | Toplegen' };

const STATUS_OPTIONS = Object.entries(PURCHASE_ORDER_STATUS_LABEL).map(([value, label]) => ({ value, label }));

interface PurchaseOrdersResponse {
  items: PurchaseOrderListItem[];
}

export default async function PurchaseOrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; status?: string }>;
}) {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const { locale, t } = await getServerLocale();
  const p = t.pages.purchaseOrders;

  const { q, status } = await searchParams;
  const queryString = q ? `?q=${encodeURIComponent(q)}` : '';

  let purchaseOrders: PurchaseOrdersResponse;

  try {
    purchaseOrders = await apiFetch<PurchaseOrdersResponse>(
      `/purchase-orders${queryString}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

  const filtered = status
    ? purchaseOrders.items.filter((po) => po.status === status)
    : purchaseOrders.items;

  const emptyFilteredText = status
    ? p.noPurchaseOrdersWithStatus.replace('{status}', PURCHASE_ORDER_STATUS_LABEL[status] ?? status)
    : p.noPurchaseOrders;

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
          <Link href="/app/purchase-orders/external-document-import" className="rounded-input border border-border-2 bg-surface px-3 py-2 text-sm text-text-1 focus-visible:outline-2 focus-visible:outline-accent">{intakeCopy(locale)('import')}</Link>
        </header>

        <SavedViews entityType="purchase-orders" basePath="/app/purchase-orders" />
        {/* BUG-197: ten status filters over zero records is noise — there is
            nothing to narrow until the first order exists. */}
        {purchaseOrders.items.length > 0 && (
          <StatusChips basePath="/app/purchase-orders" q={q} current={status} options={STATUS_OPTIONS} />
        )}

        <PurchaseOrdersTable
          rows={filtered}
          searchValue={q}
          primaryAction={
            <div className="flex flex-wrap items-center gap-2" aria-label={p.createActions}>
              <Link
                href="/app/trade-records?create=historical_completed"
                className="inline-flex h-8 items-center rounded-md border px-3 text-[12.5px] font-medium transition hover:bg-[var(--bg-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
                style={{
                  background: 'var(--bg-surface)',
                  borderColor: 'var(--border-2)',
                  color: 'var(--text-1)',
                }}
              >
                {p.recordHistoricalTrade}
              </Link>
              <Link
                href="/app/procurement"
                className="inline-flex h-8 items-center rounded-md px-3 text-[12.5px] font-medium text-white transition hover:bg-[var(--accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
                style={{ background: 'var(--accent)' }}
              >
                {p.createThroughProcurement}
              </Link>
            </div>
          }
          empty={
            <div className="flex max-w-[68ch] flex-col items-center gap-2 text-center">
              <span className="text-sm font-medium" style={{ color: 'var(--text-1)' }}>
                {p.noPurchaseOrders}
              </span>
              <span className="text-[12.5px]" style={{ color: 'var(--text-2)' }}>
                {p.creationExplanation}
              </span>
              <div className="mt-1 flex flex-wrap justify-center gap-x-4 gap-y-2">
                <Link href="/app/procurement" className="text-[12px] font-medium" style={{ color: 'var(--accent)' }}>
                  {p.goToProcurement} →
                </Link>
                <Link
                  href="/app/trade-records?create=historical_completed"
                  className="text-[12px] font-medium"
                  style={{ color: 'var(--accent)' }}
                >
                  {p.recordHistoricalTrade} →
                </Link>
              </div>
            </div>
          }
          emptyFiltered={<span className="text-sm">{emptyFilteredText}</span>}
          labels={{
            statusHeader: t.common.status,
            totalLabel: t.common.total,
            totalHeader: p.total,
            eta: p.eta,
            owner: p.owner,
            orderPrefix: p.order,
            searchPlaceholder: p.searchPlaceholder,
          }}
        />
      </section>
    </main>
  );
}
