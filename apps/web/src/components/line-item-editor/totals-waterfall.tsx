/**
 * Totals waterfall slot for the LineItemEditor (FEAT-080 / Brief §4.2).
 *
 * Designed to sit in the editor's `renderTotals` slot. Shows the price
 * waterfall (subtotal → discounts → overrides → final total) as inline
 * chips connected by arrows, plus an optional CurrencyRateLock chip
 * surfaced from the FEAT-072 primitive.
 *
 * No state of its own — this is a pure presentation component. The host
 * computes the steps and passes them in.
 */

import { CurrencyRateLock, type FxRateState } from '../currency-rate-lock';
import { Pill } from '../pill';
import type { ReactNode } from 'react';

export interface TotalsWaterfallStep {
  label: string;
  type: 'base' | 'discount' | 'override' | 'floor_check';
  /** Signed value contributed by this step (e.g. -500 for a 5% discount). */
  value: number;
  /** Running total after this step is applied. */
  runningTotal: number;
  /** Optional human-readable detail (shown in the chip's tooltip). */
  detail?: string;
}

interface FxLockProps {
  fromCurrency: string;
  toCurrency: string;
  rate: number;
  lockedAt: string | null;
  source: string;
  state?: FxRateState;
  currentRate?: number;
  reason?: string;
}

interface Props {
  /** ISO currency code for the running total (e.g. 'USD'). */
  currency: string;
  /** Pre-discount subtotal — shown as the first chip. */
  subtotal: number;
  /** Final total after all steps. */
  total: number;
  /** Optional waterfall steps between subtotal and total. */
  steps?: TotalsWaterfallStep[];
  /** Optional FX-lock chip rendered at the end. */
  fx?: FxLockProps;
  /** Optional left-side label, e.g. "5 lines". */
  leadingNote?: ReactNode;
}

export function TotalsWaterfall({
  currency, subtotal, total, steps = [], fx, leadingNote,
}: Props) {
  const showWaterfall = steps.length > 0;
  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 10,
        fontSize: 12,
      }}
    >
      {leadingNote && (
        <span style={{ color: 'var(--text-3)' }}>{leadingNote}</span>
      )}

      {showWaterfall && (
        <>
          <Chip label="Subtotal" value={formatMoney(subtotal, currency)} tone="neutral" />
          {steps.map((step, idx) => (
            <Step key={`${step.label}-${idx}`} step={step} currency={currency} />
          ))}
          <Arrow />
        </>
      )}

      <span style={{ fontWeight: 600, color: 'var(--text-1)' }}>
        Total = <strong>{formatMoney(total, currency)}</strong>
      </span>

      {fx && (
        <CurrencyRateLock
          fromCurrency={fx.fromCurrency}
          toCurrency={fx.toCurrency}
          rate={fx.rate}
          lockedAt={fx.lockedAt}
          source={fx.source}
          state={fx.state}
          currentRate={fx.currentRate}
          reason={fx.reason}
          variant="chip"
        />
      )}
    </div>
  );
}

function Step({ step, currency }: { step: TotalsWaterfallStep; currency: string }) {
  const tone =
    step.type === 'discount' ? 'success' :
    step.type === 'override' ? 'attention' :
    step.type === 'floor_check' ? 'critical' :
    'neutral';
  return (
    <>
      <Arrow />
      <span title={step.detail}>
        <Pill tone={tone} size="sm" dot={false}>
          {step.label}
          <span style={{ marginInlineStart: 6, fontVariantNumeric: 'tabular-nums' }}>
            {step.value > 0 ? '+' : ''}{formatMoney(step.value, currency)}
          </span>
        </Pill>
      </span>
    </>
  );
}

function Chip({ label, value, tone }: { label: string; value: string; tone: 'neutral' }) {
  return (
    <Pill tone={tone} size="sm" dot={false}>
      {label}
      <span style={{ marginInlineStart: 6, fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>
        {value}
      </span>
    </Pill>
  );
}

function Arrow() {
  return (
    <svg width={11} height={11} viewBox="0 0 24 24" fill="none" stroke="var(--text-4)"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}

function formatMoney(value: number, currency: string): string {
  const formatted = value.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${currency} ${formatted}`;
}
