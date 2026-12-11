import { renderToStaticMarkup } from 'react-dom/server';
import { SideNav } from './side-nav';

jest.mock('next/navigation', () => ({
  usePathname: () => '/app/inbox',
  useSearchParams: () => new URLSearchParams(),
}));

jest.mock('@/components/providers', () => ({
  useLocale: () => ({
    locale: 'en',
    t: {
      nav: {
        groups: {
          workspace: 'Workspace', sales: 'Sales', procurement: 'Procurement',
          catalog: 'Catalog', finance: 'Finance', compliance: 'Compliance', settings: 'Settings',
        },
        items: new Proxy({}, { get: (_target, key) => String(key) }),
      },
    },
  }),
}));

jest.mock('./nav-badges', () => ({
  useNavBadges: () => ({ getBadge: (href: string) => href === '/app/inbox' ? 9 : 0 }),
}));

describe('SideNav', () => {
  it('names the Inbox link with its exact untriaged count', () => {
    const html = renderToStaticMarkup(<SideNav />);
    const inboxLink = html.match(/<a\b[^>]*href="\/app\/inbox"[^>]*>/)?.[0];

    // The anchor has the implicit link role; its accessible name must include
    // the exact untriaged count rather than relying on a decorative child.
    expect(inboxLink).toContain('aria-label="Untriaged Inbox: 9"');
    expect((html.match(/aria-label="Untriaged Inbox: 9"/g) ?? [])).toHaveLength(1);
    expect(html).not.toContain('aria-label="9 unread"');
  });

  it('renders one authoritative task queue link instead of the legacy redirect', () => {
    const html = renderToStaticMarkup(<SideNav />);

    expect(html).toContain('href="/app/my-work"');
    expect(html).not.toContain('href="/app/my-tasks"');
    expect(html.match(/title="myTasks"/g)).toHaveLength(1);
  });

  it('exposes the evidence-first direct trade route in procurement navigation', () => {
    const html = renderToStaticMarkup(<SideNav />);

    expect(html).toContain('href="/app/trade-records"');
    expect(html).toContain('title="directTrades"');
  });
});
