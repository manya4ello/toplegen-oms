const fetchMock = jest.fn();
jest.mock('@/lib/api', () => ({ getServerApiUrl: () => 'http://api' }));
jest.mock('@/lib/client-ip', () => ({ clientIpHeaders: (request: Request) => request.headers.get('x-proof') === 'valid' ? { 'x-auth-client-ip': '203.0.113.1' } : null }));
jest.mock('@/lib/trusted-mutation-origin', () => ({ trustedMutationOrigin: (request: Request) => request.headers.get('origin') === 'https://app.example' }));
import { POST } from './route';
describe('explicit email confirmation BFF', () => {
  const original = global.fetch;
  beforeEach(() => { global.fetch = fetchMock; fetchMock.mockReset().mockResolvedValue(Response.json({ status: 'confirmed' })); });
  afterAll(() => { global.fetch = original; });
  const request = (origin = 'https://app.example', proof = 'valid') => new Request('https://app.example/confirm', { method: 'POST', headers: { Origin: origin, 'x-proof': proof }, body: JSON.stringify({ token: 'a'.repeat(64), confirmed: true }) });
  it('forwards exact token only in POST body without session or cache', async () => {
    const response = await POST(request()); expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('no-store');
    expect(fetchMock).toHaveBeenCalledWith('http://api/auth/identity/confirm-email', expect.objectContaining({ method: 'POST', body: JSON.stringify({ token: 'a'.repeat(64), confirmed: true }), redirect: 'error' }));
  });
  it('denies untrusted origin or missing ingress identity before upstream', async () => {
    expect((await POST(request('https://foreign.example'))).status).toBe(403); expect((await POST(request('https://app.example', ''))).status).toBe(403); expect(fetchMock).not.toHaveBeenCalled();
  });
  it('reports unknown once without automatic retry', async () => {
    fetchMock.mockRejectedValue(new Error('lost')); const response = await POST(request()); expect(response.status).toBe(502); expect(await response.json()).toEqual({ code: 'OUTCOME_UNKNOWN' }); expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
