/**
 * EmptyState + NoMatchesState — design handoff Brief 5.
 *
 * Two patterns:
 *   1. EmptyState         — "no data" for a route (zero records ever).
 *   2. NoMatchesState     — "no results for current filters" (data exists,
 *                            current filter combo returned 0).
 *
 * Distinguish them by whether any filter param is set in the URL — not by
 * querying twice. See `ux-rules.md` §11 / §1.1.
 *
 * Illustrations: monochrome line-art, stroke 1.25, currentColor (binds to
 * --text-3), one accent dot/stroke per illustration (var(--accent)).
 * 18 metaphors, ~3-4 KB each, inline SVG.
 *
 * Copy: english-only, final per the handoff (no paraphrasing on port).
 */

import Link from 'next/link';
import type { ReactNode } from 'react';
import { Button } from './button';

/* ─────────────────────────────────────────────────────────────────────────
   Illustration family — one author, one style.
   ───────────────────────────────────────────────────────────────────── */

export type ArtKey =
  | 'doc' | 'inbox' | 'box' | 'folder' | 'catalog' | 'people'
  | 'bellOff' | 'check' | 'money' | 'truck' | 'book' | 'chart' | 'scale'
  | 'hourglass'
  | 'compass' | 'lock' | 'wrench' | 'cloud';

