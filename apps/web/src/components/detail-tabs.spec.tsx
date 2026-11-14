import { renderToStaticMarkup } from 'react-dom/server';
import { DetailTabs, resolveActiveTab, type DetailTab } from './detail-tabs';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, ...rest }: Record<string, unknown> & { children?: unknown }) => {
    const props = rest as Record<string, unknown>;
    return (
      <a href={String(href)} {...props}>
        {children as never}
      </a>
    );
  },
}));

const tabs: DetailTab[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'internal', label: 'Internal' },
  { id: 'activity', label: 'Activity', count: 3 },
];

describe('FEAT-076 detail tabs', () => {
  it('keeps the default tab out of the URL so the page has one address', () => {
    const html = renderToStaticMarkup(
      <DetailTabs
        tabs={tabs}
        activeId="overview"
        basePath="/app/rfqs/abc"
        aria-label="Sections"
      />,
    );

    expect(html).toContain('href="/app/rfqs/abc"');
    expect(html).toContain('href="/app/rfqs/abc?tab=internal"');
  });

  it('carries other query params across a tab switch', () => {
    const html = renderToStaticMarkup(
      <DetailTabs
        tabs={tabs}
        activeId="overview"
        basePath="/app/rfqs/abc"
        preservedParams={{ compare: '1', empty: undefined }}
        aria-label="Sections"
      />,
    );

    expect(html).toContain('href="/app/rfqs/abc?compare=1&amp;tab=activity"');
    // An absent value must not become "undefined" in the query string.
    expect(html).not.toContain('empty=');
  });

  it('marks the selected tab for assistive technology', () => {
    const html = renderToStaticMarkup(
      <DetailTabs
        tabs={tabs}
        activeId="internal"
        basePath="/app/rfqs/abc"
        aria-label="Sections"
      />,
    );

    // Links promise navigation, not roving focus, so aria-current is the honest
    // selected signal rather than role="tab".
    expect(html).toContain('aria-current="page"');
    expect(html).not.toContain('role="tab"');
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  });

  it('renders a count only when there is something to count', () => {
    const html = renderToStaticMarkup(
      <DetailTabs
        tabs={[
          { id: 'a', label: 'A', count: 0 },
          { id: 'b', label: 'B', count: 7 },
        ]}
        activeId="a"
        basePath="/x"
        aria-label="Sections"
      />,
    );

    expect(html).toContain('>7<');
    expect(html).not.toContain('>0<');
  });

  it('renders nothing when there is only one section to show', () => {
    const html = renderToStaticMarkup(
      <DetailTabs
        tabs={[{ id: 'only', label: 'Only' }]}
        activeId="only"
        basePath="/x"
        aria-label="Sections"
      />,
    );

    expect(html).toBe('');
  });
});

describe('FEAT-076 resolving the active tab', () => {
  it('defaults to the first tab when none is requested', () => {
    expect(resolveActiveTab(tabs, undefined)).toBe('overview');
    expect(resolveActiveTab(tabs, '')).toBe('overview');
  });

  it('honours a requested tab', () => {
    expect(resolveActiveTab(tabs, 'activity')).toBe('activity');
    expect(resolveActiveTab(tabs, ['internal'])).toBe('internal');
  });

  it('lands a stale or hand-edited link on the default instead of nothing', () => {
    expect(resolveActiveTab(tabs, 'does-not-exist')).toBe('overview');
  });
});
