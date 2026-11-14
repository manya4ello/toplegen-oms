import 'server-only';
import { NextRequest, NextResponse } from 'next/server';

type Realm = 'staff' | 'portal';
const recoveryCookies = {
  staff: { name: 'toplegen_login_recovery', path: '/api/session' },
  portal: { name: 'portal_login_recovery', path: '/api/portal-session' },
} as const;

function options(realm: Realm) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: recoveryCookies[realm].path,
  };
}

export function setLoginRecoveryCookie(response: NextResponse, realm: Realm, grant: string) {
  response.cookies.set(recoveryCookies[realm].name, grant, { ...options(realm), maxAge: 300 });
}

/** Only the matching fixed login BFF may forward this value to its own API. */
export function loginRecoveryCookie(request: Request, realm: Realm) {
  const cookie = new NextRequest(request.url, { headers: request.headers }).cookies.get(recoveryCookies[realm].name);
  return {
    grant: cookie?.value,
    clear(response: NextResponse) {
      if (cookie) {
        response.cookies.set(recoveryCookies[realm].name, '', {
          ...options(realm), maxAge: 0, expires: new Date(0),
        });
      }
      return response;
    },
  };
}
