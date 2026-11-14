import { redirect } from 'next/navigation';
import { headers, cookies } from 'next/headers';
import { ApiError, apiFetch } from '@/lib/api';
import { getSessionToken, type SessionUser } from '@/lib/session';
import { getDir, isLocale, DEFAULT_LOCALE } from '@/lib/i18n';
import { AppBar } from './app-bar';
import { ScreenNameStrip } from './screen-name-strip';
import { SideNav } from './side-nav';
import { LegalAcceptanceBanner } from '@/components/legal-acceptance-banner';
import { KeyboardShortcutsOverlay } from '@/components/keyboard-shortcuts-overlay';
import { FrozenTenantScreen } from './frozen-tenant-screen';
import { OnboardingTaskBanner } from './onboarding-task-banner';
import {
  ONBOARDING_SETUP_PATH,
  canAccessDuringOnboarding,
  getOnboardingTask,
  type OnboardingTask,
} from './onboarding-routes';

interface CompanySettings {
  name: string;
  logoUrl: string | null;
  accentColor: string | null;
}

interface TenantRecord {
  id: string;
  onboardingCompleted: boolean;
  frozenAt: string | null;
}

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  let user: SessionUser;
  try {
    const data = await apiFetch<{ user: SessionUser }>('/users/me/workspace', {
      headers: { Authorization: `Bearer ${token}` },
    }).catch((error: unknown) => {
      // Keep the workspace tenant gate first; only its dashboard permission
      // refusal can use the authenticated identity endpoint for the shell.
      if (
        error instanceof ApiError &&
        error.status === 403 &&
        error.payload.code === 'MISSING_PERMISSION' &&
        Array.isArray(error.payload.missingPermissions) &&
        error.payload.missingPermissions.length === 1 &&
        error.payload.missingPermissions[0] === 'dashboard.read'
      ) {
        return apiFetch<{ user: SessionUser }>('/auth/me', {
          headers: { Authorization: `Bearer ${token}` },
        });
      }
      throw error;
    });
    user = data.user;
  } catch (error) {
    // 402 (Payment Required) from tenant.guard means the tenant's trial
    // expired or it was blocked — NOT that the session is invalid. Sending
    // such a user to /login?expired=1 makes the middleware wipe the cookie
    // and they get stuck thinking their credentials are wrong. Show the
    // dedicated subscription-expired screen instead.
    if (error instanceof ApiError && error.status === 402) {
      redirect('/subscription-expired');
    }
    if (error instanceof ApiError && error.status === 401) {
      redirect('/login?expired=1');
    }
    throw error;
  }

  const headersList = await headers();
  const pathname = headersList.get('x-invoke-path') ?? headersList.get('x-pathname') ?? '';

  // Fire independent API calls in parallel to cut layout latency
  const authHeaders = { Authorization: `Bearer ${token}` };
  const isSetup =
    pathname === ONBOARDING_SETUP_PATH || pathname.startsWith(`${ONBOARDING_SETUP_PATH}/`);
  const isAllowedDuringOnboarding = canAccessDuringOnboarding(pathname);

  const [tenantResult, companyResult, alertsResult] = await Promise.allSettled([
    isSetup
      ? Promise.resolve(null)
      : apiFetch<{ tenant: TenantRecord }>('/tenants/me', { headers: authHeaders }),
    apiFetch<CompanySettings>('/settings/company', { headers: authHeaders }),
    apiFetch<{ count: number }>('/alerts/count', { headers: authHeaders }),
  ]);

  // Tenant state gates onboarding and frozen access; an outage must not be
  // interpreted as an active, onboarded tenant.
  if (tenantResult.status === 'rejected') throw tenantResult.reason;

  // Tenant: check onboarding + frozen status
  let tenantFrozen = false;
  let onboardingTask: OnboardingTask | null = null;
  if (tenantResult.status === 'fulfilled' && tenantResult.value) {
    const { tenant } = tenantResult.value;
    if (tenant.frozenAt) {
      tenantFrozen = true;
    } else if (!tenant.onboardingCompleted) {
      if (!isAllowedDuringOnboarding) {
        redirect(ONBOARDING_SETUP_PATH);
      }
      onboardingTask = getOnboardingTask(pathname);
    }
  }

  const companySettings: CompanySettings | null =
    companyResult.status === 'fulfilled' ? companyResult.value : null;

  const initialAlertsCount =
    alertsResult.status === 'fulfilled' ? alertsResult.value.count : 0;

  const cookieStore = await cookies();
  const rawLocale = cookieStore.get('locale')?.value;
  const locale = isLocale(rawLocale) ? rawLocale : DEFAULT_LOCALE;
  const dir = getDir(locale);

  if (tenantFrozen) {
    const canManage = user.permissions.includes('settings.manage');
    return (
      <div dir={dir} className="flex min-h-screen flex-col">
        <FrozenTenantScreen
          companyName={companySettings?.name ?? 'Your company'}
          canReactivate={canManage}
        />
      </div>
    );
  }

  // Apply tenant accent (FEAT-067 / design brief §5.8) — derived hover/tint/border
  // come from globals.css via color-mix on --tenant-accent.
  const tenantAccentStyle: Record<string, string> | undefined =
    companySettings?.accentColor && /^#[0-9a-fA-F]{6}$/.test(companySettings.accentColor)
      ? { '--tenant-accent': companySettings.accentColor }
      : undefined;

  return (
    <div
      dir={dir}
      className={`flex h-dvh flex-col overflow-hidden ${tenantAccentStyle ? 'tenant-accent' : ''}`}
      style={tenantAccentStyle}
    >
      <LegalAcceptanceBanner token={token} />
      <AppBar
        user={user}
        companyName={companySettings?.name}
        companyLogoUrl={companySettings?.logoUrl}
        initialAlertsCount={initialAlertsCount}
      />
      <ScreenNameStrip initialPathname={pathname} />
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {!isSetup && !onboardingTask && <SideNav userPermissions={user.permissions} />}
        <div className="min-w-0 flex-1 overflow-x-hidden overflow-y-auto">
          <div className="min-h-full" data-onboarding-task={onboardingTask?.id}>
            {onboardingTask && <OnboardingTaskBanner task={onboardingTask} />}
            {children}
          </div>
        </div>
      </div>
      <KeyboardShortcutsOverlay />
    </div>
  );
}
