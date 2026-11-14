import { redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import { getPortalSessionToken } from '@/lib/session';
import { DashboardOverview, type DashboardOverviewData } from './dashboard-overview';

export const metadata = { title: 'Overview | Toplegen Customer Portal' };

interface PortalMe {
  name: string;
  companyName: string;
  canPlaceOrders: boolean;
  activeTenantId: string;
  allTenantIds: string[];
}

export default async function PortalDashboardPage() {
  const token = await getPortalSessionToken();
  if (!token) redirect('/portal/login');

  const headers = { Authorization: `Bearer ${token}` };

  let me: PortalMe;
  try {
    me = await apiFetch<PortalMe>('/portal/me', { headers });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) redirect('/portal/login');
    throw error;
  }
  const overview = await apiFetch<DashboardOverviewData>('/portal/overview', { headers });

  const firstName = me.name.split(/\s+/)[0] ?? me.name;

  return (
    <DashboardOverview
      data={overview}
      userFirstName={firstName}
      companyName={me.companyName}
      canPlaceOrders={me.canPlaceOrders}
    />
  );
}
