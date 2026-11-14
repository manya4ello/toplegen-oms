import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import { getServerApiUrl } from '@/lib/api';
import { SESSION_COOKIE_NAME } from '@/lib/session';

const API_BASE_URL = getServerApiUrl();

export async function POST(request: NextRequest): Promise<NextResponse> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;

  if (!token) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const body = await request.text();

  const upstream = await fetch(`${API_BASE_URL}/ai/suggest`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body,
    cache: 'no-store',
  });

  const responseBody = await upstream.text();
  const response = new NextResponse(responseBody, {
    status: upstream.status,
    statusText: upstream.statusText,
  });
  response.headers.set(
    'Content-Type',
    upstream.headers.get('content-type') ?? 'application/json',
  );

  return response;
}
