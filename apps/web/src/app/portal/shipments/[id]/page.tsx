import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import { getPortalSessionToken } from '@/lib/session';
import { ShipmentDetail, type PortalShipmentDetailData } from './shipment-detail';

export const metadata = { title: 'Shipment | Toplegen Customer Portal' };

export default async function PortalShipmentDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const token = await getPortalSessionToken();
  if (!token) redirect('/portal/login');

  const { id } = await params;
  let shipment: PortalShipmentDetailData;

  try {
    shipment = await apiFetch<PortalShipmentDetailData>(`/portal/shipments/${id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

  return <ShipmentDetail shipment={shipment} />;
}
