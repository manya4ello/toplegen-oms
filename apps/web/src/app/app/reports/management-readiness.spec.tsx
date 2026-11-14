import { renderToStaticMarkup } from 'react-dom/server';
import type {
  ManagementLineage,
  ManagementPicture,
} from '@/lib/domain';
import ReportsPage from './page';
import { Lineage } from './management-lineage';
import { MANAGEMENT_COPY } from './management-copy';
import ApReportPage from './ap/page';
import SalesReportPage from './sales/page';
import {
  ManagementReadiness,
  managementSourceLabel,
  reportRefreshHref,
} from './management-readiness';

jest.mock('next/navigation', () => ({ redirect: jest.fn() }));

jest.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error {},
  apiFetch: jest.fn(),
}));

jest.mock('@/lib/server-locale', () => ({
  getServerLocale: jest.fn(),
}));

jest.mock('@/lib/session', () => ({
  getSessionToken: jest.fn(),
}));

import { apiFetch } from '@/lib/api';
import { getServerLocale } from '@/lib/server-locale';
import { getSessionToken } from '@/lib/session';

const lineage = (
  state: ManagementLineage['state'],
  options: { stale?: boolean; freshnessAt?: string | null; source?: string; sourceCode?: string } = {},
): ManagementLineage => ({
  state,
  generatedAt: '2026-09-04T07:00:00.000Z',
  freshnessAt: options.freshnessAt ?? '2026-09-04T06:00:00.000Z',
  stale: options.stale ?? false,
  unavailableReasons: state === 'unavailable' ? ['database_unavailable'] : [],
  sources: [
    {
      code: options.sourceCode ?? 'fixture',
      label: options.source ?? 'Fixture source',
      drilldownHref: '/app/fixture',
    },
  ],
});

const reportsFixture: ManagementPicture = {
  filter: {},
  generatedAt: '2026-09-04T07:00:00.000Z',
  openWork: {
    lineage: lineage('available'),
    total: 2,
    limit: 25,
    offset: 0,
    summary: {
      total: 2,
      open: 2,
      waiting: 0,
      overdue: 0,
      stale: 0,
      exceptions: 1,
      uncontrolled: 0,
    },
    items: [],
  },
  orderIntake: {
    lineage: lineage('available'),
    count: 0,
    nativeTotals: [],
    baseCurrencyCode: 'USD',
    baseRevenueAmount: null,
    avgPlannedMarginPct: null,
    avgExpectedMarginPct: null,
    avgActualMarginPct: null,
  },
  unshippedPortfolio: {
    lineage: lineage('available'),
    total: 0,
    overdueCount: 0,
    limit: 25,
    offset: 0,
    nativeTotals: [],
    items: [],
  },
  workingCapital: {
    lineage: lineage('available'),
    stages: [],
  },
  receivables: {
    lineage: lineage('available'),
    nativeTotals: [],
    overdueNativeTotals: [],
    items: [],
  },
  vatRecovery: {
    lineage: lineage('available'),
    enabled: false,
    stages: [],
  },
  liquidity: {
    lineage: lineage('unavailable', { sourceCode: 'liquidity_snapshots', source: 'Bank and cash snapshots' }),
    state: 'unavailable',
    baseCurrencyCode: 'USD',
    totalBaseAmount: null,
    accounts: [],
  },
  margin: {
    lineage: lineage('available'),
    avgPlannedMarginPct: null,
    avgExpectedMarginPct: null,
    avgActualMarginPct: null,
    partialCount: 0,
    unavailableCount: 0,
    ordersCount: 0,
  },
  interventions: {
    lineage: lineage('available'),
    total: 0,
    byCause: [],
    evidence: [],
  },
  measurement: {
    lineage: lineage('available', {
      sourceCode: 'capture_metrics',
      source: 'Reproducible capture and control metrics',
    }),
    window: { from: '2026-09-01', to: '2026-09-04' },
    metrics: [],
    managementPictureReadiness: {
      state: 'partial',
      value: 0.8889,
      availableSections: 8,
      requiredSections: 9,
      unavailableSections: ['liquidity'],
    },
  },
};

