/**
 * CurrencyRateLock — design brief §4.6.
 *
 * Indicator + control for the FX rate fixed on a document.
 *
 * States:
 *   live      = no lock icon, rate refreshes on view
 *   locked    = 🔒 icon, rate frozen at post date (default for posted docs)
 *   stale     = >24h old on a draft → amber dot + tooltip "may be outdated"
 *   override  = pencil icon + required reason
 *
 * Must contain (per brief): rate value, timestamp + tz, source attribution,
 * lock state icon, variance badge if live differs from locked.
 */

import { Pill } from './pill';
import type { CSSProperties } from 'react';

export type FxRateState = 'live' | 'locked' | 'stale' | 'override';

interface CurrencyRateLockProps {
  /** Base currency ISO code (e.g. 'USD') */
  fromCurrency: string;
  /** Quote currency ISO code (e.g. 'EUR') */
  toCurrency: string;
  /** Rate value: 1 fromCurrency = N toCurrency */
  rate: number;
  /** ISO datetime when the rate was captured */
  lockedAt: string | null;
  /** Source of the rate (e.g. 'ECB', 'CBR', 'BOI', 'Manual', 'Xe') */
  source: string;
  /** Lock state */
  state?: FxRateState;
  /** Current live rate, if known. When set and differs from `rate`, shows variance badge. */
  currentRate?: number;
  /** Reason for manual override (required when state='override') */
  reason?: string;
  /** Variant: chip (one-line), expanded (multi-line in totals footer) */
  variant?: 'chip' | 'expanded';
  className?: string;
}

const ICONS = {
  lock: (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="5" y="11" width="14" height="9" rx="1" />
      <path d="M8 11V8a4 4 0 018 0v3" />
    </svg>
  ),
  unlock: (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="5" y="11" width="14" height="9" rx="1" />
      <path d="M8 11V8a4 4 0 018-1.5" />
    </svg>
  ),
  pencil: (
    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 20h4L20 8l-4-4L4 16z" />
    </svg>
  ),
} as const;

function formatRate(rate: number) {
  // Use 4-6 significant figures depending on magnitude
  if (rate >= 100) return rate.toFixed(2);
  if (rate >= 1) return rate.toFixed(4);
  return rate.toFixed(6);
}

function formatTs(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  // YYYY-MM-DD HH:mm UTC — readable + unambiguous for international users
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

function variancePct(locked: number, current: number) {
  if (!locked || !current) return null;
  const v = ((current - locked) / locked) * 100;
  return Number.isFinite(v) ? v : null;
}

export function CurrencyRateLock({
  fromCurrency,
  toCurrency,
  rate,
  lockedAt,
  source,
  state = 'locked',
  currentRate,
  reason,
  variant = 'chip',
  className = '',
}: CurrencyRateLockProps) {
  const variance = currentRate !== undefined ? variancePct(rate, currentRate) : null;
  const variancePillTone = variance !== null && Math.abs(variance) >= 1 ? 'attention' : 'neutral';

  const stateIcon =
    state === 'override' ? ICONS.pencil :
    state === 'live' ? ICONS.unlock :
    ICONS.lock;

  const stateLabel =
    state === 'live'     ? 'Live' :
    state === 'locked'   ? 'Locked' :
    state === 'stale'    ? 'Stale' :
    'Override';

  const tone =
    state === 'stale'    ? 'attention' :
    state === 'override' ? 'attention' :
    state === 'live'     ? 'info' :
    'neutral';

  const rateText = `1 ${fromCurrency} = ${formatRate(rate)} ${toCurrency}`;

  if (variant === 'chip') {
    const titleParts = [
      rateText,
      lockedAt ? `as of ${formatTs(lockedAt)}` : null,
      `source: ${source}`,
      reason ? `reason: ${reason}` : null,
      variance !== null ? `live: ${variance >= 0 ? '+' : ''}${variance.toFixed(2)}%` : null,
    ].filter(Boolean);
    return (
      <span
        className={`mono ${className}`}
        title={titleParts.join(' · ')}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
      >
        <Pill tone={tone} size="sm" icon={stateIcon}>
          {rateText}
        </Pill>
        {variance !== null && Math.abs(variance) >= 0.5 && (
          <Pill tone={variancePillTone} size="sm">
            {variance >= 0 ? '+' : ''}{variance.toFixed(1)}%
          </Pill>
        )}
      </span>
    );
  }

  // expanded — multi-line panel for totals footers
  const labelStyle: CSSProperties = { fontSize: 11, color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: 0.4 };
  const valueStyle: CSSProperties = { fontSize: 13, color: 'var(--text-1)' };
  return (
    <div className={`mono ${className}`} style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 10, borderRadius: 6, background: 'var(--bg-surface-2)', border: '1px solid var(--border-1)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Pill tone={tone} size="sm" icon={stateIcon}>{stateLabel}</Pill>
        <span style={valueStyle}>{rateText}</span>
        {variance !== null && Math.abs(variance) >= 0.5 && (
          <Pill tone={variancePillTone} size="sm">
            {variance >= 0 ? '+' : ''}{variance.toFixed(2)}% vs current
          </Pill>
        )}
      </div>
      <div style={{ display: 'flex', gap: 14, fontSize: 11 }}>
        {lockedAt && <span><span style={labelStyle}>As of: </span>{formatTs(lockedAt)}</span>}
        <span><span style={labelStyle}>Source: </span>{source}</span>
      </div>
      {reason && (
        <div style={{ fontSize: 11 }}>
          <span style={labelStyle}>Reason: </span>{reason}
        </div>
      )}
    </div>
  );
}
