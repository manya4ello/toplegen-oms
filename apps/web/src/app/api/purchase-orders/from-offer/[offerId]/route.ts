import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { ApiError, apiFetch } from '@/lib/api';
import { SESSION_COOKIE_NAME } from '@/lib/session';

export async function POST(
  _request: Request,
  context: { params: Promise<{ offerId: string }> },
) {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;

  if (!token) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const { offerId } = await context.params;

  try {
    const purchaseOrder = await apiFetch<{ purchaseOrder: { id: string } }>(
      `/purchase-orders/from-offer/${offerId}`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      },
    );

    return NextResponse.json({ purchaseOrderId: purchaseOrder.purchaseOrder.id });
  } catch (error) {
    if (error instanceof ApiError) {
      return NextResponse.json({ message: error.message }, { status: error.status });
    }

    return NextResponse.json(
      { message: 'Unable to create purchase order from offer' },
      { status: 500 },
    );
  }
}
