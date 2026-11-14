import { intakeCopy } from '@/lib/external-intake-copy';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type { ShipmentListItem } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { StatusChips } from '@/components/status-chips';
import { SavedViews } from '@/components/saved-views';
import { SHIPMENT_STATUS_LABEL } from '@/lib/labels';
import { getServerLocale } from '@/lib/server-locale';
import { CreateShipmentButton } from './create-shipment-button';
import { RouteEmptyState } from '@/components/empty-state';
import { ShipmentsTable } from './shipments-table';

export const metadata = { title: 'Shipments | Toplegen' };

const STATUS_OPTIONS = Object.entries(SHIPMENT_STATUS_LABEL).map(([value, label]) => ({ value, label }));

interface ShipmentsResponse { items: ShipmentListItem[] }

export default async function ShipmentsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; status?: string; direction?: string }>;
}) {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const { locale, t } = await getServerLocale();
  const p = t.pages.shipments;

  const { q, status, direction } = await searchParams;
  const validDirection = direction === 'incoming' || direction === 'outgoing' ? direction : undefined;
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (validDirection) params.set('direction', validDirection);
  const queryString = params.toString() ? `?${params.toString()}` : '';

  let shipments: ShipmentsResponse;
  try {
    shipments = await apiFetch<ShipmentsResponse>(`/shipments${queryString}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

  const filtered = status
    ? shipments.items.filter((s) => s.status === status)
    : shipments.items;

  const emptyFilteredText = status
    ? p.noShipmentsWithStatus.replace('{status}', SHIPMENT_STATUS_LABEL[status] ?? status)
    : p.noShipments;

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
          <Link href="/app/shipments/external-document-import" className="rounded-input border border-border-2 bg-surface px-3 py-2 text-sm text-text-1 focus-visible:outline-2 focus-visible:outline-accent">{intakeCopy(locale)('import')}</Link>
        </header>

        {/* Direction tabs */}
        <div
          className="inline-flex w-fit items-center rounded-md p-0.5"
          style={{ background: 'var(--bg-surface-2)', border: '1px solid var(--border-1)' }}
        >
          {[
            { id: '', label: 'Все' },
            { id: 'incoming', label: 'Входящие' },
            { id: 'outgoing', label: 'Исходящие' },
          ].map((tab) => {
            const isActive = (validDirection ?? '') === tab.id;
            const tabParams = new URLSearchParams();
            if (q) tabParams.set('q', q);
            if (status) tabParams.set('status', status);
            if (tab.id) tabParams.set('direction', tab.id);
            const href = `/app/shipments${tabParams.toString() ? `?${tabParams.toString()}` : ''}`;
            return (
              <Link
                key={tab.id || 'all'}
                href={href}
                className="h-7 px-3 text-[12px] font-medium rounded inline-flex items-center"
                style={{
                  background: isActive ? 'var(--bg-surface)' : 'transparent',
                  color: isActive ? 'var(--text-1)' : 'var(--text-3)',
                  boxShadow: isActive ? 'var(--shadow-1)' : undefined,
                }}
              >
                {tab.label}
              </Link>
            );
          })}
        </div>

        <SavedViews entityType="shipments" basePath="/app/shipments" />
        <StatusChips basePath="/app/shipments" q={q} current={status} options={STATUS_OPTIONS} />

        <ShipmentsTable
          rows={filtered}
          searchValue={q}
          primaryAction={<CreateShipmentButton />}
          empty={<RouteEmptyState route="shipments" />}
          emptyFiltered={<span className="text-sm">{emptyFilteredText}</span>}
          labels={{
            statusHeader: t.common.status,
            totalLabel: t.common.total,
            eta: p.eta,
            poPrefix: p.po,
            soPrefix: p.so,
            searchPlaceholder: p.searchPlaceholder,
          }}
        />
      </section>
    </main>
  );
}
