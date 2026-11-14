import { NextResponse } from 'next/server';
import { getPortalSessionToken } from '@/lib/session';
import { getServerApiUrl } from '@/lib/api';
import { trustedMutationOrigin } from '@/lib/trusted-mutation-origin';

async function forward(request: Request, action: string) {
  const token = await getPortalSessionToken();
  if (!token) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  const method = request.method;
  if (!((action === 'status' && method === 'GET') || (action === 'disconnect' && method === 'DELETE') || (['start', 'confirm'].includes(action) && method === 'POST'))) return NextResponse.json({ message: 'Invalid action' }, { status: 400 });

  if (method !== 'GET' && !trustedMutationOrigin(request)) return NextResponse.json({ message: 'Invalid origin' }, { status: 403 });
  try {
    const payload = action === 'confirm' ? await request.json() : undefined;
    const path = ['start', 'confirm'].includes(action) ? `/${action}` : '';
    const response = await fetch(`${getServerApiUrl()}/portal/telegram${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: payload ? JSON.stringify({ challengeId: payload.challengeId, candidateVersion: payload.candidateVersion }) : undefined, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(35000) });
    const body: unknown = await response.json();
    return NextResponse.json(body, { status: response.status, headers: { 'Cache-Control': 'private, no-store' } });
  } catch { return NextResponse.json({ message: 'Telegram unavailable' }, { status: 502, headers: { 'Cache-Control': 'no-store' } }); }
}
export async function GET(request: Request, { params }: { params: Promise<{ action: string }> }) { return forward(request, (await params).action); }
export async function POST(request: Request, { params }: { params: Promise<{ action: string }> }) { return forward(request, (await params).action); }
export async function DELETE(request: Request, { params }: { params: Promise<{ action: string }> }) { return forward(request, (await params).action); }
