import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { getServerApiUrl } from '@/lib/api';
import { SESSION_COOKIE_NAME } from '@/lib/session';

type Context = { params: Promise<{ companyId: string; activityId: string; fileId: string }> };

const API_BASE = getServerApiUrl();

export async function GET(_request: Request, context: Context) {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  if (!token) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });

  const { companyId, activityId, fileId } = await context.params;

  const upstream = await fetch(
    `${API_BASE}/companies/${companyId}/activities/${activityId}/attachments/${fileId}/download`,
    { headers: { Authorization: `Bearer ${token}` } },
  );

  if (!upstream.ok) {
    return NextResponse.json({ message: 'File not found' }, { status: upstream.status });
  }

  const blob = await upstream.blob();
  return new NextResponse(blob.stream(), {
    status: 200,
    headers: {
      'Content-Type': upstream.headers.get('content-type') ?? 'application/octet-stream',
      'Content-Disposition': upstream.headers.get('content-disposition') ?? 'attachment',
    },
  });
}
