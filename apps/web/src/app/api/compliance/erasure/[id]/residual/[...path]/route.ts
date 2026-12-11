import { NextResponse } from 'next/server';
import { getSessionToken } from '@/lib/session';
import { getServerApiUrl } from '@/lib/api';
import { clientIpHeaders } from '@/lib/client-ip';
import { canonicalOrigin } from '@/app/api/email/oauth/_shared';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const families = ['sales_rfqs', 'sales_intake_messages', 'sales_intake_threads', 'crm_activities', 'ai_interaction_logs'];
const headers = { 'Cache-Control': 'private, no-store' };
function sameOrigin(request: Request) {
  const raw = request.headers.get('origin'), site = request.headers.get('sec-fetch-site');
  if (!raw || (site && site !== 'same-origin')) return false;
  try {
    const origin = new URL(raw);
    if (origin.origin !== raw || !['http:', 'https:'].includes(origin.protocol)) return false;
    if (raw === canonicalOrigin()) return true;
    if (!clientIpHeaders(request)) return false;
    const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host'), proto = request.headers.get('x-forwarded-proto') ?? 'https';
    if (!host || host.includes(',') || !['https', 'http'].includes(proto)) return false;
    const publicOrigin = new URL(`${proto}://${host}`);
    return (proto !== 'http' || ['localhost', '127.0.0.1', '[::1]'].includes(publicOrigin.hostname)) && publicOrigin.origin === raw;
  } catch { return false; }
}
async function forward(request: Request, id: string, parts: string[]) {
  const token = await getSessionToken();
  if (!token) return NextResponse.json({ message: 'unauthorized' }, { status: 401, headers });
  const route = parts.join('/'), method = request.method;
  const valid = method === 'GET'
    ? (parts.length === 3 && parts[0] === 'files' && parts[1] === 'candidates' && ['attachments', 'crm_activity_attachments', 'wiki_documents', 'draft_attachments'].includes(parts[2]!)) || (parts.length === 2 && parts[0] === 'subject-options' && ['auth_users', 'crm_contacts', 'portal_users'].includes(parts[1]!)) || route === 'assessment' || (parts.length === 2 && parts[0] === 'candidates' && families.includes(parts[1]!))
      || (parts.length === 2 && parts[0] === 'operations' && UUID.test(parts[1]!))
      || (parts.length === 3 && parts[0] === 'files' && parts[1] === 'operations' && UUID.test(parts[2]!))
    : ['review', 'preview', 'files/preview'].includes(route)
      || (parts.length === 3 && parts[0] === 'operations' && UUID.test(parts[1]!) && ['confirm', 'retry-files'].includes(parts[2]!))
      || (parts.length === 4 && parts[0] === 'files' && parts[1] === 'operations' && UUID.test(parts[2]!) && parts[3] === 'confirm');
  if (!UUID.test(id) || !valid) return NextResponse.json({ message: 'invalid_route' }, { status: 400, headers });
  if (method !== 'GET' && !sameOrigin(request)) return NextResponse.json({ message: 'invalid_origin' }, { status: 403, headers });
  try {
    const cursor = new URL(request.url).searchParams.get('cursor');
    if (cursor && !UUID.test(cursor)) return NextResponse.json({ message: 'invalid_cursor' }, { status: 400, headers });
    const body = method === 'POST' ? await request.text() : undefined;
    if (body && body.length > 65536) return NextResponse.json({ message: 'selection_too_large' }, { status: 413, headers });
    const target = route === 'assessment' ? `/pii-erasure/jobs/${id}/assessment` : `/pii-erasure/jobs/${id}/residual/${route}`;
    const params = new URLSearchParams();
    if (cursor) params.set('cursor', cursor);
    if (parts[0] === 'subject-options') {
      const search = new URL(request.url).searchParams;
      const q = search.get('q') ?? '', rfqId = search.get('rfqId');
      if (q.length > 250 || (rfqId && !UUID.test(rfqId))) return NextResponse.json({ message: 'invalid_search' }, { status: 400, headers });
      if (q) params.set('q', q);
      if (rfqId) params.set('rfqId', rfqId);
    }
    const response = await fetch(`${getServerApiUrl()}${target}${params.size ? '?' + params : ''}`, {
      method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(35000),
    });
    if (!response.ok) return NextResponse.json({ message: 'residual_request_failed' }, { status: response.status, headers });
    return NextResponse.json(await response.json(), { status: response.status, headers });
  } catch { return NextResponse.json({ message: 'residual_unavailable' }, { status: 502, headers }); }
}
type Context = { params: Promise<{ id: string; path: string[] }> };
export async function GET(request: Request, context: Context) { const { id, path } = await context.params; return forward(request, id, path); }
export async function POST(request: Request, context: Context) { const { id, path } = await context.params; return forward(request, id, path); }
