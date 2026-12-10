const apiFetchMock = jest.fn();
const cookieGetMock = jest.fn();
const revalidatePathMock = jest.fn();
jest.mock('next/cache', () => ({ revalidatePath: revalidatePathMock }));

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

import { ApiError } from '@/lib/api';
import { forwardQuotationLines } from './quotation-lines-route';

const quotationId = '10000000-0000-4000-8000-000000000001';
const revisionId = `${quotationId}-r2`;
const baseSnapshotHash = 'a'.repeat(64);
const context = { params: Promise.resolve({ quotationId }) };

function command(rows: unknown[]) {
  return { revisionId, revisionNo: 2, baseSnapshotHash, rows };
}

describe('quotation lines strict BFF', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    apiFetchMock.mockReset();
    cookieGetMock.mockReturnValue({ value: 'session-token' });
  });

  it('forwards only the normalized product and structural row union', async () => {
    apiFetchMock.mockResolvedValue({ currentRevision: { layoutRows: [] } });
    const rows = [
      {
        type: 'product',
        lineId: 'qt-legacy-line-1',
        productId: '21000000-0000-4000-8000-000000000001',
        requestedText: ' Insert ',
        quantity: 2,
        uom: ' pcs ',
      },
      {
        type: 'section',
        id: '30000000-0000-4000-8000-000000000001',
        text: ' Cutting ',
      },
      { type: 'note', text: ' Lead time ' },
    ];
    const response = await forwardQuotationLines(
      new Request(`http://localhost/api/quotations/${quotationId}/lines`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'Idempotency-Key': 'save-key' },
        body: JSON.stringify(command(rows)),
      }),
      context,
    );

    expect(response.status).toBe(200);
    expect(revalidatePathMock).toHaveBeenCalledWith(`/app/quotations/${quotationId}`);
    expect(apiFetchMock).toHaveBeenCalledWith(
      `/quotations/${quotationId}/rows`,
      expect.objectContaining({
        method: 'PATCH',
        headers: {
          Authorization: 'Bearer session-token',
          'Idempotency-Key': 'save-key',
        },
        body: JSON.stringify({
          revisionId,
          revisionNo: 2,
          baseSnapshotHash,
          rows: [
            { ...rows[0], requestedText: 'Insert', uom: 'pcs' },
            { ...rows[1], text: 'Cutting' },
            { ...rows[2], text: 'Lead time' },
          ],
        }),
      }),
    );
  });

  it('forwards an explicitly unknown product quantity unchanged', async () => {
    apiFetchMock.mockResolvedValue({});
    const body = command([{ type: 'product', lineId: 'qt-1', requestedText: 'Insert', quantity: null, uom: 'pcs' }]);
    const response = await forwardQuotationLines(new Request('http://localhost/api/quotations/qt/lines', {
      method: 'PATCH', headers: { 'Idempotency-Key': 'quantity-key' }, body: JSON.stringify(body),
    }), context);
    expect(response.status).toBe(200);
    expect(apiFetchMock).toHaveBeenCalledWith(`/quotations/${quotationId}/rows`, expect.objectContaining({
      body: JSON.stringify(body),
    }));
  });

  it.each([
    ...[null, [], {}, { unitPrice: 0, reason: 'A' }, { unitPrice: 1.001, reason: 'A' },
      { unitPrice: '10', reason: 'A' }, { unitPrice: 10, reason: '' },
      { unitPrice: 10, reason: 'A'.repeat(501) }, { unitPrice: 10, reason: '<b>' },
      { unitPrice: 10, reason: 'A', actor: 'caller' }].map(priceOverride =>
      command([{ type: 'product', lineId: 'qt-1', requestedText: 'A', quantity: 1, uom: 'pcs', priceOverride }])),
    command([{ type: 'product', requestedText: 'A', quantity: 0, uom: 'pcs' }]),
    command([{ type: 'product', lineId: 'client:1', requestedText: 'A', quantity: 1, uom: 'pcs' }]),
    command([{ type: 'product', productId: 'not-a-uuid', requestedText: 'A', quantity: 1, uom: 'pcs' }]),
    command([{ type: 'product', productName: 'Caller value', requestedText: 'A', quantity: 1, uom: 'pcs' }]),
    command([{ type: 'product', unitPrice: 10, requestedText: 'A', quantity: 1, uom: 'pcs' }]),
    command([{ type: 'section', text: '' }]),
    command([{ type: 'section', text: 'Heading only' }]),
    command([{ type: 'note', text: 'A', unknown: true }]),
    command([
      { type: 'product', lineId: 'qt-1', requestedText: 'A', quantity: 1, uom: 'pcs' },
      { type: 'product', lineId: 'qt-1', requestedText: 'B', quantity: 1, uom: 'pcs' },
    ]),
    command([
      { type: 'section', id: '30000000-0000-4000-8000-000000000001', text: 'A' },
      { type: 'note', id: '30000000-0000-4000-8000-000000000001', text: 'B' },
      { type: 'product', requestedText: 'C', quantity: 1, uom: 'pcs' },
    ]),
    command([{ type: 'product', requestedText: 'A\nB', quantity: 1, uom: 'pcs' }]),
    command([{ type: 'product', requestedText: '<script>', quantity: 1, uom: 'pcs' }]),
    command([{ type: 'section', text: '<b>Heading</b>' }, { type: 'product', requestedText: 'A', quantity: 1, uom: 'pcs' }]),
    command([{ type: 'product', requestedText: 'A'.repeat(2001), quantity: 1, uom: 'pcs' }]),
    command([{ type: 'product', requestedText: 'A', quantity: 1, uom: 'u'.repeat(33) }]),
    command([{ type: 'section', text: 'S'.repeat(301) }, { type: 'product', requestedText: 'A', quantity: 1, uom: 'pcs' }]),
    command([{ type: 'note', text: 'N'.repeat(2001) }, { type: 'product', requestedText: 'A', quantity: 1, uom: 'pcs' }]),
    command([{ type: 'product', requestedText: 'A', quantity: 1.1234567, uom: 'pcs' }]),
    { lines: [] },
  ])('rejects malformed or non-contract payload %#', async (body) => {
    const response = await forwardQuotationLines(
      new Request(`http://localhost/api/quotations/${quotationId}/lines`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'Idempotency-Key': 'save-key' },
        body: JSON.stringify(body),
      }),
      context,
    );

    expect(response.status).toBe(400);
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it('forwards a validated price override with its normalized reason and exact revision', async () => {
    apiFetchMock.mockResolvedValue({});
    const row = { type: 'product', lineId: 'qt-1', requestedText: 'A', quantity: 2, uom: 'pcs',
      priceOverride: { unitPrice: 123.45, reason: ' Revised sheet ' } };
    const response = await forwardQuotationLines(new Request('http://localhost/api/quotations/qt/lines', {
      method: 'PATCH', headers: { 'Idempotency-Key': 'price-key' },
      body: JSON.stringify(command([row])),
    }), context);
    expect(response.status).toBe(200);
    expect(apiFetchMock).toHaveBeenCalledWith(`/quotations/${quotationId}/rows`, expect.objectContaining({
      body: JSON.stringify(command([{ ...row, priceOverride: { unitPrice: 123.45, reason: 'Revised sheet' } }])),
      headers: { Authorization: 'Bearer session-token', 'Idempotency-Key': 'price-key' },
    }));
  });

  it('propagates the backend status and awarded-line error payload unchanged', async () => {
    const payload = {
      statusCode: 409,
      code: 'AWARDED_LINE_IMMUTABLE',
      message: 'Awarded quotation line cannot be removed',
      lineId: '20000000-0000-4000-8000-000000000001',
    };
    apiFetchMock.mockRejectedValue(new ApiError(payload.message, 409, payload));

    const response = await forwardQuotationLines(
      new Request(`http://localhost/api/quotations/${quotationId}/lines`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'Idempotency-Key': 'save-key' },
        body: JSON.stringify(command([
          { type: 'product', requestedText: 'A', quantity: 1, uom: 'pcs' },
        ])),
      }),
      context,
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual(payload);
  });

  it('requires a stable idempotency key and exact revision snapshot', async () => {
    const missingKey = await forwardQuotationLines(
      new Request(`http://localhost/api/quotations/${quotationId}/lines`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(command([
          { type: 'product', requestedText: 'A', quantity: 1, uom: 'pcs' },
        ])),
      }),
      context,
    );
    const staleShape = await forwardQuotationLines(
      new Request(`http://localhost/api/quotations/${quotationId}/lines`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'Idempotency-Key': 'save-key' },
        body: JSON.stringify({ ...command([]), baseSnapshotHash: 'short' }),
      }),
      context,
    );

    expect(missingKey.status).toBe(400);
    expect(staleShape.status).toBe(400);
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it('rejects an oversized body before parsing or forwarding it', async () => {
    const response = await forwardQuotationLines(
      new Request(`http://localhost/api/quotations/${quotationId}/lines`, {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          'content-length': String(1024 * 1024 + 1),
          'Idempotency-Key': 'save-key',
        },
        body: JSON.stringify(command([
          { type: 'product', requestedText: 'A', quantity: 1, uom: 'pcs' },
        ])),
      }),
      context,
    );

    expect(response.status).toBe(413);
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it('accepts the agreed 1000-row, 2000-character, 32-character boundaries', async () => {
    apiFetchMock.mockResolvedValue({ currentRevision: { layoutRows: [] } });
    const rows = Array.from({ length: 1000 }, (_, index) => ({
      type: 'product',
      requestedText: index === 0 ? 'A'.repeat(2000) : `Item ${index}`,
      quantity: 1,
      uom: index === 0 ? 'u'.repeat(32) : 'pcs',
    }));
    const response = await forwardQuotationLines(
      new Request(`http://localhost/api/quotations/${quotationId}/lines`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'Idempotency-Key': 'boundary-key' },
        body: JSON.stringify(command(rows)),
      }),
      context,
    );

    expect(response.status).toBe(200);
    expect(apiFetchMock).toHaveBeenCalledWith(
      `/quotations/${quotationId}/rows`,
      expect.objectContaining({ body: expect.stringContaining('A'.repeat(2000)) }),
    );
  });

  it.each([401, 403, 409, 422])('passes through backend %s payloads', async (status) => {
    const payload = { statusCode: status, code: `ERROR_${status}`, message: `Backend ${status}` };
    apiFetchMock.mockRejectedValue(new ApiError(payload.message, status, payload));

    const response = await forwardQuotationLines(
      new Request(`http://localhost/api/quotations/${quotationId}/lines`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'Idempotency-Key': 'save-key' },
        body: JSON.stringify(command([
          { type: 'product', requestedText: 'A', quantity: 1, uom: 'pcs' },
        ])),
      }),
      context,
    );

    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toEqual(payload);
  });
});
