'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState } from 'react';
import { useLocale } from '@/components/providers';
import { Avatar } from '@/components/avatar';
import { Icon } from '@/components/icon';
import { PORTAL_NAV, type PortalNavGroup } from './portal-nav-config';
import type { PortalAccountManager } from '@/lib/domain';
import styles from './portal-sidebar.module.css';

interface TenantSummary {
  tenantId: string;
  companyName: string;
  active: boolean;
}

interface PortalSidebarProps {
  tenants: TenantSummary[];
  canPlaceOrders: boolean;
  accountManager?: PortalAccountManager;
  /** Badges keyed by nav item id (e.g. {'rfqs': 2, 'quotes': 3}). */
  badges?: Record<string, number>;
}

export function PortalSidebar({ tenants, canPlaceOrders, accountManager, badges = {} }: PortalSidebarProps) {
  const pathname = usePathname();
  const { locale, t } = useLocale();
  const active = tenants.find((tn) => tn.active) ?? tenants[0];

  function isActive(href: string): boolean {
    if (href === '/portal') return pathname === '/portal';
    return pathname === href || pathname.startsWith(href + '/');
  }

  const visibleGroups: PortalNavGroup[] = PORTAL_NAV.map((group) => ({
    ...group,
    items: group.items.filter((it) => !it.requireCanPlaceOrders || canPlaceOrders),
  })).filter((group) => group.items.length > 0);

  const labels = {
    actingAs: { en: 'Acting as', ru: 'От лица', he: 'בשם' }[locale],
    accountManager: { en: 'Account manager', ru: 'Ваш менеджер', he: 'מנהל חשבון' }[locale],
  };

  return (
    <aside
      className={`portal-sidebar ${styles.sidebar}`}
      style={{
        width: 240,
        flexShrink: 0,
        background: 'var(--bg-surface)',
        borderInlineEnd: '1px solid var(--border-1)',
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        overflow: 'hidden',
      }}
    >
      {/* Acting-as company switcher */}
      <ActingAsSwitcher tenants={tenants} active={active} label={labels.actingAs} />

      {/* Nav groups */}
      <nav className="portal-sidebar-nav" style={{ flex: 1, overflowY: 'auto', padding: '8px 0' }}>
        {visibleGroups.map((group, gi) => (
          <div className="portal-sidebar-group" key={gi} style={{ marginBottom: 4 }}>
            {group.title && (
              <div
                className="portal-sidebar-group-title"
                style={{
                  fontSize: 10.5,
                  color: 'var(--text-3)',
                  textTransform: 'uppercase',
                  letterSpacing: 0.6,
                  padding: '10px 14px 4px',
                  fontWeight: 600,
                }}
              >
                {group.title[locale]}
              </div>
            )}
            {group.items.map((item) => {
              const itemActive = isActive(item.href);
              const badge = badges[item.id];
              return (
                <Link
                  className="portal-sidebar-link"
                  key={item.id}
                  href={item.href}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    height: 32,
                    padding: '0 12px',
                    margin: '0 6px',
                    borderRadius: 5,
                    textDecoration: 'none',
                    position: 'relative',
                    background: itemActive ? 'var(--accent-tint)' : 'transparent',
                    color: itemActive ? 'var(--portal-readable-accent)' : 'var(--text-2)',
                  }}
                >
                  {itemActive && (
                    <span
                      style={{
                        position: 'absolute',
                        insetInlineStart: 0,
                        top: 6,
                        bottom: 6,
                        width: 2,
                        background: 'var(--accent)',
                        borderRadius: 2,
                      }}
                    />
                  )}
                  <Icon
                    name={item.icon}
                    size={16}
                    style={{ color: itemActive ? 'var(--accent)' : 'var(--text-3)' }}
                  />
                  <span
                    className="portal-sidebar-link-label"
                    style={{
                      flex: 1,
                      fontSize: 13,
                      fontWeight: itemActive ? 600 : 500,
                    }}
                  >
                    {item.label[locale]}
                  </span>
                  {typeof badge === 'number' && badge > 0 && (
                    <span
                      style={{
                        minWidth: 18,
                        height: 16,
                        padding: '0 5px',
                        borderRadius: 99,
                        background: itemActive ? 'var(--accent)' : 'var(--tone-info-fg)',
                        color: '#fff',
                        fontSize: 10,
                        fontWeight: 600,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      {badge}
                    </span>
                  )}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>

      {/* Account manager card */}
      {accountManager && (
        <div className="portal-sidebar-manager" style={{ borderTop: '1px solid var(--border-1)', padding: 10 }}>
          <div
            style={{
              padding: '10px 12px',
              background: 'var(--bg-surface-2)',
              border: '1px solid var(--border-1)',
              borderRadius: 6,
              display: 'flex',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <Avatar name={accountManager.name ?? '—'} size="sm" />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div
                style={{
                  fontSize: 10.5,
                  color: 'var(--portal-manager-label)',
                  textTransform: 'uppercase',
                  letterSpacing: 0.5,
                  fontWeight: 600,
                }}
              >
                {labels.accountManager}
              </div>
              <div style={{ fontSize: 12.5, fontWeight: 600, marginTop: 1, color: 'var(--text-1)', overflowWrap: 'anywhere' }}>
                {accountManager.name ?? { en: 'Not assigned', ru: 'Не назначен', he: 'לא הוקצה' }[locale]}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 1 }}>
                {accountManager.email && <a href={`mailto:${accountManager.email}`} style={{ color: 'var(--portal-readable-accent)', overflowWrap: 'anywhere' }}>{accountManager.email}</a>}
              </div>
            </div>
            {accountManager.phone && (
              <a
                href={`tel:${accountManager.phone}`}
                style={{
                  width: 26,
                  height: 26,
                  borderRadius: 5,
                  background: 'var(--bg-surface)',
                  border: '1px solid var(--border-1)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'var(--text-2)',
                }}
                aria-label={`Call ${accountManager.name}`}
              >
                <Icon name="phone" size={13} />
              </a>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}

function ActingAsSwitcher({
  tenants,
  active,
  label,
}: {
  tenants: TenantSummary[];
  active: TenantSummary | undefined;
  label: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const multi = tenants.length > 1;

  async function handleSwitch(tenantId: string) {
    if (tenantId === active?.tenantId) {
      setOpen(false);
      return;
    }
    setSwitching(true);
    try {
      await fetch('/api/portal-session', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tenantId }),
      });
      setOpen(false);
      router.refresh();
    } finally {
      setSwitching(false);
    }
  }

  const initials = (active?.companyName ?? '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0])
    .join('')
    .toUpperCase();

  return (
    <div
      className="portal-sidebar-switcher"
      style={{
        padding: '12px 14px 10px',
        borderBottom: '1px solid var(--border-1)',
        position: 'relative',
      }}
    >
      <div
        style={{
          fontSize: 10,
          color: 'var(--text-3)',
          textTransform: 'uppercase',
          letterSpacing: 0.6,
          fontWeight: 600,
          marginBottom: 4,
        }}
      >
        {label}
      </div>
      <button
        type="button"
        onClick={() => multi && setOpen((o) => !o)}
        disabled={!multi || switching}
        style={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '6px 8px',
          borderRadius: 6,
          background: 'var(--bg-surface-2)',
          border: '1px solid var(--border-1)',
          cursor: multi ? 'pointer' : 'default',
          opacity: switching ? 0.6 : 1,
        }}
      >
        <span
          style={{
            width: 22,
            height: 22,
            borderRadius: 4,
            background: 'var(--accent)',
            color: '#fff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 10.5,
            fontWeight: 700,
          }}
        >
          {initials}
        </span>
        <span
          style={{
            flex: 1,
            fontSize: 12.5,
            fontWeight: 600,
            textAlign: 'start',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            color: 'var(--text-1)',
          }}
        >
          {active?.companyName ?? '—'}
        </span>
        {multi && <Icon name="chevronDown" size={12} style={{ color: 'var(--text-3)' }} />}
      </button>

      {open && multi && (
        <div
          style={{
            position: 'absolute',
            insetInlineStart: 14,
            insetInlineEnd: 14,
            top: 'calc(100% - 4px)',
            zIndex: 20,
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-1)',
            borderRadius: 6,
            boxShadow: 'var(--shadow-2)',
            overflow: 'hidden',
          }}
        >
          {tenants.map((tn) => (
            <button
              key={tn.tenantId}
              type="button"
              onClick={() => void handleSwitch(tn.tenantId)}
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '8px 12px',
                background: tn.active ? 'var(--accent-tint)' : 'transparent',
                color: tn.active ? 'var(--accent)' : 'var(--text-1)',
                fontSize: 12.5,
                fontWeight: tn.active ? 600 : 500,
                textAlign: 'start',
                cursor: 'pointer',
              }}
            >
              <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {tn.companyName}
              </span>
              {tn.active && <Icon name="check" size={12} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
