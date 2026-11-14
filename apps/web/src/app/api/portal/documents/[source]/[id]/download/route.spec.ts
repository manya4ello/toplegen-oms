jest.mock('server-only', () => ({}), { virtual: true });
jest.mock('@/lib/api', () => ({ getServerApiUrl: () => 'http://api.test' }));
const token = jest.fn();
jest.mock('@/lib/session', () => ({ getPortalSessionToken: () => token() }));
import { GET } from './route';

describe('portal PDF transport', () => {
  const originalFetch = global.fetch;
  const fetchMock = jest.fn();
  const params = Promise.resolve({ source: 'generated_document', id: '11111111-1111-4111-8111-111111111111' });
  beforeEach(() => { jest.clearAllMocks(); global.fetch = fetchMock; token.mockResolvedValue('portal-token'); });
  afterEach(() => { global.fetch = originalFetch; });
  it('streams PDF with private headers and never exposes the bearer', async () => {
    fetchMock.mockResolvedValue(new Response('%PDF-1.4\n%%EOF', { headers: { 'content-type': 'application/pdf' } }));
    const response = await GET(new Request('http://web.test'), { params });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('%PDF-');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('authorization')).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/portal/documents/generated_document/'), expect.objectContaining({ redirect: 'error', cache: 'no-store', headers: { Authorization: 'Bearer portal-token' } }));
  });
  it.each(['fiscal_document', 'linked_document'])('streams published %s through the same no-store boundary', async source => {
    fetchMock.mockResolvedValue(new Response('%PDF-1.4\n%%EOF', { headers: { 'content-type': 'application/pdf' } }));
    const response = await GET(new Request('http://web.test'), { params: Promise.resolve({ source, id: '11111111-1111-4111-8111-111111111111' }) });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('%PDF-1.4\n%%EOF');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('rejects absent session without contacting API', async () => {
    token.mockResolvedValue(null);
    expect((await GET(new Request('http://web.test'), { params })).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('rejects HTML and preserves ownership denials', async () => {
    fetchMock.mockResolvedValue(new Response('<html>error</html>', { headers: { 'content-type': 'text/html' } }));
    expect((await GET(new Request('http://web.test'), { params })).status).toBe(502);
    fetchMock.mockResolvedValue(new Response('denied', { status: 404 }));
    expect((await GET(new Request('http://web.test'), { params })).status).toBe(404);
  });
});

