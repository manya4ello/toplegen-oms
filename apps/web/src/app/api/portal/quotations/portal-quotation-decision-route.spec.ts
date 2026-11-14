const fetchMock = jest.fn();
const tokenMock = jest.fn();
const originMock = jest.fn();
jest.mock('@/lib/api', () => ({ getServerApiUrl: () => 'http://api' }));
jest.mock('@/lib/session', () => ({ getPortalSessionToken: () => tokenMock(), getSessionToken: () => tokenMock() }));
jest.mock('@/lib/trusted-mutation-origin', () => ({ trustedMutationOrigin: (...args: unknown[]) => originMock(...args) }));
import { forwardPortalQuotationDecision } from './portal-quotation-decision-route';
import { participantForward } from '@/lib/participant-forward';
const revision = { revisionId: 'r1', revisionNo: 1, revisionSnapshotHash: 'a'.repeat(64) };
const request = (body: unknown, key = 'stable') => new Request('https://portal.example/action', { method: 'POST', headers: { Origin: 'https://portal.example', 'Idempotency-Key': key }, body: JSON.stringify(body) });
describe('portal decision single-attempt BFF', () => {
  const originalFetch = global.fetch;
  beforeEach(() => { jest.clearAllMocks(); global.fetch = fetchMock; tokenMock.mockResolvedValue('portal'); originMock.mockReturnValue(true); fetchMock.mockResolvedValue(Response.json({ ok: true })); });
  afterAll(() => { global.fetch = originalFetch; });
  it.each(['accept', 'decline', 'discuss'] as const)('forwards exact %s proof, body and key once', async action => {
    const body = { revision, ...(action === 'decline' ? { reason: 'Synthetic' } : action === 'discuss' ? { message: 'Synthetic' } : {}) };
    const response = await forwardPortalQuotationDecision(request(body), { params: Promise.resolve({ id: 'q/1' }) }, action);
    expect(response.status).toBe(200); expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(`http://api/portal/quotations/q%2F1/${action}`, expect.objectContaining({ method: 'POST', body: JSON.stringify(body), headers: expect.objectContaining({ Authorization: 'Bearer portal', 'Idempotency-Key': 'stable' }), signal: expect.anything() }));
  });
  it('denies absent key, foreign origin and absent session without dispatch', async () => {
    expect((await forwardPortalQuotationDecision(request({}, ''), { params: Promise.resolve({ id: 'q' }) }, 'accept')).status).toBe(400);
    originMock.mockReturnValue(false);
    expect((await forwardPortalQuotationDecision(request({}), { params: Promise.resolve({ id: 'q' }) }, 'accept')).status).toBe(403);
    tokenMock.mockResolvedValue(null);
    expect((await forwardPortalQuotationDecision(request({}), { params: Promise.resolve({ id: 'q' }) }, 'accept')).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('does not replay a failed fetch or lost response body', async () => {
    for (const result of [() => Promise.reject(new Error('lost')), () => Promise.resolve({ json: () => Promise.reject(new Error('lost body')) })]) {
      fetchMock.mockImplementation(result); fetchMock.mockClear();
      expect((await forwardPortalQuotationDecision(request({ revision }), { params: Promise.resolve({ id: 'q' }) }, 'accept')).status).toBe(502);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });
  it('preserves tenant participant PATCH version/body/key with the same single-attempt transport', async () => {
    const body = { expectedVersion: 7, participants: { scheme: 'dealer_sale' } };
    const response = await participantForward(request(body, 'role-key'), '/rfqs/q/participants', 'PATCH', false, true);
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('http://api/rfqs/q/participants', expect.objectContaining({ method: 'PATCH', body: JSON.stringify(body), headers: expect.objectContaining({ 'Idempotency-Key': 'role-key' }) }));
  });
});
