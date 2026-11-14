import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { ApiError, apiFetch } from '@/lib/api';
import { SESSION_COOKIE_NAME } from '@/lib/session';
import { legacyMutationPost } from '@/lib/legacy-mutation-transport';

export async function GET(_request: Request, context: { params: Promise<{ offerId: string }> }) {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  if (!token) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  const { offerId } = await context.params;
  try {
    const data = await apiFetch(`/supplier-offers/${encodeURIComponent(offerId)}/status`, { headers: { Authorization: `Bearer ${token}` } });
    return NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ message: 'Unable to read current offer status' }, { status: error instanceof ApiError ? error.status : 502 });
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ offerId: string }> },
) {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;

  if (!token) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const { offerId } = await context.params;
  const body = await request.json().catch(() => null);

  try {
    const result = await legacyMutationPost(`/supplier-offers/${encodeURIComponent(offerId)}/status`, token, body ?? {});
    if (!result.ok) return NextResponse.json(result.data, { status: result.status });
    const data = result.data as { offer?: { id?: unknown; status?: unknown } } | null;
    const submitted = body as { status?: unknown } | null;
    if (data?.offer?.id !== offerId || data.offer.status !== submitted?.status) {
      return NextResponse.json({ code: 'OUTCOME_UNKNOWN' }, { status: 502 });
    }
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json(
      { code: 'OUTCOME_UNKNOWN', message: 'Outcome unknown; read current status without repeating the change' },
      { status: 502 },
    );
  }
}
