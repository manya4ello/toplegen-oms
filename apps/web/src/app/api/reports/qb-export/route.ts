import { NextResponse } from 'next/server';
import { getServerApiUrl } from '@/lib/api';
import { getSessionToken } from '@/lib/session';

const API_BASE_URL = getServerApiUrl();

export async function GET(request: Request) {
  const token = await getSessionToken();

  if (!token) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const { search } = new URL(request.url);

  const upstream = await fetch(
    `${API_BASE_URL}/reports/qb-export${search}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );

  if (!upstream.ok) {
    return NextResponse.json(
      { message: 'Export failed' },
      { status: upstream.status },
    );
  }

  const buffer = await upstream.arrayBuffer();
  const contentDisposition = upstream.headers.get('Content-Disposition') ?? 'attachment; filename="qb-export.csv"';

  return new NextResponse(buffer, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv',
      'Content-Disposition': contentDisposition,
    },
  });
}
