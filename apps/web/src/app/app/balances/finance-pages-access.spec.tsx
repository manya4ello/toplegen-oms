import { isValidElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ApiError, apiFetch } from '@/lib/api';
import { Error403 } from '@/components/error-page';
import { getServerLocale } from '@/lib/server-locale';
import { dict } from '@/lib/i18n';
import BalancesPage from './page';
import MarginReportPage from '../reports/margin/page';
import ReportsPage from '../reports/page';

jest.mock('next/navigation', () => ({ redirect: jest.fn(), notFound: jest.fn(), useRouter: () => ({ refresh: jest.fn() }) }));
jest.mock('@/lib/api', () => {
  class MockApiError extends Error {
    payload: Record<string, unknown>;
    constructor(message: string, public status: number, payload: Record<string, unknown> = {}) {
      super(message);
      this.payload = payload;
    }
  }
  return { ApiError: MockApiError, apiFetch: jest.fn() };
});
jest.mock('@/lib/session', () => ({ getSessionToken: async () => 'test-session' }));
jest.mock('@/lib/server-locale', () => ({ getServerLocale: jest.fn() }));
jest.mock('@/components/error-page', () => ({ Error403: jest.fn(() => null) }));
jest.mock('@/components/print-button', () => ({ PrintButton: () => null }));

function deniedPermission(tree: unknown): string | undefined {
  expect(isValidElement(tree)).toBe(true);
  const element = tree as ReactElement<{ permission?: string }>;
  expect(element.type).toBe(Error403);
  return element.props.permission;
}

describe('finance pages for someone without the permission', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getServerLocale).mockResolvedValue({ locale: 'en', t: dict.en });
    jest.mocked(apiFetch).mockRejectedValue(new (ApiError as unknown as new (m: string, s: number, p?: object) => Error)(
      'private denial', 403, { missingPermissions: ['tasks.oversee'] },
    ));
  });

  it('shows the balances page as denied and names balances.read, not an empty ledger', async () => {
    const tree = await (BalancesPage as unknown as (props: object) => Promise<unknown>)({ searchParams: Promise.resolve({}) });
    expect(deniedPermission(tree)).toBe('balances.read');
  });

  it('shows the margin report as denied and names pricing.margin.read', async () => {
    const tree = await MarginReportPage({ searchParams: Promise.resolve({}) });
    expect(deniedPermission(tree)).toBe('pricing.margin.read');
  });

  it('shows the management picture as denied and names the permission the server refused', async () => {
    const tree = await ReportsPage({ searchParams: Promise.resolve({}) });
    expect(deniedPermission(tree)).toBe('tasks.oversee');
  });
});

describe('margin report', () => {
  beforeEach(() => {
    jest.mocked(getServerLocale).mockResolvedValue({ locale: 'en', t: dict.en });
  });

  it('traces an order margin to its landed cost and says when a figure was not calculated', async () => {
    jest.mocked(apiFetch).mockResolvedValue({
      filter: {}, avgPlannedMarginPct: 20, avgExpectedMarginPct: 18, avgActualMarginPct: 15, partialCount: 0, unavailableCount: 0,
      generatedAt: '2026-10-01T00:00:00.000Z',
      lines: [{
        orderNo: 'SO-1', customerName: 'Customer One', managerName: 'Owner', confirmedAt: '2026-10-01T00:00:00.000Z',
        plannedMarginPct: 20, expectedMarginPct: 18, actualMarginPct: 15, deviation: -5, calculationState: 'available',
        revenueAmount: '170.00', expectedCostAmount: '100.00', actualCostAmount: '145.00', landedCostAmount: '45.00',
        currencyEffectAmount: null, returnCreditAmount: null, unavailableReasons: [],
      }],
    });

    const html = renderToStaticMarkup(await MarginReportPage({ searchParams: Promise.resolve({}) }));

    expect(html).toContain('SO-1');
    expect(html).toContain('Customer One');
    expect(html).toContain('Landed 45.00');
    expect(html).toContain('FX —');
    expect(html).toContain('15%');
  });
});
