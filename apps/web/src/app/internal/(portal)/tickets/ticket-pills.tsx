// FEAT-093 — status / priority / aging pills shared between list rows and the
// properties rail. Inline tone tokens so the rail and the list panel render
// identical visuals.

import type { ReactNode } from 'react';

const STATUS: Record<
  string,
  { label: string; bg: string; fg: string }
> = {
  new:         { label: 'New',         bg: 'var(--tone-info-bg)',      fg: 'var(--tone-info-fg)' },
  in_progress: { label: 'In progress', bg: 'var(--tone-attention-bg)', fg: 'var(--tone-attention-fg)' },
  pending:     { label: 'Pending',     bg: 'var(--tone-purple-bg)',    fg: 'var(--tone-purple-fg)' },
  resolved:    { label: 'Resolved',    bg: 'var(--tone-success-bg)',   fg: 'var(--tone-success-fg)' },
  closed:      { label: 'Closed',      bg: 'var(--tone-neutral-bg)',   fg: 'var(--tone-neutral-fg)' },
};

export function TicketStatusPill({ status }: { status: string }) {
  const cfg = STATUS[status] ?? { label: status, bg: 'var(--tone-neutral-bg)', fg: 'var(--tone-neutral-fg)' };
  return <Pill bg={cfg.bg} fg={cfg.fg}>{cfg.label}</Pill>;
}

const PRIORITY: Record<string, { label: string; bg: string; fg: string }> = {
  low:    { label: 'Low',    bg: 'var(--tone-neutral-bg)',  fg: 'var(--tone-neutral-fg)' },
  normal: { label: 'Normal', bg: 'var(--tone-info-bg)',     fg: 'var(--tone-info-fg)' },
  high:   { label: 'High',   bg: 'var(--tone-warning-bg)',  fg: 'var(--tone-warning-fg)' },
  urgent: { label: 'Urgent', bg: 'var(--tone-critical-bg)', fg: 'var(--tone-critical-fg)' },
};

export function TicketPriorityPill({ priority }: { priority: string }) {
  const cfg = PRIORITY[priority] ?? PRIORITY.normal!;
  return <Pill bg={cfg.bg} fg={cfg.fg}>{cfg.label}</Pill>;
}

/** Aging chip: critical for > 24h without staff response on open tickets. */
export function TicketAging({ updatedAt, now }: { updatedAt: string; now: number }) {
  const hours = Math.floor((now - new Date(updatedAt).getTime()) / 3600_000);
  if (hours < 24) {
    return (
      <span
        className="inline-flex h-5 items-center rounded px-1.5 text-[11px] tabular-nums"
        style={{ color: 'var(--text-3)' }}
      >
        {hours < 1 ? '<1h' : `${hours}h`}
      </span>
    );
  }
  const days = Math.floor(hours / 24);
  const tone = days < 3
    ? { bg: 'var(--tone-attention-bg)', fg: 'var(--tone-attention-fg)' }
    : { bg: 'var(--tone-critical-bg)', fg: 'var(--tone-critical-fg)' };
  return (
    <span
      className="inline-flex h-5 items-center rounded px-1.5 text-[11px] font-medium tabular-nums"
      style={{ background: tone.bg, color: tone.fg }}
    >
      {days}d
    </span>
  );
}

function Pill({ bg, fg, children }: { bg: string; fg: string; children: ReactNode }) {
  return (
    <span
      className="inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium"
      style={{ background: bg, color: fg }}
    >
      {children}
    </span>
  );
}
