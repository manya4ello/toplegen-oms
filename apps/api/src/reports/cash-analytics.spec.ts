import { Prisma } from '@prisma/client';
import { cashAnalytics, type Debt } from './cash-analytics';
it('keeps overdue debts out of the forward schedule, buckets day 30 and discloses missing rates', () => {
  const entry = {
    companyId: 'a',
    companyName: 'Buyer',
    kind: 'receivable',
    dueDate: '2026-06-01',
    openAmount: new Prisma.Decimal(10),
    currencyCode: 'ILS',
    createdAt: new Date('2026-05-01'),
    events: [],
  } as Debt;
  const rows = [
    entry,
    { ...entry, kind: 'payable', dueDate: '2026-07-01', currencyCode: 'USD' },
    { ...entry, dueDate: '2026-07-07' },
    { ...entry, dueDate: '2026-08-26' },
  ];
  const report = cashAnalytics(rows, '2026-07-01', (c) =>
    c === 'ILS' ? { rate: '1' } : null,
  );
  expect(report.weeks).toHaveLength(8);
  expect(report.weeks[0]).toMatchObject({
    incoming: '10',
    missing: 1,
    net: null,
  });
  expect(report.totals[0]?.values[1]).toBe('10');
  expect(report.totals[0]?.values[0]).toBe('20');
});
