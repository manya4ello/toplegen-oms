import type { TradeFact } from './trade-analytics.service';
import { groupedFacts, sliceFacts } from './analytics-slice';
import {
  comparisonPeriod,
  compareGroups,
  tradeDashboard,
} from './trade-dashboard';
const rows = Array.from(
  { length: 12 },
  (_, i) =>
    ({
      source: 'SO',
      documentId: String(i),
      companyId: String(i),
      company: 'Buyer ' + i,
      date: '2024-02-29',
      currency: 'ILS',
      amount: String(i + 1),
      baseAmount: String(i + 1),
      quantity: null,
      uom: null,
    }) as TradeFact,
);
it('ties the top ten and others to the same supporting documents', () => {
  const dashboard = tradeDashboard(rows);
  expect(dashboard.others).toEqual({ count: 2, amount: '3', undatedSaleDocuments: 0 });
  expect(sliceFacts(rows, { rank: 'others' }).map((r) => r.documentId)).toEqual(
    ['0', '1'],
  );
  expect(dashboard.latest).toBe('2024-02-29');
});
it('compares calendar months across years and leaves incomplete changes unknown', () => {
  expect(comparisonPeriod('2024-02-01', '2024-02-29', 'year')).toEqual({
    from: '2023-02-01',
    to: '2023-02-28',
  });
  const prior = groupedFacts(
    [{ ...rows[0]!, baseAmount: '50', date: '2023-02-01' }],
    'month',
  );
  expect(
    compareGroups(
      groupedFacts(rows, 'month'),
      prior,
      'month',
      '2024-02-01',
      '2023-02-01',
    )[0],
  ).toMatchObject({ previous: '50', amount: '78', delta: '28' });
  expect(
    compareGroups(
      groupedFacts([{ ...rows[0]!, baseAmount: null }], 'month'),
      prior,
      'month',
      '2024-02-01',
      '2023-02-01',
    )[0]?.delta,
  ).toBeNull();
});


it('counts a multiline undated trade once in its group and never calls its creation date the latest source date', () => {
  const trade = { ...rows[0]!, source: 'TRD', date: '2024-03-01', dateSource: 'record_created_at' } as const;
  const summary = tradeDashboard([...rows, trade, trade]);
  expect(summary.months).toEqual(expect.arrayContaining([
    expect.objectContaining({ key: '2024-03', documents: 1, undatedSaleDocuments: 1 }),
  ]));
  expect(summary.latest).toBe('2024-02-29');
});
