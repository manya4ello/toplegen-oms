'use client';

// FEAT-092 — filter chips + hardcoded preset views for the Tenants list.
// All state lives in the URL so the dashboard ActionStrip can deep-link
// (e.g. `?trialExpiringIn=7d`).
//
// Saved views are NOT used here — the saved-views API is tenant-scoped and
// not wired for internal staff. We render fixed preset views instead;
// switching to user-managed views is tracked as a follow-up.

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';

const PRESET_VIEWS = [
  { id: 'all',     label: 'All',         params: {} as Record<string, string> },
  { id: 'trial',   label: 'On trial',    params: { status: 'trial_active' } },
  { id: 'expired', label: 'Expired',     params: { status: 'trial_expired' } },
  { id: 'frozen',  label: 'Frozen',      params: { frozen: '1' } },
  { id: 'test',    label: 'Test tenants', params: { test: '1' } },
  { id: 'expiring', label: 'Expiring < 7d', params: { trialExpiringIn: '7d' } },
];

const STATUS_OPTIONS = [
  { value: 'trial_active',  label: 'Trial' },
  { value: 'active',        label: 'Active' },
  { value: 'trial_expired', label: 'Trial expired' },
  { value: 'suspended',     label: 'Suspended' },
];

const PLAN_OPTIONS = [
  { value: 'trial',      label: 'Trial' },
  { value: 'starter',    label: 'Starter' },
  { value: 'growth',     label: 'Growth' },
  { value: 'enterprise', label: 'Enterprise' },
];

export function TenantPresetViews() {
  const params = useSearchParams();
  const activeId = matchPresetView(params);

  return (
    <div className="flex flex-wrap items-center gap-1">
      {PRESET_VIEWS.map((v) => {
        const active = v.id === activeId;
        const url = new URLSearchParams(v.params).toString();
        return (
          <Link
            key={v.id}
            href={url ? `/internal/tenants?${url}` : '/internal/tenants'}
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
  );
}

export function TenantFilterChips({ totalCount }: { totalCount: number }) {
  const params = useSearchParams();

  const status = params.get('status');
  const plan = params.get('plan');
  const frozen = params.get('frozen');
  const test = params.get('test');
  const trialExpiringIn = params.get('trialExpiringIn');
  const search = params.get('q');

  const has =
    !!status || !!plan || !!frozen || !!test || !!trialExpiringIn || !!search;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Selector
        currentKey="status"
        currentValue={status}
        label="Status"
        options={STATUS_OPTIONS}
      />
      <Selector
        currentKey="plan"
        currentValue={plan}
        label="Plan"
        options={PLAN_OPTIONS}
      />
      <Toggle currentKey="frozen" active={frozen === '1'} label="Frozen" />
      <Toggle currentKey="test" active={test === '1'} label="Test" />

      {has && (
        <Link
          href="/internal/tenants"
          scroll={false}
          className="h-7 rounded-full px-3 text-[12px] font-medium inline-flex items-center"
          style={{ color: 'var(--text-3)', textDecoration: 'underline' }}
        >
          Clear all
        </Link>
      )}

      <span className="ms-auto text-[11.5px]" style={{ color: 'var(--text-3)' }}>
        {totalCount} tenant{totalCount === 1 ? '' : 's'}
      </span>
    </div>
  );
}

function Selector({
  currentKey,
  currentValue,
  label,
  options,
}: {
  currentKey: string;
  currentValue: string | null;
  label: string;
  options: { value: string; label: string }[];
}) {
  const params = useSearchParams();
  const active = currentValue !== null;

  function buildHref(newValue: string | null) {
    const next = new URLSearchParams(params.toString());
    if (newValue === null) next.delete(currentKey);
    else next.set(currentKey, newValue);
    const qs = next.toString();
    return qs ? `/internal/tenants?${qs}` : '/internal/tenants';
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
        {active && (
          <span className="font-semibold">
            : {options.find((o) => o.value === currentValue)?.label ?? currentValue}
          </span>
        )}
        <svg width={9} height={9} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
          <path d="M2 4l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </summary>
      <div
        className="absolute z-10 mt-1 min-w-[180px] rounded-md p-1 shadow-md"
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
            style={{ color: currentValue === o.value ? 'var(--accent)' : 'var(--text-1)' }}
          >
            {o.label}
          </Link>
        ))}
      </div>
    </details>
  );
}

function Toggle({
  currentKey,
  active,
  label,
}: {
  currentKey: string;
  active: boolean;
  label: string;
}) {
  const params = useSearchParams();
  const next = new URLSearchParams(params.toString());
  if (active) next.delete(currentKey);
  else next.set(currentKey, '1');
  const qs = next.toString();
  const href = qs ? `/internal/tenants?${qs}` : '/internal/tenants';

  return (
    <Link
      href={href}
      scroll={false}
      className="h-7 rounded-full px-3 text-[12px] font-medium inline-flex items-center"
      style={{
        background: active ? 'var(--accent-tint)' : 'var(--bg-surface)',
        border: `1px solid ${active ? 'var(--accent-border)' : 'var(--border-1)'}`,
        color: active ? 'var(--accent)' : 'var(--text-2)',
      }}
    >
      {label}
    </Link>
  );
}

function matchPresetView(params: URLSearchParams): string {
  const keys = Array.from(params.keys()).filter((k) => k !== 'q');
  for (const v of PRESET_VIEWS) {
    const targetKeys = Object.keys(v.params);
    if (keys.length !== targetKeys.length) continue;
    if (targetKeys.every((k) => params.get(k) === v.params[k])) return v.id;
  }
  return '';
}
