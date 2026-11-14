/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Providers } from '@/components/providers';
import { installBrowserShims, jsonResponse, lostReply } from '@/test-support/dom-shims.test';
import { identityCopy } from '../app/settings/users/identity-copy';
import ConfirmEmailPage from './page';

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));

const copy = identityCopy.en;
const TOKEN = 'ab'.repeat(32);
const originalFetch = global.fetch;
type Call = { url: string; init: RequestInit };
let calls: Call[];

function open(hash: string, replies: Array<() => Response> = [() => jsonResponse({ status: 'confirmed' })]) {
  window.history.replaceState(null, '', `/confirm-email${hash}`);
  const queue = [...replies];
  global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init! });
    return (queue.length > 1 ? queue.shift()! : queue[0]!)();
  }) as typeof fetch;
  render(<Providers initialLocale="en"><ConfirmEmailPage /></Providers>);
}

const status = () => screen.getByRole('status').textContent;
const button = (name: string) => screen.queryByRole('button', { name }) as HTMLButtonElement | null;
const bodies = () => calls.map(call => JSON.parse(String(call.init.body)) as unknown);
const sameToken = [{ token: TOKEN, confirmed: true }, { token: TOKEN, confirmed: true }];

async function confirmOnce(label = copy.submit) {
  await userEvent.click(screen.getByRole('checkbox'));
  await userEvent.click(button(label)!);
}

beforeAll(installBrowserShims);
beforeEach(() => { calls = []; localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { global.fetch = originalFetch; });

describe('email confirmation page', () => {
  it('reads the token from the link fragment, removes it from the address and sends nothing until the user confirms', async () => {
    open(`#token=${TOKEN}`);
    expect(window.location.href).not.toContain(TOKEN);
    expect(window.location.pathname).toBe('/confirm-email');
    expect(button(copy.submit)!.disabled).toBe(true);
    await userEvent.click(button(copy.submit)!);
    expect(calls).toHaveLength(0);
  });

  it.each([['no token', ''], ['a malformed token', '#token=not-a-token']])('offers no confirm button for %s', (_name, hash) => {
    open(hash);
    expect(status()).toBe(copy.invalid);
    expect(button(copy.submit)).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('confirms with the exact token and an explicit acknowledgement, and never stores the token', async () => {
    open(`#token=${TOKEN}`);
    await confirmOnce();
    expect(calls.map(call => [call.url, call.init.method])).toEqual([['/api/auth/identity/confirm-email', 'POST']]);
    expect(bodies()).toEqual([{ token: TOKEN, confirmed: true }]);
    expect(status()).toBe(copy.confirmed);
    expect(button(copy.submit)).toBeNull();
    const stored = [localStorage, sessionStorage].flatMap(store => Object.values(store)).join('|') + document.cookie;
    expect(stored).not.toContain(TOKEN);
    expect(calls.map(call => call.url).join()).not.toContain(TOKEN);
  });

  it('sends one request even if the action is triggered twice at once', async () => {
    open(`#token=${TOKEN}`);
    await userEvent.click(screen.getByRole('checkbox'));
    await userEvent.dblClick(button(copy.submit)!);
    expect(calls).toHaveLength(1);
  });

  it('after a lost reply asks for a fresh acknowledgement and resends the same token', async () => {
    open(`#token=${TOKEN}`, [lostReply, () => jsonResponse({ status: 'confirmed' })]);
    await confirmOnce();
    expect(status()).toBe(copy.confirmUnknown);
    expect(calls).toHaveLength(1);
    expect(button(copy.retry)!.disabled).toBe(true);
    await userEvent.click(button(copy.retry)!);
    expect(calls).toHaveLength(1);
    await confirmOnce(copy.retry);
    expect(bodies()).toEqual(sameToken);
    expect(status()).toBe(copy.confirmed);
  });

  it.each([[500], [503], [408], [429]])('treats status %i as an unknown outcome that can be retried with the same token', async code => {
    open(`#token=${TOKEN}`, [() => jsonResponse({}, code), () => jsonResponse({ status: 'confirmed' })]);
    await confirmOnce();
    expect(status()).toBe(copy.confirmUnknown);
    await confirmOnce(copy.retry);
    expect(bodies()).toEqual(sameToken);
    expect(status()).toBe(copy.confirmed);
  });

  it.each([[400], [404], [410]])('treats status %i as a dead link: the token is dropped and cannot be retried', async code => {
    open(`#token=${TOKEN}`, [() => jsonResponse({}, code)]);
    await confirmOnce();
    expect(status()).toBe(copy.invalid);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(button(copy.retry)).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it('does not report success for a reply that is not a confirmation', async () => {
    open(`#token=${TOKEN}`, [() => jsonResponse({ status: 'pending' })]);
    await confirmOnce();
    expect(status()).toBe(copy.confirmUnknown);
  });
});
