const cookiesMock = jest.fn();
jest.mock('server-only', () => ({}), { virtual: true });
const identityHeaders = {
  'X-Auth-Client-IP': '203.0.113.7',
  'X-Auth-Client-Proof': 'a'.repeat(64),
};
const cookieGetMock = jest.fn();

jest.mock('next/headers', () => ({
  cookies: () => cookiesMock(),
}));

jest.mock('@/lib/api', () => ({
  getServerApiUrl: () => 'http://api.example.test',
}));

import { NextRequest } from 'next/server';
import { SESSION_COOKIE_NAME } from '@/lib/session';
import { GET, POST, PUT, PATCH, DELETE } from './route';
import { isPublicPath } from './public-paths';
import syncWire from '../../../app/settings/migration/sync-wire.fixture.json';

describe('public proxy paths', () => {
  it('allows only the exact public landing endpoint', () => {
    expect(isPublicPath('landing/ask')).toBe(true);
    expect(isPublicPath('landing/ask/admin')).toBe(false);
    expect(isPublicPath('landing/ask-anything')).toBe(false);
  });

  it('keeps invitation lookup public without opening the users API', () => {
    expect(isPublicPath('users/invite/token')).toBe(true);
    // The rest of the users API stays behind the session, including near misses of the prefix.
    for (const closed of ['users', 'users/', 'users/me', 'users/123', 'users/invite', 'users/invites/x', 'users/invite-token']) {
      expect({ path: closed, public: isPublicPath(closed) }).toEqual({ path: closed, public: false });
    }
  });
});

// Transport fixture only: ZIP signature plus invalid UTF-8, not valid Office documents.
const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0x80, 0xc3, 0x28, 0xfe]);
const downloadPath = ['attachments', 'attachment-id', 'download'];

function request(method = 'GET', init: RequestInit = {}, path = downloadPath, query = '') {
  return new NextRequest(`http://web.example.test/api/proxy/${path.join('/')}${query}`, {
    ...init,
    headers: { ...identityHeaders, ...init.headers },
    method,
  });
}

function context(path = downloadPath) {
  return { params: Promise.resolve({ path }) };
}

