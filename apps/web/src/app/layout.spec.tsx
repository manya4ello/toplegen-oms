import type { ReactElement } from 'react';
import RootLayout from './layout';

const mockCookies = new Map<string, string>();
let mockAcceptLanguage = '';
jest.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (mockCookies.has(name) ? { value: mockCookies.get(name) } : undefined) }),
  headers: async () => ({ get: (name: string) => (name === 'accept-language' ? mockAcceptLanguage : null) }),
}));
jest.mock('next/font/google', () => new Proxy({ __esModule: true }, {
  get: (target, name) => (name in target ? target[name as keyof typeof target] : () => ({ variable: 'font' })),
}));
jest.mock('./globals.css', () => ({}), { virtual: true });

type Props = Record<string, string>;

/** Renders the layout for a request and returns the attributes of <html> and the values handed to the providers. */
async function render(cookies: Record<string, string>, acceptLanguage = '') {
  mockCookies.clear();
  for (const [name, value] of Object.entries(cookies)) mockCookies.set(name, value);
  mockAcceptLanguage = acceptLanguage;
  const html = await RootLayout({ children: null }) as ReactElement<{ children: ReactElement<{ children: ReactElement<Props> }> }>;
  const providers = html.props.children.props.children;
  return { html: { type: html.type, ...html.props } as unknown as Props & { type: string }, providers: providers.props };
}

describe('root layout language and theme', () => {
  it.each([
    ['he', 'rtl', 'ru,en;q=0.8'],
    ['ru', 'ltr', 'en'],
    ['en', 'ltr', 'he-IL'],
  ])('uses the %s language cookie, with %s direction, before the browser language (%s)', async (locale, dir, acceptLanguage) => {
    const { html, providers } = await render({ locale }, acceptLanguage);
    expect(html).toMatchObject({ type: 'html', lang: locale, dir });
    expect(providers.initialLocale).toBe(locale);
  });

  it.each([
    ['en-US,en;q=0.9', 'en', 'ltr'],
    ['he-IL,he;q=0.9,en;q=0.5', 'he', 'rtl'],
    ['fr-FR,ru;q=0.6', 'ru', 'ltr'],
  ])('picks the language from the browser (%s) when there is no cookie', async (header, lang, dir) => {
    expect((await render({}, header)).html).toMatchObject({ lang, dir });
  });

  it('falls back to Russian when neither cookie nor browser names a supported language', async () => {
    expect((await render({}, 'fr-FR,de;q=0.5')).html).toMatchObject({ lang: 'ru', dir: 'ltr' });
    expect((await render({})).html).toMatchObject({ lang: 'ru', dir: 'ltr' });
  });

  it('ignores an unsupported language cookie', async () => {
    expect((await render({ locale: 'xx' }, 'en')).html.lang).toBe('en');
  });

  it.each([['dark', true], ['dusk', true], ['light', false]] as const)('renders theme %s with the dark class %s', async (theme, dark) => {
    const { html } = await render({ theme });
    expect(html['data-theme']).toBe(theme);
    expect(/(^| )dark$/.test(html.className ?? '')).toBe(dark);
  });

  it('ignores an unsupported theme cookie', async () => {
    const { html } = await render({ theme: 'neon' });
    expect(html['data-theme']).toBe('light');
    expect(html.className).not.toMatch(/ dark$/);
  });
});
