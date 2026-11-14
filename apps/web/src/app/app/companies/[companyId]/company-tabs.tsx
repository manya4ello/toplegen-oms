/**
 * CompanyTabs — segmented nav driven by ?tab= query param.
 *
 * Server component. Receives `active` from searchParams; each tab is a Link
 * that updates the query param without scrolling. The active indicator is a
 * 2px accent bar at the bottom of the active tab; counts on the right of
 * each label use accent-tint when active, bg-active when not.
 *
 * Tabs marked `comingSoon` render with reduced opacity and a small "soon"
 * pill — they're listed for IA preview but the destination is the same
 * (overview content) until the tab is wired up.
 */

import Link from 'next/link';
import type { ReactNode } from 'react';
import type { CompanyWorkspace } from '@/lib/domain';
import type { Dict } from '@/lib/i18n';

export type CompanyTabKey =
  | 'overview'
  | 'rfqs'
  | 'quotations'
  | 'orders'
  | 'shipments'
  | 'contracts'
  | 'files'
  | 'documents'
  | 'activity'
  | 'contacts'
  | 'procurement'
  | 'settings';

export interface CompanyTabConfig {
  key: CompanyTabKey;
  label: string;
  count?: number;
  /** When true: tab is shown muted; clicking still navigates but content may be a stub. */
  comingSoon?: boolean;
  /** When false: tab is hidden (e.g. Procurement only for suppliers). */
  visible?: boolean;
}

export type CompanyTabLabels = Record<CompanyTabKey, string>;

/**
 * Tab names in the reader's language.
 *
 * The `documents` key keeps its name so existing `?tab=documents` links still
 * open, but its label says what the tab holds: invoices and receipts from
 * iCount. It sits next to Files, where a signed contract is uploaded, and two
 * tabs that both read "Documents" would leave the reader guessing (FEAT-143).
 */
export function companyTabLabels(
  p: Dict['pages']['companyDetail'],
): CompanyTabLabels {
  return {
    overview: p.tabOverview,
    rfqs: p.tabRfqs,
    quotations: p.tabQuotations,
    orders: p.tabOrders,
    procurement: p.tabProcurement,
    shipments: p.tabShipments,
    contracts: p.tabContracts,
    files: p.tabFiles,
    documents: p.tabAccounting,
    activity: p.tabActivity,
    contacts: p.tabContacts,
    settings: p.tabSettings,
  };
}

export function buildTabs(
  workspace: CompanyWorkspace,
  counts: {
    quotations: number;
    documents: number;
    files?: number;
    activities: number;
    contacts: number;
    rfqs?: number;
    orders?: number;
    shipments?: number;
    procurement?: number;
    contracts?: number;
  },
  labels: CompanyTabLabels,
): CompanyTabConfig[] {
  const c = workspace.company;
  const sc = workspace.salesContext;
  const pc = workspace.procurementContext;
  const isCustomer = c.roles.includes('customer');
  const isSupplier = c.roles.includes('supplier');

  const tabs: CompanyTabConfig[] = [
    { key: 'overview',    label: labels.overview },
    { key: 'rfqs',        label: labels.rfqs,        count: counts.rfqs ?? sc.activeRfqs,                  visible: isCustomer },
    { key: 'quotations',  label: labels.quotations,  count: counts.quotations },
    { key: 'orders',      label: labels.orders,      count: counts.orders ?? sc.openSalesOrders,           visible: isCustomer },
    { key: 'procurement', label: labels.procurement, count: counts.procurement ?? pc.activePurchaseOrders, visible: isSupplier },
    { key: 'shipments',   label: labels.shipments,   count: counts.shipments },
    // FEAT-143: the contracts tab sits right before Files — the signed PDF
    // used to live directly on the company (step A); now the record that
    // owns it does, and the two belong next to each other.
    { key: 'contracts',   label: labels.contracts,   count: counts.contracts },
    { key: 'files',       label: labels.files,       count: counts.files },
    { key: 'documents',   label: labels.documents,   count: counts.documents },
    { key: 'activity',    label: labels.activity,    count: counts.activities },
    { key: 'contacts',    label: labels.contacts,    count: counts.contacts },
    { key: 'settings',    label: labels.settings },
  ];
  return tabs.filter((t) => t.visible !== false);
}

