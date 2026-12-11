jest.mock('server-only', () => ({}), { virtual: true });
const token = jest.fn();
jest.mock('@/lib/session', () => ({ getSessionToken: () => token() }));
jest.mock('@/lib/api', () => ({ getServerApiUrl: () => 'http://api.test' }));
import { GET, POST } from './route';
const id = '10000000-0000-4000-8000-000000000001', operation = '20000000-0000-4000-8000-000000000001';
const params = (path: string[]) => ({ params: Promise.resolve({ id, path }) });
describe('residual erasure cookie BFF', () => {
  const originalFetch = global.fetch, originalEnv = process.env;
  const fetchMock = jest.fn();
  beforeEach(() => { process.env = { ...originalEnv, APP_URL: 'https://web.test', AUTH_CLIENT_IP_SECRET: 'a'.repeat(64) }; jest.clearAllMocks(); global.fetch = fetchMock; token.mockResolvedValue('human-session'); });
  afterEach(() => { global.fetch = originalFetch; process.env = originalEnv; });
  it('forwards only exact allowed operation and body with no-store cookie authentication', async () => {
    fetchMock.mockResolvedValue(new Response('{"state":"preview"}'));
    const body = JSON.stringify({ previewDigest: 'exact-digest' });
    const response = await POST(new Request('http://internal:3000', { method: 'POST', headers: { origin: 'https://web.test' }, body }), params(['operations', operation, 'confirm']));
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith(`http://api.test/pii-erasure/jobs/${id}/residual/operations/${operation}/confirm`, expect.objectContaining({ method: 'POST', body, redirect: 'error', cache: 'no-store', headers: { Authorization: 'Bearer human-session', 'Content-Type': 'application/json' } }));
    expect(response.headers.get('cache-control')).toContain('no-store');
  });
  it('rejects missing session, route traversal and wrong methods', async () => {
    token.mockResolvedValue(null);
    expect((await GET(new Request('https://web.test'), params(['assessment']))).status).toBe(401);
    token.mockResolvedValue('session');
    expect((await GET(new Request('https://web.test'), params(['..', 'users']))).status).toBe(400);
    expect((await GET(new Request('https://web.test'), params(['operations', operation, 'confirm']))).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('rejects foreign, missing and forged proxy origins before any upstream write', async () => {
    for (const headers of [{}, { origin: 'https://evil.test' }, { origin: 'https://evil.test', 'x-forwarded-host': 'evil.test', 'x-forwarded-proto': 'https' }]) {
      expect((await POST(new Request('http://internal:3000', { method: 'POST', headers }), params(['preview']))).status).toBe(403);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('accepts canonical public origin despite internal port and requires proof for a proxy origin', async () => {
    process.env.APP_URL = 'http://localhost:3002'; fetchMock.mockImplementation(() => Promise.resolve(new Response('{}')));
    expect((await POST(new Request('http://localhost:3003', { method: 'POST', headers: { origin: 'http://localhost:3002' }, body: '{}' }), params(['files', 'preview']))).status).toBe(200);
    process.env.APP_URL = 'https://web.test';
    const headers = { origin: 'http://localhost:3002', 'x-forwarded-host': 'localhost:3002', 'x-forwarded-proto': 'http', 'x-auth-client-proof': 'a'.repeat(64), 'x-auth-client-ip': '127.0.0.1' };
    expect((await POST(new Request('http://localhost:3003', { method: 'POST', headers, body: '{}' }), params(['files', 'preview']))).status).toBe(200);
    expect((await POST(new Request('http://localhost:3003', { method: 'POST', headers: { ...headers, 'x-auth-client-proof': 'b'.repeat(64) }, body: '{}' }), params(['files', 'preview']))).status).toBe(403);
  });
  it('preserves denial status without reflecting a sensitive upstream error', async () => {
    fetchMock.mockResolvedValue(new Response('{"message":"PRIVATE-SOURCE"}', { status: 403 }));
    const response = await GET(new Request('https://web.test'), params(['files', 'operations', operation]));
    expect(response.status).toBe(403); expect(await response.text()).not.toContain('PRIVATE-SOURCE');
  });
  it('forwards only the job-scoped subject search parameters and keeps the result uncached', async () => {
    fetchMock.mockResolvedValue(new Response('{"items":[]}'));
    const response = await GET(new Request(`https://web.test?q=source&rfqId=${operation}&tenantId=foreign`), params(['subject-options', 'crm_contacts']));
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith(`http://api.test/pii-erasure/jobs/${id}/residual/subject-options/crm_contacts?q=source&rfqId=${operation}`, expect.objectContaining({ method: 'GET', cache: 'no-store' }));
    expect((await GET(new Request('https://web.test'), params(['subject-options', 'arbitrary']))).status).toBe(400);
  });
  it.each(['attachments', 'crm_activity_attachments', 'wiki_documents', 'draft_attachments'])('forwards a read-only %s page and cursor', async store => {
    fetchMock.mockResolvedValue(new Response('{"items":[],"nextCursor":null}'));
    const response = await GET(new Request(`https://web.test?cursor=${operation}`), params(['files', 'candidates', store]));
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith(`http://api.test/pii-erasure/jobs/${id}/residual/files/candidates/${store}?cursor=${operation}`, expect.objectContaining({ method: 'GET', body: undefined, cache: 'no-store' }));
    expect((await GET(new Request('https://web.test'), params(['files', 'candidates', 'wiki']))).status).toBe(400);
  });

  it.each(['staff_contact/v1', 'portal_subject/v1', 'messenger_subject/v1', 'current_text/v1', 'local_files/v2'])('preserves the exact %s payload through native preview', async kind => {
    const selection = { kind, idempotencyKey: 'synthetic-key', targets: [{ id: operation, sourceDigest: 'a'.repeat(64), subjectConfirmed: true }] };
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ operationId: operation, results: [{ effects: { advanceEpoch: false } }] })));
    const response = await POST(new Request('https://web.test', { method: 'POST', headers: { origin: 'https://web.test' }, body: JSON.stringify(selection) }), params(kind === 'local_files/v2' ? ['files', 'preview'] : ['preview']));
    expect(response.status).toBe(200);
    expect(fetchMock.mock.calls[0][1].body).toBe(JSON.stringify(selection));
    expect(await response.json()).toMatchObject({ results: [{ effects: { advanceEpoch: false } }] });
  });

});
