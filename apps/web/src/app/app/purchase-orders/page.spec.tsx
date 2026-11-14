import { renderToStaticMarkup } from 'react-dom/server';
import { apiFetch } from '@/lib/api';
import { dict } from '@/lib/i18n';
import { getSessionToken } from '@/lib/session';
import PurchaseOrdersPage from './page';

jest.mock('next/navigation', () => ({
  notFound: jest.fn(() => { throw new Error('NEXT_NOT_FOUND'); }),
  redirect: jest.fn(() => { throw new Error('NEXT_REDIRECT'); }),
}));
jest.mock('@/lib/api', () => ({ ...jest.requireActual('@/lib/api'), apiFetch: jest.fn() }));
jest.mock('@/lib/session', () => ({ getSessionToken: jest.fn() }));
jest.mock('@/lib/server-locale', () => ({
  getServerLocale: jest.fn(async () => ({ locale: 'en', t: jest.requireActual('@/lib/i18n').dict.en })),
}));
jest.mock('@/components/saved-views', () => ({ SavedViews: () => null }));
jest.mock('@/components/status-chips', () => ({ StatusChips: () => null }));
// Render only the two slots the page fills with its own links.
jest.mock('./purchase-orders-table', () => ({
  PurchaseOrdersTable: ({ primaryAction, empty }: { primaryAction: unknown; empty: unknown }) =>
    jest.requireActual('react').createElement('div', null, primaryAction, empty),
}));

const p = dict.en.pages.purchaseOrders;

describe('purchase orders page entry points', () => {
  beforeEach(() => {
    jest.mocked(getSessionToken).mockResolvedValue('session-token');
    jest.mocked(apiFetch).mockResolvedValue({ items: [] });
  });

  const anchors = (html: string) =>
    [...html.matchAll(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/g)].map(([, href, label]) => [href, (label ?? '').replace(/<[^>]+>/g, '').trim()]);

  it('keeps creating through procurement and recording a historical trade as two separate, correctly labelled paths', async () => {
    const html = renderToStaticMarkup(await PurchaseOrdersPage({ searchParams: Promise.resolve({}) }));
    const links = anchors(html);

    expect(links).toContainEqual(['/app/trade-records?create=historical_completed', p.recordHistoricalTrade]);
    expect(links).toContainEqual(['/app/procurement', p.createThroughProcurement]);
  });

  it('also offers both paths from the empty state', async () => {
    const html = renderToStaticMarkup(await PurchaseOrdersPage({ searchParams: Promise.resolve({}) }));
    const links = anchors(html);

    expect(links).toContainEqual(['/app/trade-records?create=historical_completed', `${p.recordHistoricalTrade} →`]);
    expect(links).toContainEqual(['/app/procurement', `${p.goToProcurement} →`]);
  });
});
