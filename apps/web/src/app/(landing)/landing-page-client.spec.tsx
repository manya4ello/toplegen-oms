/** @jest-environment jsdom */
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { installBrowserShims, jsonResponse } from '@/test-support/dom-shims.test';
import Landing from './landing-page-client';
import { LANDING_LANGS, type LandingLang } from './landing-i18n';

const originalFetch = global.fetch;
const root = document.documentElement;

async function openLanding(initialLang: LandingLang, stored: Record<string, string> = {}) {
  for (const [key, value] of Object.entries(stored)) localStorage.setItem(key, value);
  render(<Landing initialLang={initialLang} />);
  await act(async () => {}); // let the chat widget's runtime-config request settle
}
const isDark = () => screen.getByRole('main').className.split(/\s+/).includes('ldark');
const toggleTheme = () => userEvent.click(screen.getByRole('button', { name: 'Toggle theme' }));

beforeAll(installBrowserShims);
beforeEach(() => {
  localStorage.clear();
  for (const part of document.cookie.split(';')) document.cookie = `${part.split('=')[0]}=;path=/;max-age=0`;
  for (const name of ['lang', 'dir', 'data-theme']) root.removeAttribute(name);
  // The only outer boundary: the chat widget on the page asks for its runtime config.
  global.fetch = jest.fn(async () => jsonResponse({ turnstileSiteKey: null })) as typeof fetch;
});
afterEach(() => { global.fetch = originalFetch; });

describe('landing page preferences', () => {
  it('starts dark, remembers an explicit light choice and keeps the app theme untouched', async () => {
    await openLanding('en', { 'tlg-landing-theme': 'light' });
    expect(isDark()).toBe(false);

    await toggleTheme();
    expect(isDark()).toBe(true);
    expect(localStorage.getItem('tlg-landing-theme')).toBe('dark');
    await toggleTheme();
    expect(localStorage.getItem('tlg-landing-theme')).toBe('light');

    expect(localStorage.getItem('theme')).toBeNull();
    expect(root.hasAttribute('data-theme')).toBe(false);
    expect(document.cookie).not.toContain('theme=');
  });

  it('starts dark when nothing was chosen before', async () => {
    await openLanding('en');
    expect(isDark()).toBe(true);
  });

  it('switching to Hebrew sets right-to-left on the document and hands the language to the login page by cookie', async () => {
    await openLanding('en');
    expect(root.dir).toBe('ltr');
    await userEvent.click(screen.getByRole('button', { name: LANDING_LANGS.en.label }));
    await userEvent.click(screen.getByRole('button', { name: /עברית/ }));
    expect(root.lang).toBe('he');
    expect(root.dir).toBe('rtl');
    expect(localStorage.getItem('tlg-lang')).toBe('he');
    expect(document.cookie).toContain('locale=he');
  });

  it('prefers a language the visitor chose earlier over the server guess', async () => {
    await openLanding('en', { 'tlg-lang': 'ru' });
    expect(root.lang).toBe('ru');
    expect(root.dir).toBe('ltr');
    expect(document.cookie).toContain('locale=ru');
  });
});
