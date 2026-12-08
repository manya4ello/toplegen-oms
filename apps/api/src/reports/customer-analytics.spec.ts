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

function sale(
  companyId: string,
  date: string,
  baseAmount: string | null,
  undated = false,
): TradeFact {
  const documentId = companyId + date;
  return {
    companyId,
    company: companyId,
    date,
    documentId,
    number: documentId,
    baseAmount,
    amount: baseAmount,
    currency: 'ILS',
    source: 'TRD',
    href: '/source/' + documentId,
    ...(undated ? { dateSource: 'record_created_at' } : {}),
  } as TradeFact;
}

it('uses actual purchase dates for frequency and follow-up while keeping fallback amounts in turnover', () => {
  const first = sale('repeat', '2026-01-01', '10');
  const actualNext = sale('repeat', '2026-01-11', '10');
  const undated = sale('repeat', '2026-01-05', '50', true);
  const rows = [first, undated, actualNext];
  const result = customerAnalytics(rows, '2026-01-01', '2026-01-25', 2);
  expect(result.lapsed).toEqual([]);
  expect(result.fresh).toEqual([
    expect.objectContaining({
      id: 'repeat',
      first: '2026-01-01',
      last: '2026-01-11',
      averageDays: 10,
      firstHref: first.href,
    }),
  ]);
  expect(result.undatedSaleDocuments).toBe(1);
  expect(result.concentration.top10).toBe('100.00');
  expect(
    customerAnalytics(rows, '2026-01-06', '2026-01-25', 2).undatedSaleDocuments,
  ).toBe(0);

  const { dateSource: _dateSource, ...confirmed } = undated;
  const confirmedResult = customerAnalytics(
    [first, confirmed, actualNext],
    '2026-01-01',
    '2026-01-25',
    2,
  );
  expect(confirmedResult.undatedSaleDocuments).toBe(0);
  expect(confirmedResult.lapsed).toEqual([
    expect.objectContaining({ id: 'repeat', averageDays: 5 }),
  ]);

  const surrounding = customerAnalytics(
    [
      sale('repeat', '2025-12-30', '23', true),
      ...rows,
      sale('repeat', '2026-01-30', '34', true),
    ],
    '2026-01-01',
    '2026-02-01',
    2,
  );
  expect(surrounding.fresh).toEqual([
    expect.objectContaining({ id: 'repeat', first: '2026-01-01' }),
  ]);
  expect(surrounding.lapsed).toEqual([
    expect.objectContaining({
      id: 'repeat',
      last: '2026-01-11',
      averageDays: 10,
      priorYearAmount: '23',
    }),
  ]);
  expect(surrounding.undatedSaleDocuments).toBe(2);
});

it('keeps all-undated customers out of recency and keeps dated evidence with unknown amounts', () => {
  const onlyUndated = sale('undated only', '2026-01-05', '75', true);
  const dateOnly = sale('date only', '2026-01-08', null);
  const turnover = customerAnalytics(
    [onlyUndated],
    '2026-01-01',
    '2026-01-25',
    2,
  );
  expect(turnover).toMatchObject({
    fresh: [],
    lapsed: [],
    undatedSaleDocuments: 1,
    concentration: { top10: '100.00' },
    months: [{ month: '2026-01', top10: '100.00' }],
  });
  const mixed = customerAnalytics(
    [onlyUndated, dateOnly],
    '2026-01-01',
    '2026-01-25',
    2,
  );
  expect(mixed.fresh).toEqual([
    expect.objectContaining({
      id: 'date only',
      first: dateOnly.date,
      averageDays: null,
    }),
  ]);
  expect(mixed.lapsed).toEqual([]);
  expect(mixed.concentration.top10).toBeNull();
  expect(mixed.undatedSaleDocuments).toBe(1);
});
