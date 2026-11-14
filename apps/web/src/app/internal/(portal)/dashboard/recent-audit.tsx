// FEAT-091 — last 5 platform audit events with link to the full log.
// Avatars use existing primitive; we only have `actorLogin`, so the avatar
// shows initials derived from the login.

import Link from 'next/link';
import { Avatar } from '@/components/avatar';
import { timeAgo } from './time-ago';
import type { RecentAuditItem } from './types';

interface Props {
  items: RecentAuditItem[];
}

export function RecentAudit({ items }: Props) {
  return (
    <Card
      title="Recent audit"
      action={
        <Link
          href="/internal/audit"
          className="text-[11.5px] font-medium"
          style={{ color: 'var(--accent)' }}
        >
          Open audit log →
        </Link>
      }
    >
      {items.length === 0 ? (
        <div className="px-3 py-6 text-center text-[12.5px]" style={{ color: 'var(--text-3)' }}>
          No platform audit events yet.
        </div>
      ) : (
        <ul className="divide-y" style={{ borderColor: 'var(--border-1)' }}>
          {items.map((item) => (
            <li
              key={item.id}
              className="flex items-center gap-2.5 px-3 py-2 text-xs"
            >
              <Avatar name={item.actorLogin ?? '—'} size="xs" />
              <span className="font-medium" style={{ color: 'var(--text-1)' }}>
                {item.actorLogin ?? 'system'}
              </span>
              <span
                className="font-mono text-[10.5px]"
                style={{
                  background: 'var(--bg-surface-2)',
                  border: '1px solid var(--border-1)',
                  color: 'var(--text-2)',
                  borderRadius: 3,
                  padding: '1px 5px',
                }}
              >
                {item.action}
              </span>
              <span style={{ color: 'var(--text-3)' }}>on</span>
              <span className="truncate" style={{ color: 'var(--text-2)' }}>
                {item.entityLabel ?? item.entityType}
              </span>
              <span className="flex-1 truncate text-end" style={{ color: 'var(--text-4)' }}>
                {item.tenantName ?? '—'}
              </span>
              <span
                className="w-12 shrink-0 text-end font-mono text-[11px] tabular-nums"
                style={{ color: 'var(--text-4)' }}
              >
                {timeAgo(item.createdAt)}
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
