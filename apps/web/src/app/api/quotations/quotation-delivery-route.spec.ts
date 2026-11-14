const apiFetchMock = jest.fn();
const cookieGetMock = jest.fn();

jest.mock('next/headers', () => ({
  cookies: jest.fn().mockResolvedValue({ get: cookieGetMock }),
}));

jest.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error {
    constructor(public override readonly message: string, public readonly status: number, public readonly payload: unknown = { message }) { super(message); }
  },
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));

import { forwardQuotationDelivery } from './quotation-delivery-route';

const quotationId = '10000000-0000-4000-8000-000000000001';
const deliveryId = '50000000-0000-4000-8000-000000000001';

describe('quotation delivery BFF', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    cookieGetMock.mockReturnValue({ value: 'session-token' });
  });

  it('forwards the bounded send command and key without caller HTML or attachments', async () => {
    apiFetchMock.mockResolvedValue({ deliveryId, status: 'sent' });
    const body = {
      revisionId: 'revision-2', revisionNo: 2,
      generatedDocumentId: '40000000-0000-4000-8000-000000000001',
      recipientCandidateId: 'contact:30000000-0000-4000-8000-000000000001',
      senderIdentityId: 'smtp:ready', language: 'en', subject: 'Quotation Q-15', bodyText: 'Hello',
    };
    const response = await forwardQuotationDelivery(
      'send',
      new Request('http://localhost/send', { method: 'POST', headers: { 'Idempotency-Key': 'send-key' }, body: JSON.stringify(body) }),
      { params: Promise.resolve({ quotationId }) },
    );

    expect(response.status).toBe(200);
    expect(apiFetchMock).toHaveBeenCalledWith(`/quotations/${quotationId}/send`, expect.objectContaining({
      method: 'POST',
      headers: { Authorization: 'Bearer session-token', 'Idempotency-Key': 'send-key' },
      body: JSON.stringify(body),
    }));
  });

  it.each([
    { to: 'free@example.com' },
    { attachments: [{ name: 'unsafe.pdf' }] },
    { bodyHtml: '<b>unsafe</b>' },
  ])('rejects fields outside the durable contract: %p', async (extra) => {
    const response = await forwardQuotationDelivery(
      'send',
      new Request('http://localhost/send', { method: 'POST', headers: { 'Idempotency-Key': 'send-key' }, body: JSON.stringify({ revisionId: 'revision-2', revisionNo: 2, generatedDocumentId: '40000000-0000-4000-8000-000000000001', recipientCandidateId: 'contact:30000000-0000-4000-8000-000000000001', senderIdentityId: 'smtp:ready', language: 'en', subject: 'Quotation', bodyText: 'Hello', ...extra }) }),
      { params: Promise.resolve({ quotationId }) },
    );
    expect(response.status).toBe(400);
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it('requires evidence and a separate key for manual unknown resolution', async () => {
    const response = await forwardQuotationDelivery(
      'resolve',
      new Request('http://localhost/resolve', { method: 'POST', headers: { 'Idempotency-Key': 'resolve-key' }, body: JSON.stringify({ decision: 'confirmed_not_delivered', evidenceNote: 'Mailbox and provider checked' }) }),
      { params: Promise.resolve({ deliveryId }) },
    );
    expect(response.status).toBe(200);
    expect(apiFetchMock).toHaveBeenCalledWith(`/quotations/deliveries/${deliveryId}/resolve`, expect.objectContaining({ headers: { Authorization: 'Bearer session-token', 'Idempotency-Key': 'resolve-key' } }));
  });

  it('forwards only a supported language to the delivery context', async () => {
    const response = await forwardQuotationDelivery(
      'context',
      new Request(`http://localhost/context?language=he`),
      { params: Promise.resolve({ quotationId }) },
    );
    expect(response.status).toBe(200);
    expect(apiFetchMock).toHaveBeenCalledWith(
      `/quotations/${quotationId}/delivery-context?language=he`,
      { headers: { Authorization: 'Bearer session-token' } },
    );

    apiFetchMock.mockClear();
    const invalid = await forwardQuotationDelivery(
      'context',
      new Request(`http://localhost/context?language=fr`),
      { params: Promise.resolve({ quotationId }) },
    );
    expect(invalid.status).toBe(400);
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it('uses a read-only lookup route with no caller-controlled payload', async () => {
    const response = await forwardQuotationDelivery(
      'lookup',
      new Request('http://localhost/lookup'),
      { params: Promise.resolve({ deliveryId }) },
    );
    expect(response.status).toBe(200);
    expect(apiFetchMock).toHaveBeenCalledWith(
      `/quotations/deliveries/${deliveryId}/lookup`,
      { headers: { Authorization: 'Bearer session-token' } },
    );
  });
});
