import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type {
  DemandGroupListItem,
  ProcurementWorkspace,
  SupplierInquiryDeliveryState,
} from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { OfferStatusActions } from './offer-status-actions';
import { EmptyState } from '@/components/empty-state';
import { Pill } from '@/components/pill';
import { StatusBadge } from '@/components/status-badge';
import { PROCUREMENT_COPY, PROCUREMENT_DATE_LOCALE, procurementStatusLabel } from './procurement-copy';
import { getServerLocale } from '@/lib/server-locale';
import { shouldShowSupplierInquiryDeliveryLauncher } from './inquiries/[inquiryId]/supplier-inquiry-delivery-access';

export const metadata = { title: 'Procurement | Toplegen' };

export default async function ProcurementPage() {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const { t, locale } = await getServerLocale();
  const copy = PROCUREMENT_COPY[locale];
  const date = (value: string) => new Date(value).toLocaleDateString(PROCUREMENT_DATE_LOCALE[locale]);
  const p = t.pages.procurement;
  const deliveryCopy = t.pages.procurementInquiryDelivery;

  let workspace: ProcurementWorkspace;
  try {
    workspace = await apiFetch<ProcurementWorkspace>('/procurement/workspace', {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  const [comparisonResult, me] = await Promise.all([
    apiFetch<{ items: DemandGroupListItem[] }>('/procurement/demand-groups', {
      headers: { Authorization: `Bearer ${token}` },
    }),
    apiFetch<{ user: { id: string; tenantId: string; permissions: string[] } }>('/auth/me', {
      headers: { Authorization: `Bearer ${token}` },
    }),
  ]);
  const comparisons: DemandGroupListItem[] = comparisonResult.items;
  const canViewInquiryDelivery = shouldShowSupplierInquiryDeliveryLauncher(me.user.permissions);

  return (
    <main dir={locale === 'he' ? 'rtl' : 'ltr'} className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-7xl gap-6">
        <header className="flex flex-col gap-4 rounded-lg border border-white/70 bg-white/85 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.08)] md:flex-row md:items-end md:justify-between">
          <div className="space-y-2">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">{p.eyebrow}</p>
            <h1 className="text-4xl font-semibold tracking-[-0.04em]">{p.heading}</h1>
            <p className="text-sm leading-6 text-slate-600">{p.subtitle}</p>
          </div>
        </header>

        {/* Comparisons (FEAT-088) */}
        <article className="overflow-hidden rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
          <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">
              {copy.comparisons}
            </p>
            <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
              {copy.groups}: {comparisons.length}
            </span>
          </div>
          {comparisons.length === 0 ? (
            <EmptyState
              title={copy.emptyTitle}
              body={copy.emptyBody}
              compact
            />
          ) : (
            <div style={{ display: 'grid', gap: 8 }}>
              {comparisons.map((cmp) => (
                <Link
                  key={cmp.id}
                  href={`/app/procurement/comparison/${cmp.id}`}
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: 12,
                    padding: '10px 14px',
                    border: '1px solid var(--border-1)',
                    borderRadius: 10,
                    background: 'var(--bg-surface)',
                    textDecoration: 'none',
                    color: 'inherit',
                  }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 8 }}>
                      <span className="min-w-0 break-words" style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-1)' }}>
                        <bdi>{cmp.label}</bdi>
                      </span>
                      <span
                        className="mono"
                        style={{ fontSize: 10, color: 'var(--text-4)' }}
                      >
                        <bdi>{cmp.id.slice(0, 8)}</bdi>
                      </span>
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 10,
                        fontSize: 12,
                        color: 'var(--text-3)',
                        marginTop: 2,
                      }}
                    >
                      <span>
                        {copy.items}: {cmp.itemCount}
                      </span>
                      <span>{copy.base}: <bdi>{cmp.baseCurrency}</bdi></span>
                      {cmp.deadlineAt && (
                        <span>
                          {copy.deadline}: <bdi>{date(cmp.deadlineAt)}</bdi>
                        </span>
                      )}
                      <span>{copy.created}: <bdi>{date(cmp.createdAt)}</bdi></span>
                    </div>
                  </div>
                  <Pill
                    tone={
                      cmp.status === 'awarded' ? 'success' :
                      cmp.status === 'closed' ? 'neutral' :
                      'info'
                    }
                    size="sm"
                  >
                    {procurementStatusLabel(copy.comparison, cmp.status, copy.unknown)}
                  </Pill>
                </Link>
              ))}
            </div>
          )}
        </article>

        <section className="grid gap-6 xl:grid-cols-2">
          {/* Unsourced demand */}
          <article className="overflow-hidden rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">{p.unsourcedDemand}</p>
            <div className="mt-4 grid gap-3">
              {workspace.unsourcedDemand.length === 0 ? (
                <EmptyState title={p.noUnsourcedDemand} compact />
              ) : workspace.unsourcedDemand.map((demand) => (
                <Link key={demand.demandItemId || demand.salesOrderLineId} href={`/app/procurement/comparison/${demand.demandGroupId}`}
                  className="overflow-hidden grid gap-1 rounded-lg border border-slate-200 bg-slate-50 px-5 py-4 transition hover:border-slate-400 hover:bg-white">
                  <p className="text-base font-semibold text-slate-950">{demand.requestedText}</p>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-500">
                    <span>{p.order}: {demand.salesOrderNo}</span>
                    <span>{demand.productName ?? p.notInCatalog}</span>
                    <span>{p.open}: {demand.openQty} {demand.uom}</span>
                    <span>{p.procured}: {demand.procuredQty}</span>
                  </div>
                </Link>
              ))}
            </div>
          </article>

          {/* Supplier inquiries */}
          <article className="overflow-hidden rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">{p.supplierInquiries}</p>
            <div className="mt-4 grid gap-3">
              {workspace.supplierInquiries.length === 0 ? (
                <EmptyState title={p.noInquiries} compact />
              ) : (
                workspace.supplierInquiries.map((inquiry) => {
                  const deliveryState: SupplierInquiryDeliveryState =
                    inquiry.deliveryState ??
                    (inquiry.status === 'sent' ? 'sent' : 'not_sent');
                  const content = (
                    <>
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-base font-semibold text-text-1">
                          {inquiry.inquiryNo}
                        </p>
                        <StatusBadge
                          value={inquiry.status}
                          labelMap={{ [inquiry.status]: procurementStatusLabel(copy.inquiry, inquiry.status, copy.unknown) }}
                        />
                        <span className="rounded-full border border-border-1 bg-surface px-2 py-0.5 text-xs font-medium text-text-2">
                          {deliveryCopy.status[deliveryState]}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-text-3">
                        <span>{inquiry.supplierCompanyName}</span>
                        <span>
                          {p.order}: {inquiry.linkedOrderNo}
                        </span>
                        <span>
                          {inquiry.linesCount} {p.linesCount}
                        </span>
                      </div>
                    </>
                  );
                  return canViewInquiryDelivery ? (
                    <Link
                      key={inquiry.id}
                      href={`/app/procurement/inquiries/${encodeURIComponent(inquiry.id)}`}
                      className="group grid gap-2 rounded-lg border border-border-1 bg-surface-2 px-4 py-3 outline-none transition hover:border-border-strong focus-visible:ring-2 focus-visible:ring-accent-border"
                    >
                      {content}
                      <span className="text-sm font-medium text-accent group-hover:underline">
                        {deliveryCopy.reviewAndSend}
                      </span>
                    </Link>
                  ) : (
                    <div
                      key={inquiry.id}
                      className="grid gap-2 rounded-lg border border-border-1 bg-surface-2 px-4 py-3"
                    >
                      {content}
                    </div>
                  );
                })
              )}
            </div>
          </article>
        </section>

        <section className="grid gap-6 xl:grid-cols-[1.1fr_0.9fr]">
          {/* Offers awaiting selection */}
          <article className="overflow-hidden rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">{p.offersAwaiting}</p>
            <div className="mt-4 grid gap-3">
              {workspace.offersAwaitingSelection.length === 0 ? (
                <EmptyState title={p.noOffersPending} compact />
              ) : workspace.offersAwaitingSelection.map((offer) => (
                <div key={offer.id} className="overflow-hidden rounded-lg border border-slate-200 bg-slate-50 px-5 py-4">
                  <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-base font-semibold text-slate-950">{offer.offerNo}</p>
                        <StatusBadge value={offer.status} labelMap={{ [offer.status]: procurementStatusLabel(copy.offer, offer.status, copy.unknown) }} />
                      </div>
                      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-500">
                        <span>{offer.supplierCompanyName}</span>
                        <span>{p.order}: {offer.linkedOrderNo}</span>
                        <span>{p.leadTime}: {offer.leadTimeDays} {copy.days}</span>
                        <span>{offer.totalAmount}</span>
                      </div>
                      <div className="mt-3">
                        <OfferStatusActions key={`${me.user.tenantId}:${me.user.id}:${offer.id}`} offerId={offer.id} status={offer.status} actorId={me.user.id} tenantId={me.user.tenantId} />
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </article>

          {/* Purchase orders summary */}
          <article className="overflow-hidden rounded-lg border border-cyan-200/70 bg-cyan-50/80 p-6">
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="font-mono text-xs uppercase tracking-[0.22em] text-cyan-900">{p.purchaseOrdersEyebrow}</p>
                <p className="mt-1 text-sm text-slate-700">{p.purchaseOrdersSubtitle}</p>
              </div>
              <Link href="/app/purchase-orders" className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800">
                {p.viewAll}
              </Link>
            </div>
            <div className="mt-4 grid gap-2 text-sm">
              {workspace.purchaseOrders.length === 0 ? (
                <p className="py-4 text-center text-sm text-slate-500">{p.noPurchaseOrders}</p>
              ) : workspace.purchaseOrders.map((po) => (
                <Link key={po.id} href={`/app/purchase-orders/${po.id}`}
                  className="overflow-hidden flex items-center justify-between gap-3 rounded-lg bg-white/80 px-4 py-3 transition hover:bg-white">
                  <div className="min-w-0">
                    <p className="font-medium text-slate-950">{po.poNo}</p>
                    <p className="truncate text-slate-500">{po.supplierCompanyName}</p>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <StatusBadge value={po.status} labelMap={{ [po.status]: procurementStatusLabel(copy.purchase, po.status, copy.unknown) }} />
                    <span className="text-xs text-slate-400">{p.etaLabel} {po.etaDate ?? '—'}</span>
                  </div>
                </Link>
              ))}
            </div>
          </article>
        </section>
      </section>
    </main>
  );
}
