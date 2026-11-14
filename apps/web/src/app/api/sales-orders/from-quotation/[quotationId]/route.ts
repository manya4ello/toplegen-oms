import { NextResponse } from 'next/server';
import { participantForward } from '@/lib/participant-forward';
export async function POST(request: Request, { params }: { params: Promise<{ quotationId: string }> }) {
  const response = await participantForward(request, `/api/v1/sales-orders/from-quotation/${encodeURIComponent((await params).quotationId)}`, 'POST', false, true);
  if (!response.ok) return response;
  const body = await response.json();
  return NextResponse.json({ orderId: body.order.id }, { headers: { 'Cache-Control': 'no-store' } });
}