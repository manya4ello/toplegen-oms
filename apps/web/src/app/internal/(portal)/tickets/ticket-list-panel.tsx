'use client';

// FEAT-093 — left pane of the 2-pane Tickets view.
// Renders preset views, filter chips, and the scrollable ticket list. The
// selected ticket is reflected in the URL (?selected=:id) so deep-linking
// from the dashboard ActionStrip and email notifications works.

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import {
  TicketStatusPill,
  TicketPriorityPill,
  TicketAging,
} from './ticket-pills';
import type { TicketListItem } from './ticket-types';

interface Props {
  tickets: TicketListItem[];
  selectedId: string | null;
  totalCount: number;
}

const PRESET_VIEWS = [
  { id: 'unassigned', label: 'Unassigned urgent', params: { assignedToId: 'null', priority: 'urgent' } },
  { id: 'mine',       label: 'My open',           params: { mine: '1' } },
  { id: 'awaiting',   label: 'Awaiting customer', params: { status: 'pending' } },
  { id: 'open',       label: 'All open',          params: {} as Record<string, string> },
  { id: 'closed',     label: 'Closed',            params: { status: 'closed' } },
];

const STATUS_OPTIONS = [
  { value: 'new',         label: 'New' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'pending',     label: 'Pending' },
  { value: 'resolved',    label: 'Resolved' },
  { value: 'closed',      label: 'Closed' },
];
const PRIORITY_OPTIONS = [
  { value: 'urgent', label: 'Urgent' },
  { value: 'high',   label: 'High' },
  { value: 'normal', label: 'Normal' },
  { value: 'low',    label: 'Low' },
];
const CATEGORY_OPTIONS = [
  { value: 'onboarding', label: 'Onboarding' },
  { value: 'technical',  label: 'Technical' },
  { value: 'billing',    label: 'Billing' },
  { value: 'order',      label: 'Order' },
  { value: 'product',    label: 'Product' },
  { value: 'other',      label: 'Other' },
];

