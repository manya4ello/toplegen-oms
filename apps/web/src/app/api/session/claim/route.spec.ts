jest.mock('server-only', () => ({}), { virtual: true });
const apiFetchMock = jest.fn();
jest.mock('@/lib/api', () => ({
  ApiError: class extends Error {
    constructor(message: string, public readonly status: number) { super(message); }
  },
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));
import { NextRequest } from 'next/server';
import { ApiError } from '@/lib/api';
import { GET } from './route';

describe('claim identity transport', () => {
  const originalEnv = process.env;
  const secret = 'a'.repeat(64);
  beforeEach(() => {
    process.env = { ...originalEnv, NODE_ENV: 'production', AUTH_CLIENT_IP_SECRET: secret };
    jest.clearAllMocks(); apiFetchMock.mockResolvedValue({ token: 'session-token' });
  });
  afterEach(() => { process.env = originalEnv; jest.restoreAllMocks(); });
  function request(proof = secret) {
    return new NextRequest('https://acme.web.test/api/session/claim?code=exchange%2Fcode', { headers: {
      host: 'acme.web.test', 'x-forwarded-proto': 'https',
      'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'same-site',
      'x-auth-client-ip': '::ffff:192.0.2.1', 'x-auth-client-proof': proof,
      'x-forwarded-for': '198.51.100.1',
    } });
  }
  function expectLogin(response: Response) {
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('https://acme.web.test/login');
    expect(response.headers.get('set-cookie')).toBeNull();
  }
  it('sends canonical identity with redirects disabled and keeps host-scoped session cookie', async () => {
    const response = await GET(request());
    expect(apiFetchMock).toHaveBeenCalledWith('/auth/claim/exchange%2Fcode', {
      method: 'POST', body: '{}', redirect: 'error',
      headers: { 'X-Auth-Client-IP': '192.0.2.1', 'X-Auth-Client-Proof': secret },
    });
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('https://acme.web.test/app');
    const cookie = response.headers.get('set-cookie');
    expect(cookie).toContain('toplegen_session=session-token');
    for (const attr of ['HttpOnly', 'Secure', 'SameSite=lax', 'Path=/', 'Max-Age=28800']) expect(cookie).toContain(attr);
    expect(cookie).not.toContain('Domain=');
    expect(response.headers.get('x-auth-client-proof')).toBeNull();
    expect([...response.headers.values()].join()).not.toContain(secret);
  });
  it.each(['', 'b'.repeat(64)])('rejects unverified identity through the existing login redirect', async (proof) => {
    expectLogin(await GET(request(proof)));
    expect(apiFetchMock).not.toHaveBeenCalled();
  });
  it.each([['sec-fetch-site', 'cross-site'], ['sec-fetch-site', 'none'],
    ['sec-fetch-mode', 'cors'], ['sec-fetch-dest', 'iframe']])('preserves %s=%s rejection', async (name, value) => {
    const req = request(); req.headers.set(name!, value!);
    expectLogin(await GET(req)); expect(apiFetchMock).not.toHaveBeenCalled();
  });
  it('keeps pre-Sec-Fetch browsers compatible when identity is verified', async () => {
    const req = request(); for (const name of ['site', 'mode', 'dest']) req.headers.delete(`sec-fetch-${name}`);
    expect((await GET(req)).headers.get('location')).toBe('https://acme.web.test/app');
  });
  it('keeps missing-code redirect without identity', async () => {
    expectLogin(await GET(new NextRequest('https://acme.web.test/api/session/claim')));
    expect(apiFetchMock).not.toHaveBeenCalled();
  });
  it.each([400, 429])('preserves API error %s as a login redirect', async (status) => {
    apiFetchMock.mockRejectedValue(new ApiError('Claim rejected', status));
    expectLogin(await GET(request()));
  });
  it('preserves unexpected error redirect without logging request proof', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    apiFetchMock.mockRejectedValue(new Error('offline'));
    expectLogin(await GET(request()));
    expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
  });
});
