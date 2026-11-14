import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { ApiError, apiFetch } from '@/lib/api';
import { PORTAL_SESSION_COOKIE_NAME } from '@/lib/session';

/** POST /api/portal-settings/password — change password */
export async function POST(request: Request) {
  const cookieStore = await cookies();
  const token = cookieStore.get(PORTAL_SESSION_COOKIE_NAME)?.value;
  if (!token) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });

  const body = (await request.json()) as { currentPassword?: string; newPassword?: string };

  try {
    await apiFetch('/portal/settings/password', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    return NextResponse.json({ ok: true, message: 'Password changed.' });
  } catch (error) {
    if (error instanceof ApiError) return NextResponse.json({ message: error.message }, { status: error.status });
    return NextResponse.json({ message: 'Failed to change password' }, { status: 500 });
  }
}
