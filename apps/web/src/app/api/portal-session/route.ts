import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { clientIpHeaders } from '@/lib/client-ip';
import { ApiError, apiFetch } from '@/lib/api';
import { PORTAL_SESSION_COOKIE_NAME } from '@/lib/session';
import { loginRecoveryCookie } from '@/lib/login-recovery-cookie';

const COOKIE_OPTS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  path: '/',
  maxAge: 60 * 60 * 24, // 24h — matches portal token TTL
};

/**
 * Reject requests whose Origin doesn't match the request's own origin.
 * Compare against the forwarded host rather than an env var — the API runs
 * on a different subdomain (api.toplegen.com) than the portal
 * (portal.toplegen.com), so any env-var-based comparison would reject all
 * legitimate same-origin logins.
 */
function isForbiddenOrigin(request: Request): boolean {
  if (process.env.NODE_ENV !== 'production') return false;

  const origin = request.headers.get('origin');
  if (!origin) return true;

  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  if (!host) return true;
  const proto = request.headers.get('x-forwarded-proto') || 'https';
  const expected = `${proto}://${host}`;

  try {
    return new URL(origin).origin !== new URL(expected).origin;
  } catch {
    return true;
  }
}

/** POST /api/portal-session — login with email + password */
export async function POST(request: Request) {
  const recovery = loginRecoveryCookie(request, 'portal');
  if (isForbiddenOrigin(request)) {
    return recovery.clear(NextResponse.json({ message: 'Forbidden' }, { status: 403 }));
  }

  const identityHeaders = clientIpHeaders(request);
  if (!identityHeaders) {
    return recovery.clear(NextResponse.json({ message: 'Verified client identity required' }, { status: 403 }));
  }

  let body: { email?: string; password?: string };
  try {
    body = await request.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
  } catch {
    return recovery.clear(NextResponse.json({ message: 'Invalid request' }, { status: 400 }));
  }

  try {
    const result = await apiFetch<{ token: string; tenants: { tenantId: string; companyName: string; active: boolean }[] }>(
      '/portal/auth/login',
      {
        method: 'POST',
        headers: identityHeaders,
        redirect: 'error',
        body: JSON.stringify({ email: body.email ?? '', password: body.password ?? '',
          ...(recovery.grant ? { recoveryGrant: recovery.grant } : {}),
        }),
      },
    );

    const cookieStore = await cookies();
    cookieStore.set(PORTAL_SESSION_COOKIE_NAME, result.token, COOKIE_OPTS);

    return recovery.clear(NextResponse.json({ tenants: result.tenants }));
  } catch (error) {
    if (error instanceof ApiError) {
      const response = NextResponse.json({ message: error.message }, { status: error.status });
      return error.status === 429 && error.sourceThrottled ? response : recovery.clear(response);
    }
    return recovery.clear(NextResponse.json({ message: 'Unable to sign in' }, { status: 500 }));
  }
}

/** DELETE /api/portal-session — sign out */
export async function DELETE(request: Request) {
  if (isForbiddenOrigin(request)) {
    return NextResponse.json({ message: 'Forbidden' }, { status: 403 });
  }
  const cookieStore = await cookies();
  cookieStore.delete(PORTAL_SESSION_COOKIE_NAME);
  return NextResponse.json({ ok: true });
}

/** PATCH /api/portal-session — switch active tenant, refresh token */
export async function PATCH(request: Request) {
  if (isForbiddenOrigin(request)) {
    return NextResponse.json({ message: 'Forbidden' }, { status: 403 });
  }

  const cookieStore = await cookies();
  const currentToken = cookieStore.get(PORTAL_SESSION_COOKIE_NAME)?.value;
  if (!currentToken) {
    return NextResponse.json({ message: 'Not authenticated' }, { status: 401 });
  }

  const body = (await request.json()) as { tenantId?: string };

  try {
    const result = await apiFetch<{ token: string }>(
      '/portal/switch-tenant',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${currentToken}` },
        body: JSON.stringify({ tenantId: body.tenantId ?? '' }),
      },
    );

    cookieStore.set(PORTAL_SESSION_COOKIE_NAME, result.token, COOKIE_OPTS);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof ApiError) {
      return NextResponse.json({ message: error.message }, { status: error.status });
    }
    return NextResponse.json({ message: 'Failed to switch supplier' }, { status: 500 });
  }
}