export function isValidTab(value: string | undefined): value is CompanyTabKey {
  if (!value) return false;
  return [
    'overview', 'rfqs', 'quotations', 'orders', 'shipments', 'contracts',
    'files', 'documents', 'activity', 'contacts', 'procurement', 'settings',
  ].includes(value);
}

interface Props {
  companyId: string;
  active: CompanyTabKey;
  tabs: CompanyTabConfig[];
}

export function CompanyTabs({ companyId, active, tabs }: Props) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 2,
        padding: '0 24px',
        borderBottom: '1px solid var(--border-1)',
        background: 'var(--bg-surface)',
        overflowX: 'auto',
      }}
    >
      {tabs.map((tab) => (
        <TabLink
          key={tab.key}
          companyId={companyId}
          tab={tab}
          isActive={tab.key === active}
        />
      ))}
    </div>
  );
}

function TabLink({
  companyId,
  tab,
  isActive,
}: {
  companyId: string;
  tab: CompanyTabConfig;
  isActive: boolean;
}) {
  return (
    <Link
      href={`/app/companies/${companyId}?tab=${tab.key}`}
      scroll={false}
      style={{
        height: 36,
        padding: '0 12px',
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        fontSize: 12.5,
        fontWeight: isActive ? 600 : 500,
        color: isActive ? 'var(--accent)' : 'var(--text-2)',
        whiteSpace: 'nowrap',
        textDecoration: 'none',
        opacity: tab.comingSoon ? 0.6 : 1,
      }}
    >
      <span>{tab.label}</span>
      {tab.count != null && tab.count > 0 && (
        <span
          style={{
            minWidth: 18,
            padding: '0 5px',
            height: 16,
            borderRadius: 99,
            background: isActive ? 'var(--accent-tint)' : 'var(--bg-active)',
            color: isActive ? 'var(--accent)' : 'var(--text-3)',
            fontSize: 10.5,
            fontWeight: 600,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {tab.count}
        </span>
      )}
      {tab.comingSoon && (
        <span
          style={{
            fontSize: 9.5,
            fontWeight: 600,
            textTransform: 'uppercase',
            letterSpacing: 0.5,
            color: 'var(--text-4)',
            background: 'var(--bg-surface-2)',
            border: '1px solid var(--border-1)',
            borderRadius: 99,
            padding: '1px 5px',
          }}
        >
          soon
        </span>
      )}
      {isActive && (
        <span
          aria-hidden
          style={{
            position: 'absolute',
            insetInline: 6,
            bottom: -1,
            height: 2,
            background: 'var(--accent)',
            borderRadius: 2,
          }}
        />
      )}
    </Link>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   ComingSoonPane — shown when a tab is wired up but data isn't available yet.
   ───────────────────────────────────────────────────────────────────── */

export function ComingSoonPane({
  title,
  hint,
  link,
}: {
  title: string;
  hint?: string;
  link?: { label: string; href: string };
}) {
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
      <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-1)', marginBottom: 4 }}>
        {title}
      </div>
      {hint && (
        <div style={{ fontSize: 12.5, color: 'var(--text-3)', maxWidth: 480, margin: '0 auto 14px' }}>
          {hint}
        </div>
      )}
      {link && (
        <Link
          href={link.href}
          style={{
            fontSize: 12.5,
            fontWeight: 500,
            color: 'var(--accent)',
            textDecoration: 'none',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
          }}
        >
          {link.label}
          <ArrowRight />
        </Link>
      )}
    </div>
  );
}

function ArrowRight() {
  return (
    <svg width={11} height={11} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}

interface PaneShellProps {
  title?: string;
  action?: ReactNode;
  children: ReactNode;
}

/**
 * Standard tab pane shell — surface card with optional title row.
 * Use when a tab needs more visual structure than a bare <div>.
 */
export function TabPaneShell({ title, action, children }: PaneShellProps) {
  return (
    <div
      style={{
        background: 'var(--bg-surface)',
        border: '1px solid var(--border-1)',
        borderRadius: 8,
      }}
    >
      {title && (
        <div
          style={{
            height: 40,
            padding: '0 14px',
            display: 'flex',
            alignItems: 'center',
            borderBottom: '1px solid var(--border-1)',
            gap: 10,
          }}
        >
          <span style={{ fontSize: 13, fontWeight: 600, flex: 1 }}>{title}</span>
          {action}
        </div>
      )}
      {children}
    </div>
  );
}
