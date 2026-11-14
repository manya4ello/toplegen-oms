/**
 * MovementTypeBadge — design brief §4.8.
 *
 * Type classification for inventory ledger entries.
 * Variants: Receipt (IN) / Issue (OUT) / Transfer / Adjustment+/- /
 *           Return / Production / Scrap / Dropship.
 *
 * Rules:
 *  - Tone color per type (green IN, blue OUT, purple/teal transfer,
 *    amber adjustment, red scrap/reversal). Note: red is NOT used for
 *    routine outbound — outbound is normal, not error.
 *  - Sign indicator (+/−) shows on-hand impact direction.
 *  - Abstract icons only — no truck, no warehouse, no industry metaphors.
 */

import type { Tone } from './pill';
import type { ReactElement } from 'react';

export type MovementType =
  | 'receipt'        // IN — inbound supply receipt
  | 'issue'          // OUT — fulfilment / sale
  | 'transfer'       // between warehouses
  | 'adjust_plus'    // positive adjustment (count gain, found stock)
  | 'adjust_minus'   // negative adjustment (loss, write-down)
  | 'return'         // customer or supplier return
  | 'production'     // assembled / produced
  | 'scrap'          // scrap / write-off
  | 'dropship';      // ships direct from supplier to customer (no warehouse touch)

interface CFG {
  tone: Tone;
  label: string;
  icon: ReactElement;
  sign: '+' | '-' | '±' | '↔';
}

function svg(children: ReactElement) {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {children}
    </svg>
  );
}

const CFG: Record<MovementType, CFG> = {
  receipt:      { tone: 'success',   label: 'Receipt',     sign: '+', icon: svg(<><path d="M12 4v12" /><path d="M6 10l6 6 6-6" /><path d="M4 20h16" /></>) },
  issue:        { tone: 'info',      label: 'Issue',       sign: '-', icon: svg(<><path d="M12 20V8" /><path d="M6 14l6-6 6 6" /><path d="M4 4h16" /></>) },
  transfer:     { tone: 'purple',    label: 'Transfer',    sign: '↔', icon: svg(<><path d="M5 8h12" /><path d="M14 5l3 3-3 3" /><path d="M19 16H7" /><path d="M10 19l-3-3 3-3" /></>) },
  adjust_plus:  { tone: 'attention', label: 'Adjust',      sign: '+', icon: svg(<><circle cx="12" cy="12" r="9" /><path d="M12 8v8M8 12h8" /></>) },
  adjust_minus: { tone: 'attention', label: 'Adjust',      sign: '-', icon: svg(<><circle cx="12" cy="12" r="9" /><path d="M8 12h8" /></>) },
  return:       { tone: 'info',      label: 'Return',      sign: '+', icon: svg(<><path d="M9 14l-5-5 5-5" /><path d="M4 9h11a5 5 0 015 5v6" /></>) },
  production:   { tone: 'success',   label: 'Production',  sign: '+', icon: svg(<><rect x="4" y="4" width="16" height="16" rx="2" /><path d="M9 9h6v6H9z" /></>) },
  scrap:        { tone: 'critical',  label: 'Scrap',       sign: '-', icon: svg(<><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" /></>) },
  dropship:     { tone: 'purple',    label: 'Dropship',    sign: '±', icon: svg(<><path d="M3 7h11l3 5h4v6H3z" /><circle cx="7" cy="18" r="2" /><circle cx="17" cy="18" r="2" /></>) },
};

interface MovementTypeBadgeProps {
  type: MovementType;
  /** Optional quantity to display alongside the sign. */
  qty?: number;
  className?: string;
}

export function MovementTypeBadge({ type, qty, className = '' }: MovementTypeBadgeProps) {
  const cfg = CFG[type];
  const showQty = qty !== undefined;

  return (
    <span
      className={`mono ${className}`}
      aria-label={`${cfg.label} ${cfg.sign}${showQty ? qty : ''}`}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        height: 24,
        padding: '0 8px',
        borderRadius: 999,
        fontSize: 11,
        fontWeight: 600,
        textTransform: 'uppercase',
        letterSpacing: 0.4,
        background: `var(--tone-${cfg.tone}-bg)`,
        color: `var(--tone-${cfg.tone}-fg)`,
        border: `1px solid var(--tone-${cfg.tone}-bd)`,
        whiteSpace: 'nowrap',
      }}
    >
      {cfg.icon}
      <span>{cfg.label}</span>
      {showQty && (
        <span aria-hidden style={{ fontWeight: 700 }}>
          {cfg.sign}{Math.abs(qty)}
        </span>
      )}
    </span>
  );
}
