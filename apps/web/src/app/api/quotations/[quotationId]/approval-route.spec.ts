const apiFetchMock = jest.fn();
const cookieGetMock = jest.fn();

jest.mock('next/headers', () => ({
  cookies: jest.fn().mockResolvedValue({ get: cookieGetMock }),
}));

jest.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error {
    constructor(
      message: string,
      public readonly status: number,
      public readonly payload: Record<string, unknown> = { message },
    ) {
      super(message);
    }
  },
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));

import { forwardQuotationApproval } from './approval-route';

describe('quotation approval BFF', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    cookieGetMock.mockReturnValue({ value: 'session-token' });
  });

  it.each([
    ['request', '/quotations/quotation-1/request-approval'],
    ['approve', '/quotations/quotation-1/approve'],
    ['reject', '/quotations/quotation-1/reject-approval'],
  ] as const)('forwards %s with the exact revision and idempotency key', async (action, path) => {
    const workspace = { quotation: { id: 'quotation-1', approvalState: action } };
    apiFetchMock.mockResolvedValue(workspace);
    const request = new Request('http://localhost/api/quotations/quotation-1/action', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'Idempotency-Key': 'operation-key',
      },
      body: JSON.stringify({
        revisionId: 'revision-2',
        revisionNo: 2,
        ...(action === 'request' ? { revisionSnapshotHash: 'a'.repeat(64) } : {}),
        ...(action === 'reject' ? { reason: 'Raise the margin' } : {}),
      }),
    });

    const response = await forwardQuotationApproval(
      request,
      { params: Promise.resolve({ quotationId: 'quotation-1' }) },
      action,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(workspace);
    expect(apiFetchMock).toHaveBeenCalledWith(
      path,
      expect.objectContaining({
        method: 'POST',
        headers: {
          Authorization: 'Bearer session-token',
          'Idempotency-Key': 'operation-key',
        },
        body: JSON.stringify({
          revisionId: 'revision-2',
          revisionNo: 2,
          ...(action === 'request' ? { revisionSnapshotHash: 'a'.repeat(64) } : {}),
          ...(action === 'reject' ? { reason: 'Raise the margin' } : {}),
        }),
      }),
    );
  });

  it('rejects missing keys, malformed revision references, and blank rejection reasons', async () => {
    const context = { params: Promise.resolve({ quotationId: 'quotation-1' }) };
    const missingKey = await forwardQuotationApproval(
      new Request('http://localhost/action', {
        method: 'POST',
        body: JSON.stringify({ revisionId: 'revision-2', revisionNo: 2 }),
      }),
      context,
      'request',
    );
    const malformed = await forwardQuotationApproval(
      new Request('http://localhost/action', {
        method: 'POST',
        headers: { 'Idempotency-Key': 'key-1' },
        body: JSON.stringify({ revisionId: '', revisionNo: 0 }),
      }),
      context,
      'approve',
    );
    const blankReason = await forwardQuotationApproval(
      new Request('http://localhost/action', {
        method: 'POST',
        headers: { 'Idempotency-Key': 'key-2' },
        body: JSON.stringify({ revisionId: 'revision-2', revisionNo: 2, reason: '  ' }),
      }),
      context,
      'reject',
    );
    const missingSnapshot = await forwardQuotationApproval(
      new Request('http://localhost/action', {
        method: 'POST',
        headers: { 'Idempotency-Key': 'key-3' },
        body: JSON.stringify({ revisionId: 'revision-2', revisionNo: 2 }),
      }),
      context,
      'request',
    );
    const forbiddenDecisionSnapshot = await forwardQuotationApproval(
      new Request('http://localhost/action', {
        method: 'POST',
        headers: { 'Idempotency-Key': 'key-4' },
        body: JSON.stringify({
          revisionId: 'revision-2',
          revisionNo: 2,
          revisionSnapshotHash: 'a'.repeat(64),
        }),
      }),
      context,
      'approve',
    );

    expect(missingKey.status).toBe(400);
    expect(malformed.status).toBe(400);
    expect(blankReason.status).toBe(400);
    expect(missingSnapshot.status).toBe(400);
    expect(forbiddenDecisionSnapshot.status).toBe(400);
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [123],
    [''],
    ['a'.repeat(1001)],
    ['line one\nline two'],
    ['<b>approve</b>'],
  ])('rejects an invalid optional reason without forwarding it: %p', async (reason) => {
    const response = await forwardQuotationApproval(
      new Request('http://localhost/action', {
        method: 'POST',
        headers: { 'Idempotency-Key': 'key' },
        body: JSON.stringify({
          revisionId: 'revision-2',
          revisionNo: 2,
          revisionSnapshotHash: 'a'.repeat(64),
          reason,
        }),
      }),
      { params: Promise.resolve({ quotationId: 'quotation-1' }) },
      'request',
    );

    expect(response.status).toBe(400);
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it('rejects an idempotency key containing CRLF before forwarding', async () => {
    const request = {
      headers: { get: () => 'key\r\ninjected' },
      json: async () => ({
        revisionId: 'revision-2',
        revisionNo: 2,
        revisionSnapshotHash: 'a'.repeat(64),
      }),
    } as unknown as Request;

    const response = await forwardQuotationApproval(
      request,
      { params: Promise.resolve({ quotationId: 'quotation-1' }) },
      'request',
    );

    expect(response.status).toBe(400);
    expect(apiFetchMock).not.toHaveBeenCalled();
  });
});
