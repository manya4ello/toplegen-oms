/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Providers } from '@/components/providers';
import { dict } from '@/lib/i18n';
import { installBrowserShims, jsonResponse, lostReply } from '@/test-support/dom-shims.test';
import AcceptInvitePage from './page';

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: (...args: unknown[]) => mockPush(...args), refresh: jest.fn() }) }));

const originalFetch = global.fetch;
type Call = { url: string; method: string; body: Record<string, unknown> | null };
type Routes = Record<string, () => Response>;
let calls: Call[];

const validInvite = { email: 'new.hire@example.test', displayName: 'New Hire', tenantName: 'Acme Trading' };
const lookup = '/api/proxy/users/invite/invite-token';
const password = 'correct-horse-battery-1';

async function open(routes: Routes, locale: 'en' | 'ru' = 'en') {
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null });
    const route = routes[url];
    if (!route) throw new Error(`Unexpected request ${url}`);
    return route();
  }) as typeof fetch;
  render(<Providers initialLocale={locale}><AcceptInvitePage params={Promise.resolve({ token: 'invite-token' })} /></Providers>);
  await screen.findByRole('status').then(() => screen.findByText(/.+/, { selector: 'h1' }));
}

const copy = dict.en.preAuth;
const alertText = () => screen.getByRole('alert').textContent;
const accepts = () => calls.filter(call => call.method === 'POST' && call.url.endsWith('/accept'));
const field = (label: string) => screen.getByLabelText(new RegExp(`^${label}`)) as HTMLInputElement;
async function fill(label: string, value: string) {
  const input = field(label);
  await userEvent.clear(input);
  if (value) await userEvent.paste(value);
}
type Labels = { login: string; password: string; confirmPassword: string; activateAccount: string };
async function submit(values: { login?: string; password: string; password2: string }, text: Labels = copy) {
  if (values.login !== undefined) await fill(text.login, values.login);
  await fill(text.password, values.password);
  await fill(text.confirmPassword, values.password2);
  await userEvent.click(screen.getByRole('button', { name: text.activateAccount }));
}

beforeAll(installBrowserShims);
beforeEach(() => { calls = []; localStorage.clear(); });
afterEach(() => {
  global.fetch = originalFetch;
  mockPush.mockReset();
});

describe('staff invitation page', () => {
  it('shows a plain explanation, not a crash and not the form, for an invalid or expired link', async () => {
    await open({ [lookup]: () => jsonResponse({ message: 'Invite link is invalid or expired' }, 400) });
    expect(alertText()).toBe(copy.inviteLinkInvalid);
    expect(screen.getByText(copy.inviteExpiredHelp)).toBeTruthy();
    expect(screen.queryByRole('button', { name: copy.activateAccount })).toBeNull();
  });

  it('shows the same explanation when the invitation cannot be loaded at all', async () => {
    await open({ [lookup]: lostReply });
    expect(alertText()).toBe(copy.inviteLoadFailed);
    expect(screen.queryByRole('button', { name: copy.activateAccount })).toBeNull();
  });

  it('offers the activation form with the invited name and a login taken from the address', async () => {
    await open({ [lookup]: () => jsonResponse(validInvite) });
    expect(screen.getByRole('heading', { name: 'Acme Trading' })).toBeTruthy();
    expect(field(copy.login).value).toBe('new.hire');
    expect(field(copy.fullName).value).toBe('New Hire');
    expect(field(copy.password).type).toBe('password');
    expect(field(copy.confirmPassword).type).toBe('password');
  });

  it.each([
    ['mismatched passwords', { password, password2: 'correct-horse-battery-2' }, copy.passwordsDoNotMatch],
    ['a password shorter than 15 characters', { password: 'short', password2: 'short' }, 'Password must contain at least 15 characters.'],
    ['an empty login', { login: '   ', password, password2: password }, copy.loginRequired],
  ])('refuses %s before any request is sent', async (_name, values, message) => {
    await open({ [lookup]: () => jsonResponse(validInvite) });
    await submit(values);
    expect(alertText()).toBe(message);
    expect(accepts()).toHaveLength(0);
  });

  it('activates the account, opens a session with the returned token and enters the workspace', async () => {
    await open({
      [lookup]: () => jsonResponse(validInvite),
      [`${lookup}/accept`]: () => jsonResponse({ token: 'session-token' }),
      '/api/session': () => jsonResponse({ ok: true }),
    });
    await fill(copy.fullName, '  New Hire  ');
    await submit({ login: ' new.hire ', password, password2: password });
    expect(accepts().map(call => call.body)).toEqual([{ login: 'new.hire', password, displayName: 'New Hire' }]);
    expect(calls.filter(call => call.url === '/api/session').map(call => call.body)).toEqual([{ token: 'session-token' }]);
    expect(mockPush).toHaveBeenCalledWith('/app');
  });

  it('does not open a session or leave when activation is rejected', async () => {
    await open({
      [lookup]: () => jsonResponse(validInvite),
      [`${lookup}/accept`]: () => jsonResponse({ message: 'Login already taken' }, 409),
    });
    await submit({ password, password2: password });
    expect(alertText()).toBe(copy.loginAlreadyTaken);
    expect(calls.some(call => call.url === '/api/session')).toBe(false);
    expect(mockPush).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: copy.activateAccount })).toBeTruthy();
  });

  it('shows the activation errors in the page language', async () => {
    await open({
      [lookup]: () => jsonResponse(validInvite),
      [`${lookup}/accept`]: () => jsonResponse({ message: 'Login already taken' }, 409),
    }, 'ru');
    await submit({ password, password2: password }, dict.ru.preAuth);
    expect(alertText()).toBe(dict.ru.preAuth.loginAlreadyTaken);
  });
});
