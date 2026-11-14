import { NextResponse } from 'next/server';
import { ApiError, apiFetch } from '@/lib/api';
import { getSessionToken } from '@/lib/session';

/** POST /api/compose-email — prepare/send through the operational communication spine. */
export async function POST(request: Request) {
  const token = await getSessionToken();
  if (!token) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });

  const body = (await request.json()) as {
    recipient: string;
    subject: string;
    text: string;
    senderIdentityId?: string;
    entityType?: string;
    entityId?: string;
    entityRef?: string;
  };
  const idempotencyKey = request.headers.get('idempotency-key');

  try {
    const result = await apiFetch<{
      ok: true;
      threadId: string;
      messageId: string;
      state: string;
      sentAt: string | null;
      replayed: boolean;
    }>('/communication/compose-email', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: JSON.stringify(body),
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof ApiError) return NextResponse.json({ message: error.message }, { status: error.status });
    return NextResponse.json({ message: 'Failed to send email' }, { status: 500 });
  }
}
