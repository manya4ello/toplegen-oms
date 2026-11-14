import { NextRequest, NextResponse } from 'next/server';
import { ApiError, apiFetch } from '@/lib/api';
import { clientIpHeaders } from '@/lib/client-ip';
import { SESSION_COOKIE_NAME } from '@/lib/session';

/**
 * GET /api/session/claim?code=xxx
 *
 * Exchanges a one-time claim code (issued by /auth/register) for a session
 * token, then sets the session cookie scoped to the current subdomain (no
 * `domain` attr) and redirects to /app.
 *
 * The cookie is set on this subdomain because the request is served by the
 * tenant subdomain after a cross-origin redirect from the main domain. This
 * keeps the cookie isolated per tenant.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const code = searchParams.get('code');

  // Build the public origin from the Host header (not request.nextUrl.origin,
  // which inside Docker resolves to the container hostname, e.g. "2f4b36f9d356:3000").
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host') || request.nextUrl.host;
  const proto = request.headers.get('x-forwarded-proto') || (process.env.NODE_ENV === 'production' ? 'https' : 'http');
  const publicOrigin = `${proto}://${host}`;
  const loginUrl = new URL('/login', publicOrigin).toString();
  const appUrl = new URL('/app', publicOrigin).toString();

  if (!code) {
    return NextResponse.redirect(loginUrl, 302);
  }

  // BUG-142(в): this GET sets a session cookie, so guard it against login-CSRF /
  // session-fixation. The ONLY legitimate claim is our own same-site
  // register→claim server redirect (Sec-Fetch-Mode: navigate, Dest: document,
  // Site: same-origin|same-site). Reject everything else:
  //   - embedded/fetch triggers (image tags, iframes, fetch/XHR) via Mode/Dest;
  //   - `cross-site` (attacker's external/in-page link) AND `none` (attacker's
  //     emailed/typed link opened outside any page) — both would fixate the
  //     attacker's claim code into the victim's browser. A real claim is never a
  //     directly-typed URL, so `none` is not a legitimate case here.
  // Header absent entirely → allow (pre-Sec-Fetch browsers can't be assessed).
  const fetchMode = request.headers.get('sec-fetch-mode');
  const fetchDest = request.headers.get('sec-fetch-dest');
  const fetchSite = request.headers.get('sec-fetch-site');
  if (
    (fetchMode && fetchMode !== 'navigate') ||
    (fetchDest && fetchDest !== 'document' && fetchDest !== 'empty') ||
    (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'same-site')
  ) {
    return NextResponse.redirect(loginUrl, 302);
  }

  const identityHeaders = clientIpHeaders(request);
  if (!identityHeaders) {
    return NextResponse.redirect(loginUrl, 302);
  }

  let token: string;
  try {
    const result = await apiFetch<{ token: string }>(
      `/auth/claim/${encodeURIComponent(code)}`,
      { method: 'POST', body: '{}', headers: identityHeaders, redirect: 'error' },
    );
    token = result.token;
  } catch (error) {
    if (!(error instanceof ApiError)) {
      console.error('Claim code exchange failed', error);
    }
    return NextResponse.redirect(loginUrl, 302);
  }

  // Set cookie directly on the redirect response — using `cookies()` from
  // next/headers and then returning a separate NextResponse.redirect() drops
  // the Set-Cookie header (the two write to different response contexts).
  // That bug silently left users on /login after a cross-subdomain claim,
  // because the JWT cookie never reached the browser.
  const response = NextResponse.redirect(appUrl, 302);
  response.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 8,
  });
  return response;
}
