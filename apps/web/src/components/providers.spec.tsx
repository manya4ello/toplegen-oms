/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Providers, useLocale, useTheme } from './providers';
import type { Locale, Theme } from '@/lib/i18n';

const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => mockRefresh() }) }));

const root = document.documentElement;

/** Shows what the providers hand to the page and lets a test change it. */
function Probe() {
  const { locale, setLocale } = useLocale();
  const { theme, setTheme } = useTheme();
  return (
    <div>
      <output aria-label="current">{locale}/{theme}</output>
      {(['en', 'he', 'ru'] as const).map(next => <button key={next} onClick={() => setLocale(next)}>{`lang ${next}`}</button>)}
      {(['light', 'dark', 'dusk'] as const).map(next => <button key={next} onClick={() => setTheme(next)}>{`theme ${next}`}</button>)}
    </div>
  );
}

function open(props: { initialLocale?: Locale; initialTheme?: Theme }) {
  render(<Providers {...props}><Probe /></Providers>);
}
const current = () => screen.getByLabelText('current').textContent;
const cookie = () => document.cookie;

beforeEach(() => {
  localStorage.clear();
  for (const part of document.cookie.split(';')) document.cookie = `${part.split('=')[0]}=;path=/;max-age=0`;
  for (const name of ['lang', 'dir', 'data-theme', 'class']) root.removeAttribute(name);
});
afterEach(() => mockRefresh.mockReset());

describe('language and theme providers', () => {
  it.each([['he', 'rtl'], ['en', 'ltr'], ['ru', 'ltr']] as const)('lays the document out for %s as %s', (locale, dir) => {
    open({ initialLocale: locale });
    expect(root.lang).toBe(locale);
    expect(root.dir).toBe(dir);
  });

  it('switching language updates direction at once and stores it in cookie and storage before the page refreshes', async () => {
    open({ initialLocale: 'en' });
    const seenAtRefresh: Array<{ cookie: string; stored: string | null; dir: string }> = [];
    mockRefresh.mockImplementation(() => { seenAtRefresh.push({ cookie: cookie(), stored: localStorage.getItem('locale'), dir: root.dir }); });
    await userEvent.click(screen.getByRole('button', { name: 'lang he' }));
    expect(seenAtRefresh).toHaveLength(1);
    expect(seenAtRefresh[0]).toMatchObject({ stored: 'he', dir: 'rtl' });
    expect(seenAtRefresh[0]!.cookie).toContain('locale=he');
    expect(current()).toBe('he/light');
    await userEvent.click(screen.getByRole('button', { name: 'lang en' }));
    expect(root.dir).toBe('ltr');
  });

  it('applies a stored language over the server guess', () => {
    localStorage.setItem('locale', 'he');
    open({ initialLocale: 'ru' });
    expect(current()).toBe('he/light');
    expect(root.dir).toBe('rtl');
  });

  it('ignores a stored language it does not support', () => {
    localStorage.setItem('locale', 'xx');
    open({ initialLocale: 'ru' });
    expect(current()).toBe('ru/light');
  });

  it.each([['dark', true], ['dusk', true], ['light', false]] as const)('theme %s sets data-theme, the dark class is %s, and the choice is stored in cookie and storage', async (theme, dark) => {
    open({ initialTheme: theme === 'light' ? 'dark' : 'light' });
    await userEvent.click(screen.getByRole('button', { name: `theme ${theme}` }));
    expect(root.getAttribute('data-theme')).toBe(theme);
    expect(root.classList.contains('dark')).toBe(dark);
    expect(localStorage.getItem('theme')).toBe(theme);
    expect(cookie()).toContain(`theme=${theme}`);
  });

  it('applies a stored theme over the server guess', () => {
    localStorage.setItem('theme', 'dusk');
    open({ initialTheme: 'light' });
    expect(current()).toMatch(/\/dusk$/);
    expect(root.classList.contains('dark')).toBe(true);
  });
});
