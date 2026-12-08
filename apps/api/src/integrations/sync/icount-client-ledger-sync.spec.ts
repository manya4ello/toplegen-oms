import { collectClientLedger } from './icount-client-ledger-sync';
import { ICOUNT_LEDGER_LIMITS, LedgerClientLimitError, parseClientLedgerReport } from '../icount/icount-client-ledger';

describe('bounded read-only statement collection', () => {
  const ids = (count: number) => Array.from({ length: count }, (_, index) => String(index + 1));
  const emptyStatement = (entries = 0) => ({ opening_balance: '0', opening_balance_date: '2026-10-01', total_debit: '0', total_credit: '0',
    closing_balance: '0', closing_balance_date: entries ? '2026-10-02' : '2026-10-01', ledger_entries: Array.from({ length: entries }, () => ({
      entry_type: 'movement', entry_date: '2026-10-02', debit_sum: '0', credit_sum: '0', balance: '0',
    })) });
  const dependencies = (clients: string[]) => ({
    db: { crmCompany: { findMany: jest.fn().mockResolvedValue(clients.map((id) => ({ id: `company-${id}`, externalId: id, roles: [{ roleType: 'customer' }] }))) },
      fiscalDocument: { findMany: jest.fn().mockResolvedValue([]) } },
    client: { getLedgerClientIds: jest.fn().mockResolvedValue(clients), getClientLedger: jest.fn().mockResolvedValue(emptyStatement()) },
  });
  const collect = (d: ReturnType<typeof dependencies>) => collectClientLedger(d.db as never, d.client as never, { cid: 'synthetic' }, 'tenant', '2026-10-01', '2026-10-31');

  it('rejects an ambiguous customer mapping from a legacy database', async () => {
    const d = dependencies(['88']);
    d.db.crmCompany.findMany.mockResolvedValue(['first', 'second'].map(id => ({
      id, externalId: '88', roles: [{ roleType: 'customer' }],
    })));
    expect(await collect(d)).toMatchObject({ clients: [{ mapping: 'ambiguous', companyId: null, outcome: 'incomplete' }] });
  });

  it('keeps an over-limit source population count explicit without requesting a partial ledger set', async () => {
    const d = dependencies([]); d.client.getLedgerClientIds.mockRejectedValue(new LedgerClientLimitError(201));
    const result = await collect(d);
    expect(result).toMatchObject({ outcome: 'incomplete', sourceClientCount: 201, attemptedCount: 0, notAttemptedCount: 201,
      clients: [], reasons: ['ICOUNT_LEDGER_CLIENT_LIMIT'] });
    expect(d.client.getClientLedger).not.toHaveBeenCalled(); expect(d.db.crmCompany.findMany).not.toHaveBeenCalled();
  });

  it('stops at the total entry profile and retains earlier validated customers with an explicitly unknown final count', async () => {
    const d = dependencies(ids(7)); d.client.getClientLedger.mockResolvedValue(emptyStatement(2000));
    const result = await collect(d);
    expect(result).toMatchObject({ outcome: 'incomplete', entriesValidated: 10000, attemptedCount: 6, notAttemptedCount: 1,
      reasons: ['ICOUNT_LEDGER_RUN_ENTRY_LIMIT'] });
    expect(result.clients[0]).toMatchObject({ outcome: 'matched', entryCount: 2000 });
    expect(result.clients[5]).toMatchObject({ mapping: 'mapped', outcome: 'incomplete', entryCount: null, source: null, computed: null });
    expect(d.client.getClientLedger).toHaveBeenCalledTimes(6);
  });

  it('keeps exact mismatch counts while bounding summary display details and report volume', async () => {
    const d = dependencies(ids(200)), value = emptyStatement(10);
    value.closing_balance = '-99999999999999999999999.123456789012';
    for (const row of value.ledger_entries) row.balance = value.closing_balance;
    d.client.getClientLedger.mockResolvedValue(value);
    const result = await collect(d);
    expect(result.outcome).toBe('mismatch');
    expect(result.clients).toHaveLength(200);
    expect(result.clients.every((summary) => summary.differenceCount === 12 && summary.differenceCount === summary.differences.length + summary.detailsOmitted)).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(ICOUNT_LEDGER_LIMITS.reportBytes);
    result.phase = 'summary_persisted';
    expect(parseClientLedgerReport(result)).not.toBeNull();
  });

  it('retains source totals for a missing document reference rather than excluding its debt', async () => {
    const d = dependencies(['1']); d.client.getClientLedger.mockResolvedValue({ ...emptyStatement(), total_debit: '100', closing_balance: '-100',
      closing_balance_date: '2026-10-02', ledger_entries: [{ entry_type: 'doc', entry_date: '2026-10-02', doctype: 'invoice', docnum: 123,
        debit_sum: '100', credit_sum: '0', balance: '-100' }] });
    const result = await collect(d);
    expect(result).toMatchObject({ outcome: 'incomplete', clients: [{ outcome: 'incomplete', source: { closing: '-100' },
      computed: { closing: '-100' }, documentReferences: { count: 1, uniqueCount: 1, missing: 1 } }] });
    expect(d.db.fiscalDocument.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: 'tenant', provider: 'icount', docNo: { in: ['123'] } } }));
  });

  it('expires a stalled read without resuming later provider requests', async () => {
    jest.useFakeTimers();
    try {
      const d = dependencies(['1']);
      let resume: (value: unknown) => void = () => undefined;
      d.db.crmCompany.findMany.mockImplementation(() => new Promise((resolve) => { resume = resolve; }));
      const pending = collect(d);
      await jest.advanceTimersByTimeAsync(120_001);
      expect(await pending).toMatchObject({ outcome: 'incomplete', attemptedCount: 0, notAttemptedCount: 1, reasons: ['ICOUNT_LEDGER_DEADLINE'] });
      resume([]); await Promise.resolve();
      expect(d.client.getClientLedger).not.toHaveBeenCalled();
    } finally { jest.useRealTimers(); }
  });
});
