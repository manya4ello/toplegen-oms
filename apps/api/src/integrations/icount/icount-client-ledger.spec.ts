import { Prisma } from '@prisma/client';
import { ICountClient } from './icount.client';
import { ICOUNT_LEDGER_LIMITS, ledgerAmount, ledgerHash, newClientLedgerReport, parseClientLedgerReport,
  projectICountClientStatement, sealLedgerSummary, validateClientLedger } from './icount-client-ledger';

const row = (debit: string, credit: string, balance: string, extra: object = {}) => ({
  entry_type: 'movement', entry_date: '2026-10-02', debit_sum: debit, credit_sum: credit, balance, ...extra,
});
const statement = (entries = [row('100', '0', '-100')], extra: object = {}) => ({
  opening_balance: '0', opening_balance_date: '2026-10-01', total_debit: '100', total_credit: '0',
  closing_balance: '-100', closing_balance_date: '2026-10-02', ledger_entries: entries, ...extra,
});
const validate = (raw: unknown) => validateClientLedger(raw, '77', '2026-10-01', '2026-10-31', '2026-11-04T00:00:00.000Z');

describe('external iCount client statement admission', () => {
  it('includes signed invoices, credit/advance/opening/cancellation/manual effects in every-row validation', () => {
    const result = validate(statement([
      row('100', '0', '-120', { entry_type: 'doc', doctype: 'invoice', docnum: 1 }),
      row('0', '30', '-90', { entry_type: 'doc', doctype: 'receipt', docnum: 2 }),
      row('0', '70', '-20', { entry_type: 'doc', doctype: 'receipt', docnum: 3 }),
      row('0', '50', '30', { entry_type: 'open_credit' }),
      row('0', '-30', '0', { entry_type: 'doc', doctype: 'receipt', docnum: 4 }),
      row('0', '100', '100', { entry_type: 'doc', doctype: 'refund', docnum: 5 }),
      row('-25', '0', '125'),
    ], { opening_balance: '-20', total_debit: '75', total_credit: '220', closing_balance: '125' }));
    expect(result.summary).toMatchObject({ outcome: 'matched', entryCount: 7, differenceCount: 0,
      source: { closing: '125' }, computed: { debit: '75', credit: '220', closing: '125' },
      kindCounts: { doc: 5, open_credit: 1, movement: 1 }, polarityEvidence: 'nonzero_rows_validated' });
  });

  it('retains legitimate identical movements and positive opening/empty period without claiming polarity proof', () => {
    const repeated = validate(statement([row('0', '10', '10'), row('0', '10', '20')], { total_debit: '0', total_credit: '20', closing_balance: '20' }));
    expect(repeated.summary).toMatchObject({ outcome: 'matched', entryCount: 2, computed: { closing: '20' } });
    expect(validate(statement([], { opening_balance: '23', total_debit: '0', total_credit: '0', closing_balance: '23', closing_balance_date: '2026-10-01' })).summary)
      .toMatchObject({ outcome: 'matched', entryCount: 0, polarityEvidence: 'none', computed: { closing: '23' } });
  });

  it('does not substitute foreign sums or retain raw descriptions or foreign fields', () => {
    const result = validate(statement([row('100', '0', '-100', { details: 'PRIVATE TEXT', currency_code: 'USD', currency_debit_sum: '1', currency_rate: '100' })]));
    expect(result.summary.computed?.closing).toBe('-100');
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE TEXT|USD|currency_rate|ledger_entries/);
  });

  it('rejects opposite sign and per-row contradictions even when aggregate/closing totals agree', () => {
    expect(validate(statement([row('100', '0', '100')], { closing_balance: '100' })).summary.outcome).toBe('mismatch');
    const broken = validate(statement([row('50', '0', '-20'), row('50', '0', '-100')]));
    expect(broken.summary).toMatchObject({ outcome: 'mismatch', differenceCount: 1, differences: [{ ordinal: 0, field: 'balance', expected: '-50', reported: '-20' }] });
    const many = validate(statement(Array.from({ length: 8 }, () => row('0', '0', '1')), { total_debit: '0', closing_balance: '0' }));
    expect(many.summary).toMatchObject({ outcome: 'mismatch', differenceCount: 8, detailsOmitted: 3 });
    expect(many.summary.differences).toHaveLength(5);
  });

  it.each([
    statement([row('100', '0', '-100', { entry_type: 'unexpected' })]),
    statement([row('100', '0', '-100', { entry_date: '2026-09-30' })]),
    statement([row('100', '0', '-100', { entry_date: '2026-02-31' })]),
    statement([row('100', '0', '-100', { entry_type: 'doc', docnum: 7 })]),
    statement([row('NaN', '0', '-100')]),
    statement([row('0', '0', '0', { entry_date: '2026-10-03' }), row('100', '0', '-100')]),
    statement(Array.from({ length: 2001 }, () => row('0', '0', '0'))),
  ])('fails closed for malformed, out-of-period, out-of-order or oversized source statements', (value) => {
    expect(() => validate(value)).toThrow('ICOUNT_LEDGER_');
  });

  it('uses isolated decimal precision, no global rounding change or unsafe numeric approximation', () => {
    const before = Prisma.Decimal.precision;
    expect(ledgerAmount('123456789012345678901234.123456789012')).toBe('123456789012345678901234.123456789012');
    expect(() => ledgerAmount(1234567890123456)).toThrow('PRECISION');
    expect(() => ledgerAmount('0.0000000000001')).toThrow('PRECISION');
    expect(Prisma.Decimal.precision).toBe(before);
  });

  it('seals/allowlists the persisted summary and projects only the exact caller-selected client/company', () => {
    const summary = validate(statement()).summary;
    summary.mapping = 'mapped'; summary.companyId = 'company-77';
    const report = newClientLedgerReport('2026-10-01', '2026-10-31');
    Object.assign(report, { phase: 'verified', outcome: 'matched', sourceClientCount: 1, attemptedCount: 1,
      notAttemptedCount: 0, clientSetStable: true, entriesValidated: 1, clients: [sealLedgerSummary(summary)] });
    expect(parseClientLedgerReport(report)).not.toBeNull();
    expect(ledgerHash(parseClientLedgerReport(report))).toBe(ledgerHash(report));
    const jsonbOrder = JSON.parse(JSON.stringify(report, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).reverse()) : item));
    expect(ledgerHash(parseClientLedgerReport(jsonbOrder))).toBe(ledgerHash(report));
    const receipt = { status: 'done', startedAt: new Date(), finishedAt: new Date() };
    expect(projectICountClientStatement({ clientLedger: report }, 'company-77', '77', receipt))
      .toMatchObject({ available: true, outcome: 'matched', currencyBasis: 'provider_base', currencyCode: null, source: { closing: '-100' } });
    expect(projectICountClientStatement({ clientLedger: report }, 'other-company', '77', receipt).available).toBe(false);
    expect(projectICountClientStatement({ clientLedger: report }, 'company-77', '78', receipt).available).toBe(false);
    expect(projectICountClientStatement({ clientLedger: report }, 'company-77', '77', { ...receipt, status: 'running' }).outcome).toBe('incomplete');
    expect(projectICountClientStatement({}, 'company-77', '77', receipt)).toMatchObject({ available: false, outcome: 'incomplete', source: null });
    const injected = JSON.parse(JSON.stringify(report)); injected.clients[0].entries = [{ details: 'PRIVATE' }];
    expect(JSON.stringify(parseClientLedgerReport(injected))).not.toContain('PRIVATE');
    injected.clients[0].source.closing = '0';
    expect(parseClientLedgerReport(injected)).toBeNull();
  });
});

