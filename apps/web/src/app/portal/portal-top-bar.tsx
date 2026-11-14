'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useLocale } from '@/components/providers';
import { Avatar } from '@/components/avatar';
import { Icon } from '@/components/icon';
import { Kbd } from '@/components/kbd';
import { LOCALES, type Locale } from '@/lib/i18n';

interface PortalTopBarProps {
  userName: string;
  vendorName?: string;
  notifCount?: number;
  canPlaceOrders?: boolean;
}

const LOCALE_LABELS: Record<Locale, string> = { en: 'EN', ru: 'RU', he: 'HE' };

export function PortalTopBar({
  userName,
  vendorName = '',
  notifCount = 0,
  canPlaceOrders = false,
}: PortalTopBarProps) {
  const { locale } = useLocale();
  const router = useRouter();

  const labels = {
    customerPortal: { en: 'Customer portal', ru: 'Портал клиентов', he: 'פורטל לקוחות' }[locale],
    searchPlaceholder: {
      en: 'Search orders, products, documents…',
      ru: 'Поиск заказов, товаров…',
      he: 'חיפוש',
    }[locale],
    newRfq: { en: 'New RFQ', ru: 'Новый запрос', he: 'בקשה חדשה' }[locale],
    help: { en: 'Help', ru: 'Помощь', he: 'עזרה' }[locale],
    notifications: { en: 'Notifications', ru: 'Уведомления', he: 'התראות' }[locale],
    language: { en: 'Language', ru: 'Язык', he: 'שפה' }[locale],
    account: { en: 'Account', ru: 'Аккаунт', he: 'חשבון' }[locale],
    signOut: { en: 'Sign out', ru: 'Выйти', he: 'התנתק' }[locale],
  };

  const userInitial = userName.split(/\s+/)[0]?.[0]?.toUpperCase() ?? 'U';
  const userShort = `${userInitial}.`;

  // BUG-117: brand the top-bar with the active supplier (tenant), not Toplegen.
  // No per-tenant logo asset exists yet, so the mark is an initial-letter
  // fallback; if the tenant name is missing we degrade to the neutral portal
  // label rather than reverting to the platform brand.
  const vendorDisplay = vendorName.trim() || labels.customerPortal;
  const vendorInitial = (vendorName.trim().charAt(0) || 'P').toUpperCase();

  return (
    <header
      className="portal-topbar"
      style={{
        height: 56,
        background: 'var(--bg-surface)',
        borderBottom: '1px solid var(--border-1)',
        display: 'flex',
        alignItems: 'center',
        gap: 14,
        padding: '0 18px',
        flexShrink: 0,
        position: 'sticky',
        top: 0,
        zIndex: 30,
      }}
    >
      {/* Vendor mark */}
      <Link
        className="portal-topbar-vendor"
        href="/portal"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 9,
          textDecoration: 'none',
          color: 'inherit',
        }}
        aria-label={`${vendorDisplay} — ${labels.customerPortal}`}
      >
        <div
          style={{
            width: 28,
            height: 28,
            borderRadius: 6,
            background: 'linear-gradient(135deg, var(--accent) 0%, var(--accent-hover) 100%)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: '#fff',
            fontSize: 14,
            fontWeight: 700,
          }}
          aria-hidden
        >
          {vendorInitial}
        </div>
        <div className="portal-topbar-vendor-copy" style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.1 }}>
          <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-1)' }}>{vendorDisplay}</span>
          <span
            style={{
              fontSize: 10,
              color: 'var(--text-3)',
              textTransform: 'uppercase',
              letterSpacing: 0.6,
              fontWeight: 600,
            }}
          >
            {labels.customerPortal}
          </span>
        </div>
      </Link>

      <div className="portal-topbar-separator" style={{ width: 1, height: 24, background: 'var(--border-1)', margin: '0 4px' }} />

      {/* Search (placeholder for ⌘K — Phase 1 click-disabled) */}
      <div
        className="portal-topbar-search"
        style={{
          flex: 1,
          maxWidth: 460,
          height: 34,
          border: '1px solid var(--border-1)',
          borderRadius: 6,
          background: 'var(--bg-surface-2)',
          display: 'flex',
          alignItems: 'center',
          padding: '0 10px',
          gap: 8,
          color: 'var(--text-3)',
        }}
      >
        <Icon name="search" size={14} />
        <span style={{ flex: 1, fontSize: 12.5 }}>{labels.searchPlaceholder}</span>
        <Kbd>⌘K</Kbd>
      </div>

      <div className="portal-topbar-spacer" style={{ flex: 1 }} />

      {/* Right cluster */}
      <div className="portal-topbar-actions" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        {canPlaceOrders && (
          <Link
            className="portal-topbar-new-rfq"
            href="/portal/rfqs/new"
            style={{
              height: 32,
              padding: '0 10px',
              borderRadius: 6,
              border: '1px solid var(--border-2)',
              background: 'var(--bg-surface)',
              color: 'var(--text-1)',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 12.5,
              fontWeight: 500,
              textDecoration: 'none',
            }}
          >
            <Icon name="plus" size={13} /> {labels.newRfq}
          </Link>
        )}
        <span className="portal-topbar-help"><PortalIconButton icon="help" href="/portal/help" label={labels.help} /></span>
        <span className="portal-topbar-secondary"><PortalIconButton icon="bell" badge={notifCount} label={labels.notifications} /></span>
        <LangButton current={locale} label={labels.language} />
        <UserMenu
          userName={userName}
          userShort={userShort}
          accountLabel={labels.account}
          signOutLabel={labels.signOut}
          router={router}
        />
      </div>
    </header>
  );
}

