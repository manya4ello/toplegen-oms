import { renderToStaticMarkup } from 'react-dom/server';
import { apiFetch } from '@/lib/api';
import TradeReport from './page';

jest.mock('@/lib/api', () => ({ apiFetch: jest.fn(), ApiError: Error }));
jest.mock('@/lib/session', () => ({ getSessionToken: jest.fn(async () => 'synthetic-fixture') }));
jest.mock('@/lib/server-locale', () => ({ getServerLocale: jest.fn(async () => ({ locale: 'en' })) }));
jest.mock('../trade-trends', () => ({ TradeTrends: () => null }));
jest.mock('../purchase-detail', () => ({ PurchaseDetail: () => null }));

const summary = {
  groups: [], missingDateDocuments: 0, missingRateLines: 1, missingCurrencyLines: 0,
  unknownAmountLines: 1, missingAmountReasons: [{ reason: 'missing_trd_price', lines: 1 }],
  undatedSaleDocuments: 0, unassignedSaleCurrencyDocuments: 0, possibleDuplicateDocuments: 0,
  possibleDuplicateBaseAmount: null, previousPeriod: { from: '2026-11-22', to: '2026-11-28' },
};

it('links the missing price count and renders real rate evidence alongside source records', async () => {
  const report = jest.mocked(apiFetch);
  report.mockReset();
  report.mockImplementation(async (path: string) => {
    if (!path.includes('view=facts')) return summary;
    return {
      ...summary, total: 2,
      rows: [
        {
          date: '2026-11-29', number: 'TRD-FIXTURE-1', href: '/app/trade-records/priced',
          company: 'Synthetic supplier', product: 'Valve', amount: '200', currency: 'EUR', baseAmount: '780',
          rate: '3.9', rateDate: '2026-11-27', rateBasis: 'prior_day', rateSource: 'bank_of_israel',
        },
        {
          date: '2026-11-29', number: 'TRD-FIXTURE-2', href: '/app/trade-records/unpriced',
          company: 'Synthetic supplier', product: 'Stem', amount: null, currency: 'EUR', baseAmount: null,
          rate: null, rateDate: null, amountIssue: 'missing_trd_price',
        },
      ],
    };
  });
  const html = renderToStaticMarkup(await TradeReport({
    params: Promise.resolve({ report: 'purchases' }),
    searchParams: Promise.resolve({ from: '2026-11-29', to: '2026-12-05', group: 'Synthetic supplier' }),
  }));
  expect(html).toContain('coverage=missing_amount&amp;amountIssue=missing_trd_price#facts');
  expect(html).toContain('Last prior rate');
  expect(html).toContain('2026-11-27');
  expect(html).toContain('Bank of Israel (stored date)');
  expect(html).toContain('Direct Trade price missing');
  expect(html).toContain('href="/app/trade-records/unpriced"');
});


it('does not show global issue links inside a selected group or rank with none of those issues', async () => {
  const report = jest.mocked(apiFetch);
  report.mockReset();
  report.mockImplementation(async (path: string) => {
    if (!path.includes('view=facts')) return summary;
    return {
      ...summary, missingRateLines: 0, missingCurrencyLines: 0, unknownAmountLines: 0,
      missingAmountReasons: [], rows: [], total: 0,
    };
  });
  for (const scope of [{ group: 'Synthetic supplier' }, { rank: 'others' }]) {
    const html = renderToStaticMarkup(await TradeReport({
      params: Promise.resolve({ report: 'purchases' }),
      searchParams: Promise.resolve({ from: '2026-11-29', to: '2026-12-05', ...scope }),
    }));
    expect(html).not.toContain('coverage=missing_amount');
    expect(html).not.toContain('coverage=missing_rate');
    const filters = 'group' in scope ? 'group=Synthetic+supplier' : 'rank=others';
    expect(html).toContain('/excel?');
    expect(html).toContain(filters);
    expect(report.mock.calls.some(([path]) => path.includes('view=facts') && path.includes(filters))).toBe(true);
  }
});
