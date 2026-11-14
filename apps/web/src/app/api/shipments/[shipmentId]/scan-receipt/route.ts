import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { ApiError, apiFetch } from '@/lib/api';
import { SESSION_COOKIE_NAME } from '@/lib/session';

export async function POST(
  request: Request,
  context: { params: Promise<{ shipmentId: string }> },
) {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;

  if (!token) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const { shipmentId } = await context.params;
  const body = await request.json().catch(() => null);

  try {
    const payload = await apiFetch<{
      resolvedLoad: {
        loadRef: string;
        productName: string;
        matchedBy: 'load_barcode' | 'product_barcode';
        quantityPosted: number;
      };
    }>(`/shipments/${shipmentId}/scan-receipt`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(body ?? {}),
    });

    return NextResponse.json({
      ok: true,
      message: 'Receipt posted from barcode scan',
      resolvedLoad: payload.resolvedLoad,
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return NextResponse.json({ message: error.message }, { status: error.status });
    }

    return NextResponse.json(
      { message: 'Unable to post receipt from barcode scan' },
      { status: 500 },
    );
  }
}
