/** @jest-environment jsdom */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, render, renderHook, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server.node';
import { Button } from '@/components/button';
import { Error500 } from '@/components/error-page';
import { Providers } from '@/components/providers';
import { dict, getDir, type Locale } from '@/lib/i18n';
import { getNewPasswordPolicyMessage } from '@/lib/password-policy';
import { freshModules, installBrowserShims, jsonResponse } from '@/test-support/dom-shims.test';
import ForgotPasswordPage from './forgot-password/page';
import GlobalError, { GlobalErrorPage, GLOBAL_ERROR_THEME_TOKENS } from './global-error';
import AcceptInvitePage from './invite/[token]/page';
import ResetPasswordPage from './reset-password/page';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }),
  useSearchParams: () => new URLSearchParams('token=reset-token'),
}));

type PreAuthCopy = (typeof dict)[Locale]['preAuth'];
const locales = ['ru', 'en', 'he'] as const;
const originalFetch = global.fetch;
const never = <T,>() => new Promise<T>(() => undefined);
const configReply = (turnstileSiteKey: string | null) => jsonResponse({ turnstileSiteKey });
const inviteReply = jsonResponse({ email: 'new.hire@example.test', displayName: 'New Hire', tenantName: 'Acme Trading' });

beforeAll(installBrowserShims);
beforeEach(() => { localStorage.clear(); }); // Providers persists the locale it last rendered
afterEach(() => { global.fetch = originalFetch; });

/** Stubs the network: the CAPTCHA configuration route says "disabled"; the invitation lookup answers `invite`. */
function stubNetwork(invite: Promise<Response> = never()) {
  global.fetch = jest.fn(async (input: RequestInfo | URL) => (
    String(input) === '/api/runtime-config' ? configReply(null) : invite
  )) as typeof fetch;
}

async function renderPage(locale: Locale, page: React.ReactNode) {
  render(<Providers initialLocale={locale}>{page}</Providers>);
  await act(async () => undefined);
}

const invitePage = <AcceptInvitePage params={Promise.resolve({ token: 'invitation-token' })} />;

describe('pre-auth pages speak the active language and set the document direction', () => {
  const pages = [
    ['password recovery', <ForgotPasswordPage key="forgot" />, (copy: PreAuthCopy) => copy.forgotTitle],
    ['password setup', <ResetPasswordPage key="reset" />, (copy: PreAuthCopy) => copy.setNewPassword],
  ] as const;

  it.each(pages.flatMap(([name, page, title]) => locales.map((locale) => [name, locale, page, title] as const)))(
    '%s in %s shows its own heading inside a page marked with that language and direction',
    async (_name, locale, page, title) => {
      stubNetwork();
      await renderPage(locale, page);

      const main = screen.getByRole('main');
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(title(dict[locale].preAuth));
      expect(main.getAttribute('lang')).toBe(locale);
      expect(main.getAttribute('dir')).toBe(getDir(locale));
      expect(document.documentElement.getAttribute('dir')).toBe(getDir(locale));
      expect(document.documentElement.getAttribute('lang')).toBe(locale);
    },
  );

  it.each(locales)('the invitation page shows its loading state in %s, marked with that language and direction', async (locale) => {
    stubNetwork();
    await renderPage(locale, invitePage);

    expect(screen.getByRole('status').textContent).toBe(dict[locale].preAuth.loadingInvite);
    expect(screen.getByRole('main').getAttribute('dir')).toBe(getDir(locale));
  });

  it.each(locales)('password setup in %s has two new-password fields, both described by the policy hint', async (locale) => {
    stubNetwork();
    await renderPage(locale, <ResetPasswordPage />);

    const fields = screen.getAllByLabelText(new RegExp(`^(${dict[locale].preAuth.newPassword}|${dict[locale].preAuth.confirmPassword})`));
    expect(fields).toHaveLength(2);
    for (const field of fields) {
      expect(field.getAttribute('type')).toBe('password');
      expect(field.getAttribute('autocomplete')).toBe('new-password');
      expect(document.getElementById(field.getAttribute('aria-describedby')!)?.textContent).toBe(getNewPasswordPolicyMessage(locale));
    }
  });

  it('password recovery asks for the address in an e-mail field', async () => {
    stubNetwork();
    await renderPage('en', <ForgotPasswordPage />);

    expect(screen.getByLabelText(dict.en.preAuth.email).getAttribute('type')).toBe('email');
  });
});

