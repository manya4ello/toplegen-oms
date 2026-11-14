import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE_NAME, PORTAL_SESSION_COOKIE_NAME } from '@/lib/session';
import { isSingleCompanyWebDeployment } from '@/lib/deployment-profile';
import {
  isSessionActivityPath,
  shouldRenewSession,
} from '@/lib/session-renewal';

/** Extract tenant slug from subdomain (e.g. acme.toplegen.com → "acme"). */
function extractTenantSlug(host: string): string | null {
  // Strip port if present (e.g. acme.localhost:3000)
  const hostname = host.split(':')[0] ?? host;
  const parts = hostname.split('.');

  // Need at least 3 parts for a subdomain: acme.toplegen.com
  // Or 2 parts where the second is "localhost": acme.localhost
  const hasSubdomain =
    parts.length >= 3 || (parts.length === 2 && parts[1] === 'localhost');

  if (!hasSubdomain) return null;

  const subdomain = parts[0];
  if (!subdomain || subdomain === 'www' || subdomain === 'internal') return null;

  return subdomain;
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const host = request.headers.get('host') ?? '';

  const hostname = host.split(':')[0] ?? host;
  const parts = hostname.split('.');
  const subdomain = parts.length >= 2 ? parts[0] : null;
  const singleCompany = isSingleCompanyWebDeployment();

  // Build headers early — needed by all branches
  const slug = extractTenantSlug(host);
  const requestHeaders = new Headers(request.headers);
  if (slug) requestHeaders.set('x-tenant-slug', slug);
  // Pass the pathname so server layouts can detect the current route
  // (needed by AppLayout's onboarding check and PortalLayout's auth check).
  requestHeaders.set('x-pathname', pathname);

  if (singleCompany) {
    if (pathname.startsWith('/register') || pathname.startsWith('/internal')) {
      return NextResponse.redirect(new URL('/login', request.url));
    }
    if (pathname.startsWith('/subscription-expired')) {
      return NextResponse.redirect(new URL('/app', request.url));
    }
    if (pathname === '/') {
      const token = request.cookies.get(SESSION_COOKIE_NAME)?.value;
      return NextResponse.redirect(new URL(token ? '/app' : '/login', request.url));
    }
  }

  // On portal subdomain: only allow /portal/* and API routes
  if (subdomain === 'portal') {
    const allowed =
      pathname.startsWith('/portal') ||
      pathname.startsWith('/_next') ||
      pathname.startsWith('/api') ||
      pathname.startsWith('/forgot-password') ||
      pathname.startsWith('/reset-password') ||
      pathname.startsWith('/register') ||
      pathname.startsWith('/login');
    if (!allowed) {
      return NextResponse.redirect(new URL('/portal', request.url));
    }

    // Portal auth check: let public portal routes through
    const portalPublic =
      pathname.startsWith('/portal/login') ||
      pathname.startsWith('/portal/invite') ||
      pathname.startsWith('/portal/forgot-password') ||
      pathname.startsWith('/portal/reset-password') ||
      pathname.startsWith('/register') ||
      pathname.startsWith('/login') ||
      pathname.startsWith('/forgot-password') ||
      pathname.startsWith('/reset-password') ||
      pathname.startsWith('/api');
    if (!portalPublic) {
      const portalToken = request.cookies.get(PORTAL_SESSION_COOKIE_NAME)?.value;
      if (!portalToken) {
        return NextResponse.redirect(new URL('/portal/login', request.url));
      }
    }

    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  if (subdomain === 'internal') {
    const allowed =
      pathname.startsWith('/internal') ||
      pathname.startsWith('/_next') ||
      pathname.startsWith('/api') ||
      pathname.startsWith('/login') ||
      pathname.startsWith('/register') ||
      pathname.startsWith('/forgot-password') ||
      pathname === '/confirm-email' ||
      pathname.startsWith('/reset-password');
    if (!allowed) {
      return NextResponse.redirect(new URL('/internal', request.url));
    }
  }

  // If the layout flagged an expired session, clear the cookie and strip the
  // query param so the login page renders cleanly (breaks the redirect loop).
  if (request.nextUrl.searchParams.get('expired') === '1') {
    const cleanUrl = request.nextUrl.clone();
    cleanUrl.searchParams.delete('expired');
    const response = NextResponse.redirect(cleanUrl);

    if (pathname.startsWith('/portal')) {
      response.cookies.delete(PORTAL_SESSION_COOKIE_NAME);
    } else {
      response.cookies.delete(SESSION_COOKIE_NAME);
    }
    return response;
  }

  // On tenant subdomains, redirect root "/" to /login (or /app if authenticated)
  if (pathname === '/' && slug) {
    const token = request.cookies.get(SESSION_COOKIE_NAME)?.value;
    return NextResponse.redirect(new URL(token ? '/app' : '/login', request.url));
  }

  // Work done inside a screen never reaches the navigation branch below, and
  // that is where an operator actually spends the day. Renew here too, on the
  // one `/api` surface that carries authenticated tenant traffic, or an
  // eight-hour session expires in front of someone who never stopped working.
  if (isSessionActivityPath(pathname)) {
    const activeToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;
    const apiResponse = NextResponse.next({ request: { headers: requestHeaders } });
    if (activeToken && shouldRenewSession(activeToken)) {
      await renewSessionCookie(request, apiResponse, activeToken);
    }
    return apiResponse;
  }

  // Public routes — let them through unconditionally
  if (
    pathname.startsWith('/login') ||
    pathname.startsWith('/internal/login') ||
    pathname.startsWith('/register') ||
    pathname.startsWith('/onboarding') ||
    pathname.startsWith('/forgot-password') ||
    pathname === '/confirm-email' ||
    pathname.startsWith('/reset-password') ||
    pathname.startsWith('/invite') ||
    pathname.startsWith('/subscription-expired') ||
    pathname.startsWith('/api') ||
    pathname.startsWith('/portal') ||
    pathname.startsWith('/_next') ||
    pathname === '/'
  ) {
    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  // Internal routes use a separate session cookie
  if (pathname.startsWith('/internal')) {
    const internalPublic =
      pathname.startsWith('/internal/login') ||
      pathname.startsWith('/internal/forgot-password') ||
      pathname.startsWith('/internal/reset-password');
    if (!internalPublic) {
      const internalToken = request.cookies.get('internal_session')?.value;
      if (!internalToken) {
        return NextResponse.redirect(new URL('/internal/login', request.url));
      }
    }
    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  // Customer routes use the standard session cookie
  const token = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (!token) {
    if (pathname === '/oauth/authorize') {
      const loginUrl = new URL('/login', request.url);
      loginUrl.searchParams.set('returnTo', `${pathname}${request.nextUrl.search}`);
      return NextResponse.redirect(loginUrl);
    }
    return NextResponse.redirect(new URL('/login', request.url));
  }

  const response = NextResponse.next({ request: { headers: requestHeaders } });

  // BUG-207: navigating inside the app is the activity signal that keeps a
  // session alive. Only past half the token's life, so this stays off the hot
  // path; and never fatal — a failed renewal leaves the current cookie in
  // place, so behaviour is never worse than before.
  if (shouldRenewSession(token)) {
    await renewSessionCookie(request, response, token);
  }

  return response;
}

async function renewSessionCookie(
  request: NextRequest,
  response: NextResponse,
  token: string,
): Promise<void> {
  // Same precedence as lib/api's SERVER_BASE_URL: in containerised production
  // API_URL_INTERNAL keeps this call on the internal network.
  const apiUrl =
    process.env.API_URL_INTERNAL ??
    process.env.API_URL ??
    process.env.NEXT_PUBLIC_API_URL;
  if (!apiUrl) return;
  try {
    const renewed = await fetch(`${apiUrl}/auth/session/refresh`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
    });
    if (!renewed.ok) return;
    const body = (await renewed.json()) as {
      token?: unknown;
      expiresInSeconds?: unknown;
    };
    if (typeof body.token !== 'string' || !body.token) return;
    const maxAge =
      typeof body.expiresInSeconds === 'number' &&
      Number.isFinite(body.expiresInSeconds) &&
      body.expiresInSeconds > 0
        ? Math.floor(body.expiresInSeconds)
        : undefined;
    response.cookies.set(SESSION_COOKIE_NAME, body.token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      // The API caps this at the absolute deadline, so the cookie never
      // outlives the session it represents.
      ...(maxAge === undefined ? {} : { maxAge }),
    });
  } catch {
    // Renewal is best-effort: the existing cookie stays valid until it expires.
  }
}

export const config = {
  matcher: [
    /*
     * Match all paths except static assets. We need to run on public routes
     * too so the x-tenant-slug header is available on /login and /register.
     * The trailing asset-extension exclusion skips public/ brand logos, App Router
     * icon routes, and the generated manifest.webmanifest. Invite JWTs contain
     * dots but never end in these asset extensions.
     */
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|webmanifest)$).*)',
  ],
};
