/**
 * Tone-driven pill primitives — design brief §4.4 / §4.7 / §4.9 / §4.10.
 *
 * One canonical status taxonomy globally:
 *   neutral   = Draft, archived, unstarted
 *   info      = Active, in-progress, processing
 *   attention = Pending, awaiting approval, on hold
 *   warning   = Overdue soon, at-risk
 *   success   = Paid, closed, fulfilled, approved
 *   critical  = Failed, rejected, overdue past grace
 *   purple    = AI / mention / converted
 *
 * Color is paired with text/icon — never color-only (WCAG 1.4.1).
 * For raw enum values from the API, prefer <StatusBadge> which
 * auto-maps values to tones; reach for these primitives when you
 * already know the tone (e.g. derived from aging buckets, channel,
 * approval state).
 */

import type { CSSProperties, ReactNode } from 'react';

export type Tone =
  | 'neutral'
  | 'info'
  | 'attention'
  | 'warning'
  | 'success'
  | 'critical'
  | 'purple';

export type PillSize = 'sm' | 'md' | 'lg';
export type PillVariant = 'subtle' | 'bold' | 'outlined';

interface PillProps {
  tone?: Tone;
  size?: PillSize;
  variant?: PillVariant;
  /** Show a 6px leading dot in the tone color */
  dot?: boolean;
  /** Strikethrough — for cancelled / superseded states */
  strike?: boolean;
  /** Optional leading icon (replaces the dot) */
  icon?: ReactNode;
  ariaLabel?: string;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}

const SIZE: Record<PillSize, { h: number; px: number; f: number }> = {
  sm: { h: 20, px: 8, f: 11 },
  md: { h: 22, px: 9, f: 12 },
  lg: { h: 26, px: 11, f: 13 },
};

export function Pill({
  tone = 'neutral',
  size = 'md',
  variant = 'subtle',
  dot = false,
  strike = false,
  icon,
  ariaLabel,
  className = '',
  style,
  children,
}: PillProps) {
  const sz = SIZE[size];

  const base: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    height: sz.h,
    padding: `0 ${sz.px}px`,
    borderRadius: 999,
    fontSize: sz.f,
    fontWeight: 500,
    lineHeight: 1,
    letterSpacing: 0.1,
    whiteSpace: 'nowrap',
    textDecoration: strike ? 'line-through' : 'none',
  };

  const skin: CSSProperties =
    variant === 'bold'
      ? {
          background: `var(--tone-${tone}-fg)`,
          color: '#fff',
          border: `1px solid var(--tone-${tone}-fg)`,
        }
      : variant === 'outlined'
        ? {
            background: 'transparent',
            color: `var(--tone-${tone}-fg)`,
            border: `1px solid var(--tone-${tone}-bd)`,
          }
        : {
            background: `var(--tone-${tone}-bg)`,
            color: `var(--tone-${tone}-fg)`,
            border: `1px solid var(--tone-${tone}-bd)`,
          };

  return (
    <span
      aria-label={ariaLabel}
      className={className}
      style={{ ...base, ...skin, ...style }}
    >
      {icon ?? (dot ? <PillDot tone={tone} variant={variant} /> : null)}
      {children}
    </span>
  );
}