describe('bounded official client ledger requests', () => {
  const original = global.fetch;
  const reply = (value: object) => new Response(JSON.stringify(value));
  let fetchMock: jest.Mock;
  const budget = () => ({ deadline: Date.now() + 120_000, requests: 0 });
  beforeEach(() => { fetchMock = jest.fn(); global.fetch = fetchMock; });
  afterEach(() => { global.fetch = original; });

  it('enumerates all IDs without reading contacts/importing CRM, then requests an exact period and client', async () => {
    fetchMock.mockResolvedValueOnce(reply({ status: true, clients_count: 101, clients: Array.from({ length: 100 }, (_, n) => ({ client_id: n + 1 })) }))
      .mockResolvedValueOnce(reply({ status: true, clients_count: 101, clients: [{ client_id: 101 }] }))
      .mockResolvedValueOnce(reply({ status: true, client_ledger: statement() }));
    const api = new ICountClient(), bounds = budget();
    expect(await api.getLedgerClientIds({ cid: 'fixture' }, bounds)).toHaveLength(101);
    await api.getClientLedger({ cid: 'fixture' }, '77', '2026-10-01', '2026-10-31', bounds);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).detail_level).toBe(0);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).offset).toBe(100);
    expect(fetchMock.mock.calls[2][0]).toMatch(/client\/ledger$/);
    expect(JSON.parse(fetchMock.mock.calls[2][1].body))
      .toMatchObject({ client_id: '77', start_date: '2026-10-01', end_date: '2026-10-31' });
  });

  it('rejects page drift, unsupported population size and unknown counts rather than treating them as zero', async () => {
    const api = new ICountClient();
    for (const response of [{ status: true, clients_count: 201, clients: [] }, { status: true, clients_count: null, clients: [] },
      { status: true, clients_count: 2, clients: [{ client_id: 1 }, { client_id: 1 }] }]) {
      fetchMock.mockResolvedValueOnce(reply(response));
      await expect(api.getLedgerClientIds({ cid: 'fixture' }, budget())).rejects.toThrow('ICOUNT_LEDGER_');
    }
  });

  it('caps streamed bytes even without Content-Length and does not send an exhausted/deadline request', async () => {
    const api = new ICountClient();
    fetchMock.mockResolvedValueOnce(new Response('x'.repeat(ICOUNT_LEDGER_LIMITS.responseBytes + 1)));
    await expect(api.getLedgerClientIds({ cid: 'fixture' }, budget())).rejects.toThrow('RESPONSE_LIMIT');
    await expect(api.getLedgerClientIds({ cid: 'fixture' }, { deadline: 1, requests: 0 })).rejects.toThrow('DEADLINE');
    await expect(api.getLedgerClientIds({ cid: 'fixture' }, { ...budget(), requests: 210 })).rejects.toThrow('REQUEST_LIMIT');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
