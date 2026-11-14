'use client';

// FEAT-095 — Audit log redesign. DataTable with filter chips (preset views),
// search, and inline JSON viewer for `detail`. Filters live in the URL so
// «Last 24h» / «Critical» / «My actions» are deep-linkable.

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useMemo, useState } from 'react';
import { DataTable, type DataTableColumn } from '@/components/data-table';

export interface AuditEvent {
  id: string;
  actorUserId: string | null;
  actorLogin: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  entityLabel: string | null;
  detail: Record<string, unknown> | null;
  createdAt: string;
  tenantId: string;
  tenantName?: string | null;
}

interface Props {
  events: AuditEvent[];
  currentLogin: string | null;
}

const PRESET_VIEWS = [
  { id: 'all',      label: 'All',             params: {} as Record<string, string> },
  { id: '24h',      label: 'Last 24h',        params: { range: '24h' } },
  { id: '7d',       label: 'Last 7d',         params: { range: '7d' } },
  { id: 'critical', label: 'Critical actions', params: { critical: '1' } },
  { id: 'mine',     label: 'My actions',      params: { mine: '1' } },
];

const CRITICAL_ACTIONS = new Set([
  'tenant.delete',
  'tenant.freeze',
  'tenant.reactivate',
  'staff.delete',
  'staff.role_change',
  'admin.application.approve',
  'admin.application.reject',
]);

function actionTone(action: string): { bg: string; fg: string } {
  if (CRITICAL_ACTIONS.has(action)) {
    return { bg: 'var(--tone-critical-bg)', fg: 'var(--tone-critical-fg)' };
  }
  if (action.includes('delete') || action.includes('purge') || action.includes('reject')) {
    return { bg: 'var(--tone-critical-bg)', fg: 'var(--tone-critical-fg)' };
  }
  if (action.includes('create') || action.includes('approve') || action.includes('invite')) {
    return { bg: 'var(--tone-success-bg)', fg: 'var(--tone-success-fg)' };
  }
  if (action.includes('update') || action.includes('change')) {
    return { bg: 'var(--tone-info-bg)', fg: 'var(--tone-info-fg)' };
  }
  if (action.startsWith('auth.')) {
    return { bg: 'var(--tone-purple-bg)', fg: 'var(--tone-purple-fg)' };
  }
  return { bg: 'var(--tone-neutral-bg)', fg: 'var(--tone-neutral-fg)' };
}

