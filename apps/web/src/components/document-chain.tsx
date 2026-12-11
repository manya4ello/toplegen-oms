/**
 * DocumentChainVisualization — design brief §4.5.
 *
 * Breadcrumb-with-arrows variant for navigation + status display
 * between linked documents (RFQ → Quotation → Order → Shipment → Invoice).
 *
 * Per-node states:
 *   completed  — earlier in the chain than `current`, subdued
 *   current    — the doc being viewed, bold border + accent
 *   planned    — downstream doc not yet created, dashed border
 *   reversal   — Credit Memo / Return / Refund (red arrow before it)
 *
 * Optional countBadge supports the "→ 3 Shipments" branching pattern
 * when one doc spawns multiple downstream documents (Order → multiple
 * Shipments).
 *
 * Industry-neutral abstract icons only (brief §5.9): no truck, no
 * shopping cart, no factory.
 */

import Link from 'next/link';
import type { CSSProperties, ReactElement } from 'react';
import { Pill, type Tone } from '@/components/pill';

export type DocumentChainType =
  | 'rfq'
  | 'quotation'
  | 'sales_order'
  | 'purchase_order'
  | 'inquiry'
  | 'offer'
  | 'shipment'
  | 'invoice'
  | 'claim';

export type DocumentChainState = 'completed' | 'current' | 'planned' | 'reversal';

export interface DocumentChainNode {
  type: DocumentChainType;
  id?: string;
  /** Document number (mono). Omit for `planned` nodes. */
  no?: string;
  /** Status string passed to <StatusBadge>; pass with `statusLabel` mapping if needed. */
  status?: string;
  /** Pre-resolved href to navigate to. Click on a chip uses this. */
  href?: string;
  /** When >1, renders "→ N Shipments" instead of a single chip — branching pattern. */
  countBadge?: number;
  state: DocumentChainState;
  /** Optional tooltip data. */
  amount?: string;
  timestamp?: string;
}

interface DocumentChainProps {
  nodes: DocumentChainNode[];
  className?: string;
  ariaLabel?: string;
  dir?: 'ltr' | 'rtl';
  typeLabels?: Partial<Record<DocumentChainType, string>>;
  statusLabels?: Record<string, string>;
}

// ─────────────────────────────────────────────────────────────────────────────
//                          Type → label + icon
// ─────────────────────────────────────────────────────────────────────────────

const TYPE_LABEL: Record<DocumentChainType, string> = {
  rfq:            'RFQ',
  quotation:      'Quote',
  sales_order:    'Order',
  purchase_order: 'PO',
  inquiry:        'Inquiry',
  offer:          'Offer',
  shipment:       'Shipment',
  invoice:        'Invoice',
  claim:          'Claim',
};

function svg(children: ReactElement) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {children}
    </svg>
  );
}

