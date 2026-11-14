import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { ApiError, apiFetch } from '@/lib/api';
import { getPortalSessionToken } from '@/lib/session';
import { PortalTopBar } from './portal-top-bar';
import { PortalSidebar } from './portal-sidebar';
import type { PortalAccountManager } from '@/lib/domain';

interface PortalMe {
  accountManager?: PortalAccountManager;
  name: string;
  companyName: string;
  canPlaceOrders: boolean;
  activeTenantId: string;
  activeTenantName: string;
  allTenantIds: string[];
}

interface TenantSummary {
  tenantId: string;
  companyName: string;
  active: boolean;
}

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const token = await getPortalSessionToken();

  // Public portal routes must not go through auth redirect.
  const headersList = await headers();
  const pathname = headersList.get('x-pathname') ?? '';
  const isPublic =
    pathname.startsWith('/portal/login') ||
    pathname.startsWith('/portal/forgot-password') ||
    pathname.startsWith('/portal/reset-password') ||
    pathname.startsWith('/portal/invite');

  if (isPublic) return <>{children}</>;
  if (!token) redirect('/portal/login');

  let me: PortalMe;
  try {
    me = await apiFetch<PortalMe>('/portal/me', {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) redirect('/portal/login?expired=1');
    throw error;
  }
  const { tenants } = await apiFetch<{ tenants: TenantSummary[] }>('/portal/tenants', {
    headers: { Authorization: `Bearer ${token}` },
  });

  return (
    <div
      className="tlg"
      style={{
        display: 'flex',
        flexDirection: 'column',
        minHeight: '100vh',
        background: 'var(--bg-canvas)',
        color: 'var(--text-1)',
      }}
    >
      <PortalTopBar
        userName={me.name}
        vendorName={me.activeTenantName}
        canPlaceOrders={me.canPlaceOrders}
        notifCount={0}
      />
      <div className="portal-shell-content" style={{ flex: 1, display: 'flex', minHeight: 0 }}>
        <PortalSidebar
          accountManager={me.accountManager}
          tenants={tenants}
          canPlaceOrders={me.canPlaceOrders}
        />
        <main className="portal-shell-main" style={{ flex: 1, minWidth: 0, overflow: 'auto' }}>
          {children}
        </main>
      </div>
    </div>
  );
}
