import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { ApiError, apiFetch } from '@/lib/api';
import { SESSION_COOKIE_NAME } from '@/lib/session';

export async function POST(request: Request) {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  if (!token) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  const body = await request.json().catch(() => null);
  const operationKey = request.headers.get('idempotency-key');
  try {
    const result = await apiFetch('/balances/liquidity/snapshots', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        ...(operationKey ? { 'Idempotency-Key': operationKey } : {}),
      },
      body: JSON.stringify(body ?? {}),
    });
    return NextResponse.json({ ok: true, data: result });
  } catch (error) {
    if (error instanceof ApiError) {
      return NextResponse.json({ message: error.message }, { status: error.status });
    }
    return NextResponse.json({ message: 'Unable to record liquidity snapshot' }, { status: 500 });
  }
}
