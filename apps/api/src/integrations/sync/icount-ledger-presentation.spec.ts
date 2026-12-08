import { Prisma } from '@prisma/client';
import { newClientLedgerReport, sealLedgerSummary, validateClientLedger } from '../icount/icount-client-ledger';
import { presentAdminLedgerLogs } from './icount-ledger-presentation';

function row(ids: string[]) {
  const report = newClientLedgerReport('2026-10-01', '2026-10-31');
  report.clients = ids.map((id) => {
    const { summary } = validateClientLedger({ opening_balance: '0', opening_balance_date: '2026-10-01', total_debit: '0', total_credit: '0', closing_balance: '0',
      closing_balance_date: '2026-10-01', ledger_entries: [] }, id, '2026-10-01', '2026-10-31', '2026-11-04T10:00:00Z');
    summary.companyId = `company-${id}`; summary.mapping = 'mapped'; return sealLedgerSummary(summary);
  });
  Object.assign(report, { phase: 'verified', outcome: 'matched', sourceClientCount: ids.length, attemptedCount: ids.length, notAttemptedCount: 0, clientSetStable: true });
  return { reportJson: { clientLedger: report } as unknown as Prisma.JsonValue };
}

it('limits history labels to one 200-ID batch and marks older unqueried identities explicitly', async () => {
  const ids = Array.from({ length: 200 }, (_, n) => String(n + 1));
  const input = [row(ids), row(['201'])], before = JSON.stringify(input);
  const findMany = jest.fn().mockResolvedValue(ids.map((id) => ({ id: `company-${id}`, externalId: id, displayName: `Customer ${id}` })));
  const output = await presentAdminLedgerLogs({ crmCompany: { findMany } } as never, 'tenant', input);
  expect(findMany).toHaveBeenCalledTimes(1);
  expect(findMany.mock.calls[0][0].where.externalId.in).toHaveLength(200);
  expect(JSON.stringify(output[1])).toContain('not_checked');
  expect(JSON.stringify(output[1])).not.toContain('Customer 201');
  expect(JSON.stringify(input)).toBe(before);
});

it('does not query CRM or echo an unvalidated ledger child', async () => {
  const findMany = jest.fn();
  const output = await presentAdminLedgerLogs({ crmCompany: { findMany } } as never, 'tenant', [{ reportJson: { clientLedger: { clients: [{ private: 'DO NOT ECHO' }] } } }]);
  expect(findMany).not.toHaveBeenCalled();
  expect(output[0].reportJson).toEqual({ clientLedger: null });
});

it('withholds the customer label when a legacy snapshot contains two bindings', async () => {
  const findMany = jest.fn().mockResolvedValue([
    { id: 'company-77', externalId: '77', displayName: 'First' },
    { id: 'other', externalId: '77', displayName: 'Second' },
  ]);
  const [log] = await presentAdminLedgerLogs({ crmCompany: { findMany } } as never, 'tenant', [row(['77'])]);
  expect(log?.reportJson).toMatchObject({ clientLedger: { clients: [
    { presentation: { binding: 'ambiguous', companyId: null, companyDisplayName: null } },
  ] } });
});
