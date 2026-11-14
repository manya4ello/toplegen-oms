import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import { getPortalSessionToken } from '@/lib/session';
import { BalanceView, type PortalBalanceData } from './balance-view';

export const metadata = { title: 'Balance | Toplegen Customer Portal' };

export default async function PortalBalancePage() {
  const token = await getPortalSessionToken();
  if (!token) redirect('/portal/login');

  let data: PortalBalanceData;
  try {
    data = await apiFetch<PortalBalanceData>('/portal/balance', {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

  return <BalanceView data={data} />;
}