export function TicketListPanel({ tickets, selectedId, totalCount }: Props) {
  const params = useSearchParams();
  const [now] = useState(() => Date.now());

  const status = params.get('status');
  const priority = params.get('priority');
  const category = params.get('category');
  const assigned = params.get('assignedToId');
  const mine = params.get('mine');
  const search = params.get('q')?.toLowerCase().trim() ?? '';

  const visible = tickets.filter((t) => {
    if (search) {
      const hay = `${t.subject} ${t.ticketNo} ${t.createdByName} ${t.linkedEntityLabel ?? ''}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  const activePreset = matchPreset(params);
  const hasFilter = !!status || !!priority || !!category || !!assigned || !!mine || !!search;

  return (
    <aside
      className="flex shrink-0 flex-col overflow-hidden"
      style={{
        width: 360,
        background: 'var(--bg-surface)',
        borderInlineEnd: '1px solid var(--border-1)',
      }}
    >
      {/* Preset views */}
      <div
        className="flex flex-wrap gap-1 px-3 py-2.5"
        style={{ borderBottom: '1px solid var(--border-1)' }}
      >
        {PRESET_VIEWS.map((v) => {
          const active = v.id === activePreset;
          const url = new URLSearchParams(v.params).toString();
          const href = url ? `/internal/tickets?${url}` : '/internal/tickets';
          return (
            <Link
              key={v.id}
              href={href}
              scroll={false}
              className="h-6 rounded-full px-2.5 text-[11.5px] font-medium inline-flex items-center transition"
              style={{
                background: active ? 'var(--accent-tint)' : 'transparent',
                border: `1px solid ${active ? 'var(--accent-border)' : 'var(--border-1)'}`,
                color: active ? 'var(--accent)' : 'var(--text-2)',
              }}
            >
              {v.label}
            </Link>
          );
        })}
      </div>

      {/* Search */}
      <SearchInput initialValue={params.get('q') ?? ''} />

      {/* Filter chips */}
      <div
        className="flex flex-wrap items-center gap-1 px-3 py-2"
        style={{ borderBottom: '1px solid var(--border-1)' }}
      >
        <FilterDropdown paramKey="status"   label="Status"   value={status}   options={STATUS_OPTIONS} />
        <FilterDropdown paramKey="priority" label="Priority" value={priority} options={PRIORITY_OPTIONS} />
        <FilterDropdown paramKey="category" label="Category" value={category} options={CATEGORY_OPTIONS} />
        {hasFilter && (
          <Link
            href="/internal/tickets"
            scroll={false}
            className="h-6 rounded-full px-2 text-[11.5px] font-medium inline-flex items-center"
            style={{ color: 'var(--text-3)', textDecoration: 'underline' }}
          >
            Clear
          </Link>
        )}
        <span className="ms-auto text-[10.5px]" style={{ color: 'var(--text-4)' }}>
          {visible.length} of {totalCount}
        </span>
      </div>

      {/* List */}
      <div className="flex-1 overflow-y-auto">
        {visible.length === 0 ? (
          <div
            className="px-4 py-8 text-center text-[12.5px]"
            style={{ color: 'var(--text-3)' }}
          >
            {hasFilter
              ? 'No tickets match the current filters.'
              : 'No tickets yet.'}
          </div>
        ) : (
          <ul role="list">
            {visible.map((t) => (
              <TicketRow key={t.id} ticket={t} selected={t.id === selectedId} now={now} />
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}

function TicketRow({
  ticket,
  selected,
  now,
}: {
  ticket: TicketListItem;
  selected: boolean;
  now: number;
}) {
  const params = useSearchParams();
  const next = new URLSearchParams(params.toString());
  next.set('selected', ticket.id);
  const href = `/internal/tickets?${next.toString()}`;

  return (
    <li
      style={{
        background: selected ? 'var(--accent-tint)' : ticket.hasUnread ? 'var(--bg-surface-2)' : 'transparent',
        borderInlineStart: selected ? '3px solid var(--accent)' : '3px solid transparent',
      }}
    >
      <Link
        href={href}
        scroll={false}
        className="block px-3 py-2.5 transition hover:bg-slate-50 dark:hover:bg-slate-800/40"
        style={{
          borderBottom: '1px solid var(--border-1)',
        }}
      >
        <div className="flex items-baseline justify-between gap-2">
          <span
            className="font-mono text-[10.5px] tabular-nums"
            style={{ color: 'var(--text-4)' }}
          >
            {ticket.ticketNo}
          </span>
          <TicketAging updatedAt={ticket.updatedAt} now={now} />
        </div>
        <div
          className="mt-0.5 flex items-center gap-1.5"
        >
          {ticket.hasUnread && (
            <span
              aria-label="unread"
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ background: '#f59e0b' }}
            />
          )}
          <span
            className="truncate text-[13px]"
            style={{
              color: 'var(--text-1)',
              fontWeight: ticket.hasUnread ? 600 : 500,
            }}
          >
            {ticket.subject}
          </span>
        </div>
        <div className="mt-1 flex items-center gap-1.5">
          <TicketStatusPill status={ticket.status} />
          <TicketPriorityPill priority={ticket.priority} />
          {ticket.assignedToName == null && (
            <span
              className="inline-flex h-5 items-center rounded-full px-2 text-[10.5px] font-medium"
              style={{ background: 'var(--tone-warning-bg)', color: 'var(--tone-warning-fg)' }}
            >
              Unassigned
            </span>
          )}
        </div>
        <div className="mt-1 flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-3)' }}>
          <span className="truncate">{ticket.createdByName}</span>
          <span aria-hidden>·</span>
          <span className="truncate" style={{ color: 'var(--text-4)' }}>
            {ticket.category}
          </span>
        </div>
      </Link>
    </li>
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
    next.delete('selected');
    const qs = next.toString();
    return qs ? `/internal/tickets?${qs}` : '/internal/tickets';
  }

  return (
    <details className="relative">
      <summary
        className="inline-flex h-6 cursor-pointer list-none items-center gap-1 rounded-full px-2 text-[11.5px] font-medium"
        style={{
          background: active ? 'var(--accent-tint)' : 'var(--bg-surface)',
          border: `1px solid ${active ? 'var(--accent-border)' : 'var(--border-1)'}`,
          color: active ? 'var(--accent)' : 'var(--text-2)',
        }}
      >
        <span>{label}</span>
        {active && (
          <span className="font-semibold">: {options.find((o) => o.value === value)?.label ?? value}</span>
        )}
        <svg width={9} height={9} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
          <path d="M2 4l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </summary>
      <div
        className="absolute z-10 mt-1 min-w-[140px] rounded-md p-1 shadow-md"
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
            className="block rounded px-2 py-1 text-[12px]"
            style={{ color: value === o.value ? 'var(--accent)' : 'var(--text-1)' }}
          >
            {o.label}
          </Link>
        ))}
      </div>
    </details>
  );
}

function SearchInput({ initialValue }: { initialValue: string }) {
  const params = useSearchParams();
  const pathname = usePathname();

  return (
    <form
      action={pathname}
      method="get"
      className="px-3 py-2"
      style={{ borderBottom: '1px solid var(--border-1)' }}
    >
      {/* Preserve other query params (filters + selected ticket) on submit */}
      {Array.from(params.entries())
        .filter(([k]) => k !== 'q')
        .map(([k, v]) => (
          <input key={k} type="hidden" name={k} value={v} />
        ))}
      <div
        className="flex h-7 items-center gap-1.5 rounded-md px-2"
        style={{ background: 'var(--bg-surface-2)', border: '1px solid var(--border-1)' }}
      >
        <svg width={13} height={13} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" style={{ color: 'var(--text-3)' }} aria-hidden>
          <circle cx="7" cy="7" r="4.5" />
          <path d="M10.5 10.5l3 3" strokeLinecap="round" />
        </svg>
        <input
          type="search"
          name="q"
          defaultValue={initialValue}
          placeholder="Search subject, ticket #, requester…"
          className="flex-1 bg-transparent text-[12.5px] outline-none"
          style={{ color: 'var(--text-1)' }}
        />
      </div>
    </form>
  );
}

function matchPreset(params: URLSearchParams): string {
  const ignored = new Set(['q', 'selected']);
  const presentKeys = Array.from(params.keys()).filter((k) => !ignored.has(k));
  for (const v of PRESET_VIEWS) {
    const targetKeys = Object.keys(v.params);
    if (presentKeys.length !== targetKeys.length) continue;
    if (targetKeys.every((k) => params.get(k) === v.params[k])) return v.id;
  }
  return '';
}
