import { NextResponse } from 'next/server';
import { participantForward } from '@/lib/participant-forward';
export async function PATCH(request: Request, { params }: { params: Promise<{ quotationId: string }> }) {
  const response = await participantForward(request, `/quotations/${encodeURIComponent((await params).quotationId)}/document-status`, 'PATCH');
  return response.ok ? NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } }) : response;
}