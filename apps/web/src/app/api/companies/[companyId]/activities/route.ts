import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { ApiError, apiFetch } from '@/lib/api';
import { SESSION_COOKIE_NAME } from '@/lib/session';

export async function POST(
  request: Request,
  context: { params: Promise<{ companyId: string }> },
) {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;

  if (!token) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const { companyId } = await context.params;
  const body = await request.json().catch(() => null);

  try {
    const result = await apiFetch<{ id: string }>(`/companies/${companyId}/activities`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(body ?? {}),
    });

    return NextResponse.json({ ok: true, id: result.id });
  } catch (error) {
    if (error instanceof ApiError) {
      return NextResponse.json({ message: error.message }, { status: error.status });
    }

    return NextResponse.json({ message: 'Unable to create activity' }, { status: 500 });
  }
}
