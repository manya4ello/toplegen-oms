/** @jest-environment jsdom */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { dict } from '@/lib/i18n';
import { jsonResponse } from '@/test-support/dom-shims.test';
import ServiceAccountsSettingsPage from './page';

jest.mock('@/components/providers', () => ({ useLocale: () => ({ t: dict.en, locale: 'en' }) }));

const FUTURE = new Date(Date.now() + 86_400_000).toISOString();
const account = {
  id: 'account-1',
  login: 'agent-one',
  displayName: 'Agent One',
  isActive: true,
  tokens: [{ id: 'token-1', name: 'Primary', prefix: 'tpl_pat_abcd', lastUsedAt: null, expiresAt: FUTURE, revokedAt: null }],
};

describe('service account settings', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; });

  function mockApi(handlers: Record<string, () => Response>) {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    global.fetch = jest.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ url, method, body: init?.body as string | undefined });
      const handler = handlers[`${method} ${url}`];
      if (!handler) throw new Error(`unexpected request ${method} ${url}`);
      return handler();
    }) as never;
    return calls;
  }

  it('states the empty list and says what these accounts cannot do', async () => {
    mockApi({ 'GET /api/proxy/service-accounts': () => jsonResponse({ items: [] }) });
    render(<ServiceAccountsSettingsPage />);

    expect(await screen.findByText('No service accounts yet.')).toBeTruthy();
    expect(screen.getByText(/cannot confirm an order, ship, pay or approve/)).toBeTruthy();
  });

  it('shows a failed load as a failure, never as an empty list', async () => {
    mockApi({ 'GET /api/proxy/service-accounts': () => jsonResponse({ message: 'Denied' }, 403) });
    render(<ServiceAccountsSettingsPage />);

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText('No service accounts yet.')).toBeNull();
  });

  it('issues a token for the account and shows the raw value once', async () => {
    const calls = mockApi({
      'GET /api/proxy/service-accounts': () => jsonResponse({ items: [account] }),
      'POST /api/proxy/service-accounts/account-1/tokens': () => jsonResponse({ token: 'tpl_pat_secretvalue', item: account.tokens[0] }),
    });
    render(<ServiceAccountsSettingsPage />);

    await userEvent.type(await screen.findByLabelText('Token name'), 'Second');
    await userEvent.click(screen.getByRole('button', { name: 'Issue token' }));

    expect(await screen.findByText('tpl_pat_secretvalue')).toBeTruthy();
    const post = calls.find((call) => call.method === 'POST');
    expect(JSON.parse(post!.body!)).toEqual({ name: 'Second', expiresInDays: 365 });
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('tpl_pat_secretvalue')).toBeNull();
  });

  it('asks before revoking and offers no token actions once the account is disabled', async () => {
    const calls = mockApi({
      'GET /api/proxy/service-accounts': () => jsonResponse({ items: [account] }),
      'DELETE /api/proxy/service-accounts/account-1/tokens/token-1': () => jsonResponse({ ok: true }),
    });
    const { unmount } = render(<ServiceAccountsSettingsPage />);

    await userEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    expect(screen.getByText('Revoke this token?')).toBeTruthy();
    const buttons = screen.getAllByRole('button', { name: 'Revoke' });
    await userEvent.click(buttons[buttons.length - 1]!);
    await waitFor(() => expect(calls.some((call) => call.method === 'DELETE')).toBe(true));
    unmount();

    mockApi({ 'GET /api/proxy/service-accounts': () => jsonResponse({ items: [{ ...account, isActive: false }] }) });
    render(<ServiceAccountsSettingsPage />);
    expect(await screen.findByText('Disabled')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Issue token' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Rotate' })).toBeNull();
  });

  it.each(['unavailable', 'rejected'] as const)('selects the entire one-time token when clipboard is %s', async (mode) => {
    mockApi({
      'GET /api/proxy/service-accounts': () => jsonResponse({ items: [account] }),
      'POST /api/proxy/service-accounts/account-1/tokens': () => jsonResponse({ token: 'tpl_pat_full_synthetic_token', item: account.tokens[0] }),
    });
    render(<ServiceAccountsSettingsPage />);
    await userEvent.type(await screen.findByLabelText('Token name'), 'Second');
    await userEvent.click(screen.getByRole('button', { name: 'Issue token' }));
    const input = await screen.findByRole('textbox', { name: 'New token' }) as HTMLTextAreaElement;
    const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: mode === 'unavailable' ? undefined : { writeText: jest.fn().mockRejectedValue(new Error('Denied')) } });
    try {
      await userEvent.click(screen.getByRole('button', { name: 'Copy' }));
      expect(await screen.findByText(/whole token is selected/)).toBeTruthy();
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe(input.value.length);
      expect(screen.queryByRole('button', { name: 'Copied' })).toBeNull();
    } finally {
      if (previous) Object.defineProperty(navigator, 'clipboard', previous);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('confirms copying only after writing the exact complete token', async () => {
    const user = userEvent.setup();
    const clipboard = jest.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    mockApi({
      'GET /api/proxy/service-accounts': () => jsonResponse({ items: [account] }),
      'POST /api/proxy/service-accounts/account-1/tokens': () => jsonResponse({ token: 'tpl_pat_full_synthetic_token', item: account.tokens[0] }),
    });
    render(<ServiceAccountsSettingsPage />);
    await user.type(await screen.findByLabelText('Token name'), 'Second');
    await user.click(screen.getByRole('button', { name: 'Issue token' }));
    await user.click(await screen.findByRole('button', { name: 'Copy' }));
    expect(clipboard).toHaveBeenCalledWith('tpl_pat_full_synthetic_token');
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy();
    clipboard.mockRestore();
  });
});
