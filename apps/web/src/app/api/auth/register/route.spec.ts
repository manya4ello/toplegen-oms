jest.mock('server-only', () => ({}), { virtual: true });
const apiFetchMock = jest.fn();
jest.mock('@/lib/api', () => ({
  ApiError: class extends Error {
    constructor(message: string, public readonly status: number) { super(message); }
  },
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));
import { ApiError } from '@/lib/api';
import { POST } from './route';

describe('registration identity transport', () => {
  const originalEnv = process.env;
  const secret = 'a'.repeat(64);
  beforeEach(() => {
    process.env = { ...originalEnv, NODE_ENV: 'test', DEPLOYMENT_PROFILE: 'legacy_saas',
      AUTH_CLIENT_IP_SECRET: secret, APP_BASE_DOMAIN: 'web.test' };
    jest.clearAllMocks();
    apiFetchMock.mockResolvedValue({ claimCode: 'exchange-code', tenantSlug: 'acme', user: { displayName: 'Owner' } });
  });
  afterEach(() => { process.env = originalEnv; });
  function request(proof = secret) {
    return new Request('https://web.test/api/auth/register', { method: 'POST', headers: {
      host: 'web.test', 'x-forwarded-proto': 'https',
      'x-auth-client-ip': '::ffff:192.0.2.1', 'x-auth-client-proof': proof,
      'x-forwarded-for': '198.51.100.1', 'content-type': 'application/json',
    }, body: JSON.stringify({ companyName: 'Acme', email: 'owner@test', password: 'pw', captchaToken: 'captcha' }) });
  }
  it('transports canonical identity and preserves registration payload and claim redirect', async () => {
    const response = await POST(request());
    expect(apiFetchMock).toHaveBeenCalledWith('/auth/register', {
      method: 'POST', redirect: 'error',
      headers: { 'X-Auth-Client-IP': '192.0.2.1', 'X-Auth-Client-Proof': secret },
      body: JSON.stringify({ companyName: 'Acme', country: 'IL', locale: 'en', defaultCurrency: 'USD',
        adminDisplayName: '', email: 'owner@test', password: 'pw', captchaToken: 'captcha' }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('x-auth-client-proof')).toBeNull();
    expect(response.headers.get('set-cookie')).toBeNull();
    await expect(response.json()).resolves.toEqual({ user: { displayName: 'Owner' },
      redirectUrl: 'https://acme.web.test/api/session/claim?code=exchange-code' });
  });
  it('keeps single-company registration unavailable before identity and body parsing', async () => {
    process.env.NODE_ENV = 'production'; process.env.DEPLOYMENT_PROFILE = 'single_company';
    const response = await POST(new Request('https://web.test/api/auth/register', { method: 'POST', body: '{' }));
    expect(response.status).toBe(404);
    expect(apiFetchMock).not.toHaveBeenCalled();
  });
  it.each(['', 'b'.repeat(64)])('rejects unverified identity without calling registration', async (proof) => {
    expect((await POST(request(proof))).status).toBe(403);
    expect(apiFetchMock).not.toHaveBeenCalled();
  });
  it.each([400, 429])('preserves API error %s', async (status) => {
    apiFetchMock.mockRejectedValue(new ApiError('Registration rejected', status));
    const response = await POST(request());
    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toEqual({ message: 'Registration rejected' });
  });
  it('preserves unexpected error response', async () => {
    apiFetchMock.mockRejectedValue(new Error('offline'));
    const response = await POST(request());
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ message: 'Unable to create account' });
  });
});
