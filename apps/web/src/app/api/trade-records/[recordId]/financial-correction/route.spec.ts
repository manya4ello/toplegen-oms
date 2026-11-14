const fetchMock = jest.fn();
jest.mock('@/lib/api', () => ({ getServerApiUrl: () => 'http://api' }));
jest.mock('@/lib/session', () => ({ getSessionToken: async () => 'synthetic', getPortalSessionToken: async () => null }));
jest.mock('@/lib/trusted-mutation-origin', () => ({ trustedMutationOrigin: (r: Request) => r.headers.get('origin') === 'https://app.example' }));
import { GET, PATCH } from './route';
describe('financial correction BFF', () => {
  const original = global.fetch;
  beforeEach(() => { global.fetch = fetchMock; fetchMock.mockReset(); fetchMock.mockResolvedValue(Response.json({ status: 'not_observed' })); });
  afterAll(() => { global.fetch = original; });
  const context = { params: Promise.resolve({ recordId: 'record/1' }) };
  it('preserves command/key and reads receipts without write/retry', async () => {
    const command = { expectedUpdatedAt: 'version', reason: 'Synthetic correction', evidenceOnly: true, facts: { purchaseTotalAmount: '10.50' } };
    await PATCH(new Request('https://app.example/action', { method: 'PATCH', headers: { Origin: 'https://app.example', 'Idempotency-Key': 'same' }, body: JSON.stringify(command) }), context);
    expect(fetchMock).toHaveBeenCalledTimes(1); expect(fetchMock).toHaveBeenLastCalledWith('http://api/direct-trade-records/record%2F1/financial-correction', expect.objectContaining({ method: 'PATCH', body: JSON.stringify(command), headers: expect.objectContaining({ 'Idempotency-Key': 'same' }) }));
    await GET(new Request('https://app.example/action', { headers: { 'Idempotency-Key': 'same' } }), context);
    expect(fetchMock).toHaveBeenCalledTimes(2); expect(fetchMock).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ method: 'GET', headers: expect.objectContaining({ 'Idempotency-Key': 'same' }) }));
  });
  it('rejects foreign origin and never retries a lost mutation response', async () => {
    expect((await PATCH(new Request('https://app.example/action', { method: 'PATCH', headers: { Origin: 'https://foreign.example', 'Idempotency-Key': 'same' }, body: '{}' }), context)).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled(); fetchMock.mockRejectedValue(new Error('lost'));
    expect((await PATCH(new Request('https://app.example/action', { method: 'PATCH', headers: { Origin: 'https://app.example', 'Idempotency-Key': 'same' }, body: '{}' }), context)).status).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
