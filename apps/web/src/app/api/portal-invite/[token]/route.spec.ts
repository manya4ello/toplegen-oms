jest.mock('server-only', () => ({}), { virtual: true });
const apiFetchMock = jest.fn();
const setCookie = jest.fn();
jest.mock('next/headers', () => ({ cookies: jest.fn().mockResolvedValue({ set: setCookie }) }));
jest.mock('@/lib/api', () => ({
  ApiError: class extends Error {
    constructor(message: string, public readonly status: number) { super(message); }
  },
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));
import { ApiError } from '@/lib/api';
import { GET, POST } from './route';

// The existing route computes COOKIE_OPTS once at module import, before beforeEach.
const cookieSecureAtImport = process.env.NODE_ENV === 'production';

describe('portal invite identity transport', () => {
  const originalEnv = process.env;
  const secret = 'a'.repeat(64);
  const context = { params: Promise.resolve({ token: 'invite-token' }) };
  beforeEach(() => {
    process.env = { ...originalEnv, NODE_ENV: 'production', AUTH_CLIENT_IP_SECRET: secret };
    jest.clearAllMocks();
    apiFetchMock.mockResolvedValue({ token: 'portal-session' });
  });
  afterEach(() => { process.env = originalEnv; });
  function request(proof = secret) {
    return new Request('https://web.test/api/portal-invite/invite-token', {
      method: 'POST', headers: {
        'x-auth-client-ip': '::ffff:192.0.2.1', 'x-auth-client-proof': proof,
        'x-forwarded-for': '198.51.100.1', 'content-type': 'application/json',
      }, body: JSON.stringify({ password: 'password' }),
    });
  }
  it('sends a fresh canonical assertion and disables redirects before setting the portal cookie', async () => {
    const response = await POST(request(), context);
    expect(apiFetchMock).toHaveBeenCalledWith('/portal/auth/invite/invite-token/accept', {
      method: 'POST', redirect: 'error',
      headers: { 'X-Auth-Client-IP': '192.0.2.1', 'X-Auth-Client-Proof': secret },
      body: JSON.stringify({ password: 'password' }),
    });
    expect(setCookie).toHaveBeenCalledWith('portal_session', 'portal-session', expect.objectContaining({
      httpOnly: true, secure: cookieSecureAtImport, sameSite: 'lax', path: '/', maxAge: 86400,
    }));
    expect(response.status).toBe(200);
    expect(response.headers.get('x-auth-client-proof')).toBeNull();
    await expect(response.json()).resolves.toEqual({ ok: true });
  });
  it.each(['', 'b'.repeat(64)])('rejects absent or invalid identity before business effects', async (proof) => {
    expect((await POST(request(proof), context)).status).toBe(403);
    expect(apiFetchMock).not.toHaveBeenCalled();
    expect(setCookie).not.toHaveBeenCalled();
  });
  it('keeps invite info GET available without identity', async () => {
    apiFetchMock.mockResolvedValue({ name: 'Customer' });
    const response = await GET(new Request('https://web.test/api/portal-invite/invite-token'), context);
    await expect(response.json()).resolves.toEqual({ name: 'Customer' });
    expect(apiFetchMock).toHaveBeenCalledWith('/portal/auth/invite/invite-token');
    expect(setCookie).not.toHaveBeenCalled();
  });
  it.each([400, 429])('preserves API error %s without a cookie', async (status) => {
    apiFetchMock.mockRejectedValue(new ApiError('Invite rejected', status));
    const response = await POST(request(), context);
    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toEqual({ message: 'Invite rejected' });
    expect(setCookie).not.toHaveBeenCalled();
  });
  it('preserves unexpected error response', async () => {
    apiFetchMock.mockRejectedValue(new Error('offline'));
    const response = await POST(request(), context);
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ message: 'Failed to activate account' });
    expect(setCookie).not.toHaveBeenCalled();
  });
});