describe('proxy response bytes and compatibility', () => {
  const originalSecret = process.env.AUTH_CLIENT_IP_SECRET;
  afterAll(() => {
    if (originalSecret === undefined) delete process.env.AUTH_CLIENT_IP_SECRET;
    else process.env.AUTH_CLIENT_IP_SECRET = originalSecret;
  });
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    process.env.AUTH_CLIENT_IP_SECRET = 'a'.repeat(64);
    cookiesMock.mockReset();
    cookieGetMock.mockReset();
    cookieGetMock.mockImplementation((name: string) =>
      name === SESSION_COOKIE_NAME ? { value: 'session-token' } : undefined,
    );
    cookiesMock.mockResolvedValue({ get: cookieGetMock });
    fetchMock = jest.spyOn(global, 'fetch');
    fetchMock.mockResolvedValue(new Response('{}', { headers: { 'content-type': 'application/json' } }));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    ['run', 'POST', syncWire.results, 201], ['logs', 'GET', syncWire.logs, 200],
  ] as const)('preserves native sync/%s array bytes for the migration consumer', async (endpoint, method, body, status) => {
    const nativeBytes = JSON.stringify(body);
    fetchMock.mockResolvedValue(new Response(nativeBytes, { status, headers: { 'content-type': 'application/json' } }));
    const path = ['integrations', 'sync', endpoint];
    const req = request(method, method === 'POST' ? { body: JSON.stringify({ entities: ['clients'] }) } : {}, path);
    const response = await (method === 'POST' ? POST(req, context(path)) : GET(req, context(path)));
    expect(response.status).toBe(status);
    expect(await response.text()).toBe(nativeBytes);
    expect(fetchMock.mock.calls[0][0]).toBe(`http://api.example.test/integrations/sync/${endpoint}`);
  });

  it.each([
    'auth/reset-password', 'portal/auth/reset-password',
    'auth/%72eset-password', 'portal/auth/%72eset-password',
    'landing/../auth/reset-password', 'landing/%2e%2e/portal/auth/reset-password',
    'auth/reset-password/', 'portal/auth/reset-password/',
  ])('filters authenticated reset opt-in and private response at %s', async (sourcePath) => {
    const path = sourcePath.split('/');
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true, loginRecoveryGrant: 'private-grant' })));
    const response = await POST(request('POST', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'reset', newPassword: 'pw', requestLoginRecovery: true }),
    }, path), context(path));
    expect(response.status).toBe(200);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).not.toContain('private-grant');
    expect(JSON.parse(init.body)).toEqual({ token: 'reset', newPassword: 'pw' });
    expect(init.redirect).toBe('error');
    expect(await response.json()).toEqual({ ok: true });
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it.each(['auth%2freset-password', 'portal%5cauth%5creset-password', 'auth/%2572eset-password'])('rejects ambiguous reset path %s before upstream', async (sourcePath) => {
    const path = sourcePath.split('/');
    const response = await POST(request('POST', { body: '{"requestLoginRecovery":true}' }, path), context(path));
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps unrelated paths containing literal percent and Unicode usable', async () => {
    const path = ['attachments', '100% готово', 'download'];
    expect((await GET(request('GET', {}, path), context(path))).status).toBe(200);
    expect(fetchMock.mock.calls[0][0]).toBe('http://api.example.test/attachments/100%25%20%D0%B3%D0%BE%D1%82%D0%BE%D0%B2%D0%BE/download');
  });

  it('checks public admission against the normalized actual upstream path', async () => {
    cookieGetMock.mockReturnValue(undefined);
    const path = ['users', 'invite', '..', '..', 'auth', 'reset-password'];
    expect((await POST(request('POST', { body: '{}' }, path), context(path))).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['auth/reset-password', 'portal/auth/reset-password'])('strips private error metadata at %s', async (sourcePath) => {
    const path = sourcePath.split('/');
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ message: 'Denied', loginRecoveryGrant: 'private', metadata: { loginRecoveryGrant: 'private' } }), { status: 400 }));
    const response = await POST(request('POST', { body: '{}' }, path), context(path));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ message: 'Denied' });
  });

  it('rejects missing or duplicated assertions before upstream fetch', async () => {
    for (const invalid of ['missing', 'duplicate-ip', 'duplicate-proof']) {
      const req = request();
      if (invalid === 'missing') req.headers.delete('x-auth-client-proof');
      if (invalid === 'duplicate-ip') req.headers.append('x-auth-client-ip', '203.0.113.7');
      if (invalid === 'duplicate-proof') req.headers.append('x-auth-client-proof', 'a'.repeat(64));
      expect((await GET(req, context())).status).toBe(403);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not forward public IP headers or expose the proof in the response', async () => {
    const req = request();
    req.headers.set('x-forwarded-for', '198.51.100.1');
    req.headers.set('forwarded', 'for=198.51.100.2');
    req.headers.set('x-real-ip', '198.51.100.3');
    const response = await GET(req, context());
    const sent = new Headers(fetchMock.mock.calls[0][1].headers);
    expect(sent.get('x-auth-client-ip')).toBe('203.0.113.7');
    for (const header of ['x-forwarded-for', 'forwarded', 'x-real-ip']) expect(sent.get(header)).toBeNull();
    expect(response.headers.get('x-auth-client-proof')).toBeNull();
  });

  it.each([
    ['XLSX', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['DOCX', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['PPTX', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    ['PDF', 'application/pdf'],
    ['octet-stream', 'application/octet-stream'],
  ])('preserves %s binary bytes and response metadata', async (_format, contentType) => {
    const disposition = 'attachment; filename="transport-fixture.bin"';
    fetchMock.mockResolvedValue(new Response(zipBytes, {
      status: 206,
      statusText: 'Partial Content',
      headers: { 'content-type': contentType, 'content-disposition': disposition },
    }));

    const response = await GET(request(), context());

    expect(response.status).toBe(206);
    expect(response.statusText).toBe('Partial Content');
    expect(response.headers.get('content-type')).toBe(contentType);
    expect(response.headers.get('content-disposition')).toBe(disposition);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(zipBytes);
  });

  it.each([
    ['HTML', 'text/html; charset=utf-8', new TextEncoder().encode('<p>Привет / שלום</p><script>window.fileMarker = true;</script>')],
    ['PDF', 'application/pdf', zipBytes],
    ['XLSX', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', zipBytes],
  ])('preserves upstream file security headers and exact %s bytes without private headers', async (_format, contentType, bytes) => {
    const path = ['document-generation', 'documents', 'fixture-id', 'download'];
    const csp = "sandbox; default-src 'none'; img-src data:";
    const disposition = 'inline; filename="delivery-fixture.bin"';
    fetchMock.mockResolvedValue(new Response(bytes, {
      headers: {
        'content-type': contentType,
        'content-disposition': disposition,
        'content-security-policy': csp,
        'x-content-type-options': 'nosniff',
        'set-cookie': 'upstream-private=hidden; HttpOnly',
        authorization: 'Bearer upstream-private',
        'x-auth-client-proof': 'private-proof',
        'x-auth-client-ip': '203.0.113.99',
        'x-upstream-private': 'hidden',
      },
    }));

    const response = await GET(request('GET', {}, path), context(path));

    expect(response.headers.get('content-security-policy')).toBe(csp);
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('content-type')).toBe(contentType);
    expect(response.headers.get('content-disposition')).toBe(disposition);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    for (const header of ['set-cookie', 'authorization', 'x-auth-client-proof', 'x-auth-client-ip', 'x-upstream-private']) {
      expect(response.headers.get(header)).toBeNull();
    }
  });

  it('preserves bytes and the JSON fallback when upstream Content-Type is absent', async () => {
    fetchMock.mockResolvedValue(new Response(zipBytes));

    const response = await GET(request(), context());

    expect(response.headers.get('content-type')).toBe('application/json');
    expect(response.headers.get('content-disposition')).toBeNull();
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(zipBytes);
  });

  it.each([
    ['application/json; charset=utf-8', '{ "message": "Привет, שלום 🌍" }\n'],
    ['text/plain; charset=utf-8', 'Привет, שלום 🌍\r\n'],
    ['application/xml; charset=utf-8', '<?xml version="1.0"?><message>Привет, שלום 🌍</message>\n'],
    ['application/example+xml', '<message>Привет, שלום 🌍</message>\n'],
  ])('preserves UTF-8 bytes and readability for %s', async (contentType, source) => {
    const bytes = new TextEncoder().encode(source);
    fetchMock.mockResolvedValue(new Response(bytes, { headers: { 'content-type': contentType } }));

    const response = await GET(request(), context());

    expect(response.headers.get('content-type')).toBe(contentType);
    expect(new Uint8Array(await response.clone().arrayBuffer())).toEqual(bytes);
    if (contentType.startsWith('application/json')) {
      await expect(response.json()).resolves.toEqual({ message: 'Привет, שלום 🌍' });
    } else {
      await expect(response.text()).resolves.toBe(source);
    }
  });

  it.each(['application/json', 'text/plain', 'application/xml'])(
    'retains the textual %s TENANT_BLOCKED redirect',
    async (contentType) => {
      fetchMock.mockResolvedValue(new Response('{"code":"TENANT_BLOCKED"}', {
        status: 402,
        headers: { 'content-type': contentType },
      }));

      const response = await GET(request(), context());

      expect(response.status).toBe(307);
      expect(response.headers.get('location')).toBe('http://web.example.test/subscription-expired');
    },
  );

  it.each([
    ['application/json', '{"code":"OTHER","message":"Привет"}\n'],
    ['text/plain', '{ malformed Привет'],
    ['application/xml', '<error>Привет</error>'],
    ['application/octet-stream', '{"code":"TENANT_BLOCKED"}'],
  ])('passes through a non-redirecting %s 402 unchanged', async (contentType, source) => {
    const bytes = new TextEncoder().encode(source);
    const disposition = 'attachment; filename="error.txt"';
    fetchMock.mockResolvedValue(new Response(bytes, {
      status: 402,
      statusText: 'Payment Required',
      headers: { 'content-type': contentType, 'content-disposition': disposition },
    }));

    const response = await GET(request(), context());

    expect(response.status).toBe(402);
    expect(response.statusText).toBe('Payment Required');
    expect(response.headers.get('location')).toBeNull();
    expect(response.headers.get('content-type')).toBe(contentType);
    expect(response.headers.get('content-disposition')).toBe(disposition);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  });

  it.each([
    { status: 204, statusText: 'No Content', contentType: 'application/json' },
    { status: 205, statusText: 'Reset Content', contentType: 'application/octet-stream' },
    { status: 304, statusText: 'Not Modified', contentType: 'text/plain' },
  ])('returns a legal null-body $status response', async ({ status, statusText, contentType }) => {
    fetchMock.mockResolvedValue(new Response(null, {
      status,
      statusText,
      headers: { 'content-type': contentType, 'content-disposition': 'inline' },
    }));

    const response = await GET(request(), context());

    expect(response.status).toBe(status);
    expect(response.statusText).toBe(statusText);
    expect(response.body).toBeNull();
    expect(response.headers.get('content-type')).toBe(contentType);
    expect(response.headers.get('content-disposition')).toBe('inline');
  });

  it('handles HEAD through the existing GET handler with no request or response body', async () => {
    fetchMock.mockResolvedValue(new Response(null, {
      headers: { 'content-type': 'application/pdf', 'content-disposition': 'inline' },
    }));

    const response = await GET(request('HEAD'), context());

    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'HEAD', body: undefined });
    expect(response.status).toBe(200);
    expect(response.body).toBeNull();
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('content-disposition')).toBe('inline');
  });

  it('rejects a protected unauthenticated request before calling upstream', async () => {
    cookieGetMock.mockReturnValue(undefined);

    const response = await GET(request(), context());

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ message: 'Unauthorized' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['landing/ask', 'users/invite/token'])(
    'forwards the exact public path %s without a session',
    async (publicPath) => {
      cookieGetMock.mockReturnValue(undefined);
      const path = publicPath.split('/');

      const response = await GET(request('GET', {}, path), context(path));

      expect(response.status).toBe(200);
      expect(fetchMock).toHaveBeenCalledWith(`http://api.example.test/${path.join('/')}`, {
        method: 'GET',
        headers: { ...identityHeaders, 'Content-Type': 'application/json' },
        body: undefined,
        cache: 'no-store',
        redirect: 'error',
      });
    },
  );

  it.each([
    { method: 'GET', handler: GET },
    { method: 'POST', handler: POST },
    { method: 'PUT', handler: PUT },
    { method: 'PATCH', handler: PATCH },
    { method: 'DELETE', handler: DELETE },
  ])('retains authenticated $method forwarding', async ({ method, handler }) => {
    const source = '{ "message": "Привет 🌍" }\n';
    const contentType = 'application/json; charset=utf-8';
    const query = '?name=%D0%A2%D0%B5%D1%81%D1%82&tag=a&tag=b';
    const response = await handler(request(method, {
      headers: { 'content-type': contentType, 'idempotency-key': 'request-key' },
      ...(method === 'GET' ? {} : { body: source }),
    }, downloadPath, query), context());

    expect(response.status).toBe(200);
    expect(cookieGetMock).toHaveBeenCalledWith(SESSION_COOKIE_NAME);
    expect(fetchMock).toHaveBeenCalledWith(`http://api.example.test/attachments/attachment-id/download${query}`, {
      method,
      headers: {
        ...identityHeaders,
        'Content-Type': contentType,
        Authorization: 'Bearer session-token',
        'Idempotency-Key': 'request-key',
      },
      body: method === 'GET' ? undefined : source,
      cache: 'no-store',
      redirect: 'error',
    });
  });

  it.each(['multipart/form-data; boundary=fixture-boundary', 'application/octet-stream'])(
    'forwards %s request bytes unchanged',
    async (contentType) => {
      const prefix = new TextEncoder().encode('--fixture-boundary\r\nContent-Disposition: form-data; name="file"; filename="fixture.bin"\r\n\r\n');
      const suffix = new TextEncoder().encode('\r\n--fixture-boundary--\r\n');
      const bytes = new Uint8Array([...prefix, ...zipBytes, ...suffix]);

      const response = await POST(request('POST', {
        headers: { 'content-type': contentType, 'idempotency-key': 'upload-key' },
        body: bytes,
      }), context());

      expect(response.status).toBe(200);
      expect(fetchMock.mock.calls[0][1]).toMatchObject({
        method: 'POST',
        headers: {
          'Content-Type': contentType,
          Authorization: 'Bearer session-token',
          'Idempotency-Key': 'upload-key',
        },
        cache: 'no-store',
      });
      expect(new Uint8Array(fetchMock.mock.calls[0][1].body)).toEqual(bytes);
    },
  );
});
