import { Prisma } from '@prisma/client';
import { marginAnalytics, type MarginSource } from './margin-analytics';
import type { TradeFact } from './trade-analytics.service';
it('weights the percentage by net revenue, excludes partial margins and conserves allocations', () => {
  const f = (id: string, item: string, v: string) =>
    ({
      source: 'SO',
      companyId: 'c',
      company: 'Example',
      documentId: id,
      productId: item,
      date: '2026-01-01',
      baseAmount: v,
    }) as TradeFact;
  const source = (
    revenue: string,
    margin: string,
    state = 'available',
  ): MarginSource => ({
    state,
    revenue: new Prisma.Decimal(revenue),
    margin: new Prisma.Decimal(margin),
  });
  const result = marginAnalytics(
    [
      f('a', 'x', '80'),
      f('a', 'y', '20'),
      f('b', 'x', '900'),
      f('c', 'z', '40'),
    ],
    new Map([
      ['SO:a', source('100', '50')],
      ['SO:b', source('900', '90')],
      ['SO:c', source('40', '20', 'partial')],
    ]),
    'product',
    20,
  );
  expect(result.months[0]).toMatchObject({
    margin: '140',
    revenue: '1000',
    percent: '14.00',
  });
  expect(result.groups.find((g) => g.key === 'y')?.margin).toBe('10');
  expect(result.coverage).toEqual([
    { state: 'partial', documents: 1, amount: '40', unknown: 0 },
  ]);
});
