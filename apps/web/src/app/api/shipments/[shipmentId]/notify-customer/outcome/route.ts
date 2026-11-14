import type { NextRequest } from 'next/server';
import { connectorMutation } from '../../../../email/connectors/_shared';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ shipmentId: string }> },
) {
  const { shipmentId } = await context.params;
  return connectorMutation(
    request,
    `/shipments/${encodeURIComponent(shipmentId)}/notify-customer/outcome`,
    'POST',
    ['X-Shipment-Notification-Expected-Tenant-Id', 'X-Shipment-Notification-Expected-User-Id'],
  );
}
