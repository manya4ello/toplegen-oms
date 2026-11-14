import { renderToStaticMarkup } from 'react-dom/server';
import { redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import { getServerLocale } from '@/lib/server-locale';
import ArPage from './ar/page';
import ConversionPage from './rfq-conversion/page';
import DelaysPage from './shipment-delays/page';
import ObligationsPage from './open-obligations/page';

jest.mock('next/navigation', () => ({ redirect: jest.fn(() => { throw new Error('LOGIN_REDIRECT'); }) }));
jest.mock('@/lib/api', () => ({ ...jest.requireActual('@/lib/api'), apiFetch: jest.fn() }));
jest.mock('@/lib/session', () => ({ getSessionToken: jest.fn(async () => 'synthetic-session') }));
jest.mock('@/lib/server-locale', () => ({ getServerLocale: jest.fn(async () => ({ locale: 'en' })) }));
jest.mock('@/components/print-button', () => ({ PrintButton: () => <button>Print</button> }));

const cases = [
  { name: 'AR', path: '/reports/ar', render: () => ArPage({ searchParams: Promise.resolve({ companyName: 'A & B' }) }), empty: { filter: {}, lines: [], totalOwed: '0.00', totalOverdue: '0.00', generatedAt: '' }, successText: 'Total owed' },
  { name: 'conversion', path: '/reports/rfq-conversion', render: () => ConversionPage({ searchParams: Promise.resolve({ dateFrom: '2026-01-01', dateTo: '2026-01-31' }) }), empty: { filter: {}, total: 0, inProgress: 0, won: 0, lost: 0, conversionRate: '0.0%', averageResponseHours: '0', generatedAt: '' }, successText: 'Total RFQs' },
  { name: 'delays', path: '/reports/shipment-delays', render: () => DelaysPage(), empty: { lines: [], generatedAt: '' }, successText: 'No overdue shipments' },
  { name: 'obligations', path: '/reports/open-obligations', render: () => ObligationsPage(), empty: { lines: [], generatedAt: '' }, successText: 'No open obligations' },
];

describe.each(cases)('$name report load states', ({ render, empty, successText }) => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getServerLocale).mockResolvedValue({ locale: 'en' } as Awaited<ReturnType<typeof getServerLocale>>);
  });
  it.each([new ApiError('private upstream body', 500), new ApiError('missing route', 404), new Error('network offline')])('does not invent empty success on %s', async error => {
    jest.mocked(apiFetch).mockRejectedValue(error);
    const html = renderToStaticMarkup(await render());
    expect(html).toContain('Could not load the report');
    expect(html).toContain('Retry loading');
    expect(html).not.toContain(successText);
    expect(html).not.toContain('Export Excel');
    expect(html).not.toContain('Print');
    expect(html).not.toContain(error.message);
  });
  it('distinguishes permission denial', async () => {
    jest.mocked(apiFetch).mockRejectedValue(new ApiError('private denial', 403));
    const html = renderToStaticMarkup(await render());
    expect(html).toContain('Report access restricted');
    expect(html).not.toContain(successText);
    expect(redirect).not.toHaveBeenCalled();
  });
  it('redirects only authentication failure', async () => {
    jest.mocked(apiFetch).mockRejectedValue(new ApiError('expired', 401));
    await expect(render()).rejects.toThrow('LOGIN_REDIRECT');
    expect(redirect).toHaveBeenCalledWith('/login');
  });
  it('renders a genuinely empty successful report', async () => {
    jest.mocked(apiFetch).mockResolvedValue(empty);
    const html = renderToStaticMarkup(await render());
    expect(html).toContain(successText);
    expect(html).toContain('Print');
    expect(html).not.toContain('role="alert"');
  });
});

it('preserves encoded report filters in native read-only retry links', async () => {
  jest.mocked(apiFetch).mockRejectedValue(new Error('offline'));
  expect(renderToStaticMarkup(await cases[0]!.render())).toContain('href="/app/reports/ar?companyName=A+%26+B"');
  expect(renderToStaticMarkup(await cases[1]!.render())).toContain('href="/app/reports/rfq-conversion?dateFrom=2026-01-01&amp;dateTo=2026-01-31"');
});

it.each(['ru', 'he'] as const)('localizes failure and direction for %s', async locale => {
  jest.mocked(getServerLocale).mockResolvedValue({ locale } as Awaited<ReturnType<typeof getServerLocale>>);
  jest.mocked(apiFetch).mockRejectedValue(new Error('offline'));
  const html = renderToStaticMarkup(await cases[0]!.render());
  expect(html).toContain(locale === 'he' ? 'dir="rtl"' : 'dir="ltr"');
  expect(html).toContain(locale === 'he' ? 'ניסיון טעינה נוסף' : 'Повторить загрузку');
});
