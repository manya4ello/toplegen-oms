import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import { getPortalSessionToken } from '@/lib/session';
import type { PortalShipment } from '@/lib/domain';
import { ShipmentsList } from './shipments-list';

export const metadata = { title: 'Shipments | Toplegen Customer Portal' };

interface ShipmentsResponse {
  items: PortalShipment[];
}

export default async function PortalShipmentsPage() {
  const token = await getPortalSessionToken();
  if (!token) redirect('/portal/login');

  let shipments: ShipmentsResponse;
  try {
    shipments = await apiFetch<ShipmentsResponse>('/portal/shipments', {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

  return <ShipmentsList items={shipments.items} />;
}
