import { NextResponse } from 'next/server';
import { getServerApiUrl } from '@/lib/api';
import { getPortalSessionToken } from '@/lib/session';

export async function GET(_request: Request, { params }: { params: Promise<{ source: string; id: string }> }) {
  const token = await getPortalSessionToken();
  if (!token) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  const { source, id } = await params;
  if (!['generated_document', 'fiscal_document', 'linked_document'].includes(source) || !/^[a-f0-9-]{36}$/i.test(id)) return NextResponse.json({ message: 'Invalid document reference' }, { status: 400 });
  try {
    const upstream = await fetch(`${getServerApiUrl()}/portal/documents/${source}/${id}/download`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(30000) });
    if (!upstream.ok) return NextResponse.json({ message: 'Document download unavailable' }, { status: upstream.status, headers: { 'Cache-Control': 'no-store' } });
    if (!upstream.headers.get('content-type')?.startsWith('application/pdf') || !upstream.body) return NextResponse.json({ message: 'Invalid document response' }, { status: 502 });
    return new NextResponse(upstream.body, { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="document.pdf"', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
  } catch { return NextResponse.json({ message: 'Document download unavailable' }, { status: 502 }); }
}
