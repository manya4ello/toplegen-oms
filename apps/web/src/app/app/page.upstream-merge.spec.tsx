import { renderToStaticMarkup } from 'react-dom/server';
import { ApiError } from '@/lib/api';
import { dict } from '@/lib/i18n';
import { getServerLocale } from '@/lib/server-locale';
import AppPage from './page';

const mockApiFetch = jest.fn<Promise<unknown>, [string]>();
jest.mock('@/lib/api', () => ({ ...jest.requireActual('@/lib/api'), apiFetch: (path: string) => mockApiFetch(path) }));
jest.mock('@/lib/session', () => ({ getSessionToken: async () => 'synthetic-session' }));
jest.mock('@/lib/server-locale', () => ({ getServerLocale: jest.fn() }));
jest.mock('next/navigation', () => ({ redirect: () => { throw new Error('redirect'); } }));
jest.mock('./demo-seed-button', () => ({ DemoSeedButton: () => null }));
jest.mock('./pending-handoffs-card', () => ({ PendingHandoffsCard: () => null }));

function setup(failedPath: string, status: number, locale: 'ru' | 'en' | 'he' = 'en') {
  jest.mocked(getServerLocale).mockResolvedValue({ locale, t: dict[locale] });
  mockApiFetch.mockImplementation(async (path) => {
    if (path === failedPath) throw new ApiError('synthetic failure', status);
    if (path === '/users/me/workspace') return { user: { displayName: 'Synthetic operator' }, workspace: { modules: [] } };
    if (path === '/inbox/threads/metrics') return { unread: 0, untriaged: 0, actionRequired: 0 };
    if (path === '/sales-orders?limit=1') return { summary: { open: 7, drafts: 3, overdueDrafts: 2 } };
    if (path === '/balances/workspace') return { summary: { totalArIls: 0, totalApIls: 0, netPositionIls: 0, overdueCount: 0 } };
    if (path === '/alerts/workspace') return { summary: { critical: 0, attention: 0, info: 0, open: 0, acknowledged: 0 }, items: [] };
    if (path.startsWith('/work-items')) return { items: [], summary: { total: 0 } };
    return { items: [] };
  });
}

describe('merged dashboard failure notice and separate order counters', () => {
  it.each(['ru', 'en', 'he'] as const)('announces a failed block while keeping actual draft counters in %s', async (locale) => {
    setup('/rfqs', 500, locale);
    const html = renderToStaticMarkup(await AppPage());
    expect(html).toContain('role="alert"');
    expect(html).toContain(dict[locale].pages.dashboard.partialLoadFailed);
    expect(html).toContain('href="/app/sales-orders?status=open"');
    expect(html).toContain('href="/app/sales-orders?status=draft"');
    expect(html).toContain('href="/app/sales-orders?status=draft_overdue"');
    expect(html).toContain('· 7');
    expect(html).toContain('· 3');
    expect(html).toContain('· 2');
  });

  it('announces failure of the new order-count request instead of showing invented zero counters', async () => {
    setup('/sales-orders?limit=1', 500);
    const html = renderToStaticMarkup(await AppPage());
    expect(html).toContain('role="alert"');
    expect(html).not.toContain('href="/app/sales-orders?status=draft"');
  });

  it('keeps role denial quiet and session expiry exceptional', async () => {
    setup('/rfqs', 403);
    const html = renderToStaticMarkup(await AppPage());
    expect(html).not.toContain('role="alert"');
    expect(html).toContain('href="/app/sales-orders?status=draft"');
    setup('/rfqs', 401);
    await expect(AppPage()).rejects.toMatchObject({ status: 401 });
  });
});
