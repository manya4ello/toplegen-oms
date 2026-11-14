'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { proxyPost, ProxyError } from '@/lib/proxy-api';
import { useSSE } from '@/hooks/use-sse';
import { Pill, type Tone } from '@/components/pill';
import type { AlertListItem, AlertSeverity, AlertsWorkspace } from '@/lib/domain';

/**
 * Notifications drawer — design brief §3 / §3.6 right-rail.
 *
 * Replaces the bell-icon Link to /app/alerts with a button that toggles a
 * 384px right-side drawer. Lazily fetches /alerts/workspace on first open
 * and re-fetches on bell-badge SSE updates while open. Acknowledge actions
 * mutate inline; full /app/alerts page remains the source of truth and the
 * drawer footer links back to it.
 */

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

const SEVERITY_TONE: Record<AlertSeverity, Tone> = {
  critical:  'critical',
  attention: 'attention',
  info:      'info',
};

const POLL_INTERVAL_OPEN = 30_000;

interface NotificationsDrawerProps {
  initialUnreadCount?: number;
  /** Translated label for the bell trigger */
  ariaLabel: string;
  /** Translated label for "View all" link */
  viewAllLabel: string;
  /** Translated label for the empty state */
  emptyLabel: string;
}

export function NotificationsDrawer({
  initialUnreadCount = 0,
  ariaLabel,
  viewAllLabel,
  emptyLabel,
}: NotificationsDrawerProps) {
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(initialUnreadCount);
  const [tab, setTab] = useState<'unread' | 'all'>('unread');
  const [data, setData] = useState<AlertsWorkspace | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);

  // Keep bell badge in sync via SSE
  useSSE({ onAlertsCount: setUnread });

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/proxy/alerts/workspace', { credentials: 'include' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as AlertsWorkspace;
      setData(json);
      setUnread(json.summary.open);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load');
    } finally {
      setLoading(false);
    }
  }, []);

  // Lazy first fetch on open + poll while open
  useEffect(() => {
    if (!open) return;
    void fetchData();
    const id = setInterval(fetchData, POLL_INTERVAL_OPEN);
    return () => clearInterval(id);
  }, [open, fetchData]);

  // Outside click + ESC
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (drawerRef.current?.contains(t) || triggerRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const items = data?.items ?? [];
  const visible = tab === 'unread' ? items.filter((a) => a.status === 'open') : items;
  const visibleSorted = [...visible].sort(severityThenRecency);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={`${ariaLabel}${unread > 0 ? ` (${unread})` : ''}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="relative flex shrink-0 items-center justify-center rounded-full p-2 text-slate-500 transition hover:bg-slate-100 hover:text-slate-950 dark:hover:bg-slate-800"
      >
        <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
        </svg>
        {unread > 0 && (
          <span className="absolute end-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold leading-none text-white">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>

      {open && (
        <div
          ref={drawerRef}
          role="dialog"
          aria-label={ariaLabel}
          className="absolute end-4 top-[calc(100%+4px)] z-50 flex max-h-[600px] w-96 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900"
        >
          <DrawerHeader
            tab={tab}
            onTab={setTab}
            counts={{
              unread: items.filter((a) => a.status === 'open').length,
              all: items.length,
            }}
          />

          <div className="flex-1 overflow-y-auto">
            {loading && !data && <DrawerSkeleton />}
            {error && (
              <div className="p-4 text-center text-sm text-rose-600">
                {error} · <button onClick={fetchData} className="underline">Retry</button>
              </div>
            )}
            {!loading && data && visibleSorted.length === 0 && (
              <div className="px-4 py-10 text-center text-sm text-slate-500">{emptyLabel}</div>
            )}
            {visibleSorted.map((alert) => (
              <NotifRow key={alert.id} alert={alert} onAcknowledged={fetchData} />
            ))}
          </div>

          <div className="flex h-10 items-center justify-between border-t border-slate-200 bg-slate-50 px-3 text-xs dark:border-slate-700 dark:bg-slate-800/50">
            <Link
              href="/app/alerts"
              onClick={() => setOpen(false)}
              className="font-medium text-[var(--accent)] hover:underline"
            >
              {viewAllLabel}
            </Link>
            <span className="text-slate-400">{loading ? '…' : ''}</span>
          </div>
        </div>
      )}
    </>
  );
}

function DrawerHeader({
  tab,
  onTab,
  counts,
}: {
  tab: 'unread' | 'all';
  onTab: (t: 'unread' | 'all') => void;
  counts: { unread: number; all: number };
}) {
  return (
    <div className="border-b border-slate-200 px-3 pt-3 dark:border-slate-700">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Notifications</h2>
      </div>
      <div className="flex gap-1">
        {(['unread', 'all'] as const).map((id) => (
          <button
            key={id}
            type="button"
            onClick={() => onTab(id)}
            className={`-mb-px px-3 py-2 text-xs font-medium ${
              tab === id
                ? 'border-b-2 border-[var(--accent)] text-slate-900 dark:text-slate-100'
                : 'border-b-2 border-transparent text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
            }`}
          >
            {id === 'unread' ? 'Unread' : 'All'}{' '}
            <span className="font-normal text-slate-400">{counts[id]}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function DrawerSkeleton() {
  return (
    <div className="space-y-px">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="h-16 animate-pulse bg-slate-50 dark:bg-slate-800/50" />
      ))}
    </div>
  );
}

function NotifRow({ alert, onAcknowledged }: { alert: AlertListItem; onAcknowledged: () => void }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const tone = SEVERITY_TONE[alert.severity];
  const base = ENTITY_HREF[alert.entityType];
  // BUG-152: balance entries have no /:id detail route — a `/app/balances/{id}`
  // link 404s. Send those to the list with a focus query instead.
  const href = base
    ? alert.entityType === 'balance_entry'
      ? `${base}?focus=${alert.entityId}`
      : `${base}/${alert.entityId}`
    : null;
  const isOpen = alert.status === 'open';

  async function ack(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    setPending(true);
    try {
      await proxyPost(`/api/alerts/${alert.id}/acknowledge`);
      onAcknowledged();
    } catch (err) {
      console.warn('Acknowledge failed', err instanceof ProxyError ? err.message : err);
    } finally {
      setPending(false);
    }
  }

  return (
    <div
      className={`relative flex gap-3 border-b border-slate-100 px-3 py-3 last:border-0 dark:border-slate-800 ${
        isOpen ? '' : 'bg-slate-50/60 dark:bg-slate-800/30'
      }`}
    >
      {isOpen && (
        <span
          aria-hidden
          className="absolute start-1 top-1/2 h-1.5 w-1.5 -translate-y-1/2 rounded-full bg-[var(--accent)]"
        />
      )}
      <div className="ms-2 flex-1 min-w-0">
        <div className="flex items-start gap-2">
          <Pill tone={tone} size="sm">{alert.severity}</Pill>
          <div className="flex-1 min-w-0">
            <p className={`truncate text-sm ${isOpen ? 'font-semibold' : 'font-medium'} text-slate-900 dark:text-slate-100`}>
              {alert.title}
            </p>
            {alert.detail && (
              <p className="mt-0.5 line-clamp-2 text-xs text-slate-600 dark:text-slate-400">{alert.detail}</p>
            )}
          </div>
          <span className="shrink-0 text-[11px] text-slate-400 tabular-nums">{relTime(alert.createdAt)}</span>
        </div>
        <div className="mt-1.5 flex items-center gap-3 ps-0.5 text-[11px]">
          {href ? (
            <Link href={href} className="truncate text-[var(--accent)] hover:underline">
              {alert.entityLabel || alert.entityType}
            </Link>
          ) : (
            <span className="truncate text-slate-500">{alert.entityLabel || alert.entityType}</span>
          )}
          <span className="text-slate-300 dark:text-slate-600">·</span>
          <button
            type="button"
            onClick={(e) => { e.preventDefault(); router.push(href ?? '/app/alerts'); }}
            className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
          >
            Open
          </button>
          {isOpen && (
            <>
              <span className="text-slate-300 dark:text-slate-600">·</span>
              <button
                type="button"
                onClick={ack}
                disabled={pending}
                className="text-slate-500 hover:text-slate-800 disabled:opacity-50 dark:hover:text-slate-200"
              >
                {pending ? 'Marking…' : 'Mark read'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function severityThenRecency(a: AlertListItem, b: AlertListItem) {
  const order: Record<AlertSeverity, number> = { critical: 0, attention: 1, info: 2 };
  const sev = (order[a.severity] ?? 9) - (order[b.severity] ?? 9);
  if (sev !== 0) return sev;
  const ta = a.createdAt ? Date.parse(a.createdAt) : 0;
  const tb = b.createdAt ? Date.parse(b.createdAt) : 0;
  return tb - ta;
}

function relTime(iso: string | null): string {
  if (!iso) return '';
  const d = Date.parse(iso);
  if (Number.isNaN(d)) return '';
  const sec = Math.max(0, Math.floor((Date.now() - d) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day}d`;
  const wk = Math.floor(day / 7);
  if (wk < 5) return `${wk}w`;
  const mo = Math.floor(day / 30);
  return `${mo}mo`;
}
