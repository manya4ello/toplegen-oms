import { NextRequest } from 'next/server';
import { config, middleware } from './middleware';

describe('employee email confirmation host boundary', () => {
  const previousProfile = process.env.DEPLOYMENT_PROFILE;
  afterAll(() => {
    if (previousProfile === undefined) delete process.env.DEPLOYMENT_PROFILE;
    else process.env.DEPLOYMENT_PROFILE = previousProfile;
  });
  it.each(['localhost:3002', 'app.toplegen.com', 'acme.toplegen.com', 'internal.toplegen.com'])('allows an inert unauthenticated confirmation page on %s', async host => {
    delete process.env.DEPLOYMENT_PROFILE;
    const response = await middleware(new NextRequest(`http://${host}/confirm-email`, { headers: { host } }));
    expect(response.status).toBe(200); expect(response.headers.get('location')).toBeNull();
  });
  it('also permits confirmation in the supported single-company profile', async () => {
    process.env.DEPLOYMENT_PROFILE = 'single_company';
    const response = await middleware(new NextRequest('http://localhost:3002/confirm-email', { headers: { host: 'localhost:3002' } }));
    expect(response.status).toBe(200);
  });
  it('does not add employee confirmation to the portal host allowlist', async () => {
    process.env.DEPLOYMENT_PROFILE = 'single_company';
    const response = await middleware(new NextRequest('https://portal.toplegen.com/confirm-email', { headers: { host: 'portal.toplegen.com' } }));
    expect(response.status).toBe(307); expect(response.headers.get('location')).toBe('https://portal.toplegen.com/portal');
  });
  it('does not make similarly named or protected routes public', async () => {
    process.env.DEPLOYMENT_PROFILE = 'single_company';
    for (const path of ['/confirm-email-extra', '/app/settings/users']) {
      const response = await middleware(new NextRequest(`http://localhost:3002${path}`, { headers: { host: 'localhost:3002' } }));
      expect(response.status).toBe(307); expect(response.headers.get('location')).toBe('http://localhost:3002/login');
    }
  });
});

describe('public brand assets', () => {
  const matcher = new RegExp(`^${config.matcher[0]}$`);

  it('does not route the generated manifest or icon through auth middleware', () => {
    expect(matcher.test('/manifest.webmanifest')).toBe(false);
    expect(matcher.test('/icon.svg')).toBe(false);
    expect(matcher.test('/apple-icon.png')).toBe(false);
    expect(matcher.test('/app')).toBe(true);
    expect(matcher.test('/invite/abc.def.ghi')).toBe(true);
  });
});

describe('single-company middleware boundary', () => {
  const previousProfile = process.env.DEPLOYMENT_PROFILE;

  beforeEach(() => {
    process.env.DEPLOYMENT_PROFILE = 'single_company';
  });

  afterAll(() => {
    if (previousProfile === undefined) {
      delete process.env.DEPLOYMENT_PROFILE;
    } else {
      process.env.DEPLOYMENT_PROFILE = previousProfile;
    }
  });

  it.each(['/register', '/internal', '/internal/login'])('%s redirects to login', async (path) => {
    const response = await middleware(
      new NextRequest(`http://localhost:3002${path}`),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('http://localhost:3002/login');
  });

  it('does not expose the acquisition landing page', async () => {
    const response = await middleware(new NextRequest('http://localhost:3002/'));

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('http://localhost:3002/login');
  });

  it('routes the legacy subscription page back into the workspace', async () => {
    const response = await middleware(
      new NextRequest('http://localhost:3002/subscription-expired'),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('http://localhost:3002/app');
  });
});

describe('a session survives work that never navigates', () => {
  const previousProfile = process.env.DEPLOYMENT_PROFILE;
  const previousApiUrl = process.env.API_URL;
  const previousFetch = global.fetch;
  let refreshCalls: string[];

  function tokenExpiringIn(seconds: number): string {
    const exp = Math.floor(Date.now() / 1000) + seconds;
    const payload = Buffer.from(
      JSON.stringify({ sub: 'u1', exp }),
    ).toString('base64url');
    return `${payload}.signature`;
  }

  function requestWith(path: string, token: string): NextRequest {
    return new NextRequest(`http://localhost:3002${path}`, {
      headers: { cookie: `toplegen_session=${token}` },
    });
  }

  beforeEach(() => {
    delete process.env.DEPLOYMENT_PROFILE;
    process.env.API_URL = 'http://api.internal:3001';
    refreshCalls = [];
    global.fetch = (async (input: RequestInfo | URL) => {
      refreshCalls.push(String(input));
      return new Response(
        JSON.stringify({ token: tokenExpiringIn(8 * 3600), expiresInSeconds: 8 * 3600 }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof global.fetch;
  });

  afterAll(() => {
    global.fetch = previousFetch;
    if (previousProfile === undefined) delete process.env.DEPLOYMENT_PROFILE;
    else process.env.DEPLOYMENT_PROFILE = previousProfile;
    if (previousApiUrl === undefined) delete process.env.API_URL;
    else process.env.API_URL = previousApiUrl;
  });

  it('extends the session on a request the app makes without reloading', async () => {
    // The whole point of the follow-up: this path used to return before the
    // renewal branch, so an operator inside one screen never renewed at all.
    const response = await middleware(
      requestWith('/api/proxy/rfqs', tokenExpiringIn(3600)),
    );

    expect(refreshCalls).toEqual(['http://api.internal:3001/auth/session/refresh']);
    expect(response.cookies.get('toplegen_session')?.value).toBeTruthy();
  });

  it('leaves a session with hours left alone', async () => {
    await middleware(requestWith('/api/proxy/rfqs', tokenExpiringIn(8 * 3600)));

    expect(refreshCalls).toEqual([]);
  });

  it('does not renew on the routes that write the session cookie themselves', async () => {
    await middleware(requestWith('/api/session', tokenExpiringIn(3600)));

    expect(refreshCalls).toEqual([]);
  });
});