function PortalIconButton({
  icon,
  badge,
  href,
  label,
  onClick,
}: {
  icon: 'help' | 'bell';
  badge?: number;
  href?: string;
  label: string;
  onClick?: () => void;
}) {
  const inner = (
    <span
      className="portal-icon-button-target"
      style={{
        width: 32,
        height: 32,
        borderRadius: 6,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        color: 'var(--text-2)',
        position: 'relative',
        cursor: 'pointer',
      }}
    >
      <Icon name={icon} size={17} />
      {badge && badge > 0 ? (
        <span
          style={{
            position: 'absolute',
            top: 3,
            insetInlineEnd: 3,
            minWidth: 14,
            height: 14,
            padding: '0 4px',
            borderRadius: 99,
            background: 'var(--tone-critical-fg)',
            color: '#fff',
            fontSize: 9.5,
            fontWeight: 700,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            lineHeight: 1,
          }}
        >
          {badge}
        </span>
      ) : null}
    </span>
  );

  if (href) {
    return (
      <Link
        href={href}
        aria-label={label}
        className="rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
      >
        {inner}
      </Link>
    );
  }
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
      style={{ background: 'transparent', border: 0, padding: 0 }}
    >
      {inner}
    </button>
  );
}

function LangButton({ current, label }: { current: Locale; label: string }) {
  const { setLocale } = useLocale();
  const [open, setOpen] = useState(false);

  return (
    <div style={{ position: 'relative' }}>
      <button
        type="button"
        className="portal-lang-button"
        onClick={() => setOpen((o) => !o)}
        aria-label={`${label}: ${LOCALE_LABELS[current]}`}
        aria-haspopup="menu"
        aria-expanded={open}
        style={{
          height: 32,
          padding: '0 8px',
          borderRadius: 6,
          background: 'transparent',
          border: 0,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          color: 'var(--text-2)',
          fontSize: 12,
          cursor: 'pointer',
        }}
      >
        {LOCALE_LABELS[current]}
        <Icon name="chevronDown" size={11} />
      </button>
      {open && (
        <div
          role="menu"
          style={{
            position: 'absolute',
            top: 'calc(100% + 4px)',
            insetInlineEnd: 0,
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-1)',
            borderRadius: 6,
            boxShadow: 'var(--shadow-2)',
            zIndex: 40,
            minWidth: 80,
          }}
        >
          {LOCALES.map((l) => (
            <button
              key={l}
              type="button"
              role="menuitemradio"
              aria-checked={current === l}
              onClick={() => {
                setLocale(l);
                setOpen(false);
              }}
              style={{
                width: '100%',
                minHeight: 44,
                padding: '8px 12px',
                background: current === l ? 'var(--accent-tint)' : 'transparent',
                color: current === l ? 'var(--accent)' : 'var(--text-1)',
                border: 0,
                fontSize: 12.5,
                fontWeight: current === l ? 600 : 500,
                textAlign: 'start',
                cursor: 'pointer',
              }}
            >
              {LOCALE_LABELS[l]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function UserMenu({
  userName,
  userShort,
  accountLabel,
  signOutLabel,
  router,
}: {
  userName: string;
  userShort: string;
  accountLabel: string;
  signOutLabel: string;
  router: ReturnType<typeof useRouter>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  async function handleSignOut() {
    setBusy(true);
    try {
      await fetch('/api/portal-session', { method: 'DELETE' });
      router.push('/portal/login');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ position: 'relative' }}>
      <button
        type="button"
        className="portal-user-button"
        onClick={() => setOpen((o) => !o)}
        aria-label={`${accountLabel}: ${userName}`}
        aria-haspopup="menu"
        aria-expanded={open}
        style={{
          height: 32,
          padding: '0 6px 0 4px',
          borderRadius: 6,
          background: 'transparent',
          border: 0,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 8,
          color: 'var(--text-2)',
          cursor: 'pointer',
        }}
      >
        <Avatar name={userName} size="xs" />
        <span className="portal-topbar-user-short" style={{ fontSize: 12.5, fontWeight: 500 }}>{userShort}</span>
        <Icon className="portal-topbar-user-chevron" name="chevronDown" size={11} style={{ color: 'var(--text-3)' }} />
      </button>
      {open && (
        <div
          role="menu"
          style={{
            position: 'absolute',
            top: 'calc(100% + 4px)',
            insetInlineEnd: 0,
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-1)',
            borderRadius: 6,
            boxShadow: 'var(--shadow-2)',
            zIndex: 40,
            minWidth: 200,
            padding: 6,
          }}
        >
          <div style={{ padding: '8px 10px 6px', borderBottom: '1px solid var(--border-1)' }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-1)' }}>{userName}</div>
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={() => void handleSignOut()}
            disabled={busy}
            style={{
              width: '100%',
              minHeight: 44,
              padding: '8px 10px',
              borderRadius: 4,
              background: 'transparent',
              border: 0,
              color: 'var(--tone-critical-fg)',
              fontSize: 12.5,
              fontWeight: 500,
              textAlign: 'start',
              cursor: 'pointer',
              opacity: busy ? 0.6 : 1,
            }}
          >
            {signOutLabel}
          </button>
          {/* BUG-117: platform co-brand lives here, not in the shell header. */}
          <div
            style={{
              padding: '8px 10px 4px',
              marginTop: 4,
              borderTop: '1px solid var(--border-1)',
              fontSize: 10.5,
              color: 'var(--text-3)',
            }}
          >
            Powered by Toplegen
          </div>
        </div>
      )}
    </div>
  );
}
