/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { dict } from '@/lib/i18n';
import { freshModules, installBrowserShims, jsonResponse, lostReply } from '@/test-support/dom-shims.test';

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));

const copy = dict.en.preAuth;
const originalFetch = global.fetch;
type Call = { url: string; body: Record<string, unknown> | null };
type WidgetOptions = { callback: (token: string) => void; 'expired-callback': () => void; 'error-callback': (code?: string) => void };
type Config = { status: number; siteKey?: string | null };
type Reply = () => Response;

/**
 * Doubles for the two outer boundaries: the network (`config` answers the
 * runtime-config route, `reset` answers forgot-password) and Cloudflare's
 * script, which hands each rendered widget's callbacks to the test.
 */
function boundaries(config: Config[], reset: Reply[]) {
  const calls: Call[] = [];
  const configs = [...config];
  const resets = [...reset];
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null });
    if (url === '/api/runtime-config') {
      const next = configs.length > 1 ? configs.shift()! : configs[0]!;
      return next.status === 200 ? jsonResponse({ turnstileSiteKey: next.siteKey ?? null }) : jsonResponse({}, next.status);
    }
    return (resets.shift() ?? (() => jsonResponse({ ok: true })))();
  }) as typeof fetch;
  const widgets: WidgetOptions[] = [];
  (window as unknown as { turnstile: unknown }).turnstile = { render: (_container: unknown, options: WidgetOptions) => { widgets.push(options); return `widget-${widgets.length}`; }, remove: jest.fn(), reset: jest.fn() };
  return { calls, widgets, resetCalls: () => calls.filter(call => call.url === '/api/auth/forgot-password') };
}

async function open(config: Config[], reset: Reply[] = []) {
  const net = boundaries(config, reset);
  freshModules();
  const { Providers } = await import('@/components/providers');
  const { default: Page } = await import('./page');
  render(<Providers initialLocale="en"><Page /></Providers>);
  const email = await screen.findByLabelText(copy.email) as HTMLInputElement;
  await userEvent.type(email, 'owner@example.test');
  return {
    net, email,
    verify: (token: string) => act(() => net.widgets.at(-1)!.callback(token)),
    expire: () => act(() => net.widgets.at(-1)!['expired-callback']()),
    fail: (code: string) => act(() => net.widgets.at(-1)!['error-callback'](code)),
    submitButton: () => screen.getByRole('button', { name: copy.sendResetLink }) as HTMLButtonElement,
    /** Submits the form directly, as a script or an assistive tool could, past a disabled button. */
    submitForm: () => fireEvent.submit(screen.getByRole('button', { name: copy.sendResetLink }).closest('form')!),
    alerts: () => screen.queryAllByRole('alert').map(alert => alert.textContent).join(' | '),
    status: () => screen.queryByRole('status')?.textContent,
  };
}

beforeAll(installBrowserShims);
afterEach(() => {
  global.fetch = originalFetch;
  delete (window as { turnstile?: unknown }).turnstile;
});

describe('password recovery request', () => {
  it('cannot be sent until the security check passes, then carries the verified token', async () => {
    const page = await open([{ status: 200, siteKey: 'site' }]);
    expect(page.net.widgets).toHaveLength(1);
    expect(page.submitButton().disabled).toBe(true);
    page.submitForm();
    expect(page.net.resetCalls()).toHaveLength(0);

    await page.verify('verified-token');
    expect(page.submitButton().disabled).toBe(false);
    await userEvent.click(page.submitButton());
    expect(page.net.resetCalls()).toEqual([{ url: '/api/auth/forgot-password', body: { email: 'owner@example.test', captchaToken: 'verified-token' } }]);
    expect(page.status()).toBe(copy.resetIfRegistered);
  });

  it('explains a failed security check, stays blocked and keeps the typed email', async () => {
    const page = await open([{ status: 200, siteKey: 'site' }]);
    await page.fail('600010');
    expect(page.alerts()).toContain(copy.securityCheckFailed);
    expect(page.submitButton().disabled).toBe(true);
    page.submitForm();
    expect(page.net.resetCalls()).toHaveLength(0);

    await userEvent.click(screen.getByRole('button', { name: copy.retrySecurityCheck }));
    expect(page.net.widgets).toHaveLength(2);
    expect(page.alerts()).not.toContain(copy.securityCheckFailed);
    await page.verify('second-try');
    expect(page.submitButton().disabled).toBe(false);
    expect(page.email.value).toBe('owner@example.test');
  });

  it.each([
    ['a rejected request', () => jsonResponse({}, 503), copy.submitFailed],
    ['a rate-limited request', () => jsonResponse({}, 429), copy.tooManyAttempts],
    ['a lost request', lostReply, copy.networkError],
  ] as const)('keeps the email and demands a fresh token after %s', async (_name, outcome, message) => {
    const page = await open([{ status: 200, siteKey: 'site' }], [outcome]);
    await page.verify('first-token');
    await userEvent.click(page.submitButton());

    expect(page.alerts()).toContain(message);
    expect(screen.queryByText(copy.resetIfRegistered)).toBeNull();
    expect(page.email.value).toBe('owner@example.test');
    expect(page.submitButton().disabled).toBe(true);
    expect(page.net.widgets).toHaveLength(2);

    await page.verify('fresh-token');
    await userEvent.click(page.submitButton());
    expect(page.net.resetCalls().map(call => call.body)).toEqual([
      { email: 'owner@example.test', captchaToken: 'first-token' },
      { email: 'owner@example.test', captchaToken: 'fresh-token' },
    ]);
    expect(page.status()).toBe(copy.resetIfRegistered);
  });

  it('requires a fresh verification once the token expires and keeps the email', async () => {
    const page = await open([{ status: 200, siteKey: 'site' }]);
    await page.verify('short-lived');
    expect(page.submitButton().disabled).toBe(false);
    await page.expire();
    expect(page.submitButton().disabled).toBe(true);
    expect(page.email.value).toBe('owner@example.test');
    await page.verify('renewed');
    expect(page.submitButton().disabled).toBe(false);
  });

  it('blocks while the security-check configuration is unavailable and recovers on retry', async () => {
    const page = await open([{ status: 503 }, { status: 200, siteKey: 'site' }]);
    expect(page.alerts()).toContain(copy.securityCheckFailed);
    expect(page.submitButton().disabled).toBe(true);
    page.submitForm();
    expect(page.net.resetCalls()).toHaveLength(0);

    await userEvent.click(screen.getByRole('button', { name: copy.retrySecurityCheck }));
    expect(page.net.calls.filter(call => call.url === '/api/runtime-config')).toHaveLength(2);
    await waitFor(() => expect(page.net.widgets).toHaveLength(1));
    expect(page.alerts()).not.toContain(copy.securityCheckFailed);
    expect(page.email.value).toBe('owner@example.test');
    await page.verify('verified-token');
    expect(page.submitButton().disabled).toBe(false);
  });

  it('stays usable, and sends the email alone, when CAPTCHA is explicitly disabled', async () => {
    const page = await open([{ status: 200, siteKey: null }]);
    expect(page.net.widgets).toHaveLength(0);
    expect(page.submitButton().disabled).toBe(false);
    await userEvent.click(page.submitButton());
    expect(page.net.resetCalls()).toEqual([{ url: '/api/auth/forgot-password', body: { email: 'owner@example.test' } }]);
    expect(page.status()).toBe(copy.resetIfRegistered);
  });
});
