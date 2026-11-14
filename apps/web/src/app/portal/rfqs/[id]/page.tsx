import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import { getPortalSessionToken } from '@/lib/session';
import type { PortalRfqDetail } from '@/lib/domain';
import { RfqDetail } from './rfq-detail';

export default async function PortalRfqPage({ params }: { params: Promise<{ id: string }> }) {
  const token = await getPortalSessionToken();
  if (!token) redirect('/portal/login');
  const { id } = await params;
  try {
    const rfq = await apiFetch<PortalRfqDetail>(`/portal/rfqs/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${token}` } });
    return <RfqDetail rfq={rfq} />;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    if (error instanceof ApiError && error.status === 401) redirect('/portal/login?expired=1');
    throw error;
  }
}
