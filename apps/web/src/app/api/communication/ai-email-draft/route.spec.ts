jest.mock('@/lib/session', () => ({ getSessionToken: jest.fn().mockResolvedValue('synthetic-session') }));
jest.mock('@/lib/api', () => ({ getServerApiUrl: () => 'http://127.0.0.1:3001' }));
jest.mock('@/lib/trusted-mutation-origin', () => ({ trustedMutationOrigin: (request: Request) => request.headers.get('origin') === 'https://app.example.test' }));
import { POST } from './route';
describe('single-attempt draft BFF', () => {
  const previous = global.fetch;
  afterEach(() => { global.fetch = previous; });
  it('forwards exact body once, preserving safe errors', async () => {
    const mock = jest.fn().mockResolvedValue(new Response(JSON.stringify({ code: 'AI_DRAFT_TIMEOUT', generationMayHaveBeenCharged: true }), { status: 503 })); global.fetch = mock;
    const body = { entityType: 'rfq', entityId: 'synthetic', lang: 'he' };
    const response = await POST(new Request('http://internal/api/communication/ai-email-draft', { method: 'POST', headers: { origin: 'https://app.example.test', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
    expect(response.status).toBe(503); expect(await response.json()).toMatchObject({ code: 'AI_DRAFT_TIMEOUT' });
    expect(mock).toHaveBeenCalledTimes(1); expect(mock).toHaveBeenCalledWith('http://127.0.0.1:3001/communication/ai-email-draft', expect.objectContaining({ body: JSON.stringify(body), redirect: 'error', signal: expect.anything() }));
  });
  it('rejects foreign origin before provider and never retries a lost response', async () => {
    const mock = jest.fn().mockRejectedValue(new Error('synthetic lost reply')); global.fetch = mock;
    const request = (origin: string) => new Request('http://internal/api/communication/ai-email-draft', { method: 'POST', headers: { origin }, body: '{}' });
    expect((await POST(request('https://foreign.test'))).status).toBe(403); expect(mock).not.toHaveBeenCalled();
    expect((await POST(request('https://app.example.test'))).status).toBe(502); expect(mock).toHaveBeenCalledTimes(1);
  });
});
