import { renderToStaticMarkup } from 'react-dom/server';
import { dict, type Locale } from '@/lib/i18n';
import { ScreenNameStrip } from './screen-name-strip';

let mockPathname = '/app/quotations';
let mockLocale: Locale = 'en';
jest.mock('next/navigation', () => ({ usePathname: () => mockPathname }));
jest.mock('@/components/providers', () => ({ useLocale: () => ({ t: dict[mockLocale], locale: mockLocale }) }));

const quotationId = '0d53b0c8-5f7b-4e6f-86a8-0c752d84b7c1';

describe('screen name strip', () => {
  afterEach(() => {
    mockPathname = '/app/quotations';
    mockLocale = 'en';
  });

  it.each(['ru', 'en', 'he'] as const)('names the Quotations screen in %s on the list and on a quotation page alike', (locale) => {
    mockLocale = locale;
    for (const path of ['/app/quotations', `/app/quotations/${quotationId}`]) {
      mockPathname = path;
      const html = renderToStaticMarkup(<ScreenNameStrip initialPathname="/app" />);
      expect(html).toContain('data-testid="screen-name-strip"');
      expect(html).toContain(`>${dict[locale].nav.items.quotations}</p>`);
    }
  });

  it('falls back to the server-provided path before the client router has one, and shows nothing for a screen outside the navigation', () => {
    mockPathname = '';
    expect(renderToStaticMarkup(<ScreenNameStrip initialPathname="/app/quotations" />)).toContain(dict.en.nav.items.quotations);
    mockPathname = '/app/unknown-screen';
    expect(renderToStaticMarkup(<ScreenNameStrip initialPathname="/app/quotations" />)).toBe('');
  });
});
