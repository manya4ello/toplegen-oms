import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import { getPortalSessionToken } from '@/lib/session';
import type { PortalOrder } from '@/lib/domain';
import { OrdersList } from './orders-list';

export const metadata = { title: 'Orders | Toplegen Customer Portal' };

interface OrdersResponse {
  items: PortalOrder[];
}

interface PortalMe {
  canPlaceOrders: boolean;
}

export default async function PortalOrdersPage() {
  const token = await getPortalSessionToken();
  if (!token) redirect('/portal/login');

  const headers = { Authorization: `Bearer ${token}` };

  let orders: OrdersResponse;
  try {
    orders = await apiFetch<OrdersResponse>('/portal/orders', { headers });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  const me = await apiFetch<PortalMe>('/portal/me', { headers });

  return <OrdersList items={orders.items} canPlaceOrders={me.canPlaceOrders} />;
}
