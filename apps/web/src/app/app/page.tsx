import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type {
  AlertListItem,
  AlertsWorkspace,
  BalancesWorkspace,
  ControlledWorkItem,
  ControlledWorkResponse,
  InboxThreadMetrics,
  QuotationListItem,
  RfqListItem,
  ShipmentListItem,
} from '@/lib/domain';
import { getSessionToken, SessionUser } from '@/lib/session';
import { Pill } from '@/components/pill';
import { DemoSeedButton } from './demo-seed-button';
import { PendingHandoffsCard } from './pending-handoffs-card';
import { getServerLocale } from '@/lib/server-locale';
import { formatIlsEquivalent } from '@/lib/finance-presentation';
import { WORK_COUNTER_COPY } from '@/lib/work-counter-copy';
import { SALES_ORDER_DRAFT_COPY, type SalesOrderWorkSummary } from '@/lib/sales-order-draft-copy';
import { KpiCard, AttentionSection, Card, EmptyRow, EmptyAttention, PartialLoadNotice, dashboardLoadOutcome, severityRank, alertSeverityToTone, priorityToTone } from './dashboard-presentation';

export const metadata = { title: 'Dashboard | Toplegen' };

import {CustomerKpis} from './reports/analytics/customers/customer-kpis';

interface WorkspaceResponse {
  user: SessionUser;
  workspace: { modules: string[] };
}
interface RfqsResponse { items: RfqListItem[] }
interface QuotationsResponse { items: QuotationListItem[] }
interface ShipmentsResponse { items: ShipmentListItem[] }

function todayIso() { return new Date().toISOString().slice(0, 10); }

const ENTITY_HREF: Record<string, string> = {
  rfq:            '/app/rfqs',
  quotation:      '/app/quotations',
  sales_order:    '/app/sales-orders',
  purchase_order: '/app/purchase-orders',
  shipment:       '/app/shipments',
  balance_entry:  '/app/balances',
  claim:          '/app/claims',
  trial:          '/app/trials',
  inventory:      '/app/inventory-movements',
  alert:          '/app/alerts',
};

