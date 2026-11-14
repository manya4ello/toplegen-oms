// FEAT-091 — recent tenant lifecycle changes (registered / frozen / reactivated /
// trial_expired / plan_changed / deleted_permanent). Empty state when nothing
// happened in the last 24h.

import Link from 'next/link';
import { timeAgo } from './time-ago';
import type { LifecycleEvent, PulseItem } from './types';

interface Props {
  items: PulseItem[];
}

const DOT_COLOR: Record<LifecycleEvent, string> = {
  registered:        '#3b82f6',
  reactivated:       '#10b981',
  frozen:            '#ef4444',
  trial_expired:     '#f59e0b',
  plan_changed:      '#8b5cf6',
  deleted_permanent: '#7f1d1d',
};

export function LifecyclePulse({ items }: Props) {
  return (
    <Card
      title="Tenant lifecycle · last 24h"
      action={
        <Link
          href="/internal/tenants"
          className="text-[11.5px] font-medium"
          style={{ color: 'var(--accent)' }}
        >
          See all tenants →
        </Link>
      }
    >
      {items.length === 0 ? (
        <div className="px-3 py-6 text-center text-[12.5px]" style={{ color: 'var(--text-3)' }}>
          No tenant changes in the last 24 hours.
        </div>
      ) : (
        <ul className="divide-y" style={{ borderColor: 'var(--border-1)' }}>
          {items.map((item, idx) => (
            <li
              key={`${item.tenantId}-${item.at}-${idx}`}
              className="flex items-center gap-2.5 px-3 py-2 text-[12.5px]"
            >
              <span
                aria-hidden
                className="inline-block h-2 w-2 shrink-0 rounded-full"
                style={{ background: DOT_COLOR[item.event] }}
              />
              <span className="font-medium" style={{ color: 'var(--text-1)' }}>
                {item.tenantName}
              </span>
              {item.tenantSlug && (
                <span className="font-mono text-[11px]" style={{ color: 'var(--text-4)' }}>
                  {item.tenantSlug}
                </span>
              )}
              <span className="flex-1 truncate text-end" style={{ color: 'var(--text-3)' }}>
                {item.detail}
              </span>
              <span
                className="w-12 shrink-0 text-end font-mono text-[11px] tabular-nums"
                style={{ color: 'var(--text-4)' }}
              >
                {timeAgo(item.at)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Card({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div
      className="rounded-[10px]"
      style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-1)' }}
    >
      <div
        className="flex items-center justify-between px-3.5 py-3"
        style={{ borderBottom: '1px solid var(--border-1)' }}
      >
        <div className="text-[13px] font-semibold">{title}</div>
        {action}
      </div>
      <div className="p-1.5">{children}</div>
    </div>
  );
}
