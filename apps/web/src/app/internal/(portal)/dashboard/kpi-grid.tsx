// FEAT-091 — 4-column KPI grid with deltas vs previous 24h.
// Color of the delta follows the metric: more is better for tenants/users/apps;
// neutral for audit volume; less is better for openTickets (invert).
//
// FEAT-097 — extends to 5 columns when `storage` is present (sum used / sum
// quota across all tenants). Storage tile has no delta — its tone is driven by
// percent-used thresholds: <70% neutral, 70–90% attention, >90% critical.

import { formatNumber, formatDelta, deltaTone, formatBytes } from './time-ago';
import type { TriageKpi, TriageKpis, TriageStorage } from './types';

interface Props {
  kpis: TriageKpis;
  storage: TriageStorage | null;
}

export function KpiGrid({ kpis, storage }: Props) {
  const cols = storage ? 'lg:grid-cols-5' : 'lg:grid-cols-4';
  return (
    <div className={`mb-4 grid grid-cols-2 gap-3 ${cols}`}>
      <Kpi label="Tenants" kpi={kpis.tenants} sub={subForTenants(kpis.tenants)} />
      <Kpi label="Active users (24h)" kpi={kpis.activeUsers} sub="Users with audit activity" />
      <Kpi label="Audit events (24h)" kpi={kpis.audit24h} sub="Platform-only" tone="neutral" />
      <Kpi label="Open tickets" kpi={kpis.openTickets} sub={subForTickets(kpis.openTickets)} invert />
      {storage && <StorageKpi storage={storage} />}
    </div>
  );
}

interface KpiProps {
  label: string;
  kpi: TriageKpi;
  sub?: string;
  /** When true, a positive delta is rendered as "bad" (e.g. ticket inflow). */
  invert?: boolean;
  /** Force neutral coloring regardless of sign. */
  tone?: 'neutral';
}

function Kpi({ label, kpi, sub, invert, tone }: KpiProps) {
  const t = tone === 'neutral' ? 'neutral' : deltaTone(kpi.delta, invert);
  const color =
    t === 'success' ? '#15803d' :
    t === 'critical' ? '#b91c1c' :
    'var(--text-3)';

  return (
    <div
      className="rounded-lg p-3.5"
      style={{
        background: 'var(--bg-surface)',
        border: '1px solid var(--border-1)',
      }}
    >
      <div className="text-[11px] font-semibold uppercase" style={{ color: 'var(--text-3)', letterSpacing: '0.05em' }}>
        {label}
      </div>
      <div className="mt-1.5 flex items-baseline gap-1.5">
        <span className="text-2xl font-semibold tabular-nums" style={{ letterSpacing: '-0.02em' }}>
          {formatNumber(kpi.value)}
        </span>
        {kpi.delta !== 0 && (
          <span className="text-[11.5px] font-semibold tabular-nums" style={{ color }}>
            {formatDelta(kpi.delta, kpi.deltaPct)}
          </span>
        )}
      </div>
      {sub && (
        <div className="mt-1 text-[11.5px]" style={{ color: 'var(--text-3)' }}>
          {sub}
        </div>
      )}
    </div>
  );
}

function StorageKpi({ storage }: { storage: TriageStorage }) {
  const tone = storageTone(storage.percentUsed);
  const color =
    tone === 'critical' ? '#b91c1c' :
    tone === 'attention' ? '#b45309' :
    'var(--text-3)';

  return (
    <div
      className="rounded-lg p-3.5"
      style={{
        background: 'var(--bg-surface)',
        border: '1px solid var(--border-1)',
      }}
    >
      <div className="text-[11px] font-semibold uppercase" style={{ color: 'var(--text-3)', letterSpacing: '0.05em' }}>
        Storage used
      </div>
      <div className="mt-1.5 flex items-baseline gap-1.5">
        <span className="text-2xl font-semibold tabular-nums" style={{ letterSpacing: '-0.02em', color }}>
          {storage.percentUsed}%
        </span>
      </div>
      <div className="mt-1 text-[11.5px]" style={{ color: 'var(--text-3)' }}>
        {formatBytes(storage.usedBytes)} of {formatBytes(storage.quotaBytes)} platform quota
      </div>
    </div>
  );
}

function storageTone(percentUsed: number): 'neutral' | 'attention' | 'critical' {
  if (percentUsed > 90) return 'critical';
  if (percentUsed >= 70) return 'attention';
  return 'neutral';
}

function subForTenants(t: TriageKpi): string {
  if (t.delta === 0) return 'No new sign-ups in 24h';
  if (t.delta > 0) return `${t.delta} new in last 24h`;
  return `${Math.abs(t.delta)} fewer than prev 24h`;
}

function subForTickets(t: TriageKpi): string {
  if (t.delta === 0) return 'Inflow steady';
  if (t.delta > 0) return `${t.delta} more arrived than yesterday`;
  return `${Math.abs(t.delta)} fewer than yesterday`;
}