const TYPE_ICON: Record<DocumentChainType, ReactElement> = {
  rfq:            svg(<><path d="M7 3h8l4 4v14H7z" /><path d="M15 3v4h4M10 12h6M10 16h4" /></>),
  quotation:      svg(<><path d="M8 2h7l4 4v13H8z" /><path d="M15 2v4h4M5 6v15h11" /></>),
  sales_order:    svg(<><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" /><path d="M9 8h6M9 12h6M9 16h4" /></>),
  purchase_order: svg(<><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" /><path d="M9 8h6M9 12h4" /></>),
  inquiry:        svg(<><rect x="3" y="5" width="18" height="14" rx="1" /><path d="M3 6l9 7 9-7" /></>),
  offer:          svg(<><path d="M13 3H5v8l8 8 8-8z" /><circle cx="9" cy="9" r="1" /></>),
  shipment:       svg(<><path d="M12 2l9 5v10l-9 5-9-5V7z" /><path d="M3 7l9 5 9-5M12 12v10" /></>),
  invoice:        svg(<><rect x="3" y="6" width="18" height="12" rx="1" /><circle cx="12" cy="12" r="2.5" /><path d="M6 9v6M18 9v6" /></>),
  claim:          svg(<><path d="M12 3l10 17H2z" /><path d="M12 10v5" /><circle cx="12" cy="18" r=".8" fill="currentColor" stroke="none" /></>),
};

// ─────────────────────────────────────────────────────────────────────────────
//                        Status string → tone mapping
// ─────────────────────────────────────────────────────────────────────────────

const STATUS_TONE: Record<string, Tone> = {
  // Generic
  draft: 'neutral',
  new: 'info',
  open: 'info',
  in_progress: 'info',
  pending_approval: 'attention',
  pending_dispatch: 'attention',
  pending: 'attention',
  on_hold: 'warning',

  // Quotation
  sent: 'info',
  accepted: 'success',
  approved: 'success',
  rejected: 'critical',
  superseded: 'neutral',
  partially_revised: 'attention',

  // Order
  confirmed: 'info',
  partially_sourced: 'attention',
  fully_sourced: 'info',
  partially_fulfilled: 'attention',
  fulfilled: 'success',
  closed: 'neutral',
  cancelled: 'neutral',

  // Shipment
  planned: 'neutral',
  packed: 'info',
  dispatched: 'info',
  in_transit: 'info',
  in_customs: 'attention',
  delivered_to_warehouse: 'info',
  partially_delivered_to_customer: 'attention',
  delivered_to_customer: 'success',

  // PO
  confirmed_by_supplier: 'info',
  partial_ready: 'attention',
  partially_received: 'attention',
  received: 'success',

  // Claim
  under_review: 'attention',
  resolved: 'success',
};

function toneForStatus(status: string | undefined): Tone {
  if (!status) return 'neutral';
  return STATUS_TONE[status] ?? 'neutral';
}

// ─────────────────────────────────────────────────────────────────────────────
//                              Component
// ─────────────────────────────────────────────────────────────────────────────

export function DocumentChain({
  nodes,
  className = '',
  ariaLabel = 'Document chain',
  dir = 'ltr',
  typeLabels,
  statusLabels,
}: DocumentChainProps) {
  if (nodes.length === 0) return null;
  return (
    <div
      className={`flex min-w-0 flex-wrap items-center gap-1 ${className}`}
      aria-label={ariaLabel}
      dir={dir}
    >
      {nodes.map((node, idx) => (
        <span key={`${node.type}-${node.id ?? idx}`} className="flex min-w-0 max-w-full items-center gap-1">
          {idx > 0 && (
            <Arrow reversal={node.state === 'reversal'} rtl={dir === 'rtl'} />
          )}
          <ChainChip
            node={node}
            typeLabels={typeLabels}
            statusLabels={statusLabels}
          />
        </span>
      ))}
    </div>
  );
}

function Arrow({ reversal, rtl }: { reversal: boolean; rtl: boolean }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke={reversal ? 'var(--tone-critical-fg)' : 'var(--text-3)'}
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      style={rtl ? { transform: 'scaleX(-1)' } : undefined}
    >
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}

function ChainChip({
  node,
  typeLabels,
  statusLabels,
}: {
  node: DocumentChainNode;
  typeLabels?: Partial<Record<DocumentChainType, string>>;
  statusLabels?: Record<string, string>;
}) {
  const label = typeLabels?.[node.type] ?? TYPE_LABEL[node.type];
  const icon = TYPE_ICON[node.type];

  // Branching: render as a count chip ("→ 3 Shipments")
  if (node.countBadge && node.countBadge > 1) {
    const inner = (
      <span className="inline-flex items-center gap-1">
        <span style={{ color: 'var(--text-3)' }}>{icon}</span>
        <span className="tabular-nums font-semibold" style={{ color: 'var(--text-1)' }}>
          {node.countBadge}
        </span>
        <span style={{ color: 'var(--text-2)' }}>{label}s</span>
      </span>
    );
    return wrapMaybeLink(
      inner,
      node.href,
      chipBaseStyle(node.state),
    );
  }

  // Planned (not yet created): dashed border, only label + type icon, no number
  if (node.state === 'planned') {
    return (
      <span
        className="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12px]"
        style={{
          background: 'transparent',
          border: '1px dashed var(--border-2)',
          color: 'var(--text-3)',
        }}
      >
        <span style={{ opacity: 0.6 }}>{icon}</span>
        <span>{label}</span>
      </span>
    );
  }

  // Concrete chip with number + status
  const inner = (
    <>
      <span className={node.state === 'current' ? 'text-[var(--accent)]' : 'text-[var(--text-3)]'}>
        {icon}
      </span>
      <span className="mono min-w-0 [overflow-wrap:anywhere] text-[12.5px] font-semibold" dir="auto" style={{ color: 'var(--text-1)' }}>
        {node.no ?? label}
      </span>
      {node.status && (
        <Pill tone={toneForStatus(node.status)} size="sm">
          {statusLabels?.[node.status] ?? node.status.replace(/_/g, ' ')}
        </Pill>
      )}
    </>
  );

  return wrapMaybeLink(
    <span className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-1.5">{inner}</span>,
    node.href,
    chipBaseStyle(node.state),
    buildTooltip(node),
  );
}

function chipBaseStyle(state: DocumentChainState): CSSProperties {
  switch (state) {
    case 'current':
      return {
        background: 'var(--accent-tint)',
        border: '1px solid var(--accent)',
        color: 'var(--text-1)',
      };
    case 'completed':
      return {
        background: 'var(--bg-surface-2)',
        border: '1px solid var(--border-1)',
        color: 'var(--text-2)',
      };
    case 'reversal':
      return {
        background: 'var(--tone-critical-bg)',
        border: '1px solid var(--tone-critical-bd)',
        color: 'var(--tone-critical-fg)',
      };
    case 'planned':
    default:
      return {
        background: 'transparent',
        border: '1px dashed var(--border-2)',
        color: 'var(--text-3)',
      };
  }
}

function buildTooltip(node: DocumentChainNode): string | undefined {
  const parts: string[] = [];
  if (node.amount) parts.push(node.amount);
  if (node.timestamp) parts.push(node.timestamp);
  return parts.length ? parts.join(' · ') : undefined;
}

function wrapMaybeLink(
  inner: ReactElement,
  href: string | undefined,
  style: CSSProperties,
  title?: string,
) {
  const cls = 'inline-flex min-h-7 min-w-0 max-w-full items-center gap-1.5 rounded-md px-2.5 py-0.5 transition';
  if (href) {
    return (
      <Link
        href={href}
        title={title}
        className={`${cls} hover:opacity-80`}
        style={style}
      >
        {inner}
      </Link>
    );
  }
  return (
    <span title={title} className={cls} style={style}>
      {inner}
    </span>
  );
}
