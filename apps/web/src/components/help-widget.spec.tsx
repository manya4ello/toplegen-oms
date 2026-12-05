/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { jsonResponse } from '@/test-support/dom-shims.test';
import { HelpWidget } from './help-widget';
import { Providers } from './providers';

jest.mock('next/navigation', () => ({
  usePathname: () => '/app',
  useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }),
}));

const user = userEvent.setup({ delay: null });
const originalFetch = global.fetch;

beforeAll(() => {
  // jsdom has neither of these; the widget scrolls new answers into view.
  Element.prototype.scrollIntoView = jest.fn();
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: jest.fn(), removeEventListener: jest.fn() })) as never;
});
afterEach(() => {
  global.fetch = originalFetch;
  window.localStorage.clear();
});

/** Opens the widget, asks anything, and lets the server answer with `answer`. */
async function receiveAnswer(answer: string, locale: 'ru' | 'en' | 'he' = 'en') {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ answer })) as never;
  const view = render(<Providers initialLocale={locale}><HelpWidget /></Providers>);
  await user.click(screen.getByRole('button', { expanded: false }));
  await user.type(screen.getByRole('textbox'), 'question{Enter}');
  await screen.findByText('question');
  return view;
}
const linkNamed = (name: string) => screen.queryByRole('link', { name });

describe('links in an assistant answer', () => {
  it.each([
    ['a markdown link', (href: string) => `[Unsafe destination](${href})`, 'Unsafe destination'],
    ['a backtick path', (href: string) => `\`${href}\``, null],
    ['a bare path', (href: string) => `Open ${href} for details.`, null],
  ] as const)('%s with an unsafe destination stays readable text and is not clickable', async (_form, wrap, label) => {
    const unsafe = label ? '//attacker.invalid' : '/app/\\attacker.invalid';
    await receiveAnswer(wrap(unsafe));

    const answer = await screen.findByText(new RegExp(label ?? 'attacker.invalid'));
    expect([answer.closest('a'), answer.querySelector('a')]).toEqual([null, null]);
  });

  it.each(['//attacker.invalid/app/rfqs', 'javascript:/app/rfqs'])('does not link the /app/rfqs inside the bare unsafe token %s', async (token) => {
    await receiveAnswer(`Open ${token} for details.`);

    const answer = await screen.findByText(/for details/);
    expect(answer.textContent).toContain(token);
    expect([answer.closest('a'), answer.querySelector('a')]).toEqual([null, null]);
  });

  it.each([
    ['[Manual](/app/help/manual?x=1&lang=ru#topic)', 'Manual', '/app/help/manual?x=1&lang=ru#topic'],
    ['Open /app/rfqs for details.', '/app/rfqs', '/app/rfqs'],
    ['See `/app/help/manual?lang=ru#topic`.', '/app/help/manual?lang=ru#topic', '/app/help/manual?lang=ru#topic'],
  ] as const)('keeps the safe application link %s and its label', async (answer, name, href) => {
    await receiveAnswer(answer);

    expect((await screen.findByRole('link', { name })).getAttribute('href')).toBe(href);
  });

  it.each([
    ['https://docs.example.com/guide?x=1#topic', 'https://docs.example.com/guide?x=1#topic'],
    ['http://docs.example.com/guide', 'http://docs.example.com/guide'],
    ['HTTPS://docs.example.com/заказ?q=שלום#раздел', 'HTTPS://docs.example.com/заказ?q=שלום#раздел'],
  ])('opens the external destination %s in a new tab without a referrer', async (href, expectedHref) => {
    await receiveAnswer(`[Guide](${href})`);
    const link = await screen.findByRole('link', { name: 'Guide' });

    expect([link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')]).toEqual([expectedHref, '_blank', 'noreferrer']);
  });
});

describe('answer text', () => {
  it.each([
    ['ru', 'ltr'],
    ['en', 'ltr'],
    ['he', 'rtl'],
  ] as const)('%s: keeps Unicode, bold text and a label with markup characters as plain text, in a %s panel', async (locale, direction) => {
    const { container } = await receiveAnswer('**Заказ / Order / הזמנה** Plain [<Поддержка & עזרה>](/app/help/manual?lang=he#שלום)', locale);

    expect((await screen.findByText('Заказ / Order / הזמנה')).tagName).toBe('STRONG');
    expect(linkNamed('<Поддержка & עזרה>')?.getAttribute('href')).toBe('/app/help/manual?lang=he#שלום');
    expect(container.querySelector('div[dir]')?.getAttribute('dir')).toBe(direction);
  });
});
