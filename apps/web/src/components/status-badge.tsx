import { humanize } from '@/lib/labels';
import type { CSSProperties } from 'react';
import type { Tone } from './pill';

/**
 * Colored pill badge for any status/enum value.
 * Rule §4.5: inline-flex w-fit items-center rounded-full px-2.5 py-0.5 text-xs font-medium
 * Rule §1.2: always show a human-readable label, never a raw enum.
 *
 * Internally backed by the unified tone-token system (design brief §4.4).
 * The legacy variant API is kept (success/warning/danger/info/neutral/purple/blue)
 * so existing call sites work; each maps onto a canonical tone.
 */

type BadgeVariant =
  // Semantic
  | 'success'   // confirmed, active, delivered, approved
  | 'warning'   // pending, in_progress, attention
  | 'danger'    // overdue, critical, cancelled, rejected
  | 'info'      // info, in_transit, sent
  | 'neutral'   // draft, archived, inactive
  | 'purple'    // converted, special states
  | 'blue';     // new, open

const VARIANT_TO_TONE: Record<BadgeVariant, Tone> = {
  success: 'success',
  warning: 'attention', // amber/pending bucket
  danger:  'critical',
  info:    'info',
  neutral: 'neutral',
  purple:  'purple',
  blue:    'info',      // new/open also reads as "info" in the canonical taxonomy
};

// Auto-detect variant from known enum values
const AUTO_VARIANT: Record<string, BadgeVariant> = {
  // Success states
  active: 'success', confirmed: 'success', approved: 'success',
  delivered: 'success', received: 'success', matched: 'success',
  resolved: 'success', cleared: 'success', selected: 'success',
  customs_cleared: 'success', delivered_to_warehouse: 'success',
  ready_for_delivery: 'success', responded: 'success',
  // Warning states
  stale: 'warning',
  pending: 'warning', in_progress: 'warning', in_review: 'warning',
  pending_dispatch: 'warning', pending_clearance: 'warning',
  under_review: 'warning', partially_received: 'warning',
  partially_shipped: 'warning', partially_matched: 'warning',
  at_customs: 'warning', attention: 'warning', allocated: 'warning',
  in_fulfillment: 'warning', awaiting_approval: 'warning',
  // Danger states
  overdue: 'danger', critical: 'danger', cancelled: 'danger',
  rejected: 'danger', expired: 'danger', on_hold: 'danger',
  held: 'danger', disputed: 'danger', written_off: 'danger',
  inactive: 'danger',
  // Info states
  sent: 'info', in_transit: 'info', dispatched: 'info',
  shipped: 'info', acknowledged: 'info',
  // Neutral states
  draft: 'neutral', archived: 'neutral', not_applicable: 'neutral',
  not_required: 'neutral', spam: 'neutral', deferred: 'neutral',
  // Purple states
  converted: 'purple', converted_to_po: 'purple',
  // Blue states
  new: 'blue', open: 'blue', issued: 'blue',
  // Warning / terminal
  superseded: 'warning',
};

interface StatusBadgeProps {
  /** The raw enum value from the API */
  value: string | null | undefined;
  /** Optional label map — if omitted, humanizes the value */
  labelMap?: Record<string, string>;
  /** Override the auto-detected variant */
  variant?: BadgeVariant;
  className?: string;
}

export function StatusBadge({ value, labelMap, variant, className = '' }: StatusBadgeProps) {
  if (!value) return null;

  const displayLabel = labelMap?.[value] ?? humanize(value);
  const resolvedVariant = variant ?? AUTO_VARIANT[value] ?? 'neutral';
  const tone = VARIANT_TO_TONE[resolvedVariant];

  const style: CSSProperties = {
    background: `var(--tone-${tone}-bg)`,
    color:      `var(--tone-${tone}-fg)`,
    borderColor: `var(--tone-${tone}-bd)`,
  };

  return (
    <span
      className={`inline-flex w-fit items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${className}`}
      style={style}
    >
      {displayLabel}
    </span>
  );
}
