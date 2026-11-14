import { icountFinancialState, normalizeICountDocument } from './icount-document';
import { mapICountDocToFiscal } from './icount.mapper';
import { ICountClient } from './icount.client';

const source = (changes: Record<string, unknown> = {}) => ({
  doctype: 'invoice', docnum: 17, dateissued: '2026-10-01', client_id: 7,
  currency_code: 'ILS', totalwithvat: '120.00', totalpaid: '20.00', remainingsum: '100.00',
  is_cancelled: false, ...changes,
});

describe('iCount official document snapshot', () => {
  it('keeps cancellation, partial payment and credit links distinct from closed status', () => {
    expect(icountFinancialState(source({ status: 1 }))).toMatchObject({ cancellation: 'active', payment: 'partial', remainingAmount: '100.00' });
    expect(icountFinancialState(source({ is_cancelled: '1', cancellation_doctype: 'refund', cancellation_docnum: 88 })))
      .toMatchObject({ cancellation: 'cancelled', cancellationDocument: { docType: 'refund', docNo: '88' } });
    expect(icountFinancialState(source({ is_cancellation: true, cancelled_doctype: 'invoice', cancelled_docnum: 17 })))
      .toMatchObject({ cancellation: 'active', cancelledDocument: { docType: 'invoice', docNo: '17' } });
  });

  it('does not infer unknown payment, cancellation or foreign amounts from other fields', () => {
    expect(icountFinancialState({ status: 1 })).toMatchObject({ payment: 'unknown', cancellation: 'unknown', remainingAmount: null });
    expect(icountFinancialState(source({ currency_code: 'USD' }))).toMatchObject({ payment: 'unknown', remainingAmount: null });
    expect(icountFinancialState(source({ totalpaid: '0', remainingsum: '0' })).payment).toBe('unknown');
    expect(icountFinancialState(source({ totalpaid: '120', remainingsum: '0' })).payment).toBe('paid');
    expect(icountFinancialState(source({ totalpaid: '0', remainingsum: '120' })).payment).toBe('unpaid');
  });

  it('uses only document-currency amounts and preserves money without a numeric round trip', () => {
    const normalized = normalizeICountDocument(source({ currency_code: 'USD', totalwithvat_currency: '1234567890123456.78',
      totalpaid_currency: '40.00', remainingsum_currency: '80.00' }));
    expect(normalized.doc_id).toBe('invoice:17');
    expect(mapICountDocToFiscal(normalized, 'fixture').totalAmount.toFixed(2)).toBe('1234567890123456.78');
    expect(icountFinancialState(normalized)).toMatchObject({ remainingAmount: '80.00', paidAmount: '40.00' });
    expect(() => normalizeICountDocument(source({ totalwithvat: 'NaN' }))).toThrow('UNKNOWN_DOCUMENT_TOTAL');
    expect(() => normalizeICountDocument(source({ dateissued: '2026-02-31' }))).toThrow('INVALID_DOCUMENT_DATE');
    expect(() => mapICountDocToFiscal({ ...normalized, total_price: 'n/a' }, 'fixture')).toThrow('UNKNOWN_DOCUMENT_TOTAL');
  });
});

describe('iCount source scan', () => {
  const originalFetch = global.fetch;
  const reply = (body: object) => ({ ok: true, json: async () => body }) as Response;
  let fetchMock: jest.Mock;
  beforeEach(() => { fetchMock = jest.fn(); global.fetch = fetchMock; });
  afterEach(() => { global.fetch = originalFetch; });

  it('fetches every page from doc/search and requests cancellation/payment metadata', async () => {
    fetchMock.mockResolvedValueOnce(reply({ status: true, results_count: 201, results_list: Array.from({ length: 200 }, (_, n) => source({ docnum: n + 1 })) }))
      .mockResolvedValueOnce(reply({ status: true, results_count: 201, results_list: [source({ docnum: 201 })] }));
    const result = await new ICountClient().getDocuments({ cid: 'synthetic', apiToken: 'synthetic' });
    expect(result.docs).toHaveLength(201);
    expect(fetchMock.mock.calls[0][0]).toEqual(expect.stringContaining('/doc/search'));
    const request = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(request.offset).toBe(200);
    expect(request.detail_level).toBe(9);
    expect(request.start_date).toBe('1900-01-01');
    expect(result.scanThroughDate).toBe(request.end_date);
  });

  it('splits an excessive issue-date range rather than silently truncating', async () => {
    fetchMock.mockResolvedValueOnce(reply({ status: false, reason: 'too_many_results' }))
      .mockResolvedValue(reply({ status: true, results_count: 0, results_list: [] }));
    await expect(new ICountClient().getDocuments({ cid: 'synthetic' })).resolves.toMatchObject({ docs: [] });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const a = JSON.parse(fetchMock.mock.calls[1][1].body), b = JSON.parse(fetchMock.mock.calls[2][1].body);
    expect(Date.parse(b.start_date) - Date.parse(a.end_date)).toBe(86400000);
  });

  it('rejects failed, incomplete, repeated or drifting pages instead of reporting zero success', async () => {
    for (const body of [
      { status: false, reason: 'auth_required' },
      { status: true, results_count: 2, results_list: [] },
      { status: true, results_count: 2, results_list: [source(), source()] },
    ]) {
      fetchMock.mockReset().mockResolvedValue(reply(body));
      await expect(new ICountClient().getDocuments({ cid: 'synthetic' })).rejects.toThrow('ICOUNT_');
    }
  });
});
