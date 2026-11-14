import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import { getPortalSessionToken } from '@/lib/session';
import { OrderDetail, type PortalOrderDetailData } from './order-detail';

export const metadata = { title: 'Order | Toplegen Customer Portal' };

export default async function PortalOrderDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const token = await getPortalSessionToken();
  if (!token) redirect('/portal/login');

  const { id } = await params;
  let order: PortalOrderDetailData;

  try {
    order = await apiFetch<PortalOrderDetailData>(`/portal/orders/${id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

  return <OrderDetail order={order} />;
}
