// Status / plan / aging pills for the internal Tenants list and detail.
// Shared so the list and detail render the same visuals.

import type { ReactNode } from 'react';

const STATUS_CFG: Record<
  string,
  { label: string; bg: string; fg: string }
> = {
  trial_active:  { label: 'Trial',         bg: 'var(--tone-info-bg)',     fg: 'var(--tone-info-fg)' },
  active:        { label: 'Active',        bg: 'var(--tone-success-bg)',  fg: 'var(--tone-success-fg)' },
  trial_expired: { label: 'Trial expired', bg: 'var(--tone-attention-bg)', fg: 'var(--tone-attention-fg)' },
  suspended:     { label: 'Suspended',     bg: 'var(--tone-critical-bg)',  fg: 'var(--tone-critical-fg)' },
};

export function TenantStatusPill({ status, frozen }: { status: string; frozen?: boolean }) {
  if (frozen) {
    return <Pill bg="var(--tone-critical-bg)" fg="var(--tone-critical-fg)">Frozen</Pill>;
  }
  const cfg = STATUS_CFG[status] ?? { label: status, bg: 'var(--tone-neutral-bg)', fg: 'var(--tone-neutral-fg)' };
  return <Pill bg={cfg.bg} fg={cfg.fg}>{cfg.label}</Pill>;
}

const PLAN_CFG: Record<string, { bg: string; fg: string }> = {
  trial:      { bg: 'var(--bg-surface-2)', fg: 'var(--text-3)' },
  starter:    { bg: '#e0e7ff',             fg: '#4338ca' },
  growth:     { bg: '#dbeafe',             fg: '#1d4ed8' },
  enterprise: { bg: '#1c2230',             fg: '#fff' },
};

export function TenantPlanPill({ plan }: { plan: string }) {
  const cfg = PLAN_CFG[plan] ?? PLAN_CFG.trial!;
  return (
    <span
      className="inline-flex h-5 items-center rounded px-2 text-[11px] font-semibold capitalize"
      style={{ background: cfg.bg, color: cfg.fg }}
    >
      {plan}
    </span>
  );
}

/** Days-from-now badge — negative = overdue (red), 0-7 = warning (amber), >7 = neutral.
 * `now` must be passed from the caller so the render is pure (no Date.now()
 * inside the component). Use `Date.now()` from the parent server component
 * or `useState(() => Date.now())` from a client parent. */
export function TrialAging({ trialEndsAt, now }: { trialEndsAt: string | null; now: number }) {
  if (!trialEndsAt) return <span style={{ color: 'var(--text-4)' }}>—</span>;
  const ends = new Date(trialEndsAt).getTime();
  const days = Math.floor((ends - now) / 86400_000);

  let bg = 'transparent';
  let fg = 'var(--text-2)';
  if (days < 0) { bg = 'var(--tone-critical-bg)'; fg = 'var(--tone-critical-fg)'; }
  else if (days < 7) { bg = 'var(--tone-warning-bg)'; fg = 'var(--tone-warning-fg)'; }
  else if (days < 14) { bg = 'var(--tone-attention-bg)'; fg = 'var(--tone-attention-fg)'; }

  const text = days < 0 ? `${Math.abs(days)}d overdue` : days === 0 ? 'today' : `in ${days}d`;
  return (
    <span
      className="inline-flex h-5 items-center rounded px-1.5 text-[11.5px] font-medium tabular-nums"
      style={{ background: bg, color: fg }}
    >
      {text}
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