describe('ManagementReadiness', () => {
  beforeEach(() => {
    jest.mocked(getSessionToken).mockResolvedValue('test-session-token');
    jest.mocked(getServerLocale).mockResolvedValue({ locale: 'en', t: {} as never });
    jest.mocked(apiFetch).mockResolvedValue(reportsFixture);
  });

  it.each([
    ['ru', 'tasks', 'Контролируемые задачи'],
    ['ru', 'capture_metrics', 'Воспроизводимые метрики фиксации и контроля'],
    ['en', 'tasks', 'Controlled tasks'],
    ['en', 'capture_metrics', 'Reproducible capture and control metrics'],
    ['he', 'tasks', 'משימות מבוקרות'],
    ['he', 'capture_metrics', 'מדדי קליטה ובקרה הניתנים לשחזור'],
  ] as const)('localizes known and unknown management sources in %s (%s)', (locale, code, expected) => {
    expect(managementSourceLabel({
      code,
      label: 'Backend task source',
      drilldownHref: '/app/tasks',
    }, locale)).toBe(expected);
    expect(managementSourceLabel({
      code: 'future_source',
      label: 'Unknown API source',
      drilldownHref: '/app/future-source',
    }, locale)).toBe('Unknown API source');
  });

  it.each([
    ['ru', 'Воспроизводимые метрики фиксации и контроля', 'Reproducible capture and control metrics'],
    ['he', 'מדדי קליטה ובקרה הניתנים לשחזור', 'Reproducible capture and control metrics'],
  ] as const)('renders expanded Lineage sources in %s without backend English leakage', (locale, expected, leaked) => {
    const value = lineage('unavailable', {
      sourceCode: 'capture_metrics',
      source: leaked,
    });
    value.sources.push({
      code: 'future_source',
      label: 'Unknown API source',
      drilldownHref: '/app/future-source',
    });

    const html = renderToStaticMarkup(
      <Lineage
        value={value}
        copy={MANAGEMENT_COPY[locale]}
        locale={locale}
      />,
    );

    expect(html).toContain('<details');
    expect(html).toContain(expected);
    expect(html).not.toContain(leaked);
    expect(html).toContain('Unknown API source');
  });

  it('renders stale Lineage freshness metadata and source timestamp', () => {
    const html = renderToStaticMarkup(
      <Lineage
        value={lineage('partial', {
          stale: true,
          freshnessAt: '2026-09-01T05:30:00.000Z',
          sourceCode: 'capture_metrics',
          source: 'Reproducible capture and control metrics',
        })}
        copy={MANAGEMENT_COPY.en}
        locale="en"
      />,
    );

    expect(html).toContain('stale');
    expect(html).toContain('Source data from');
    expect(html).toContain('9/1/2026');
    expect(html).toContain('Reproducible capture and control metrics');
  });

  it('renders Reports readiness, refresh filters, and visible counter hints from a server fixture', async () => {
    const element = await ReportsPage({
      searchParams: Promise.resolve({
        dateFrom: '2026-09-01',
        dateTo: '2026-09-04',
        exception: 'true',
      }),
    });
    const html = renderToStaticMarkup(element);

    expect(html).toContain('89%');
    expect(html).toContain('Sections contributing: 8 / 9');
    expect(html).toContain(
      'href="/app/reports?dateFrom=2026-09-01&amp;dateTo=2026-09-04&amp;exception=true"',
    );
    expect(html).toMatch(/<p[^>]*>All active company tasks\./);
    expect(html).toMatch(/<p[^>]*>A subset of the same queue:/);
    expect(apiFetch).toHaveBeenCalledWith(
      '/reports/management-picture?dateFrom=2026-09-01&dateTo=2026-09-04&exception=true',
      expect.objectContaining({
        headers: { Authorization: 'Bearer test-session-token' },
      }),
    );
  });

  it('preserves report filters when the reader refreshes the picture', () => {
    expect(reportRefreshHref(new URLSearchParams('dateFrom=2026-09-01&exception=true'))).toBe(
      '/app/reports?dateFrom=2026-09-01&exception=true',
    );
    expect(reportRefreshHref(new URLSearchParams())).toBe('/app/reports');
  });

  it('explains the readiness numerator, denominator, unavailable sources, and stale timestamps', () => {
    const html = renderToStaticMarkup(
      <ManagementReadiness
        readiness={{
          state: 'partial',
          value: 0.7778,
          availableSections: 7,
          requiredSections: 9,
          unavailableSections: ['liquidity', 'unshipped_portfolio'],
        }}
        sections={[
          { code: 'open_work', label: 'Open work', lineage: lineage('available') },
          {
            code: 'unshipped_portfolio',
            label: 'Unshipped portfolio',
            lineage: lineage('unavailable', { source: 'Sales orders' }),
          },
          {
            code: 'liquidity',
            label: 'Liquidity',
            lineage: lineage('unavailable', {
              stale: true,
              freshnessAt: '2026-09-01T05:30:00.000Z',
              source: 'Bank snapshots',
            }),
          },
        ]}
        locale="en"
        copy={{
          readiness: 'Picture readiness',
          contributingSections: 'Sections contributing',
          attentionSources: 'Sources requiring attention',
          readinessBreakdown: 'How readiness is counted',
          notCounted: 'not counted',
          staleButCounted: 'stale, still counted',
          notCountedSummary: 'sections not counted',
          stale: 'stale',
          unavailable: 'unavailable',
          partial: 'partial',
          available: 'available',
          sourceUpdated: 'Source data from',
        }}
      />,
    );

    expect(html).toContain('78%');
    expect(html).toContain('Sections contributing: 7 / 9');
    expect(html).toContain('Unshipped portfolio');
    expect(html).toContain('Sales orders');
    expect(html).toContain('Liquidity');
    expect(html).toContain('Bank snapshots');
    expect(html).toContain('unavailable');
    expect(html).toContain('stale');
    expect(html).toContain('Source data from');
    expect(html).toContain('9/1/2026');

    // The percentage is answerable, not just displayed: the breakdown opens,
    // lists every section rather than only the troubled ones, and says which
    // ones did not count — so 7 / 9 can be checked against what is on screen.
    expect(html).toContain('<details');
    expect(html).toContain('How readiness is counted');
    expect(html).toContain('Open work');
    expect(html).toContain('not counted');
    expect(html).toContain('2 sections not counted');
  });

  it('says nothing is uncounted when every section is available and fresh', () => {
    const html = renderToStaticMarkup(
      <ManagementReadiness
        readiness={{
          state: 'available',
          value: 1,
          availableSections: 1,
          requiredSections: 1,
          unavailableSections: [],
        }}
        sections={[
          { code: 'open_work', label: 'Open work', lineage: lineage('available') },
        ]}
        locale="en"
        copy={{
          readiness: 'Picture readiness',
          contributingSections: 'Sections contributing',
          attentionSources: 'Sources requiring attention',
          readinessBreakdown: 'How readiness is counted',
          notCounted: 'not counted',
          staleButCounted: 'stale, still counted',
          notCountedSummary: 'sections not counted',
          stale: 'stale',
          unavailable: 'unavailable',
          partial: 'partial',
          available: 'available',
          sourceUpdated: 'Source data from',
        }}
      />,
    );

    expect(html).toContain('Sections contributing: 1 / 1');
    // The breakdown is always available, but with nothing to explain away it
    // must not imply a shortfall. Asserting the absence of the old heading
    // would pass for free now that the heading is gone from the component.
    expect(html).not.toContain('sections not counted');
    expect(html).not.toContain('not counted');
  });

  it('renders known readiness sources in Russian instead of leaking backend English', () => {
    const html = renderToStaticMarkup(
      <ManagementReadiness
        readiness={{ state: 'partial', value: 0, availableSections: 0, requiredSections: 1, unavailableSections: ['open_work'] }}
        sections={[{
          code: 'open_work',
          label: 'Открытая работа',
          lineage: lineage('unavailable', {
            sourceCode: 'tasks',
            source: 'Controlled task authority',
          }),
        }]}
        locale="ru"
        copy={{
          readiness: 'Готовность картины', contributingSections: 'Учитываются разделы',
          attentionSources: 'Источники, требующие внимания', sourceUpdated: 'Данные источника от',
          readinessBreakdown: 'Как считается готовность',
          notCounted: 'не учитывается',
          staleButCounted: 'устарело, но учитывается',
          notCountedSummary: 'разделов не учтено',
          stale: 'устарело', unavailable: 'недоступно', partial: 'частично', available: 'доступно',
        }}
      />,
    );

    expect(html).toContain('Контролируемые задачи');
    expect(html).not.toContain('Controlled task authority');
  });

  it('renders known readiness sources in Hebrew instead of leaking backend English', () => {
    const html = renderToStaticMarkup(
      <ManagementReadiness
        readiness={{ state: 'partial', value: 0, availableSections: 0, requiredSections: 1, unavailableSections: ['liquidity'] }}
        sections={[{
          code: 'liquidity',
          label: 'נזילות',
          lineage: lineage('unavailable', {
            sourceCode: 'liquidity_snapshots',
            source: 'Manual or external bank/cash snapshots',
          }),
        }]}
        locale="he"
        copy={{
          readiness: 'מוכנות התמונה', contributingSections: 'חלקים שנכללו',
          attentionSources: 'מקורות הדורשים תשומת לב', sourceUpdated: 'נתוני המקור מתאריך',
          readinessBreakdown: 'כיצד מחושבת המוכנות',
          notCounted: 'לא נכלל',
          staleButCounted: 'מיושן, אך נכלל',
          notCountedSummary: 'חלקים שלא נכללו',
          stale: 'מיושן', unavailable: 'לא זמין', partial: 'חלקי', available: 'זמין',
        }}
      />,
    );

    expect(html).toContain('תמונות מצב של חשבונות בנק וקופה');
    expect(html).not.toContain('Manual or external bank/cash snapshots');
  });

  it.each([
    ['ru', 'Сформировано', 'Свежесть среза', 'Все открытые обязательства', 'недоступно'],
    ['en', 'Generated', 'Snapshot freshness', 'All open obligations', 'unavailable'],
    ['he', 'נוצר', 'עדכניות תמונת המצב', 'כל ההתחייבויות הפתוחות', 'לא זמין'],
  ] as const)('gives AP the shared metadata and KPI chrome in %s', async (locale, generated, freshness, period, unavailable) => {
    jest.mocked(getServerLocale).mockResolvedValue({ locale, t: {} as never });
    jest.mocked(apiFetch).mockResolvedValueOnce({
      filter: {},
      lines: [{
        companyName: 'Supplier Ltd',
        totalOwed: '1200.00',
        overdueAmount: '300.00',
        oldestDueDate: '2026-09-01',
        currencyCode: 'USD',
      }, {
        companyName: 'Supplier Ltd',
        totalOwed: '500.00',
        overdueAmount: '0.00',
        oldestDueDate: '2026-09-02',
        currencyCode: 'EUR',
      }],
      generatedAt: '2026-09-04T07:00:00.000Z',
    });

    const html = renderToStaticMarkup(
      await ApReportPage({ searchParams: Promise.resolve({}) }),
    );

    expect(html).toContain(generated);
    expect(html).toContain(freshness);
    expect(html).toContain(unavailable);
    expect(html).toContain(period);
    expect(html).toContain(locale === 'en' ? 'Total owed' : locale === 'ru' ? 'Всего к оплате' : 'סה״כ לתשלום');
    expect(html).toContain('Supplier Ltd');
    const counterpartyLabel = locale === 'en'
      ? 'Supplier companies'
      : locale === 'ru'
        ? 'Компании-поставщики'
        : 'חברות ספקים';
    const counterpartyKpi = html.slice(html.indexOf(counterpartyLabel), html.indexOf(counterpartyLabel) + 250);
    expect(counterpartyKpi).toContain('>1</p>');
    expect(html).not.toContain('No open payables match');
  });

  it.each([
    ['ru', 'Сформировано', 'Свежесть среза', 'Все даты', 'Подтверждён', 'недоступно'],
    ['en', 'Generated', 'Snapshot freshness', 'All dates', 'Confirmed', 'unavailable'],
    ['he', 'נוצר', 'עדכניות תמונת המצב', 'כל התאריכים', 'אושרה', 'לא זמין'],
  ] as const)('gives Sales the shared metadata and KPI chrome in %s', async (locale, generated, freshness, period, status, unavailable) => {
    jest.mocked(getServerLocale).mockResolvedValue({ locale, t: {} as never });
    jest.mocked(apiFetch).mockResolvedValueOnce({
      filter: {},
      lines: [{
        orderNo: 'SO-42',
        customerName: 'Customer Ltd',
        managerName: 'Manager',
        confirmedAt: '2026-09-03T07:00:00.000Z',
        totalAmount: '1000.00',
        currencyCode: 'USD',
        status: 'confirmed',
      }],
      totals: { USD: '1000.00' },
      generatedAt: '2026-09-04T07:00:00.000Z',
    });

    const html = renderToStaticMarkup(
      await SalesReportPage({ searchParams: Promise.resolve({}) }),
    );

    expect(html).toContain(generated);
    expect(html).toContain(freshness);
    expect(html).toContain(unavailable);
    expect(html).toContain(period);
    expect(html).toContain(status);
    expect(html).toContain('SO-42');
    expect(html).not.toContain('No orders match');
  });

  it.each([
    ['ap', ApReportPage, 'No open payables match'],
    ['sales', SalesReportPage, 'No orders match'],
  ] as const)('renders an explicit %s error instead of an empty-data state', async (_kind, Page, emptyCopy) => {
    jest.mocked(getServerLocale).mockResolvedValue({ locale: 'en', t: {} as never });
    jest.mocked(apiFetch).mockRejectedValueOnce(new Error('transport failure'));

    const html = renderToStaticMarkup(
      await Page({ searchParams: Promise.resolve({}) }),
    );

    expect(html).toContain('role="alert"');
    expect(html).toContain('Couldn’t load the report');
    expect(html).not.toContain(emptyCopy);
    expect(html).not.toContain('No rows');
  });

  it('keeps the complete Open Work next action visible and marks an absent Due explicitly', async () => {
    const nextAction = 'Review supplier quote terms before committing the purchase plan.';
    jest.mocked(getServerLocale).mockResolvedValue({ locale: 'en', t: {} as never });
    jest.mocked(apiFetch).mockResolvedValueOnce({
      ...reportsFixture,
      openWork: {
        ...reportsFixture.openWork,
        total: 1,
        summary: { ...reportsFixture.openWork.summary, total: 1 },
        items: [{
          id: 'task-next-action',
          taskNo: 'TASK-42',
          title: 'Supplier review',
          status: 'open',
          priority: 'high',
          processKey: 'procurement',
          responsibleRoleCode: 'purchaser',
          assigneeName: 'Buyer',
          waitingPartyType: null,
          waitingPartyName: null,
          waitingReason: null,
          dueDate: null,
          isOverdue: false,
          isException: false,
          exceptionReason: null,
          nextAction,
          companyName: 'Customer Ltd',
        }],
      },
    });

    const html = renderToStaticMarkup(
      await ReportsPage({ searchParams: Promise.resolve({}) }),
    );

    expect(html).toContain(nextAction);
    expect(html).toContain('min-w-[20rem] max-w-none');
    expect(html).toMatch(/<td[^>]*tnum[^>]*>—<\/td>/);
  });

  it('keeps live Unshipped rows available while showing stale source freshness', async () => {
    jest.mocked(getServerLocale).mockResolvedValue({ locale: 'en', t: {} as never });
    jest.mocked(apiFetch).mockResolvedValueOnce({
      ...reportsFixture,
      unshippedPortfolio: {
        ...reportsFixture.unshippedPortfolio,
        total: 1,
        lineage: lineage('available', {
          stale: true,
          freshnessAt: '2026-09-01T05:30:00.000Z',
          sourceCode: 'sales_orders',
          source: 'Sales orders',
        }),
        items: [{
          id: 'order-live',
          orderNo: 'SO-LIVE',
          customerName: 'Customer Ltd',
          status: 'confirmed',
          ageDays: 4,
          promisedDate: '2026-09-10',
          overdue: false,
          amount: '1000.00',
          currencyCode: 'USD',
          marginState: 'partial',
          plannedMarginPct: null,
          expectedMarginPct: null,
          actualMarginPct: null,
          calculatedAt: null,
        }],
      },
    });

    const html = renderToStaticMarkup(
      await ReportsPage({ searchParams: Promise.resolve({}) }),
    );

    expect(html).toContain('SO-LIVE');
    expect(html).toContain('available');
    expect(html).toContain('stale');
    expect(html).toContain('Sales orders');
  });
});
