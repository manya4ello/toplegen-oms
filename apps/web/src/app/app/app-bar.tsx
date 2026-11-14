'use client';

import Link from 'next/link';
import { CompanyLogo } from '@/components/company-logo';
import { GlobalSearch } from '@/components/global-search';
import { HelpWidget } from '@/components/help-widget';
import { AgentWidget } from '@/components/agent-widget';
import { UserMenu } from '@/components/user-menu';
import { CreateMenu } from '@/components/create-menu';
import { NotificationsDrawer } from '@/components/notifications-drawer';
import { useTheme, useLocale } from '@/components/providers';
import type { SessionUser } from '@/lib/session';

const APP_ENV = process.env.NEXT_PUBLIC_APP_ENV;
const IS_NON_PROD = APP_ENV === 'staging' || APP_ENV === 'sandbox' || APP_ENV === 'development';

interface AppBarProps {
  user: SessionUser;
  companyName?: string;
  companyLogoUrl?: string | null;
  initialAlertsCount?: number;
}

const DEALER_ROLES = new Set(['customer_manager', 'dealer']);

export function AppBar({ user, companyName, companyLogoUrl, initialAlertsCount = 0 }: AppBarProps) {
  const isDealerUser = user.roles.some((r) => DEALER_ROLES.has(r));
  const { theme } = useTheme();
  const { t } = useLocale();
  const logoVariant = theme === 'dark' || theme === 'dusk' ? 'dark' : 'light';

  return (
    <div className="sticky top-0 z-50 shrink-0">
      {IS_NON_PROD && (
        <div
          className="h-1 w-full"
          style={{ background: 'var(--non-prod-strip)' }}
          title={`Environment: ${APP_ENV}`}
          aria-label={`Non-production environment: ${APP_ENV}`}
        />
      )}
      <header className="flex h-14 items-center gap-2 border-b border-slate-200/80 bg-white/90 px-3 backdrop-blur-md sm:gap-4 sm:px-6 dark:border-slate-800/80 dark:bg-slate-950/90">
      {/* Left — company logo, links to dashboard */}
      <Link href="/app" aria-label={t.ui.dashboardLink} className="shrink-0">
        <CompanyLogo variant={logoVariant} height={28} name={companyName} logoUrl={companyLogoUrl} />
      </Link>

      {/* Center — global search */}
      <div className="flex w-8 shrink-0 justify-center sm:w-auto sm:min-w-0 sm:flex-1 sm:shrink">
        <GlobalSearch />
      </div>

      {/* Center right — dealer nav */}
      {isDealerUser && (
        <nav className="flex shrink-0 items-center gap-1">
          <Link
            href="/app/my-clients"
            className="rounded-full px-3 py-1.5 text-sm font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-950"
          >
            {t.nav.items.myWork}
          </Link>
        </nav>
      )}

      {/* + Create — quick-create dropdown */}
      <CreateMenu />

      {/* AI Agent widget */}
      <div className="hidden sm:block">
        <AgentWidget />
      </div>

      {/* Help widget */}
      <div className="hidden sm:block">
        <HelpWidget />
      </div>

      {/* Notifications drawer */}
      <div className="relative">
        <NotificationsDrawer
          initialUnreadCount={initialAlertsCount}
          ariaLabel={t.nav.items.alerts}
          viewAllLabel="View all"
          emptyLabel="All caught up"
        />
      </div>

      {/* Right — user menu */}
      <UserMenu
        displayName={user.displayName}
        login={user.login}
        roles={user.roles}
        avatarUrl={user.avatarUrl}
      />
      </header>
    </div>
  );
}
