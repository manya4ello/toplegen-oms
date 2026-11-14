import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type { AlertsWorkspace } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { AlertAcknowledgeButton } from './alert-acknowledge-button';
import { BulkAcknowledgeButton } from './bulk-acknowledge-button';
import { ALERT_CATEGORY_LABEL } from '@/lib/labels';
import { getServerLocale } from '@/lib/server-locale';
import { RouteEmptyState } from '@/components/empty-state';

export const metadata = { title: 'Alerts | Toplegen' };

// Map entity type → app path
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
};

function entityHref(entityType: string, entityId: string) {
  if (entityType === 'service_account') return '/app/settings/service-accounts';
  if (entityType === 'integration' && entityId === 'icount') return '/app/settings/icount';
  const base = ENTITY_HREF[entityType];
  return base ? `${base}/${entityId}` : null;
}

type SeverityStyle = { bar: string; bg: string; badge: string; text: string };
const SEVERITY_STYLE_BASE: Record<string, Omit<SeverityStyle, 'text'>> = {
  critical:  { bar: 'bg-rose-500',  bg: 'bg-rose-50  border-rose-200',  badge: 'bg-rose-100 text-rose-700' },
  attention: { bar: 'bg-amber-400', bg: 'bg-amber-50 border-amber-200', badge: 'bg-amber-100 text-amber-700' },
  info:      { bar: 'bg-blue-400',  bg: 'bg-blue-50  border-blue-200',  badge: 'bg-blue-100 text-blue-700' },
};

export default async function AlertsPage() {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const { t } = await getServerLocale();
  const p = t.pages.alerts;

  const SEVERITY_STYLE: Record<string, SeverityStyle> = {
    critical:  { ...SEVERITY_STYLE_BASE.critical!,  text: p.severityCritical },
    attention: { ...SEVERITY_STYLE_BASE.attention!, text: p.severityAttention },
    info:      { ...SEVERITY_STYLE_BASE.info!,      text: p.severityInfo },
  };

  let workspace: AlertsWorkspace;
  try {
    workspace = await apiFetch<AlertsWorkspace>('/alerts/workspace', {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

  const open = workspace.items
    .filter((a) => a.status === 'open')
    .sort((a, b) => {
      const order = { critical: 0, attention: 1, info: 2 };
      return (order[a.severity as keyof typeof order] ?? 9) - (order[b.severity as keyof typeof order] ?? 9);
    });

  const acknowledged = workspace.items.filter((a) => a.status === 'acknowledged');

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-5xl gap-6">
        <header className="flex flex-col gap-4 rounded-lg border border-white/70 bg-white/85 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.08)] md:flex-row md:items-center md:justify-between">
          <div className="space-y-2">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">{p.eyebrow}</p>
            <h1 className="text-4xl font-semibold tracking-[-0.04em]">{p.heading}</h1>
            <p className="text-sm leading-6 text-slate-600">{p.subtitle}</p>
          </div>
          {/* Summary chips + bulk action */}
          <div className="flex flex-col items-end gap-3">
            <div className="flex gap-2">
              {workspace.summary.critical > 0 && (
                <span className="rounded-full bg-rose-100 px-3 py-1.5 text-sm font-semibold text-rose-700">
                  {workspace.summary.critical} {p.criticalLabel}
                </span>
              )}
              {workspace.summary.attention > 0 && (
                <span className="rounded-full bg-amber-100 px-3 py-1.5 text-sm font-semibold text-amber-700">
                  {workspace.summary.attention} {p.attentionLabel}
                </span>
              )}
              {workspace.summary.open === 0 && (
                <span className="rounded-full bg-emerald-100 px-3 py-1.5 text-sm font-medium text-emerald-700">
                  {p.allClear}
                </span>
              )}
            </div>
            <BulkAcknowledgeButton alertIds={open.map((a) => a.id)} />
          </div>
        </header>

        {/* Open queue */}
        <section className="grid gap-3">
          {open.length === 0 && <RouteEmptyState route="alerts" />}
          {open.map((alert) => {
            const style = (SEVERITY_STYLE[alert.severity] ?? SEVERITY_STYLE.info)!;
            const href = entityHref(alert.entityType, alert.entityId);

            return (
              <article key={alert.id}
                className={`relative overflow-hidden rounded-lg border px-6 py-5 ${style.bg}`}>
                {/* Severity bar */}
                <div className={`absolute left-0 top-0 h-full w-1 ${style.bar}`} aria-hidden="true" />

                <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
                  <div className="space-y-2 ps-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`rounded-full px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.16em] font-semibold ${style.badge}`}>
                        {style.text}
                      </span>
                      <span className="rounded-full border border-slate-200 bg-white px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.14em] text-slate-500">
                        {ALERT_CATEGORY_LABEL[alert.category] ?? alert.category}
                      </span>
                    </div>
                    <p className="text-base font-semibold text-slate-900">{alert.title}</p>
                    <p className="text-sm text-slate-600">{alert.detail}</p>
                    <div className="flex flex-wrap items-center gap-4 text-sm text-slate-500">
                      {alert.entityLabel && <span>{alert.entityLabel}</span>}
                      {alert.dueAt && (
                        <span className="font-medium text-rose-600">
                          {p.dueLabel}: {new Date(alert.dueAt).toLocaleDateString('en-GB')}
                        </span>
                      )}
                      {alert.createdAt && (
                        <span className="text-xs text-slate-400">
                          {new Date(alert.createdAt).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2 ps-2 md:ps-0">
                    {href && (
                      <Link href={href}
                        className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950">
                        {p.openLink}
                      </Link>
                    )}
                    <AlertAcknowledgeButton alertId={alert.id} disabled={false} />
                  </div>
                </div>
              </article>
            );
          })}
        </section>

        {/* Acknowledged */}
        {acknowledged.length > 0 && (
          <section className="rounded-lg border border-slate-200 bg-white p-6">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-400">{p.acknowledgedSection.replace('{count}', String(acknowledged.length))}</p>
            <div className="mt-4 grid gap-2">
              {acknowledged.map((alert) => (
                <div key={alert.id} className="overflow-hidden flex items-start justify-between gap-4 rounded-lg border border-slate-100 bg-slate-50 px-4 py-3">
                  <div>
                    <p className="text-sm font-medium text-slate-700">{alert.title}</p>
                    <p className="mt-0.5 text-xs text-slate-400">
                      {ALERT_CATEGORY_LABEL[alert.category] ?? alert.category}
                      {alert.acknowledgedBy ? ` · ${p.byLabel} ${alert.acknowledgedBy}` : ''}
                      {alert.acknowledgedAt ? ` · ${new Date(alert.acknowledgedAt).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}` : ''}
                    </p>
                  </div>
                  {entityHref(alert.entityType, alert.entityId) && (
                    <Link href={entityHref(alert.entityType, alert.entityId)!}
                      className="shrink-0 text-xs text-slate-400 transition hover:text-slate-700">
                      {p.openLink}
                    </Link>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}
      </section>
    </main>
  );
}
