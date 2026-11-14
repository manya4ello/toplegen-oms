import { NextResponse } from 'next/server';
import { getServerApiUrl } from './api';
import { getSessionToken, getPortalSessionToken } from './session';
import { trustedMutationOrigin } from './trusted-mutation-origin';

/** Bounded participant/decision boundary: one attempt, including response body. */
export async function participantForward(request: Request, path: string, method: 'GET' | 'PATCH' | 'POST', portal = false, requireKey = false) {
  const token = await (portal ? getPortalSessionToken() : getSessionToken());
  if (!token) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  if (method !== 'GET' && !trustedMutationOrigin(request)) return NextResponse.json({ message: 'Invalid origin' }, { status: 403 });
  const key = request.headers.get('idempotency-key');
  if (requireKey && (!key || key.length > 160 || /[\u0000-\u001f\u007f]/.test(key))) return NextResponse.json({ message: 'Idempotency-Key is required' }, { status: 400 });
  let body: unknown;
  if (method !== 'GET') {
    try { body = await request.json(); } catch { return NextResponse.json({ message: 'Invalid JSON' }, { status: 400 }); }
  }
  try {
    const response = await fetch(`${getServerApiUrl()}${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) }, ...(method !== 'GET' ? { body: JSON.stringify(body) } : {}), cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(35000) });
    const payload: unknown = await response.json();
    return NextResponse.json(payload, { status: response.status, headers: { 'Cache-Control': 'private, no-store' } });
  } catch { return NextResponse.json({ message: 'Acknowledgement unavailable; read current state before any repeat', code: 'OUTCOME_UNKNOWN' }, { status: 502, headers: { 'Cache-Control': 'no-store' } }); }
}