function PillDot({ tone, variant }: { tone: Tone; variant: PillVariant }) {
  return (
    <span
      aria-hidden
      style={{
        width: 6,
        height: 6,
        borderRadius: 999,
        background: variant === 'bold' ? '#fff' : `var(--tone-${tone}-fg)`,
      }}
    />
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   AgingBadge — design brief §4.9
   AR/AP aging bucket: shows day-count + tone, never color-only.
   ───────────────────────────────────────────────────────────────────── */

interface AgingBadgeProps {
  /** Days past due. Negative or 0 = current. */
  days: number;
  /** When true: only show the bucket label without the day count */
  compact?: boolean;
  size?: PillSize;
}

function bucketFor(days: number): { tone: Tone; label: string } {
  if (days <= 0) return { tone: 'neutral', label: 'Current' };
  if (days <= 30) return { tone: 'attention', label: '1–30' };
  if (days <= 60) return { tone: 'warning', label: '31–60' };
  if (days <= 90) return { tone: 'critical', label: '61–90' };
  return { tone: 'critical', label: '90+' };
}

export function AgingBadge({ days, compact = false, size = 'sm' }: AgingBadgeProps) {
  const { tone, label } = bucketFor(days);
  return (
    <Pill
      tone={tone}
      size={size}
      ariaLabel={`Aging: ${days <= 0 ? 'current' : `${days} days overdue`}`}
    >
      {compact || days <= 0 ? label : `${days}d`}
    </Pill>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   ApprovalBadge — design brief §4.10
   ───────────────────────────────────────────────────────────────────── */

export type ApprovalState = 'pending' | 'approved' | 'rejected' | 'recalled';

const APPROVAL: Record<ApprovalState, { tone: Tone; label: string; icon: string }> = {
  pending:  { tone: 'attention', label: 'Pending approval', icon: '⏱' },
  approved: { tone: 'success',   label: 'Approved',          icon: '✓' },
  rejected: { tone: 'critical',  label: 'Rejected',          icon: '✕' },
  recalled: { tone: 'neutral',   label: 'Recalled',          icon: '↺' },
};

export function ApprovalBadge({
  state,
  by,
  size = 'sm',
}: {
  state: ApprovalState;
  /** Approver name to append, e.g. "Approved by Anna" */
  by?: string;
  size?: PillSize;
}) {
  const cfg = APPROVAL[state];
  const text = by && (state === 'approved' || state === 'rejected')
    ? `${cfg.label} · ${by}`
    : cfg.label;
  return (
    <Pill tone={cfg.tone} size={size} dot icon={<span aria-hidden style={{ fontSize: 10 }}>{cfg.icon}</span>}>
      {text}
    </Pill>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   ChannelIndicator — design brief §4.7
   Email / Telegram / WhatsApp / SMS / web chat / voice.
   Monochrome by default (list views); brand-colored optional for headers.
   ───────────────────────────────────────────────────────────────────── */

export type Channel = 'email' | 'telegram' | 'whatsapp' | 'sms' | 'web' | 'voice';

const CHANNEL_LABEL: Record<Channel, string> = {
  email: 'Email',
  telegram: 'Telegram',
  whatsapp: 'WhatsApp',
  sms: 'SMS',
  web: 'Web chat',
  voice: 'Voice',
};

const CHANNEL_BRAND: Record<Channel, string> = {
  email: '#475467',     // neutral envelope, no brand
  telegram: '#229ED9',
  whatsapp: '#25D366',
  sms: '#475467',
  web: '#475467',
  voice: '#475467',
};

export function ChannelIndicator({
  channel,
  size = 14,
  variant = 'mono',
  className = '',
}: {
  channel: Channel;
  size?: number;
  /** mono = neutral foreground; brand = official channel color (use in detail headers only) */
  variant?: 'mono' | 'brand';
  className?: string;
}) {
  const color = variant === 'brand' ? CHANNEL_BRAND[channel] : 'currentColor';
  const props = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: color,
    strokeWidth: 1.6,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-label': CHANNEL_LABEL[channel],
    role: 'img' as const,
    className,
  };
  switch (channel) {
    case 'email':
      return (
        <svg {...props}>
          <rect x="3" y="5" width="18" height="14" rx="1" />
          <path d="M3 6l9 7 9-7" />
        </svg>
      );
    case 'telegram':
      return (
        <svg {...props}>
          <path d="M3 11l17-7-3 17-6-3-3 3v-4z" />
          <path d="M8 13l8-5" />
        </svg>
      );
    case 'whatsapp':
      return (
        <svg {...props}>
          <path d="M4 20l1.5-4A8 8 0 1120 12a8 8 0 01-12 6.8z" />
          <path d="M9 10c0 3 2 5 5 5l1-2-2-1-1 1a4 4 0 01-2-2l1-1-1-2-2 1z" />
        </svg>
      );
    case 'sms':
      return (
        <svg {...props}>
          <path d="M4 5h16v10H8l-4 4z" />
          <path d="M8 9h8M8 12h5" />
        </svg>
      );
    case 'web':
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="9" />
          <path d="M3 12h18M12 3a14 14 0 010 18M12 3a14 14 0 000 18" />
        </svg>
      );
    case 'voice':
      return (
        <svg {...props}>
          <path d="M5 4h4l2 5-2 1a11 11 0 005 5l1-2 5 2v4a2 2 0 01-2 2A17 17 0 013 6a2 2 0 012-2z" />
        </svg>
      );
  }
}

/* ─────────────────────────────────────────────────────────────────────────
   PriceCell — design brief §4.2
   Net price + ISO currency + optional waterfall breakdown on hover.
   Two presentation modes: compact (for grid cells) and expanded (totals).
   ───────────────────────────────────────────────────────────────────── */

interface PriceCellProps {
  /** Net price after discounts */
  net: number;
  /** ISO 4217 code (USD, EUR, ILS, RUB...) — always shown when multi-currency is possible */
  currency: string;
  /** List price, before discounts. When provided, rendered crossed-out next to net. */
  list?: number;
  /** Discount as a percentage (0–100) */
  discountPct?: number;
  /** Margin percentage — drives color when shown */
  marginPct?: number;
  /** When true, the cell shows a 🔒 indicator (manual override / posted FX) */
  locked?: boolean;
  /** When true, cell shows a 🛡 indicator (gated by approval workflow) */
  gated?: boolean;
  /** Below-MSRP / below floor warning */
  belowFloor?: boolean;
  variant?: 'compact' | 'expanded';
  /** Optional locale for number formatting (default: en-US) */
  locale?: string;
  className?: string;
}

function formatMoney(amount: number, currency: string, locale = 'en-US') {
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      // ISO minor-unit handling falls out of Intl by default
    }).format(amount);
  } catch {
    // Unknown currency: show ISO + raw
    return `${currency} ${amount.toLocaleString(locale)}`;
  }
}

function marginTone(pct: number | undefined): Tone | null {
  if (pct === undefined) return null;
  if (pct < 0) return 'critical';
  if (pct < 10) return 'critical';
  if (pct < 25) return 'attention';
  return 'success';
}

export function PriceCell({
  net,
  currency,
  list,
  discountPct,
  marginPct,
  locked,
  gated,
  belowFloor,
  variant = 'compact',
  locale = 'en-US',
  className = '',
}: PriceCellProps) {
  const tone = marginTone(marginPct);
  const showStrike = list !== undefined && list > net;

  if (variant === 'expanded') {
    return (
      <div className={`tnum ${className}`} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
          <span style={{ fontSize: 14, fontWeight: 600 }}>{formatMoney(net, currency, locale)}</span>
          {showStrike && (
            <span style={{ fontSize: 11, color: 'var(--text-3)', textDecoration: 'line-through' }}>
              {formatMoney(list!, currency, locale)}
            </span>
          )}
          {locked && <span title="FX locked / manual override" aria-label="locked" style={{ fontSize: 11 }}>🔒</span>}
          {gated && <span title="Requires approval" aria-label="approval gated" style={{ fontSize: 11 }}>🛡</span>}
        </div>
        <div style={{ display: 'flex', gap: 8, fontSize: 11, color: 'var(--text-3)' }}>
          {discountPct !== undefined && discountPct > 0 && <span>−{discountPct}%</span>}
          {belowFloor && <span style={{ color: 'var(--tone-warning-fg)' }}>📉 below floor</span>}
          {marginPct !== undefined && tone && (
            <Pill tone={tone} size="sm" variant="subtle">
              {marginPct.toFixed(1)}% margin
            </Pill>
          )}
        </div>
      </div>
    );
  }

  // compact
  return (
    <span
      className={`tnum ${className}`}
      style={{ display: 'inline-flex', alignItems: 'baseline', gap: 4, fontSize: 13, fontWeight: 600 }}
    >
      <span>{formatMoney(net, currency, locale)}</span>
      {showStrike && (
        <span style={{ fontSize: 10.5, color: 'var(--text-3)', textDecoration: 'line-through', fontWeight: 400 }}>
          {formatMoney(list!, currency, locale)}
        </span>
      )}
      {locked && <span aria-label="locked" style={{ fontSize: 10 }}>🔒</span>}
      {gated && <span aria-label="approval gated" style={{ fontSize: 10 }}>🛡</span>}
    </span>
  );
}
