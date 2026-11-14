import { NextRequest, NextResponse } from 'next/server';
import { getServerApiUrl } from '@/lib/api';
import { INTERNAL_SESSION_COOKIE_NAME } from '@/lib/session';

export async function POST(req: NextRequest) {
  const body = await req.json();

  const apiBase = getServerApiUrl();
  const res = await fetch(`${apiBase}/internal-auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: 'Login failed' }));
    return NextResponse.json(
      { error: (err as { message?: string }).message ?? 'Invalid credentials' },
      { status: res.status },
    );
  }

  const data = (await res.json()) as { token: string; user: unknown };
  const token: string = data.token;

  const response = NextResponse.json({ user: data.user });
  response.cookies.set(INTERNAL_SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 8 * 3600, // 8 hours
  });
  return response;
}