describe('error pages', () => {
  it('shared error page in Hebrew is Hebrew only, right-to-left and shows the request id, with readable small text', () => {
    const html = renderToStaticMarkup(<Providers initialLocale="he"><Error500 requestId="request-123" /></Providers>);
    const page = new DOMParser().parseFromString(html, 'text/html');
    const copy = dict.he.errorPages;
    const element = (text: string) => [...page.body.querySelectorAll('*')].find((node) => node.children.length === 0 && node.textContent === text);

    const heading = page.querySelector('h1');
    expect(heading?.textContent).toBe(copy.unexpectedTitle);
    expect(heading?.closest('[dir]')?.getAttribute('dir')).toBe('rtl');
    expect(heading?.closest('[lang]')?.getAttribute('lang')).toBe('he');
    expect(element(copy.tryAgain)).toBeDefined();
    expect(element(copy.requestId)?.parentElement?.textContent).toContain('request-123');
    expect(page.body.textContent).not.toContain(dict.en.errorPages.unexpectedTitle);
    // Small text uses the readable semantic token, never the dim one (jsdom drops var() colours, so read the markup).
    expect(element(copy.unexpectedCode)?.getAttribute('style')).toContain('color:var(--text-2)');
  });

  it('standalone root error sets language, direction and theme on the document and hides the technical message', () => {
    const error = Object.assign(new Error('sensitive implementation detail'), { digest: 'request-123' });
    const html = renderToStaticMarkup(<GlobalErrorPage error={error} reset={jest.fn()} locale="he" theme="dusk" />);
    const page = new DOMParser().parseFromString(html, 'text/html');
    const copy = dict.he.errorPages;

    expect(page.documentElement.getAttribute('lang')).toBe('he');
    expect(page.documentElement.getAttribute('dir')).toBe('rtl');
    expect(page.documentElement.getAttribute('data-theme')).toBe('dusk');
    expect(page.querySelector('main')?.getAttribute('dir')).toBe('rtl');
    expect(page.querySelector('h1')?.textContent).toBe(copy.unexpectedTitle);
    expect(page.body.textContent).toContain(copy.requestId);
    expect(page.body.textContent).toContain('request-123');
    expect(page.body.textContent).not.toContain('sensitive implementation detail');
  });

  it('standalone root error starts in the default language and light theme before saved preferences are read', () => {
    const error = Object.assign(new Error('sensitive implementation detail'), { digest: 'request-123' });
    const page = new DOMParser().parseFromString(renderToStaticMarkup(<GlobalError error={error} reset={jest.fn()} />), 'text/html');

    expect(page.documentElement.getAttribute('lang')).toBe('ru');
    expect(page.documentElement.getAttribute('dir')).toBe('ltr');
    expect(page.documentElement.getAttribute('data-theme')).toBe('light');
    expect(page.querySelector('h1')?.textContent).toBe(dict.ru.errorPages.unexpectedTitle);
    expect(page.body.textContent).not.toContain('sensitive implementation detail');
  });
});

describe('contrast of the primary action and muted text on pre-auth surfaces', () => {
  const themeCss = readFileSync(join(__dirname, 'globals.css'), 'utf8');
  const themes = ['light', 'dark', 'dusk'] as const;
  const ratioOf = (theme: (typeof themes)[number], foreground: string, background: string) =>
    contrastRatio(appToken(theme, foreground), appToken(theme, background));

  function appToken(theme: (typeof themes)[number], token: string) {
    const pattern = theme === 'light'
      ? /:root,\s*\[data-theme="light"\]\s*\{([^}]+)\}/s
      : new RegExp(`\\[data-theme="${theme}"\\]\\s*\\{([^}]+)\\}`, 's');
    const block = themeCss.match(pattern)?.[1];
    const value = block?.match(new RegExp(`--${token}:\\s*(#[\\da-fA-F]{6})`))?.[1];
    if (!value) throw new Error(`Missing --${token} in ${theme} theme of globals.css`);
    return value;
  }

  it.each(themes)('keeps the action colour pair, muted text and link colour at WCAG AA in the %s theme', (theme) => {
    expect(ratioOf(theme, 'text-inverse', 'accent-hover')).toBeGreaterThanOrEqual(4.5);
    expect(ratioOf(theme, 'text-2', 'bg-canvas')).toBeGreaterThanOrEqual(4.5);
    expect(ratioOf(theme, 'accent-hover', 'bg-surface')).toBeGreaterThanOrEqual(4.5);

    const standalone = GLOBAL_ERROR_THEME_TOKENS[theme];
    expect(contrastRatio(standalone.actionInk, standalone.action)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(standalone.muted, standalone.background)).toBeGreaterThanOrEqual(4.5);
  });

  it('measures contrast the WCAG way (black on white is 21:1, grey on grey is not AA)', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#777777', '#888888')).toBeLessThan(4.5);
  });

  it('forms and links use the checked colour pair and never the low-contrast base accent for text', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => (
      String(input) === '/api/runtime-config' ? configReply(null) : inviteReply
    )) as typeof fetch;
    const surfaces = [
      ['password recovery', <ForgotPasswordPage key="forgot" />, 'Send reset link'],
      ['password setup', <ResetPasswordPage key="reset" />, 'Reset password'],
      ['invitation', invitePage, 'Activate account'],
    ] as const;

    for (const [name, page, label] of surfaces) {
      const view = render(<Providers initialLocale="en">{page}</Providers>);
      const submit = await screen.findByRole('button', { name: new RegExp(label, 'i') });
      expect([name, submit.className.includes('bg-[var(--accent-hover)]'), submit.className.includes('text-[var(--text-inverse)]')])
        .toEqual([name, true, true]);
      expect([name, view.container.querySelectorAll('[class*="text-[var(--accent)]"]').length]).toEqual([name, 0]);
      view.unmount();
    }
  });

  it('the high-contrast button variant draws the checked colour pair', () => {
    const button = new DOMParser().parseFromString(renderToStaticMarkup(<Button variant="primary-contrast">Go</Button>), 'text/html').querySelector('button');

    expect(button?.getAttribute('style')).toContain('background:var(--accent-hover)');
    expect(button?.getAttribute('style')).toContain('color:var(--text-inverse)');
  });
});

