import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { clientIpHeaders } from '@/lib/client-ip';
import { ApiError, apiFetch } from '@/lib/api';
import { isSingleCompanyWebDeployment } from '@/lib/deployment-profile';
import { SESSION_COOKIE_NAME } from '@/lib/session';
import { loginRecoveryCookie } from '@/lib/login-recovery-cookie';

interface LoginPayload {
  login?: string;
  password?: string;
  tenantSlug?: string;
}

/** Extract subdomain the same way middleware.ts does. */
function extractSubdomain(host: string): string | null {
  const hostname = host.split(':')[0] ?? host;
  const parts = hostname.split('.');
  const hasSubdomain =
    parts.length >= 3 || (parts.length === 2 && parts[1] === 'localhost');
  if (!hasSubdomain) return null;
  const sub = parts[0];
  if (!sub || sub === 'www' || sub === 'internal') return null;
  return sub;
}

/**
 * Derive the apex domain from the request host (e.g. acme.toplegen.com →
 * toplegen.com, toplegen.com → toplegen.com). Returns null in dev/localhost
 * where there's no real apex to redirect to. Used as a fallback when
 * APP_BASE_DOMAIN env var is not configured (the web container in prod
 * doesn't load .env.production, so we can't rely on it).
 */
function deriveBaseDomain(host: string): string | null {
  const hostname = host.split(':')[0] ?? host;
  if (!hostname || hostname === 'localhost') return null;
  const parts = hostname.split('.');
  if (parts.length < 2) return null;
  if (parts[parts.length - 1] === 'localhost') return null;
  return parts.length === 2 ? hostname : parts.slice(1).join('.');
}

/**
 * Reject requests whose Origin doesn't match the request's own origin.
 * Defense-in-depth against CSRF (sameSite=lax already covers most vectors).
 *
 * We compare against the request's forwarded host rather than against an
 * env var — the API runs on a different subdomain (api.toplegen.com) than
 * the web app (*.toplegen.com), so any env-var-based comparison would
 * either reject all legitimate same-origin logins or be misconfigured per
 * tenant subdomain.
 */
function isForbiddenOrigin(request: Request): boolean {
  if (process.env.NODE_ENV !== 'production') return false;

  const origin = request.headers.get('origin');
  if (!origin) return true; // No Origin header on a state-changing request → suspicious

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

export async function POST(request: Request) {
  const recovery = loginRecoveryCookie(request, 'staff');
  if (isForbiddenOrigin(request)) {
    return recovery.clear(NextResponse.json({ message: 'Forbidden' }, { status: 403 }));
  }

  const identityHeaders = clientIpHeaders(request);
  if (!identityHeaders) {
    return recovery.clear(NextResponse.json({ message: 'Verified client identity required' }, { status: 403 }));
  }

  let body: LoginPayload;
  try {
    body = await request.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
  } catch {
    return recovery.clear(NextResponse.json({ message: 'Invalid request' }, { status: 400 }));
  }

  try {
    const result = await apiFetch<{
      token: string;
      user: { displayName: string };
      tenantSlug?: string;
      claimCode?: string;
    }>('/auth/login', {
      method: 'POST',
      headers: identityHeaders,
      redirect: 'error',
      body: JSON.stringify({
        login: body.login ?? '',
        password: body.password ?? '',
        ...(body.tenantSlug ? { tenantSlug: body.tenantSlug } : {}),
        ...(recovery.grant ? { recoveryGrant: recovery.grant } : {}),
      }),
    });

    // If the user logs in on the apex domain (or the wrong tenant subdomain),
    // redirect them to /api/session/claim on their tenant subdomain via a
    // one-time claim code. The session cookie is then set there, scoped to
    // the correct subdomain.
    const host = request.headers.get('x-forwarded-host') || request.headers.get('host') || '';
    const currentSub = extractSubdomain(host);
    const baseDomain = process.env.APP_BASE_DOMAIN ?? deriveBaseDomain(host);
    if (
      !isSingleCompanyWebDeployment() &&
      baseDomain &&
      result.tenantSlug &&
      result.claimCode &&
      currentSub !== result.tenantSlug
    ) {
      const proto = request.headers.get('x-forwarded-proto')
        ?? (process.env.NODE_ENV === 'production' ? 'https' : 'http');
      const tenantOrigin = `${proto}://${result.tenantSlug}.${baseDomain}`;
      const claimUrl = new URL('/api/session/claim', tenantOrigin);
      claimUrl.searchParams.set('code', result.claimCode);
      return recovery.clear(NextResponse.json({ user: result.user, redirectUrl: claimUrl.toString() }));
    }

    const cookieStore = await cookies();
    cookieStore.set(SESSION_COOKIE_NAME, result.token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 8,
    });

    return recovery.clear(NextResponse.json({ user: result.user }));
  } catch (error) {
    if (error instanceof ApiError) {
      const response = NextResponse.json({ message: error.message }, { status: error.status });
      return error.status === 429 && error.sourceThrottled ? response : recovery.clear(response);
    }

    return recovery.clear(NextResponse.json(
      { message: 'Unable to create session' },
      { status: 500 },
    ));
  }
}

export async function DELETE(request: Request) {
  if (isForbiddenOrigin(request)) {
    return NextResponse.json({ message: 'Forbidden' }, { status: 403 });
  }

  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE_NAME);

  return NextResponse.json({ ok: true });
}
