import { NextResponse } from 'next/server';
import { getServerApiUrl } from '@/lib/api';
import { clientIpHeaders } from '@/lib/client-ip';
import { trustedMutationOrigin } from '@/lib/trusted-mutation-origin';

export async function POST(request: Request) {
  const identity = clientIpHeaders(request);
  const headers = { 'Cache-Control': 'no-store' };
  if (!identity || !trustedMutationOrigin(request)) return NextResponse.json({ code: 'DENIED' }, { status: 403, headers });
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ code: 'INVALID_BODY' }, { status: 400, headers }); }
  try {
    const response = await fetch(`${getServerApiUrl()}/auth/identity/confirm-email`, {
      method: 'POST', headers: { ...identity, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(35000),
    });
    const payload: unknown = await response.json();
    return NextResponse.json(payload, { status: response.status, headers });
  } catch { return NextResponse.json({ code: 'OUTCOME_UNKNOWN' }, { status: 502, headers }); }
}