const ART_BASE = {
  width: 160,
  height: 160,
  viewBox: '0 0 160 160',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.25,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

export const EmptyArt: Record<ArtKey, ReactNode> = {
  doc: (
    <svg {...ART_BASE}>
      <rect x="38" y="28" width="68" height="92" rx="4" />
      <path d="M92 28v14h14" />
      <path d="M50 60h36M50 72h44M50 84h28M50 96h36" opacity="0.55" />
      <circle cx="116" cy="120" r="14" stroke="var(--accent)" strokeWidth="1.5" />
      <path d="M126 130l8 8" stroke="var(--accent)" strokeWidth="1.5" />
    </svg>
  ),
  inbox: (
    <svg {...ART_BASE}>
      <path d="M30 86l14-44a4 4 0 014-3h64a4 4 0 014 3l14 44" />
      <path d="M30 86h28l6 12h32l6-12h28v32a4 4 0 01-4 4H34a4 4 0 01-4-4z" />
      <path d="M64 56h32M60 70h40" opacity="0.55" />
      <circle cx="120" cy="48" r="6" fill="var(--accent)" stroke="none" opacity="0.85" />
    </svg>
  ),
  box: (
    <svg {...ART_BASE}>
      <path d="M30 56l50-22 50 22v48L80 126 30 104z" />
      <path d="M30 56l50 22 50-22M80 78v48" />
      <path d="M55 45l50 22" opacity="0.5" />
    </svg>
  ),
  folder: (
    <svg {...ART_BASE}>
      <path d="M28 50a4 4 0 014-4h28l8 10h56a4 4 0 014 4v56a4 4 0 01-4 4H32a4 4 0 01-4-4z" />
      <path d="M40 70h80" opacity="0.5" />
    </svg>
  ),
  catalog: (
    <svg {...ART_BASE}>
      <rect x="36" y="34" width="38" height="92" rx="3" />
      <rect x="86" y="44" width="38" height="82" rx="3" />
      <path d="M44 50h22M44 62h22M44 74h22M94 60h22M94 72h22M94 84h22" opacity="0.55" />
    </svg>
  ),
  people: (
    <svg {...ART_BASE}>
      <circle cx="64" cy="64" r="14" />
      <path d="M40 110a24 24 0 0148 0" />
      <circle cx="106" cy="70" r="11" opacity="0.7" />
      <path d="M86 116a20 20 0 0140 0" opacity="0.7" />
    </svg>
  ),
  bellOff: (
    <svg {...ART_BASE}>
      <path d="M52 102h56l-6-10v-22a22 22 0 00-44 0v22z" />
      <path d="M70 110a10 10 0 0020 0" />
      <path d="M40 40l80 80" stroke="var(--accent)" strokeWidth="1.5" />
    </svg>
  ),
  check: (
    <svg {...ART_BASE}>
      <circle cx="80" cy="80" r="44" />
      <path d="M62 82l14 14 24-30" stroke="var(--accent)" strokeWidth="1.5" />
    </svg>
  ),
  money: (
    <svg {...ART_BASE}>
      <rect x="32" y="46" width="96" height="60" rx="4" />
      <circle cx="80" cy="76" r="12" />
      <path d="M48 60a8 8 0 01-8 8M120 60a8 8 0 008 8M48 92a8 8 0 00-8-8M120 92a8 8 0 018-8" opacity="0.55" />
    </svg>
  ),
  truck: (
    <svg {...ART_BASE}>
      <rect x="22" y="58" width="68" height="44" rx="3" />
      <path d="M90 70h22l16 16v16H90z" />
      <circle cx="50" cy="110" r="8" />
      <circle cx="112" cy="110" r="8" />
    </svg>
  ),
  book: (
    <svg {...ART_BASE}>
      <path d="M30 38c14-2 36 0 50 8v76c-14-8-36-10-50-8z" />
      <path d="M130 38c-14-2-36 0-50 8v76c14-8 36-10 50-8z" />
      <path d="M44 58h22M44 70h22M44 82h22M94 58h22M94 70h22M94 82h22" opacity="0.5" />
    </svg>
  ),
  chart: (
    <svg {...ART_BASE}>
      <path d="M28 122h104" />
      <path d="M28 30v92" />
      <path d="M44 100l20-22 20 14 28-36" stroke="var(--accent)" strokeWidth="1.5" />
      <circle cx="44"  cy="100" r="3" fill="var(--accent)" stroke="none" />
      <circle cx="64"  cy="78"  r="3" fill="var(--accent)" stroke="none" />
      <circle cx="84"  cy="92"  r="3" fill="var(--accent)" stroke="none" />
      <circle cx="112" cy="56"  r="3" fill="var(--accent)" stroke="none" />
    </svg>
  ),
  scale: (
    <svg {...ART_BASE}>
      <path d="M80 30v90" />
      <path d="M40 50h80" />
      <path d="M40 50l-12 28h24zM120 50l-12 28h24z" />
      <path d="M70 122h20" />
    </svg>
  ),
  hourglass: (
    <svg {...ART_BASE}>
      <path d="M50 30h60M50 130h60" />
      <path d="M50 30c0 30 30 30 30 50s-30 20-30 50M110 30c0 30-30 30-30 50s30 20 30 50" />
      <path d="M70 100c4-6 16-6 20 0" stroke="var(--accent)" strokeWidth="1.5" />
    </svg>
  ),
  /* Error illustrations */
  compass: (
    <svg {...ART_BASE}>
      <circle cx="80" cy="80" r="50" />
      <path d="M80 50l10 22 22 10-22 10-10 22-10-22-22-10 22-10z" stroke="var(--accent)" strokeWidth="1.5" />
    </svg>
  ),
  lock: (
    <svg {...ART_BASE}>
      <rect x="46" y="74" width="68" height="56" rx="4" />
      <path d="M58 74V56a22 22 0 0144 0v18" />
      <circle cx="80" cy="100" r="5" stroke="var(--accent)" strokeWidth="1.5" />
      <path d="M80 105v10" stroke="var(--accent)" strokeWidth="1.5" />
    </svg>
  ),
  wrench: (
    <svg {...ART_BASE}>
      <path d="M104 38a22 22 0 00-26 28L36 108a8 8 0 0011 11l42-42a22 22 0 0026-26l-12 12-10-2-2-10z" />
      <path d="M44 116l8 8" stroke="var(--accent)" strokeWidth="1.5" />
    </svg>
  ),
  cloud: (
    <svg {...ART_BASE}>
      <path d="M50 100a18 18 0 010-36 26 26 0 0150 4 16 16 0 010 32z" />
      <path d="M30 30l100 100" stroke="var(--accent)" strokeWidth="1.5" />
    </svg>
  ),
};

/* ─────────────────────────────────────────────────────────────────────────
   EmptyState — "no data" for a list page.
   Lives INSIDE the list page; the page header (breadcrumb, title, KPI tiles
   with zero values) stays on screen. EmptyState replaces only the table region.
   ───────────────────────────────────────────────────────────────────── */

export interface EmptyAction {
  label: string;
  href?: string;
  onClick?: () => void;
}

interface EmptyStateProps {
  art?: ArtKey;
  title: string;
  body?: string;
  primary?: EmptyAction;
  secondary?: EmptyAction;
  link?: { label: string; href: string };
  footnote?: string;
  /** Pad-down version (40/24 instead of 56/32) for theme demos & small slots. */
  compact?: boolean;
}

export function EmptyState({
  art = 'doc',
  title,
  body,
  primary,
  secondary,
  link,
  footnote,
  compact = false,
}: EmptyStateProps) {
  return (
    <div
      style={{
        background: 'var(--bg-surface)',
        border: '1px solid var(--border-1)',
        borderRadius: 12,
        padding: compact ? '40px 24px' : '56px 32px',
        textAlign: 'center',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 0,
      }}
    >
      <div
        style={{
          color: 'var(--text-3)',
          width: 160,
          height: 160,
          marginBottom: 20,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {EmptyArt[art]}
      </div>
      <h2
        style={{
          fontSize: 22,
          fontWeight: 600,
          color: 'var(--text-1)',
          margin: 0,
          letterSpacing: -0.2,
        }}
      >
        {title}
      </h2>
      {body && (
        <p
          style={{
            fontSize: 13,
            color: 'var(--text-3)',
            lineHeight: 1.55,
            maxWidth: 460,
            margin: '8px 0 0',
          }}
        >
          {body}
        </p>
      )}
      {(primary || secondary) && (
        <div style={{ display: 'flex', gap: 8, marginTop: 22 }}>
          {primary && <ActionButton action={primary} variant="primary" />}
          {secondary && <ActionButton action={secondary} variant="secondary" />}
        </div>
      )}
      {link && (
        <Link
          href={link.href}
          style={{
            marginTop: 16,
            fontSize: 12,
            color: 'var(--accent)',
            textDecoration: 'none',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            fontWeight: 500,
          }}
        >
          {link.label} <Chevron />
        </Link>
      )}
      {footnote && (
        <div style={{ marginTop: 14, fontSize: 11, color: 'var(--text-4)' }}>
          {footnote}
        </div>
      )}
    </div>
  );
}

function ActionButton({ action, variant }: { action: EmptyAction; variant: 'primary' | 'secondary' }) {
  const btn = (
    <Button variant={variant} size="md" onClick={action.onClick}>
      {action.label}
    </Button>
  );
  if (action.href) {
    return (
      <Link href={action.href} style={{ textDecoration: 'none' }}>
        {btn}
      </Link>
    );
  }
  return btn;
}

function Chevron() {
  return (
    <svg width={11} height={11} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   NoMatchesState — "current filters returned 0".
   Different visual signal from EmptyState: dashed border, search icon, single
   `Clear all filters` action. Active filter chips remain above (in the page).
   ───────────────────────────────────────────────────────────────────── */

interface NoMatchesProps {
  onClearFilters: () => void;
  message: string;
  hint: string;
  clearLabel: string;
}

export function NoMatchesState({
  onClearFilters,
  message,
  hint,
  clearLabel,
}: NoMatchesProps) {
  return (
    <div
      style={{
        background: 'var(--bg-surface)',
        border: '1px dashed var(--border-2)',
        borderRadius: 10,
        padding: '40px 24px',
        textAlign: 'center',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 10, color: 'var(--text-4)' }}>
        <svg width={28} height={28} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <circle cx="11" cy="11" r="6" />
          <path d="M20 20l-4-4" />
        </svg>
      </div>
      <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-1)', marginBottom: 4 }}>
        {message}
      </div>
      <div style={{ fontSize: 12.5, color: 'var(--text-3)', maxWidth: 400, margin: '0 auto 14px' }}>
        {hint}
      </div>
      <Button variant="secondary" size="md" onClick={onClearFilters}>
        {clearLabel}
      </Button>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   EMPTY_ROUTES — copy table for the 14 list pages.
   English-only, final per handoff. If copy must change, update both this map
   and the handoff before shipping.
   ───────────────────────────────────────────────────────────────────── */

export type EmptyRouteKey =
  | 'rfqs' | 'quotations' | 'salesOrders' | 'companies' | 'products'
  | 'inbox' | 'alerts' | 'tasks' | 'balances' | 'claims' | 'trials'
  | 'shipments' | 'wiki' | 'reports';

export const EMPTY_ROUTES: Record<EmptyRouteKey, EmptyStateProps> = {
  rfqs: {
    art: 'doc',
    title: 'No RFQs yet',
    body: "Customers' requests for quotation will appear here. You can also create one yourself.",
    // BUG-152: CTAs point to the list page (the create dialog lives there); the
    // standalone /new and /import routes never existed.
    primary:   { label: 'Create RFQ',        href: '/app/rfqs' },
    link:      { label: 'How RFQs work in Toplegen', href: '/app/wiki' },
  },
  quotations: {
    art: 'doc',
    title: 'No quotations yet',
    body: 'Quotations are price proposals you send to customers. Create one from scratch or generate it from an existing RFQ.',
    primary: { label: 'Create quotation', href: '/app/quotations' },
    link:    { label: 'Quotation workflow', href: '/app/wiki' },
  },
  salesOrders: {
    art: 'box',
    title: 'No orders yet',
    body: 'Orders are created automatically when a customer accepts a quotation. Send a few quotations and the first orders will land here.',
    primary: { label: 'View quotations', href: '/app/quotations' },
    link:    { label: 'Order lifecycle', href: '/app/wiki' },
  },
  companies: {
    art: 'people',
    title: 'No companies yet',
    body: 'Add your customers and suppliers here so you can quote, order, and invoice them.',
    primary:   { label: 'Add company', href: '/app/companies/new' },
    link:      { label: 'Customers vs suppliers — how the dual role works', href: '/app/wiki' },
  },
  products: {
    art: 'catalog',
    title: 'No products in catalog',
    body: 'Add the products you buy or sell. Each product can carry MPN, internal SKU, supplier price, and selling price — everything quotes need.',
    primary:   { label: 'Add product',       href: '/app/products' },
    secondary: { label: 'Import price list', href: '/app/price-lists' },
    link:      { label: 'Product fields explained', href: '/app/wiki' },
  },
  inbox: {
    art: 'inbox',
    title: 'Inbox is empty',
    body: 'Connect an email mailbox or Telegram account to receive customer messages here. Toplegen will auto-link threads to companies and RFQs.',
    primary: { label: 'Connect email', href: '/app/settings/integrations' },
    link:    { label: 'Supported channels', href: '/app/wiki' },
  },
  alerts: {
    art: 'check',
    title: 'All clear',
    body: "Nothing needs your attention right now. Good time for a coffee — we'll let you know when something changes.",
    footnote: 'You will get notified about overdue tasks, late shipments, and failed payments.',
  },
  tasks: {
    art: 'folder',
    title: 'No tasks assigned',
    body: 'Tasks appear here when teammates assign you something or when an automation needs your input.',
    footnote: 'Tip: hit ⌘K and search "task" to create one.',
  },
  balances: {
    art: 'scale',
    title: 'No outstanding balances',
    body: 'Healthy state — nothing overdue with customers or suppliers. Balances will appear here when invoices are issued and not yet paid.',
  },
  claims: {
    art: 'folder',
    title: 'No claims',
    body: 'Customer complaints and supplier returns are tracked here. None registered yet.',
    footnote: 'Claims are created from order or shipment context.',
  },
  trials: {
    art: 'hourglass',
    title: 'No trial cases',
    body: "When a customer evaluates a sample before committing to a purchase order, log it here so deadlines and follow-ups don't slip.",
    primary: { label: 'Start a trial', href: '/app/trials' },
    link:    { label: 'Trial workflow', href: '/app/wiki' },
  },
  shipments: {
    art: 'truck',
    title: 'No shipments',
    body: 'Shipments are created from confirmed orders. Once ready to dispatch, they will show up here with tracking numbers and ETAs.',
  },
  wiki: {
    art: 'book',
    title: 'Knowledge base empty',
    // BUG-195: the action said "Upload docs" but landed on admin settings, and
    // an operator looking for something to read had nowhere to go.
    body: 'Capture team know-how, supplier playbooks, and customer-specific notes. Searchable by everyone with workspace access. The product manual is already available while this fills up.',
    primary:   { label: 'Read the manual', href: '/app/help/manual' },
    link:      { label: 'Open wiki settings to add documents', href: '/app/settings/wiki' },
  },
  reports: {
    art: 'chart',
    title: 'Not enough data for this report',
    body: 'This report needs at least 30 days of order activity. Once you ship a few orders, the trends will plot here automatically.',
    footnote: 'Reports refresh every 6 hours.',
  },
};

/**
 * RouteEmptyState — convenience wrapper. Looks up the route's copy from
 * EMPTY_ROUTES and renders an EmptyState. Use directly from list pages.
 */
export function RouteEmptyState({ route }: { route: EmptyRouteKey }) {
  return <EmptyState {...EMPTY_ROUTES[route]} />;
}
