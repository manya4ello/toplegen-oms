import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { getInternalSessionToken, type InternalStaffUser } from '@/lib/session';
import { ApiError, apiFetch } from '@/lib/api';
import { getDir, isLocale, DEFAULT_LOCALE } from '@/lib/i18n';
import { InternalAppBar } from '../internal-app-bar';
import { InternalSideNav } from '../internal-side-nav';
import { InternalScope, resolveAppEnv } from '../internal-scope';

export default async function InternalPortalLayout({ children }: { children: React.ReactNode }) {
  const token = await getInternalSessionToken();
  if (!token) redirect('/internal/login');

  const authHeader = { Authorization: `Bearer ${token}` };

  let user: InternalStaffUser | null = null;
  try {
    const data = await apiFetch<{ user: InternalStaffUser }>('/internal-auth/me', {
      headers: authHeader,
    });
    user = data.user;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) redirect('/internal/login');
    throw error;
  }

  if (!user) redirect('/internal/login');

  // Badge counts — best-effort; if either call fails, the badge is omitted.
  // These run in parallel with each other but after auth so we know `user` is valid.
  const [pendingApplications, openTickets] = await Promise.all([
    fetchCount('/admin/applications?status=pending', authHeader),
    fetchCount('/admin/tickets?status=open', authHeader),
  ]);

  const cookieStore = await cookies();
  const rawLocale = cookieStore.get('locale')?.value;
  const locale = isLocale(rawLocale) ? rawLocale : DEFAULT_LOCALE;
  const dir = getDir(locale);
  const env = resolveAppEnv();

  return (
    <div dir={dir} className="h-screen">
      <InternalScope env={env}>
        <InternalAppBar user={user} env={env} />
        <div className="flex min-h-0 flex-1">
          <InternalSideNav
            pendingApplications={pendingApplications}
            openTickets={openTickets}
          />
          <div className="min-w-0 flex-1 overflow-y-auto">{children}</div>
        </div>
      </InternalScope>
    </div>
  );
}

async function fetchCount(path: string, headers: Record<string, string>): Promise<number> {
  try {
    const data = await apiFetch<{ items: unknown[] }>(path, { headers });
    return Array.isArray(data.items) ? data.items.length : 0;
  } catch {
    return 0;
  }
}
