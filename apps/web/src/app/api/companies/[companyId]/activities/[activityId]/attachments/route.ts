import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { ApiError, apiFetch, getServerApiUrl } from '@/lib/api';
import { SESSION_COOKIE_NAME } from '@/lib/session';

type Context = { params: Promise<{ companyId: string; activityId: string }> };

const API_BASE = getServerApiUrl();

export async function GET(_request: Request, context: Context) {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  if (!token) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });

  const { companyId, activityId } = await context.params;
  try {
    const result = await apiFetch<{ items: unknown[] }>(
      `/companies/${companyId}/activities/${activityId}/attachments`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof ApiError) return NextResponse.json({ message: error.message }, { status: error.status });
    return NextResponse.json({ message: 'Failed to load attachments' }, { status: 500 });
  }
}

export async function POST(request: Request, context: Context) {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  if (!token) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });

  const { companyId, activityId } = await context.params;
  const body = await request.arrayBuffer();
  const contentType = request.headers.get('content-type') ?? '';

  const upstream = await fetch(
    `${API_BASE}/companies/${companyId}/activities/${activityId}/attachments`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': contentType,
      },
      body,
    },
  );

  const responseBody = await upstream.text();
  return new NextResponse(responseBody, {
    status: upstream.status,
    headers: { 'Content-Type': upstream.headers.get('content-type') ?? 'application/json' },
  });
}
