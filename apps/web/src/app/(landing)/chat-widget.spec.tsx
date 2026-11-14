/** @jest-environment jsdom */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { freshModules, installBrowserShims, jsonResponse, lostReply } from '@/test-support/dom-shims.test';
import { LANDING_LANGS } from './landing-i18n';

const t = LANDING_LANGS.en;
const originalFetch = global.fetch;
type Call = { url: string; body: Record<string, unknown> | null };
type Ask = Array<() => Response>;
type WidgetOptions = { callback: (token: string) => void; 'expired-callback': () => void };

/**
 * Doubles for the outer boundaries only: the network (runtime config and the
 * assistant) and Cloudflare's script, which hands each rendered security-check
 * widget's callbacks to the test.
 */
async function open(siteKey: string | null, ask: Ask = [() => jsonResponse({ answer: 'Synthetic answer' })]) {
  const calls: Call[] = [];
  const replies = [...ask];
  const widgets: WidgetOptions[] = [];
  let configured = false;
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null });
    if (url === '/api/runtime-config') { configured = true; return jsonResponse({ turnstileSiteKey: siteKey }); }
    return (replies.length > 1 ? replies.shift()! : replies[0]!)();
  }) as typeof fetch;
  (window as unknown as { turnstile: unknown }).turnstile = { render: (_container: unknown, options: WidgetOptions) => { widgets.push(options); return `widget-${widgets.length}`; }, remove: jest.fn(), reset: jest.fn() };
  freshModules();
  const { ChatWidget } = await import('./chat-widget');
  render(<ChatWidget t={t} />);
  await waitFor(() => expect(configured).toBe(true));
  await userEvent.click(launcher());
  if (siteKey) await waitFor(() => expect(widgets).toHaveLength(1));
  return { asks: () => calls.filter(call => call.url === '/api/proxy/landing/ask'), verify: (token: string) => act(() => widgets.at(-1)!.callback(token)), expire: () => act(() => widgets.at(-1)!['expired-callback']()) };
}

/** The round button that opens and closes the chat; its name flips between open and close. */
const launcher = () => document.querySelector('button[aria-expanded]') as HTMLButtonElement;
const textbox = () => screen.getByRole('textbox', { name: t.chatPlaceholder }) as HTMLTextAreaElement;
const send = () => screen.getByRole('button', { name: t.chatSend }) as HTMLButtonElement;
const dialog = () => screen.queryByRole('dialog');
const log = () => screen.getByRole('log').textContent;
const closeButton = () => within(screen.getByRole('dialog')).getByRole('button', { name: t.chatClose });
async function say(text: string) {
  await userEvent.click(textbox());
  await userEvent.paste(text);
  await userEvent.keyboard('{Enter}');
}

beforeAll(installBrowserShims);
beforeEach(() => localStorage.clear());
afterEach(() => {
  global.fetch = originalFetch;
  delete (window as { turnstile?: unknown }).turnstile;
});

describe('landing assistant chat', () => {
  it('opens with the greeting and closes on Escape or the close button', async () => {
    await open(null);
    expect(dialog()).not.toBeNull();
    expect(log()).toContain(t.chatGreeting);
    await userEvent.keyboard('{Escape}');
    expect(dialog()).toBeNull();
    await userEvent.click(launcher());
    expect(dialog()).not.toBeNull();
    await userEvent.click(closeButton());
    expect(dialog()).toBeNull();
  });

  it('moves keyboard focus into the input on open and back to the launcher on close', async () => {
    await open(null);
    await userEvent.click(closeButton());
    expect(document.activeElement).toBe(launcher());

    await userEvent.keyboard('{Enter}');
    expect(document.activeElement).toBe(textbox());
    await userEvent.keyboard('{Escape}');
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(launcher());

    await userEvent.keyboard('{Enter}');
    expect(document.activeElement).toBe(textbox());
    await userEvent.tab({ shift: true });
    expect(document.activeElement).toBe(closeButton());
    await userEvent.keyboard('{Enter}');
    expect(document.activeElement).toBe(launcher());
  });

  it('does not send while the security check is unverified, then sends the verified token', async () => {
    const { asks, verify } = await open('site-key');
    await userEvent.type(textbox(), 'Gated question');
    expect(send().disabled).toBe(true);
    await userEvent.keyboard('{Enter}');
    await userEvent.click(send());
    expect(asks()).toHaveLength(0);

    await verify('verified-token');
    expect(send().disabled).toBe(false);
    await userEvent.click(textbox());
    await userEvent.keyboard('{Enter}');
    expect(asks().map(call => call.body)).toEqual([{ question: 'Gated question', captchaToken: 'verified-token' }]);
    await waitFor(() => expect(log()).toContain('Synthetic answer'));
  });

  it('forgets the verified token when the window is closed and when the token expires', async () => {
    const { asks, verify, expire } = await open('site-key');
    await verify('verified-token');
    await userEvent.click(closeButton());
    await userEvent.click(launcher());
    await userEvent.type(textbox(), 'Second question');
    expect(send().disabled).toBe(true);
    await userEvent.keyboard('{Enter}');
    expect(asks()).toHaveLength(0);

    await verify('renewed');
    expect(send().disabled).toBe(false);
    await expire();
    expect(send().disabled).toBe(true);
  });

  it('sends the question alone when the security check is disabled', async () => {
    const { asks } = await open(null);
    await say('Open question');
    expect(asks().map(call => call.body)).toEqual([{ question: 'Open question' }]);
  });

  it('sends on Enter but not on Shift+Enter, and caps the question at 300 characters', async () => {
    const { asks } = await open(null);
    await userEvent.click(textbox());
    await userEvent.paste('x'.repeat(400));
    expect(textbox().value).toHaveLength(300);
    expect(screen.getByText('0/300')).toBeTruthy();
    await userEvent.clear(textbox());
    await userEvent.type(textbox(), 'Line one{Shift>}{Enter}{/Shift}');
    expect(asks()).toHaveLength(0);
    await userEvent.keyboard('{Enter}');
    expect(asks()).toHaveLength(1);
  });

  it('shows a waiting indicator and locks the input until the reply arrives', async () => {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await open(null, [async () => { await held; return jsonResponse({ answer: 'Late answer' }); }] as unknown as Ask);
    await say('First');
    expect(screen.getByRole('status', { name: t.chatWaiting })).toBeTruthy();
    expect(textbox().disabled).toBe(true);
    expect(send().disabled).toBe(true);
    expect(textbox().value).toBe('');
    release();
    await waitFor(() => expect(log()).toContain('Late answer'));
    expect(screen.queryByRole('status')).toBeNull();
    expect(textbox().disabled).toBe(false);
  });

  it.each([
    ['a rate limit', () => jsonResponse({}, 429), t.chatTooMany],
    ['a server error', () => jsonResponse({ answer: 'must not be shown' }, 503), t.chatError],
    ['a lost request', lostReply, t.chatError],
    ['an empty answer', () => jsonResponse({}), t.chatError],
  ])('shows the localized message for %s and stays usable', async (_name, reply, message) => {
    const { asks } = await open(null, [reply, () => jsonResponse({ answer: 'Recovered' })]);
    await say('First question');
    await waitFor(() => expect(log()).toContain(message));
    expect(screen.queryByRole('status')).toBeNull();
    await say('Second question');
    await waitFor(() => expect(log()).toContain('Recovered'));
    expect(asks()).toHaveLength(2);
  });
});