export default async function AppPage() {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const { locale, t } = await getServerLocale();
  const p = t.pages.dashboard;
  const counterCopy = WORK_COUNTER_COPY[locale];

  // Helper: return fallback on 403/404 (permission-restricted roles), rethrow on 401.
  // Any other failure also returns the fallback, but is announced above the blocks.
  let loadFailed = false;
  async function optional<T>(call: Promise<T>, fallback: T): Promise<T> {
    try { return await call; }
    catch (e) {
      const outcome = dashboardLoadOutcome(e);
      if (outcome === 'rethrow') throw e;
      if (outcome === 'failed') loadFailed = true;
      return fallback;
    }
  }

  const h = { headers: { Authorization: `Bearer ${token}` } };

  let data: WorkspaceResponse;
  try {
    data = await apiFetch<WorkspaceResponse>('/users/me/workspace', h);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) redirect('/login');
    throw error;
  }

  const today = todayIso();

  const [inboxMetrics, rfqs, quotations, shipments, balances, alerts, workItems, orderCounts] = await Promise.all([
    optional(apiFetch<InboxThreadMetrics>('/inbox/threads/metrics', h), { unread: 0, untriaged: 0, actionRequired: 0 }),
    optional(apiFetch<RfqsResponse>('/rfqs', h),                  { items: [] } as RfqsResponse),
    optional(apiFetch<QuotationsResponse>('/quotations', h),      { items: [] } as QuotationsResponse),
    optional(apiFetch<ShipmentsResponse>('/shipments', h),        { items: [] } as ShipmentsResponse),
    optional(apiFetch<BalancesWorkspace>('/balances/workspace', h), { summary: { totalArIls: 0, totalApIls: 0, netPositionIls: 0, overdueCount: 0 } } as BalancesWorkspace),
    optional(apiFetch<AlertsWorkspace>('/alerts/workspace', h),     { summary: { critical: 0, attention: 0, info: 0, open: 0, acknowledged: 0 }, items: [] } as AlertsWorkspace),
    optional(apiFetch<ControlledWorkResponse>('/work-items?scope=mine&limit=25', h), {
      items: [], total: 0, limit: 25, offset: 0,
      summary: { total: 0, open: 0, waiting: 0, overdue: 0, stale: 0, exceptions: 0, uncontrolled: 0 },
    } as ControlledWorkResponse),
    optional(apiFetch<{ summary?: SalesOrderWorkSummary }>('/sales-orders?limit=1', h), null),
  ]);

  // ── Derived KPIs ──────────────────────────────────────────────────────────
  const openRfqs         = rfqs.items.filter((r) => ['new', 'under_review'].includes(r.status));
  const pendingApproval  = quotations.items.filter((q) => q.status === 'pending_approval');
  const activeShipments  = shipments.items.filter((s) =>
    ['dispatched', 'in_transit', 'in_customs'].includes(s.status),
  );

  const dueToday = workItems.items
    .filter((item) => item.dueDate?.slice(0, 10) === today && !item.isOverdue)
    .slice(0, 6);

  const topAlerts = [...alerts.items]
    .filter((a) => a.status === 'open')
    .sort((a, b) => severityRank(a.severity) - severityRank(b.severity))
    .slice(0, 5);

  const totalAttention = workItems.summary.total;
  const firstName = data.user.displayName?.split(' ')[0] ?? data.user.displayName ?? '';

  return (
    <main className="px-6 py-6" style={{ background: 'var(--bg-canvas)', color: 'var(--text-1)' }}>
      <section className="mx-auto grid max-w-[1400px] gap-5">

        {/* ── Header ── */}
        <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.22em]" style={{ color: 'var(--text-3)' }}>{p.eyebrow}</p>
            <h1 className="mt-1 text-3xl font-semibold tracking-tight" style={{ color: 'var(--text-1)' }}>
              {p.greeting} {firstName}
            </h1>
          </div>
          <DemoSeedButton />
        </header>
        {data.user.roles?.some(r=>['director','commercial_director','system_admin'].includes(r)) && data.user.permissions?.includes('sales_order.read') && <CustomerKpis token={token} locale={locale}/>}

        {loadFailed ? <PartialLoadNotice label={p.partialLoadFailed} /> : null}

        {/* ── Pending handoffs (incoming) ── */}
        <PendingHandoffsCard />

        {/* ── KPI strip — 6 cards ── */}
        <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <KpiCard
            label={p.inboxUntriaged}
            value={inboxMetrics.untriaged}
            tone={inboxMetrics.actionRequired > 0 ? 'attention' : 'neutral'}
            href="/app/inbox"
            sub={`${inboxMetrics.unread} ${p.inboxUnread} · ${inboxMetrics.actionRequired} ${p.inboxActionRequired}`}
            hint={counterCopy.inboxDashboard}
          />
          <KpiCard
            label={p.openRfqs}
            value={openRfqs.length}
            tone={openRfqs.length > 0 ? 'info' : 'neutral'}
            href="/app/rfqs?status=new"
            sub={`${rfqs.items.length} ${t.common.total}`}
          />
          <KpiCard
            label={p.quotesNeedingAction}
            value={pendingApproval.length}
            tone={pendingApproval.length > 0 ? 'attention' : 'neutral'}
            href="/app/quotations?status=pending_approval"
            sub={`${quotations.items.length} ${t.common.total}`}
          />
          <KpiCard
            label={p.kpiInTransit}
            value={activeShipments.length}
            tone={activeShipments.length > 0 ? 'info' : 'neutral'}
            href="/app/shipments"
            sub={`${shipments.items.length} ${t.common.total}`}
          />
          <KpiCard
            label={p.kpiOverdueAR}
            value={formatIlsEquivalent(balances.summary.totalArIls)}
            tone={balances.summary.overdueCount > 0 ? 'critical' : 'neutral'}
            href="/app/reports/ar"
            sub={balances.summary.overdueCount > 0 ? `${balances.summary.overdueCount} ${p.overdueCount}` : p.allClear}
          />
          <KpiCard
            label={p.alerts}
            value={alerts.summary.open}
            tone={alerts.summary.critical > 0 ? 'critical' : alerts.summary.attention > 0 ? 'attention' : 'neutral'}
            href="/app/alerts"
            sub={
              alerts.summary.critical > 0
                ? `${alerts.summary.critical} ${p.critical}`
                : alerts.summary.attention > 0
                  ? `${alerts.summary.attention} ${p.needAttention}`
                  : p.allClear
            }
          />
        </section>

        {orderCounts?.summary && <nav aria-label={p.modSalesOrders} className="flex flex-wrap gap-4 rounded-input border border-border-1 bg-surface p-3 text-sm">
          <Link href="/app/sales-orders?status=open" className="font-medium text-accent hover:underline">{SALES_ORDER_DRAFT_COPY[locale].open} · {orderCounts.summary.open}</Link>
          <Link href="/app/sales-orders?status=draft" className="font-medium text-accent hover:underline">{SALES_ORDER_DRAFT_COPY[locale].drafts} · {orderCounts.summary.drafts}</Link>
          <Link href="/app/sales-orders?status=draft_overdue" className="font-medium text-accent hover:underline">{SALES_ORDER_DRAFT_COPY[locale].overdue} · {orderCounts.summary.overdueDrafts}</Link>
        </nav>}
        {/* ── Two-column body ── */}
        {/*
          minmax(0,…) rather than a bare `2fr_1fr`: a bare fr track is
          `minmax(auto, 1fr)`, so its floor is the content's min-content width.
          One un-shrinkable row was enough to push this grid — and with it the
          KPI strip and the whole page — wider than the window, and the app
          shell's `overflow-x-hidden` then clipped the right rail out of reach
          instead of showing a scrollbar. A zero floor lets the track shrink and
          makes the children responsible for their own truncation.
        */}
        <section className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">

          {/* LEFT — What needs attention */}
          <div className="flex min-w-0 flex-col gap-3">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-lg font-semibold tracking-tight" style={{ color: 'var(--text-1)' }}>
                  {p.attentionHeading}
                </h2>
                <p className="mt-0.5 max-w-2xl text-xs" style={{ color: 'var(--text-3)' }}>
                  {counterCopy.dashboardMine}
                </p>
              </div>
              {totalAttention > 0 && (
                <span className="text-xs" style={{ color: 'var(--text-3)' }}>
                  {totalAttention} {t.common.total} · {workItems.summary.overdue} {p.overdueCount}
                </span>
              )}
            </div>

            {totalAttention === 0 && <EmptyAttention label={p.noAttention} />}

            {workItems.items.length > 0 && (
              <AttentionSection
                title={t.nav.items.myWork}
                items={workItems.items}
                total={workItems.summary.total}
                moreLabel={counterCopy.dashboardMore}
              />
            )}
          </div>

          {/* RIGHT — Notifications preview · Due today · Quick create */}
          <aside className="flex min-w-0 flex-col gap-3">
            <Card title={p.notifPreviewHeading} viewAll={{ href: '/app/alerts', label: p.viewAll }}>
              {topAlerts.length === 0 ? (
                <EmptyRow label={p.allClear} />
              ) : (
                topAlerts.map((a) => (
                  <Link
                    key={a.id}
                    href={ENTITY_HREF[a.entityType] ? `${ENTITY_HREF[a.entityType]}/${a.entityId}` : '/app/alerts'}
                    className="flex items-start gap-2 px-3 py-2.5 transition hover:opacity-80"
                    style={{ borderTop: '1px solid var(--border-1)' }}
                  >
                    <Pill tone={alertSeverityToTone(a.severity)} size="sm">{a.severity}</Pill>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-medium" style={{ color: 'var(--text-1)' }}>{a.title}</p>
                      {a.entityLabel && (
                        <p className="truncate text-[11px]" style={{ color: 'var(--text-3)' }}>{a.entityLabel}</p>
                      )}
                    </div>
                  </Link>
                ))
              )}
            </Card>

            <Card title={p.dueToday}>
              {dueToday.length === 0 ? (
                <EmptyRow label={p.noDueToday} />
              ) : (
                dueToday.map((it) => (
                  <Link
                    key={it.id}
                    href={`/app/my-tasks/${it.id}`}
                    className="flex items-start gap-2 px-3 py-2.5 transition hover:opacity-80"
                    style={{ borderTop: '1px solid var(--border-1)' }}
                  >
                    <Pill tone={priorityToTone(it)} size="sm">{it.status}</Pill>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-medium" style={{ color: 'var(--text-1)' }}>{it.title}</p>
                      {it.nextAction && <p className="truncate text-[11px]" style={{ color: 'var(--text-3)' }}>{it.nextAction}</p>}
                    </div>
                  </Link>
                ))
              )}
            </Card>

            <Card title={p.quickCreate}>
              <div className="grid grid-cols-3 gap-2 p-3">
                {[
                  { href: '/app/sales-orders', label: p.modSalesOrders },
                  { href: '/app/rfqs',         label: p.modRfqs },
                  { href: '/app/quotations',   label: p.modQuotations },
                  { href: '/app/companies/new', label: p.modCompanies },
                  { href: '/app/products',     label: p.modProducts },
                  { href: '/app/my-tasks',     label: t.nav.items.myTasks },
                ].map((q) => (
                  <Link
                    key={q.href}
                    href={q.href}
                    className="flex h-12 items-center justify-center rounded-md text-center text-[11px] font-medium transition"
                    style={{ background: 'var(--bg-surface-2)', border: '1px solid var(--border-1)', color: 'var(--text-2)' }}
                  >
                    {q.label}
                  </Link>
                ))}
              </div>
            </Card>
          </aside>
        </section>
      </section>
    </main>
  );
}
