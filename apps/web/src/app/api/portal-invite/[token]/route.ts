import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { ApiError, apiFetch } from '@/lib/api';
import { clientIpHeaders } from '@/lib/client-ip';
import { PORTAL_SESSION_COOKIE_NAME } from '@/lib/session';

const COOKIE_OPTS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  path: '/',
  maxAge: 60 * 60 * 24,
};

/** GET /api/portal-invite/[token] — fetch invite info (name, email, companyName) */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  try {
    const info = await apiFetch(`/portal/auth/invite/${token}`);
    return NextResponse.json(info);
  } catch (error) {
    if (error instanceof ApiError) {
      return NextResponse.json({ message: error.message }, { status: error.status });
    }
    return NextResponse.json({ message: 'Not found' }, { status: 404 });
  }
}

/** POST /api/portal-invite/[token] — accept invite, set portal session cookie */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const identityHeaders = clientIpHeaders(request);
  if (!identityHeaders) {
    return NextResponse.json({ message: 'Verified client identity required' }, { status: 403 });
  }
  const { token } = await params;
  const body = (await request.json()) as { password?: string };

  try {
    const result = await apiFetch<{ token: string }>(
      `/portal/auth/invite/${token}/accept`,
      {
        method: 'POST',
        headers: identityHeaders,
        redirect: 'error',
        body: JSON.stringify({ password: body.password ?? '' }),
      },
    );

    const cookieStore = await cookies();
    cookieStore.set(PORTAL_SESSION_COOKIE_NAME, result.token, COOKIE_OPTS);

    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof ApiError) {
      return NextResponse.json({ message: error.message }, { status: error.status });
    }
    return NextResponse.json({ message: 'Failed to activate account' }, { status: 500 });
  }
}
