jest.mock('server-only', () => ({}), { virtual: true });
const apiFetchMock = jest.fn();
const setCookie = jest.fn();
jest.mock('next/headers', () => ({
  cookies: jest.fn().mockResolvedValue({ set: setCookie }),
}));
jest.mock('@/lib/api', () => ({
  ApiError: class extends Error {},
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));
import { POST as staffLogin } from './session/route';
import { POST as portalLogin } from './portal-session/route';
import { POST as staffForgot } from './auth/forgot-password/route';
import { POST as staffReset } from './auth/reset-password/route';
import { POST as portalForgot } from './portal-auth/forgot-password/route';
import { POST as portalReset } from './portal-auth/reset-password/route';

const routes = [
  ['/auth/login', staffLogin], ['/portal/auth/login', portalLogin],
  ['/auth/forgot-password', staffForgot], ['/auth/reset-password', staffReset],
  ['/portal/auth/forgot-password', portalForgot], ['/portal/auth/reset-password', portalReset],
] as const;
describe('dedicated BFF verified identity transport', () => {
  const originalEnv = process.env;
  beforeEach(() => {
    process.env = { ...originalEnv, NODE_ENV: 'production', AUTH_CLIENT_IP_SECRET: 'a'.repeat(64),
      DEPLOYMENT_PROFILE: 'single_company' };
    jest.clearAllMocks();
    apiFetchMock.mockResolvedValue({ ok: true, token: 'session', user: {}, tenants: [] });
  });
  afterEach(() => { process.env = originalEnv; });
  function request(ip = '::ffff:192.0.2.1', proof = 'a'.repeat(64)) {
    return new Request('https://web.test/api/session', { method: 'POST', headers: {
      origin: 'https://web.test', host: 'web.test',
      'content-type': 'application/json',
      'x-auth-client-ip': ip, 'x-auth-client-proof': proof,
      'x-forwarded-for': '198.51.100.1', forwarded: 'for=198.51.100.2', 'x-real-ip': '198.51.100.3',
    }, body: JSON.stringify({ email: 'owner@test', login: 'owner', password: 'pw', token: 'reset', newPassword: 'pw' }) });
  }
  it.each(routes)('%s emits only fresh canonical assertion to its fixed API path', async (path, handler) => {
    const response = await handler(request());
    expect(response.status).toBe(200);
    expect(apiFetchMock).toHaveBeenCalledWith(path, expect.objectContaining({
      headers: { 'X-Auth-Client-IP': '192.0.2.1', 'X-Auth-Client-Proof': 'a'.repeat(64) },
      redirect: 'error',
    }));
    expect(response.headers.get('x-auth-client-proof')).toBeNull();
    expect(await response.text()).not.toContain('a'.repeat(64));
  });
  it.each(routes)('%s rejects invalid proof before upstream/cookies', async (_path, handler) => {
    expect((await handler(request('192.0.2.1', 'b'.repeat(64)))).status).toBe(403);
    expect(apiFetchMock).not.toHaveBeenCalled();
    expect(setCookie).not.toHaveBeenCalled();
  });
  it.each(routes)('%s rejects missing assertion even in development', async (_path, handler) => {
    process.env.NODE_ENV = 'development';
    const req = request(); req.headers.delete('x-auth-client-proof');
    expect((await handler(req)).status).toBe(403);
    expect(apiFetchMock).not.toHaveBeenCalled();
  });
  it.each([staffLogin, portalLogin])('preserves login origin rejection', async (handler) => {
    const req = request(); req.headers.set('origin', 'https://attacker.test');
    req.headers.delete('x-auth-client-proof');
    const response = await handler(req);
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ message: 'Forbidden' });
    expect(apiFetchMock).not.toHaveBeenCalled();
  });
});
