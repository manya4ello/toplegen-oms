// FEAT-091 — top action strip: shown only when at least one action chip > 0.
// Each chip links to a pre-filtered list page (FEAT-092/093 will parse the
// query string).

import Link from 'next/link';
import type { TriageActions } from './types';

interface Props {
  actions: TriageActions;
}

export function ActionStrip({ actions }: Props) {
  const items = [
    { label: 'Pending applications', count: actions.pendingApplications, href: '/internal/applications?status=pending' },
    { label: 'Unassigned urgent', count: actions.unassignedUrgentTickets, href: '/internal/tickets?status=open&assignedToId=null&priority=urgent' },
    { label: 'Trials < 7d', count: actions.trialExpiringIn7d, href: '/internal/tenants?trialExpiringIn=7d' },
  ].filter((i) => i.count > 0);

  if (items.length === 0) return null;
  const total = items.reduce((s, i) => s + i.count, 0);

  return (
    <div
      className="mb-4 flex items-center gap-2 rounded-[10px] p-3"
      style={{
        background: 'linear-gradient(90deg, #fff7ed 0%, #fefbf3 100%)',
        border: '1px solid #fed7aa',
      }}
    >
      <span
        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md"
        style={{ background: '#f59e0b', color: '#fff' }}
        aria-hidden
      >
        <svg width={14} height={14} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8 1.5L14.5 13H1.5L8 1.5z" />
          <path d="M8 6v3.5M8 11.5v0.1" />
        </svg>
      </span>
      <div className="flex-1">
        <div className="text-[13px] font-semibold" style={{ color: '#7c2d12' }}>
          Action required
        </div>
        <div className="mt-0.5 text-xs" style={{ color: '#9a3412' }}>
          {total} item{total === 1 ? '' : 's'} need a super_admin&apos;s attention.
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {items.map((i) => (
          <Link
            key={i.label}
            href={i.href}
            className="inline-flex h-[26px] items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition hover:bg-amber-50"
            style={{
              border: '1px solid #fdba74',
              background: '#fff',
              color: '#7c2d12',
            }}
          >
            {i.label}
            <span className="font-bold tabular-nums">{i.count}</span>
          </Link>
        ))}
      </div>
    </div>
  );
}
