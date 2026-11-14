'use client';

// FEAT-092 — tab navigation for the tenant detail page. Tab state lives in
// the URL (`?tab=...`) so deep-linking to e.g. Danger zone works.

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';

export type TenantTab = 'overview' | 'usage' | 'configuration' | 'lifecycle' | 'danger';

interface TabDef {
  id: TenantTab;
  label: string;
  /** When true, the tab is rendered but disabled (super_admin only). */
  restricted?: boolean;
}

const TABS: TabDef[] = [
  { id: 'overview',      label: 'Overview' },
  { id: 'usage',         label: 'Usage' },
  { id: 'configuration', label: 'Configuration' },
  { id: 'lifecycle',     label: 'Lifecycle' },
  { id: 'danger',        label: 'Danger zone', restricted: true },
];

export function TenantTabs({ active, isSuperAdmin }: { active: TenantTab; isSuperAdmin: boolean }) {
  const pathname = usePathname();
  const params = useSearchParams();

  function buildHref(id: TenantTab) {
    const next = new URLSearchParams(params.toString());
    next.set('tab', id);
    return `${pathname}?${next.toString()}`;
  }

  return (
    <div
      className="flex items-center gap-1 border-b"
      style={{ borderColor: 'var(--border-1)' }}
      role="tablist"
    >
      {TABS.map((tab) => {
        const isActive = tab.id === active;
        const disabled = tab.restricted && !isSuperAdmin;

        if (disabled) {
          return (
            <span
              key={tab.id}
              role="tab"
              aria-selected={false}
              aria-disabled
              title="Requires super_admin"
              className="relative inline-flex h-10 items-center px-3 text-[13px] font-medium opacity-50"
              style={{ color: 'var(--text-3)', cursor: 'not-allowed' }}
            >
              {tab.label}
              <span
                className="ms-1.5 inline-flex h-4 items-center rounded px-1 text-[9px] font-bold uppercase"
                style={{ background: 'var(--tone-neutral-bg)', color: 'var(--tone-neutral-fg)' }}
              >
                Locked
              </span>
            </span>
          );
        }

        return (
          <Link
            key={tab.id}
            href={buildHref(tab.id)}
            scroll={false}
            role="tab"
            aria-selected={isActive}
            className="relative inline-flex h-10 items-center px-3 text-[13px] font-medium transition"
            style={{
              color: isActive ? 'var(--text-1)' : 'var(--text-3)',
            }}
          >
            {tab.label}
            {isActive && (
              <span
                aria-hidden
                className="absolute inset-x-2 bottom-0 h-0.5 rounded-t"
                style={{ background: 'var(--accent)' }}
              />
            )}
          </Link>
        );
      })}
    </div>
  );
}
