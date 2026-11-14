const fetchMock = jest.fn();
jest.mock('@/lib/api', () => ({ getServerApiUrl: () => 'http://api' }));
jest.mock('@/lib/session', () => ({ getSessionToken: async () => 'synthetic', getPortalSessionToken: async () => null }));
jest.mock('@/lib/trusted-mutation-origin', () => ({ trustedMutationOrigin: (request: Request) => request.headers.get('origin') === 'https://app.example' }));
import { GET } from './route';
import { PATCH } from './login/route';
import { POST as email } from './email/route';
import { POST as cancel } from './email/cancel/route';

describe('identity BFF', () => {
  const original = global.fetch;
  beforeEach(() => { global.fetch = fetchMock; fetchMock.mockReset().mockResolvedValue(Response.json({ status: 'committed' })); });
  afterAll(() => { global.fetch = original; });
  const context = { params: Promise.resolve({ userId: 'user/one' }) };
  it.each([[PATCH, 'PATCH', 'login'], [email, 'POST', 'email'], [cancel, 'POST', 'email/cancel']] as const)('preserves exact request and key for %s', async (handler, method, path) => {
    const body = { expectedVersion: 3, confirmed: true, reason: 'correction', ...(path === 'email/cancel' ? {} : { value: 'synthetic@example.test' }) };
    await handler(new Request('https://app.example/action', { method, headers: { Origin: 'https://app.example', 'Idempotency-Key': 'same-key' }, body: JSON.stringify(body) }), context);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(`http://api/users/user%2Fone/identity/${path}`, expect.objectContaining({ method, body: JSON.stringify(body), headers: expect.objectContaining({ 'Idempotency-Key': 'same-key' }) }));
  });
  it('reads exact scoped receipt without writing', async () => {
    await GET(new Request('https://app.example/action?kind=email_request', { headers: { 'Idempotency-Key': 'same-key' } }), context);
    expect(fetchMock).toHaveBeenCalledWith('http://api/users/user%2Fone/identity?kind=email_request', expect.objectContaining({ method: 'GET', headers: expect.objectContaining({ 'Idempotency-Key': 'same-key' }) }));
  });
  it('rejects foreign origin and does not retry network loss', async () => {
    expect((await email(new Request('https://app.example/action', { method: 'POST', headers: { Origin: 'https://foreign.example', 'Idempotency-Key': 'key' }, body: '{}' }), context)).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled(); fetchMock.mockRejectedValue(new Error('lost'));
    expect((await email(new Request('https://app.example/action', { method: 'POST', headers: { Origin: 'https://app.example', 'Idempotency-Key': 'key' }, body: '{}' }), context)).status).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
