import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import { getPortalSessionToken } from '@/lib/session';
import type { PortalRfq } from '@/lib/domain';
import { RfqsList } from './rfqs-list';

export const metadata = { title: 'My RFQs | Toplegen Customer Portal' };

interface RfqsResponse {
  items: PortalRfq[];
}

interface PortalMe {
  canPlaceOrders: boolean;
}

type PageProps = {
  searchParams?: Promise<{ status?: string }>;
};

export default async function PortalRfqsPage({ searchParams }: PageProps) {
  const token = await getPortalSessionToken();
  if (!token) redirect('/portal/login');

  const sp = (await searchParams) ?? {};
  const headers = { Authorization: `Bearer ${token}` };

  let rfqs: RfqsResponse;
  try {
    rfqs = await apiFetch<RfqsResponse>('/portal/rfqs', { headers });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  const me = await apiFetch<PortalMe>('/portal/me', { headers });

  return (
    <RfqsList
      items={rfqs.items}
      activeFilter={sp.status ?? 'all'}
      canPlaceOrders={me.canPlaceOrders}
    />
  );
}