describe('shared pre-auth CAPTCHA configuration', () => {
  const fetchMock = jest.fn();
  const deferred = <T,>() => {
    let resolve!: (value: T) => void;
    let reject!: (reason: Error) => void;
    const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail; });
    return { promise, resolve, reject };
  };
  const advance = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  const settle = () => advance(0);

  /** A fresh copy of the hook module, because it caches the configuration request at module level. */
  async function consumer() {
    freshModules();
    const { useTurnstileConfig } = await import('@/components/turnstile-widget');
    return () => renderHook(() => useTurnstileConfig());
  }

  beforeEach(() => {
    jest.useFakeTimers();
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
  });
  afterEach(() => { jest.useRealTimers(); });

  it('reports a configured site key, and none when the check is explicitly disabled', async () => {
    const mount = await consumer();
    fetchMock.mockResolvedValueOnce(configReply('site-key'));
    const enabled = mount();
    expect(enabled.result.current.loading).toBe(true);
    await settle();
    expect(enabled.result.current).toMatchObject({ loading: false, enabled: true, siteKey: 'site-key', error: false });

    const disabled = await consumer();
    fetchMock.mockResolvedValueOnce(configReply(null));
    const off = disabled();
    await settle();
    expect(off.result.current).toMatchObject({ loading: false, enabled: false, siteKey: null, error: false });
  });

  it('treats an unavailable configuration route as an error that a retry can recover from', async () => {
    const mount = await consumer();
    fetchMock.mockResolvedValueOnce(jsonResponse({}, 500)).mockResolvedValueOnce(configReply('site-key'));
    const { result } = mount();
    await settle();
    expect(result.current).toMatchObject({ loading: false, enabled: false, error: true });

    act(() => result.current.retry());
    await settle();
    expect(result.current).toMatchObject({ enabled: true, siteKey: 'site-key', error: false });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each(['headers', 'JSON body'])('gives up on a stalled %s after 8 seconds and recovers on retry', async (phase) => {
    const mount = await consumer();
    const lateAnswer = deferred<Response>();
    const lateBody = deferred<unknown>();
    fetchMock.mockReturnValueOnce(phase === 'headers'
      ? lateAnswer.promise
      : Promise.resolve({ ok: true, json: () => lateBody.promise }));
    const { result } = mount();
    await settle();

    await advance(7_999);
    expect(result.current.error).toBe(false);
    await advance(1);
    expect(result.current).toMatchObject({ loading: false, enabled: false, siteKey: null, error: true });
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);

    fetchMock.mockResolvedValueOnce(configReply('fresh-key'));
    act(() => result.current.retry());
    await settle();
    expect(result.current).toMatchObject({ siteKey: 'fresh-key', error: false });

    // A late answer from the timed-out request cannot undo the recovery.
    lateBody.resolve({ turnstileSiteKey: 'obsolete-key' });
    lateAnswer.resolve(configReply('obsolete-key'));
    await settle();
    expect(result.current.siteKey).toBe('fresh-key');
  });

  it('ignores the failure of an abandoned request and lets later consumers join the newer one', async () => {
    const mount = await consumer();
    const abandoned = deferred<Response>();
    const current = deferred<Response>();
    fetchMock.mockReturnValueOnce(abandoned.promise).mockReturnValue(current.promise);
    const first = mount();
    await settle();
    act(() => first.result.current.retry());
    await settle();

    abandoned.reject(new Error('obsolete request failure'));
    await settle();
    expect(first.result.current.error).toBe(false);
    const third = mount();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    current.resolve(configReply('fresh-key'));
    await settle();
    expect(first.result.current.siteKey).toBe('fresh-key');
    expect(third.result.current.siteKey).toBe('fresh-key');
  });

  it('shares one request between consumers, and a retry from an unmounted consumer does not cancel it', async () => {
    const mount = await consumer();
    const answer = deferred<Response>();
    fetchMock.mockReturnValue(answer.promise);
    const first = mount();
    const second = mount();
    first.unmount();
    act(() => first.result.current.retry());
    const third = mount();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    answer.resolve(configReply('shared-key'));
    await settle();
    expect(second.result.current.siteKey).toBe('shared-key');
    expect(third.result.current.siteKey).toBe('shared-key');
  });
});

function luminance(hex: string) {
  const channels = hex.match(/[\da-f]{2}/gi);
  if (!channels || channels.length !== 3) throw new Error(`Expected six-digit hex color: ${hex}`);
  const [r, g, b] = channels.map((channel) => parseInt(channel, 16) / 255) as [number, number, number];
  const linear = [r, g, b].map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrastRatio(foreground: string, background: string) {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a) as [number, number];
  return (lighter + 0.05) / (darker + 0.05);
}
