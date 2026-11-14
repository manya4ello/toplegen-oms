import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { ApiError, apiFetch } from '@/lib/api';
import { SESSION_COOKIE_NAME } from '@/lib/session';

type Context = { params: Promise<{ companyId: string; activityId: string }> };

export async function PATCH(request: Request, context: Context) {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  if (!token) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });

  const { companyId, activityId } = await context.params;
  const body = await request.json().catch(() => null);

  try {
    const result = await apiFetch<{ id: string }>(`/companies/${companyId}/activities/${activityId}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(body ?? {}),
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    if (error instanceof ApiError) return NextResponse.json({ message: error.message }, { status: error.status });
    return NextResponse.json({ message: 'Unable to update activity' }, { status: 500 });
  }
}

export async function DELETE(_request: Request, context: Context) {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  if (!token) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });

  const { companyId, activityId } = await context.params;

  try {
    await apiFetch(`/companies/${companyId}/activities/${activityId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof ApiError) return NextResponse.json({ message: error.message }, { status: error.status });
    return NextResponse.json({ message: 'Unable to delete activity' }, { status: 500 });
  }
}
