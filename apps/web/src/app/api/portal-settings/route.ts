import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { ApiError, apiFetch } from '@/lib/api';
import { PORTAL_SESSION_COOKIE_NAME } from '@/lib/session';

const COOKIE_OPTS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  path: '/',
  maxAge: 60 * 60 * 24,
};

/** PATCH /api/portal-settings — update language and refresh token; Telegram linking uses separate verified endpoints */
export async function PATCH(request: Request) {
  const cookieStore = await cookies();
  const token = cookieStore.get(PORTAL_SESSION_COOKIE_NAME)?.value;
  if (!token) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });

  const body = (await request.json()) as { lang?: string; telegramChatId?: string | null };

  try {
    const result = await apiFetch<{ token: string }>('/portal/settings', {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    // Backend returns a fresh token with updated lang
    cookieStore.set(PORTAL_SESSION_COOKIE_NAME, result.token, COOKIE_OPTS);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof ApiError) return NextResponse.json({ message: error.message }, { status: error.status });
    return NextResponse.json({ message: 'Failed to save settings' }, { status: 500 });
  }
}
