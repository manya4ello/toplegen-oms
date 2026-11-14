jest.mock('server-only', () => ({}), { virtual: true });
const token = jest.fn();
jest.mock('@/lib/session', () => ({ getPortalSessionToken: () => token() }));
jest.mock('@/lib/api', () => ({ getServerApiUrl: () => 'http://api.test' }));
import { GET, POST } from './route';
describe('portal Telegram cookie transport', () => {
  const original = global.fetch; const fetchMock = jest.fn();
  const originalEnv = process.env;
  beforeEach(() => { process.env = { ...originalEnv, APP_URL: 'https://web.test', AUTH_CLIENT_IP_SECRET: 'a'.repeat(64) }; jest.clearAllMocks(); global.fetch = fetchMock; token.mockResolvedValue('session'); });
  afterEach(() => { global.fetch = original; process.env = originalEnv; });
  it('forwards exact displayed version with no redirects or bearer exposure', async () => {
    fetchMock.mockResolvedValue(new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } }));
    const response = await POST(new Request('https://web.test/api/portal/telegram/confirm', { method: 'POST', headers: { origin: 'https://web.test', 'content-type': 'application/json' }, body: JSON.stringify({ challengeId: 'id', candidateVersion: 4, telegramChatId: 'injected' }) }), { params: Promise.resolve({ action: 'confirm' }) });
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith('http://api.test/portal/telegram/confirm', expect.objectContaining({ redirect: 'error', cache: 'no-store', body: JSON.stringify({ challengeId: 'id', candidateVersion: 4 }) }));
    expect(response.headers.get('authorization')).toBeNull();
    expect(response.headers.get('cache-control')).toContain('no-store');
  });
  it('denies missing session and foreign-origin mutations before API call', async () => {
    token.mockResolvedValue(null);
    expect((await GET(new Request('https://web.test'), { params: Promise.resolve({ action: 'status' }) })).status).toBe(401);
    token.mockResolvedValue('session');
    expect((await POST(new Request('https://web.test', { method: 'POST', headers: { origin: 'https://foreign.test' } }), { params: Promise.resolve({ action: 'start' }) })).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('accepts configured public origin through an internal Next port', async () => {
    process.env.APP_URL = 'http://localhost:3002';
    fetchMock.mockResolvedValue(new Response('{"ok":true}'));
    const response = await POST(new Request('http://localhost:3003/api/portal/telegram/start', { method: 'POST', headers: { origin: 'http://localhost:3002', 'sec-fetch-site': 'same-origin' } }), { params: Promise.resolve({ action: 'start' }) });
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('supports the asserting loopback ingress with a production Next build', async () => {
    process.env = { ...process.env, NODE_ENV: 'production' };
    fetchMock.mockResolvedValue(new Response('{"ok":true}'));
    const headers = { origin: 'http://localhost:3002', 'x-forwarded-host': 'localhost:3002', 'x-forwarded-proto': 'http', 'x-auth-client-proof': 'a'.repeat(64), 'x-auth-client-ip': '127.0.0.1' };
    expect((await POST(new Request('http://localhost:3003/api/portal/telegram/start', { method: 'POST', headers }), { params: Promise.resolve({ action: 'start' }) })).status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('accepts the separate portal host only with a valid ingress assertion', async () => {
    fetchMock.mockResolvedValue(new Response('{"ok":true}'));
    const headers = { origin: 'https://portal.web.test', 'x-forwarded-host': 'portal.web.test', 'x-forwarded-proto': 'https', 'x-auth-client-proof': 'a'.repeat(64), 'x-auth-client-ip': '192.0.2.1' };
    expect((await POST(new Request('http://internal:3000/api/portal/telegram/start', { method: 'POST', headers }), { params: Promise.resolve({ action: 'start' }) })).status).toBe(200);
    expect((await POST(new Request('http://internal:3000/api/portal/telegram/start', { method: 'POST', headers: { ...headers, 'x-auth-client-proof': 'b'.repeat(64) } }), { params: Promise.resolve({ action: 'start' }) })).status).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('rejects foreign origin with forged forwarding headers or no Origin', async () => {
    for (const headers of [{ origin: 'https://foreign.test', 'x-forwarded-host': 'foreign.test', 'x-forwarded-proto': 'https' }, {}]) {
      expect((await POST(new Request('http://localhost:3003/api/portal/telegram/start', { method: 'POST', headers }), { params: Promise.resolve({ action: 'start' }) })).status).toBe(403);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });});
