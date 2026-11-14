jest.mock('server-only', () => ({}), { virtual: true });
const setSession = jest.fn();
jest.mock('next/headers', () => ({ cookies: async () => ({ set: setSession }) }));
jest.mock('@/lib/api', () => ({ ...jest.requireActual('@/lib/api'), apiFetch: jest.fn() }));
import { apiFetch, ApiError } from '@/lib/api';
import { POST as staffReset } from '../auth/reset-password/route';
import { POST as portalReset } from '../portal-auth/reset-password/route';
import { POST as staffLogin } from './route';
import { POST as portalLogin } from '../portal-session/route';

const fetchApi = jest.mocked(apiFetch);
const grant = 'b'.repeat(64);
const realms = [
  { name: 'staff', reset: staffReset, login: staffLogin, cookie: 'toplegen_login_recovery', path: '/api/session', upstream: '/auth/login' },
  { name: 'portal', reset: portalReset, login: portalLogin, cookie: 'portal_login_recovery', path: '/api/portal-session', upstream: '/portal/auth/login' },
] as const;
function request(path: string, cookie?: string, body = JSON.stringify({ login: 'owner', email: 'owner@example.test', password: 'password', token: 'reset', newPassword: 'password' })) {
  return new Request(`https://web.test${path}`, { method: 'POST', headers: {
    host: 'web.test', origin: 'https://web.test', 'content-type': 'application/json',
    'x-auth-client-ip': '192.0.2.1', 'x-auth-client-proof': 'a'.repeat(64),
    ...(cookie ? { cookie } : {}),
  }, body });
}
describe.each(realms)('$name recovery transport', (realm) => {
  const env = process.env;
  beforeEach(() => {
    process.env = { ...env, NODE_ENV: 'production', AUTH_CLIENT_IP_SECRET: 'a'.repeat(64), DEPLOYMENT_PROFILE: 'single_company' };
    jest.clearAllMocks();
    fetchApi.mockReset();
    fetchApi.mockResolvedValue({ token: 'session', user: {}, tenants: [] });
  });
  afterEach(() => { process.env = env; });
  it('opts in, hides the grant, and redeems on the next normal matching login', async () => {
    fetchApi.mockResolvedValueOnce({ ok: true, loginRecoveryGrant: grant });
    const reset = await realm.reset(request('/api/reset'));
    expect(await reset.json()).toEqual({ ok: true });
    expect(JSON.parse(fetchApi.mock.calls[0][1]!.body as string)).toMatchObject({ requestLoginRecovery: true });
    const cookie = reset.headers.get('set-cookie')!;
    expect(cookie).toContain(`${realm.cookie}=${grant}`);
    for (const attribute of [`Path=${realm.path};`, 'HttpOnly', 'Secure', 'SameSite=lax', 'Max-Age=300']) expect(cookie).toContain(attribute);
    expect(cookie).not.toMatch(/Domain=|__Host-/i);
    expect(setSession).not.toHaveBeenCalled();
    const response = await realm.login(request(realm.path, cookie.split(';')[0]));
    expect(fetchApi.mock.calls[1][0]).toBe(realm.upstream);
    expect(JSON.parse(fetchApi.mock.calls[1][1]!.body as string).recoveryGrant).toBe(grant);
    expect(fetchApi.mock.calls[1][1]).toMatchObject({ redirect: 'error', headers: { 'X-Auth-Client-IP': '192.0.2.1', 'X-Auth-Client-Proof': 'a'.repeat(64) } });
    expect(await response.text()).not.toContain(grant);
    expect(response.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(response.headers.get('location')).toBeNull();
    expect(setSession).toHaveBeenCalledWith(expect.any(String), 'session', expect.any(Object));
  });
  it.each(['csrf', 'identity', 'json', 'null', 'bare429', 'unknown', 'error'])('clears on %s', async (kind) => {
    const req = request(realm.path, `${realm.cookie}=${grant}`, kind === 'json' ? '{' : kind === 'null' ? 'null' : undefined);
    if (kind === 'csrf') req.headers.set('origin', 'https://other.test');
    if (kind === 'identity') req.headers.delete('x-auth-client-proof');
    if (kind === 'bare429') fetchApi.mockRejectedValueOnce(new ApiError('throttled', 429));
    if (kind === 'unknown') fetchApi.mockRejectedValueOnce(new Error('network'));
    if (kind === 'error') fetchApi.mockRejectedValueOnce(new ApiError('denied', 401));
    const response = await realm.login(req);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.headers.get('set-cookie')).toContain(`${realm.cookie}=`);
    expect(response.headers.get('set-cookie')).toContain(`Path=${realm.path};`);
    expect(response.headers.get('set-cookie')).toContain('Max-Age=0');
  });
  it('preserves original expiry only on the explicit trusted source rejection', async () => {
    const error = new ApiError('source throttled', 429);
    Object.assign(error, { sourceThrottled: true });
    fetchApi.mockRejectedValueOnce(error);
    const response = await realm.login(request(realm.path, `${realm.cookie}=${grant}`));
    expect(response.status).toBe(429);
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(await response.json()).toEqual({ message: 'source throttled' });
  });
  it('never forwards the other realm or a body-supplied grant', async () => {
    const other = realms.find((item) => item.name !== realm.name)!;
    await realm.login(request(realm.path, `${other.cookie}=${grant}`, JSON.stringify({ login: 'owner', email: 'owner@example.test', password: 'pw', recoveryGrant: grant })));
    expect(JSON.parse(fetchApi.mock.calls[0][1]!.body as string)).not.toHaveProperty('recoveryGrant');
  });
  it('keeps ordinary reset JSON compatible when the API does not issue a grant', async () => {
    fetchApi.mockResolvedValueOnce({ ok: true });
    const response = await realm.reset(request('/api/reset'));
    expect(await response.json()).toEqual({ ok: true });
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(setSession).not.toHaveBeenCalled();
  });
  it('does not expose private error metadata or preserve a non-429 marker', async () => {
    fetchApi.mockRejectedValueOnce(new ApiError('denied', 401, { loginRecoveryGrant: grant }, true));
    const response = await realm.login(request(realm.path, `${realm.cookie}=${grant}`));
    expect(await response.json()).toEqual({ message: 'denied' });
    expect(response.headers.get('set-cookie')).toContain('Max-Age=0');
  });
});