export function AuditLog({ events, currentLogin }: Props) {
  const params = useSearchParams();
  const [now] = useState(() => Date.now());
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const range = params.get('range');
  const critical = params.get('critical') === '1';
  const mine = params.get('mine') === '1';
  const action = params.get('action');
  const entityType = params.get('entityType');
  const search = params.get('q')?.toLowerCase().trim() ?? '';

  const distinctActions = useMemo(
    () => Array.from(new Set(events.map((e) => e.action))).sort(),
    [events],
  );
  const distinctEntityTypes = useMemo(
    () => Array.from(new Set(events.map((e) => e.entityType))).sort(),
    [events],
  );

  const filtered = useMemo(() => {
    return events.filter((e) => {
      if (range) {
        const ts = new Date(e.createdAt).getTime();
        const cutoff =
          range === '24h' ? now - 86400_000 :
          range === '7d'  ? now - 7 * 86400_000 :
          range === '30d' ? now - 30 * 86400_000 :
          0;
        if (cutoff && ts < cutoff) return false;
      }
      if (critical && !CRITICAL_ACTIONS.has(e.action)) return false;
      if (mine && (!currentLogin || e.actorLogin !== currentLogin)) return false;
      if (action && e.action !== action) return false;
      if (entityType && e.entityType !== entityType) return false;
      if (search) {
        const hay = `${e.actorLogin ?? ''} ${e.action} ${e.entityType} ${e.entityLabel ?? ''} ${e.tenantName ?? ''}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });
  }, [events, range, critical, mine, action, entityType, search, currentLogin, now]);

  const activePreset = matchPreset(params);

  const columns: DataTableColumn<AuditEvent>[] = [
    {
      id: 'time',
      header: 'When',
      cell: (e) => (
        <span className="font-mono text-[11px] tabular-nums" style={{ color: 'var(--text-3)' }}>
          {new Date(e.createdAt).toLocaleString('en-GB', {
            day: '2-digit', month: 'short',
            hour: '2-digit', minute: '2-digit', second: '2-digit',
          })}
        </span>
      ),
      width: '160px',
    },
    {
      id: 'actor',
      header: 'Actor',
      cell: (e) => (
        <span className="font-mono text-[12px]" style={{ color: 'var(--text-1)' }}>
          {e.actorLogin ?? <span style={{ color: 'var(--text-4)' }}>system</span>}
        </span>
      ),
      width: '180px',
    },
    {
      id: 'action',
      header: 'Action',
      cell: (e) => {
        const tone = actionTone(e.action);
        return (
          <span
            className="inline-flex h-5 items-center rounded px-1.5 font-mono text-[10.5px] font-semibold"
            style={{ background: tone.bg, color: tone.fg }}
          >
            {e.action}
          </span>
        );
      },
      width: '200px',
    },
    {
      id: 'entity',
      header: 'Entity',
      cell: (e) => (
        <div className="min-w-0 truncate text-[12.5px]" style={{ color: 'var(--text-2)' }}>
          <span className="font-medium" style={{ color: 'var(--text-1)' }}>{e.entityType}</span>
          {e.entityLabel && (
            <span className="ms-1.5 truncate" style={{ color: 'var(--text-2)' }}>
              · {e.entityLabel}
            </span>
          )}
          {!e.entityLabel && e.entityId && (
            <span className="ms-1.5 font-mono text-[11px]" style={{ color: 'var(--text-4)' }}>
              {e.entityId.slice(0, 8)}…
            </span>
          )}
        </div>
      ),
      minWidth: '200px',
    },
    {
      id: 'tenant',
      header: 'Tenant',
      cell: (e) => (
        <span className="text-[12px]" style={{ color: 'var(--text-3)' }}>
          {e.tenantName ?? (e.tenantId === 'default' ? 'Default' : <span className="font-mono text-[11px]">{e.tenantId.slice(0, 8)}</span>)}
        </span>
      ),
      width: '180px',
    },
    {
      id: 'expand',
      header: '',
      cell: (e) => {
        const hasDetail = e.detail && Object.keys(e.detail).length > 0;
        if (!hasDetail) return null;
        const isOpen = expandedId === e.id;
        return (
          <button
            type="button"
            onClick={(ev) => {
              ev.stopPropagation();
              ev.preventDefault();
              setExpandedId(isOpen ? null : e.id);
            }}
            aria-label={isOpen ? 'Hide detail' : 'Show detail'}
            className="rounded-md p-1 transition hover:bg-slate-100 dark:hover:bg-slate-800"
            style={{ color: 'var(--text-3)' }}
          >
            <svg
              width={12}
              height={12}
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              aria-hidden
              style={{ transform: isOpen ? 'rotate(90deg)' : 'rotate(0deg)', transition: 'transform 0.15s' }}
            >
              <path d="M5 3l5 5-5 5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        );
      },
      align: 'end',
      width: '40px',
      alwaysVisible: true,
    },
  ];

  return (
    <main className="min-h-full px-7 py-6" style={{ background: 'var(--bg-canvas)' }}>
      <header className="mb-5">
        <p className="mb-1 font-mono text-[10px] uppercase" style={{ color: 'var(--text-3)', letterSpacing: '0.22em' }}>
          Toplegen HQ · Platform
        </p>
        <h1 className="text-[22px] font-semibold" style={{ letterSpacing: '-0.02em' }}>
          Audit log
        </h1>
        <p className="mt-1 text-sm" style={{ color: 'var(--text-3)' }}>
          Immutable record of platform-level activity.
        </p>
      </header>

      {/* Preset views */}
      <div className="mb-3 flex flex-wrap gap-1">
        {PRESET_VIEWS.map((v) => {
          const active = v.id === activePreset;
          const url = new URLSearchParams(v.params).toString();
          const href = url ? `/internal/audit?${url}` : '/internal/audit';
          return (
            <Link
              key={v.id}
              href={href}
              scroll={false}
              className="h-7 rounded-full px-3 text-[12px] font-medium inline-flex items-center transition"
              style={{
                background: active ? 'var(--accent-tint)' : 'var(--bg-surface)',
                border: `1px solid ${active ? 'var(--accent-border)' : 'var(--border-1)'}`,
                color: active ? 'var(--accent)' : 'var(--text-2)',
              }}
            >
              {v.label}
            </Link>
          );
        })}
      </div>

      {/* Filter chips */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <FilterDropdown
          paramKey="action"
          label="Action"
          value={action}
          options={distinctActions.map((a) => ({ value: a, label: a }))}
        />
        <FilterDropdown
          paramKey="entityType"
          label="Entity"
          value={entityType}
          options={distinctEntityTypes.map((t) => ({ value: t, label: t }))}
        />
        {(action || entityType || range || critical || mine || search) && (
          <Link
            href="/internal/audit"
            scroll={false}
            className="h-7 rounded-full px-3 text-[12px] font-medium inline-flex items-center"
            style={{ color: 'var(--text-3)', textDecoration: 'underline' }}
          >
            Clear filters
          </Link>
        )}
      </div>

      <DataTable<AuditEvent>
        id="internal-audit"
        rows={filtered}
        total={filtered.length}
        limit={filtered.length || 1}
        offset={0}
        columns={columns}
        rowKey={(e) => e.id}
        searchPlaceholder="Search actor, action, entity…"
        searchValue={params.get('q') ?? undefined}
        empty={<span className="text-sm">No audit events yet.</span>}
        emptyFiltered={<span className="text-sm">No events match the current filters.</span>}
        renderPeek={(e) => (
          <div className="text-[12px]" style={{ color: 'var(--text-1)' }}>
            <dl className="grid grid-cols-[100px_1fr] gap-y-2">
              <dt style={{ color: 'var(--text-3)' }}>When</dt>
              <dd className="font-mono">{new Date(e.createdAt).toLocaleString('en-GB')}</dd>
              <dt style={{ color: 'var(--text-3)' }}>Actor</dt>
              <dd className="font-mono">{e.actorLogin ?? 'system'}</dd>
              <dt style={{ color: 'var(--text-3)' }}>Action</dt>
              <dd className="font-mono">{e.action}</dd>
              <dt style={{ color: 'var(--text-3)' }}>Entity</dt>
              <dd>
                <span className="font-medium">{e.entityType}</span>
                {e.entityLabel && <span> · {e.entityLabel}</span>}
                {e.entityId && (
                  <div className="mt-0.5 font-mono text-[11px]" style={{ color: 'var(--text-4)' }}>
                    id: {e.entityId}
                  </div>
                )}
              </dd>
              <dt style={{ color: 'var(--text-3)' }}>Tenant</dt>
              <dd>{e.tenantName ?? <span className="font-mono">{e.tenantId}</span>}</dd>
            </dl>
            {e.detail && Object.keys(e.detail).length > 0 && (
              <>
                <div
                  className="mt-3 mb-1.5 text-[10.5px] font-semibold uppercase"
                  style={{ color: 'var(--text-3)', letterSpacing: '0.05em' }}
                >
                  Detail
                </div>
                <JsonViewer value={e.detail} />
              </>
            )}
          </div>
        )}
        peekTitle={(e) => `${e.action} · ${new Date(e.createdAt).toLocaleString('en-GB')}`}
      />

      {/* Inline expansion panel rendered above the table when an audit row's
          chevron is clicked. Renders below the row in a separate card to
          avoid disturbing column widths. */}
      {expandedId && (() => {
        const event = events.find((e) => e.id === expandedId);
        if (!event || !event.detail) return null;
        return (
          <div
            className="mt-3 rounded-md p-4"
            style={{
              background: 'var(--bg-surface)',
              border: '1px solid var(--border-1)',
            }}
          >
            <div className="mb-2 flex items-center justify-between">
              <div className="text-[11.5px] font-semibold uppercase" style={{ color: 'var(--text-3)', letterSpacing: '0.05em' }}>
                Detail · {event.action}
              </div>
              <button
                type="button"
                onClick={() => setExpandedId(null)}
                aria-label="Close detail"
                className="rounded-md p-1 transition hover:bg-slate-100 dark:hover:bg-slate-800"
                style={{ color: 'var(--text-3)' }}
              >
                <svg width={12} height={12} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
                  <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" strokeLinecap="round" />
                </svg>
              </button>
            </div>
            <JsonViewer value={event.detail} />
          </div>
        );
      })()}
    </main>
  );
}

function FilterDropdown({
  paramKey,
  label,
  value,
  options,
}: {
  paramKey: string;
  label: string;
  value: string | null;
  options: { value: string; label: string }[];
}) {
  const params = useSearchParams();
  const active = value !== null;

  function buildHref(newValue: string | null) {
    const next = new URLSearchParams(params.toString());
    if (newValue === null) next.delete(paramKey);
    else next.set(paramKey, newValue);
    const qs = next.toString();
    return qs ? `/internal/audit?${qs}` : '/internal/audit';
  }

  return (
    <details className="relative">
      <summary
        className="inline-flex h-7 cursor-pointer list-none items-center gap-1 rounded-full px-3 text-[12px] font-medium"
        style={{
          background: active ? 'var(--accent-tint)' : 'var(--bg-surface)',
          border: `1px solid ${active ? 'var(--accent-border)' : 'var(--border-1)'}`,
          color: active ? 'var(--accent)' : 'var(--text-2)',
        }}
      >
        <span>{label}</span>
        {active && <span className="font-mono font-semibold">: {value}</span>}
        <svg width={9} height={9} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
          <path d="M2 4l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </summary>
      <div
        className="absolute z-10 mt-1 max-h-72 min-w-[200px] overflow-y-auto rounded-md p-1 shadow-md"
        style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-1)' }}
      >
        {active && (
          <Link
            href={buildHref(null)}
            scroll={false}
            className="block rounded px-2 py-1 text-[12px]"
            style={{ color: 'var(--text-3)' }}
          >
            (any)
          </Link>
        )}
        {options.map((o) => (
          <Link
            key={o.value}
            href={buildHref(o.value)}
            scroll={false}
            className="block rounded px-2 py-1 font-mono text-[11.5px]"
            style={{ color: value === o.value ? 'var(--accent)' : 'var(--text-1)' }}
          >
            {o.label}
          </Link>
        ))}
      </div>
    </details>
  );
}

function JsonViewer({ value }: { value: unknown }) {
  return (
    <pre
      className="overflow-x-auto rounded-md p-3 text-[11.5px]"
      style={{
        background: 'var(--bg-surface-2)',
        border: '1px solid var(--border-1)',
        color: 'var(--text-1)',
        fontFamily: 'var(--font-plex-mono), ui-monospace, monospace',
        lineHeight: 1.55,
      }}
    >
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}

function matchPreset(params: URLSearchParams): string {
  const ignored = new Set(['q']);
  const presentKeys = Array.from(params.keys()).filter((k) => !ignored.has(k));
  if (presentKeys.length === 0) return 'all';
  for (const v of PRESET_VIEWS) {
    const targetKeys = Object.keys(v.params);
    if (targetKeys.length === 0) continue;
    if (presentKeys.length !== targetKeys.length) continue;
    if (targetKeys.every((k) => params.get(k) === v.params[k])) return v.id;
  }
  return '';
}
