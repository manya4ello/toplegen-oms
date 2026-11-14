/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Providers } from '@/components/providers';
import { dict } from '@/lib/i18n';
import { installBrowserShims, jsonResponse } from '@/test-support/dom-shims.test';
import ResetPasswordPage from './page';

let mockToken = 'reset-token';
jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: jest.fn() }),
  useSearchParams: () => new URLSearchParams(mockToken ? `token=${mockToken}` : ''),
}));

const copy = dict.en.preAuth;
const originalFetch = global.fetch;
type Call = { url: string; body: Record<string, unknown> | null };
let calls: Call[];

function open(token: string, reply: () => Response = () => jsonResponse({ ok: true })) {
  mockToken = token;
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null });
    return reply();
  }) as typeof fetch;
  render(<Providers initialLocale="en"><ResetPasswordPage /></Providers>);
}

const alertText = () => screen.getByRole('alert').textContent;
const field = (label: string) => screen.getByLabelText(new RegExp(`^${label}`)) as HTMLInputElement;
async function fillAndSubmit(password: string, confirm: string) {
  for (const [label, value] of [[copy.newPassword, password], [copy.confirmPassword, confirm]]) {
    await userEvent.clear(field(label!));
    await userEvent.paste(value!);
  }
  await userEvent.click(screen.getByRole('button', { name: copy.resetPassword }));
}

beforeAll(installBrowserShims);
beforeEach(() => { calls = []; localStorage.clear(); });
afterEach(() => { global.fetch = originalFetch; });

describe('password reset page', () => {
  it('says the link is invalid, offers a new one and shows no form when the link carries no token', () => {
    open('');
    expect(alertText()).toBe(copy.invalidOrExpiredLink);
    expect(screen.queryByRole('button', { name: copy.resetPassword })).toBeNull();
    expect(screen.getByRole('link', { name: copy.requestNewResetLink })).toBeTruthy();
  });

  it('refuses a too-short password and a mismatch before any request is sent', async () => {
    open('reset-token');
    await fillAndSubmit('short', 'short');
    expect(alertText()).toBe('Password must contain at least 15 characters.');
    await fillAndSubmit('correct-horse-battery-1', 'correct-horse-battery-2');
    expect(alertText()).toBe(copy.passwordsDoNotMatch);
    expect(calls).toHaveLength(0);
  });

  it('sends the link token with the new password and confirms the change', async () => {
    open('reset-token');
    await fillAndSubmit('correct-horse-battery-1', 'correct-horse-battery-1');
    expect(calls).toEqual([{ url: '/api/auth/reset-password', body: { token: 'reset-token', newPassword: 'correct-horse-battery-1' } }]);
    expect(screen.getByRole('status').textContent).toBe(copy.passwordChanged);
    expect(screen.queryByLabelText(new RegExp(`^${copy.newPassword}`))).toBeNull();
  });

  it('shows an expired or already-used link as a plain message and keeps the form', async () => {
    open('reset-token', () => jsonResponse({ message: 'Invalid or expired reset link' }, 400));
    await fillAndSubmit('correct-horse-battery-1', 'correct-horse-battery-1');
    expect(alertText()).toBe(copy.invalidOrExpiredLink);
    expect(screen.getByRole('button', { name: copy.resetPassword })).toBeTruthy();
  });
});
