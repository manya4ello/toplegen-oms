/**
 * InventoryCell — design brief §4.3.
 *
 * Visual + numeric indicator of stock availability with breakdown on hover.
 *
 * States:
 *   ● green dot + qty               = fully available (≥ requested)
 *   ◐ amber half + avail/requested ❗ = partial (0 < avail < requested)
 *   ○ red ring + 0 ✗ BO              = backorder
 *   ◐ half-filled + (+30 🚚)         = on-order coming
 *   — em-dash                         = service item / non-stocked
 *
 * Rule: NEVER color-only. Numeric value is always shown.
 */

import type { CSSProperties } from 'react';

interface InventoryCellProps {
  /** Current available quantity (after committed). null/undefined = service item. */
  available: number | null | undefined;
  /** Quantity being requested in the current line/document. */
  requested?: number;
  /** Quantity on order (in PO, expected to land). */
  onOrder?: number;
  /** Quantity on hand at warehouse. */
  onHand?: number;
  /** Quantity reserved/committed to other docs. */
  committed?: number;
  /** Earliest ATP date (when full requested qty becomes available). */
  atpDate?: string | null;
  /** Render mode: compact for grid cells, detail for record headers. */
  variant?: 'compact' | 'detail' | 'movement';
  className?: string;
}

type State = 'service' | 'available' | 'partial' | 'backorder' | 'incoming';

function classify({
  available,
  requested,
  onOrder,
}: Pick<InventoryCellProps, 'available' | 'requested' | 'onOrder'>): State {
  if (available === null || available === undefined) return 'service';
  if (requested === undefined || requested <= 0) {
    return available > 0 ? 'available' : (onOrder && onOrder > 0 ? 'incoming' : 'backorder');
  }
  if (available >= requested) return 'available';
  if (available > 0) return 'partial';
  if (onOrder && onOrder > 0) return 'incoming';
  return 'backorder';
}

const DOT_BY_STATE: Record<State, { color: string; shape: 'full' | 'half' | 'ring' }> = {
  service:   { color: 'var(--text-3)',          shape: 'full' },
  available: { color: 'var(--tone-success-fg)', shape: 'full' },
  partial:   { color: 'var(--tone-attention-fg)', shape: 'half' },
  backorder: { color: 'var(--tone-critical-fg)', shape: 'ring' },
  incoming:  { color: 'var(--tone-info-fg)',     shape: 'half' },
};

function StateDot({ state }: { state: State }) {
  if (state === 'service') {
    return <span aria-hidden style={{ color: 'var(--text-3)', fontSize: 11 }}>—</span>;
  }
  const { color, shape } = DOT_BY_STATE[state];
  if (shape === 'full') {
    return <span aria-hidden style={{ width: 8, height: 8, borderRadius: 99, background: color, display: 'inline-block', flexShrink: 0 }} />;
  }
  if (shape === 'ring') {
    return <span aria-hidden style={{ width: 8, height: 8, borderRadius: 99, border: `1.5px solid ${color}`, display: 'inline-block', flexShrink: 0 }} />;
  }
  // half
  return (
    <svg width="9" height="9" viewBox="0 0 10 10" aria-hidden style={{ flexShrink: 0 }}>
      <circle cx="5" cy="5" r="4" fill="none" stroke={color} strokeWidth="1.5" />
      <path d="M5 1a4 4 0 010 8z" fill={color} />
    </svg>
  );
}

export function InventoryCell({
  available,
  requested,
  onOrder,
  onHand,
  committed,
  atpDate,
  variant = 'compact',
  className = '',
}: InventoryCellProps) {
  const state = classify({ available, requested, onOrder });

  // Service items render an em-dash and nothing else
  if (state === 'service') {
    return <span aria-label="Service item" className={className} style={{ color: 'var(--text-3)' }}>—</span>;
  }

  const tooltipLines: string[] = [];
  if (onHand !== undefined) tooltipLines.push(`On hand: ${onHand}`);
  if (committed !== undefined) tooltipLines.push(`Committed: ${committed}`);
  if (available !== null && available !== undefined) tooltipLines.push(`Available: ${available}`);
  if (onOrder !== undefined && onOrder > 0) tooltipLines.push(`On PO: ${onOrder}`);
  if (atpDate) tooltipLines.push(`ATP: ${atpDate}`);

  const valueLabel = (() => {
    const a = available ?? 0;
    if (state === 'partial' && requested !== undefined) return `${a}/${requested}`;
    if (state === 'backorder') return '0 ✗ BO';
    if (state === 'incoming' && onOrder) return `(+${onOrder} 🚚)`;
    return String(a);
  })();

  if (variant === 'detail') {
    return (
      <div className={className} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <StateDot state={state} />
          <span className="tnum" style={{ fontWeight: 600 }}>{valueLabel}</span>
        </span>
        {tooltipLines.length > 0 && (
          <ul style={{ fontSize: 11, color: 'var(--text-3)', listStyle: 'none', padding: 0, margin: 0 }}>
            {tooltipLines.map((line) => <li key={line}>{line}</li>)}
          </ul>
        )}
      </div>
    );
  }

  // compact (and movement variant) — numeric + dot, with title popover
  const cellStyle: CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 6 };
  return (
    <span
      className={`tnum ${className}`}
      style={cellStyle}
      title={tooltipLines.join(' · ') || undefined}
    >
      <StateDot state={state} />
      <span style={{ fontWeight: 500 }}>{valueLabel}</span>
    </span>
  );
}
