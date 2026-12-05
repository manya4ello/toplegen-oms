import { customerAnalytics } from './customer-analytics';
import type { TradeFact } from './trade-analytics.service';
it('uses distinct purchase dates, first-ever purchases and complete turnover for concentration', () => {
  const fact = (id: string, date: string, amount: string | null = '1') =>
    ({
      companyId: id,
      company: id,
      date,
      documentId: id + date,
      number: id + date,
      baseAmount: amount,
      amount,
      currency: 'ILS',
      source: 'SO',
      href: '/source',
    }) as TradeFact;
  const rows = [
    fact('repeat', '2025-11-01'),
    fact('repeat', '2026-01-01'),
    fact('repeat', '2026-01-11'),
    fact('repeat', '2026-01-11'),
    fact('new', '2026-06-15', null),
  ];
  const result = customerAnalytics(rows, '2026-06-01', '2026-06-30', 2);
  expect(result.lapsed.map((c) => [c.id, c.priorYearAmount])).toEqual([
    ['repeat', '1'],
  ]);
  expect(result.fresh.map((c) => c.id)).toEqual(['new']);
  expect(result.concentration.top10).toBeNull();
  expect(
    customerAnalytics(rows, '2026-06-01', '2026-06-30', 100).lapsed,
  ).toEqual([]);
});
