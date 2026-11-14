/** @jest-environment jsdom */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Providers } from '@/components/providers';
import { installBrowserShims, jsonResponse } from '@/test-support/dom-shims.test';
import UsersSettingsPage from './page';
import { CredentialsPanel } from './credentials-panel';
import { credentialsCopy } from './credentials-copy';

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));

const originalFetch = global.fetch;
const employee = (id: string, displayName: string, principalType = 'human') => ({
  id, displayName, principalType, login: id, email: `${id}@example.test`, roles: [],
  permissions: [], isActive: true, lastLoginAt: '2026-01-01T00:00:00Z',
});
const copy = credentialsCopy.en;
const USER = 'employee';
const TOKEN = '11111111-1111-4111-8111-111111111111';
const CONNECTION = '22222222-2222-4222-8222-222222222222';
const base = `/api/proxy/users/${USER}/credentials`;
const token = (overrides = {}) => ({ id: TOKEN, name: 'Reporting token', prefix: 'tl_summary',
  createdAt: '2026-01-01T10:00:00Z', lastUsedAt: null, expiresAt: '2099-01-01T00:00:00Z', revokedAt: null, ...overrides });
const connection = (overrides = {}) => ({ id: CONNECTION, clientName: 'Operations assistant', scope: 'mcp', refreshPolicy: 'rotating_v2',
  createdAt: '2026-01-02T10:00:00Z', lastUsedAt: '2026-02-02T12:00:00Z', expiresAt: '2099-01-01T00:00:00Z', ...overrides });
const summary = (overrides = {}) => ({ userId: USER, personalTokens: [token()], mcpConnections: [connection()], ...overrides });
type Call = { path: string; method: string };
let calls: Call[];

function mockRequests(options: {
  read?: (path: string, count: number) => Response | Promise<Response>;
  remove?: (path: string) => Response | Promise<Response>;
} = {}) {
  let count = 0;
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ path, method });
    if (method === 'DELETE') return options.remove ? options.remove(path) : jsonResponse({ ok: true });
    return options.read ? options.read(path, ++count) : jsonResponse(summary());
  }) as typeof fetch;
}

function panel(userId = USER, locale: 'en' | 'he' | 'ru' = 'en') {
  return <Providers initialLocale={locale}><CredentialsPanel userId={userId} userName={userId === USER ? 'Other employee' : 'Second employee'} onClose={jest.fn()} /></Providers>;
}
const writes = () => calls.filter(call => call.method === 'DELETE');
const row = (name: string) => screen.getByText(name).closest('li')!;
const revokeAction = (name: string) => within(row(name)).getByRole('button', { name: copy.revoke });
const confirmation = () => screen.getByRole('group', { name: copy.confirmTitle });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

beforeAll(installBrowserShims);
beforeEach(() => { localStorage.clear(); calls = []; });
afterEach(() => { global.fetch = originalFetch; jest.restoreAllMocks(); });

describe('employee credentials access', () => {
  it('offers credentials only for another human employee and loads them only when opened', async () => {
    const requests: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      requests.push(path);
      if (path === '/api/proxy/auth/me') return jsonResponse({ user: { id: 'admin', principalType: 'human', permissions: ['users.manage'] } });
      if (path === '/api/proxy/users') return jsonResponse({ items: [employee('admin', 'Current admin'), employee('employee', 'Other employee'), employee('robot', 'Service account', 'service')] });
      if (path === '/api/proxy/roles') return jsonResponse({ items: [] });
      throw new Error(`Unexpected request: ${path}`);
    }) as typeof fetch;

    render(<Providers initialLocale="en"><UsersSettingsPage /></Providers>);
    await screen.findByText('Other employee');
    await waitFor(() => expect(within(screen.getByText('Other employee').closest('tr')!).getByRole('button', { name: 'Credentials' })).toBeTruthy());
    expect(within(screen.getByText('Current admin').closest('tr')!).queryByRole('button', { name: 'Credentials' })).toBeNull();
    expect(within(screen.getByText('Service account').closest('tr')!).queryByRole('button', { name: 'Credentials' })).toBeNull();
    expect(requests.some(path => path.includes('/credentials'))).toBe(false);
  });

  it.each([
    { id: 'reader', principalType: 'human', permissions: [] },
    { id: 'robot', principalType: 'service', permissions: ['users.manage'] },
    { id: 'ai', principalType: 'ai', permissions: ['users.manage'] },
  ])('does not offer credential administration to actor $id', async actor => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      calls.push({ path, method: 'GET' });
      if (path === '/api/proxy/auth/me') return jsonResponse({ user: actor });
      if (path === '/api/proxy/users') return jsonResponse({ items: [employee(USER, 'Other employee')] });
      return jsonResponse({ items: [] });
    }) as typeof fetch;
    render(<Providers initialLocale="en"><UsersSettingsPage /></Providers>);
    await screen.findByText('Other employee');
    expect(screen.queryByRole('button', { name: copy.title })).toBeNull();
    expect(calls.some(call => call.path.includes('/credentials'))).toBe(false);
  });

  it('opens the chosen employee lazily, focuses the panel and returns focus on close', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      calls.push({ path, method: 'GET' });
      if (path === '/api/proxy/auth/me') return jsonResponse({ user: { id: 'admin', permissions: ['users.manage'] } });
      if (path === '/api/proxy/users') return jsonResponse({ items: [employee(USER, 'Other employee')] });
      if (path === base) return jsonResponse(summary());
      return jsonResponse({ items: [] });
    }) as typeof fetch;
    render(<Providers initialLocale="en"><UsersSettingsPage /></Providers>);
    const trigger = await screen.findByRole('button', { name: copy.title });
    expect(calls.some(call => call.path === base)).toBe(false);
    await userEvent.click(trigger);
    await screen.findByText('Reporting token');
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: copy.title }));
    expect(calls.filter(call => call.path === base)).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: copy.close }));
    expect(screen.queryByRole('region', { name: copy.title })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

describe('administrator employee credentials panel', () => {
  it('renders safe summaries, distinguishable IDs, status and usage times without exposing raw secrets', async () => {
    mockRequests({ read: () => jsonResponse(summary({ personalTokens: [
      token({ token: 'RAW_TOKEN_MUST_NOT_RENDER' }),
      token({ id: 'expired-id', name: 'Old token', expiresAt: '2000-01-01T00:00:00Z' }),
      token({ id: 'revoked-id', name: 'Revoked token', revokedAt: '2026-02-01T00:00:00Z' }),
    ], mcpConnections: [connection({ accessToken: 'RAW_ACCESS_MUST_NOT_RENDER' })] })) });
    render(panel());
    await screen.findByText('Reporting token');
    expect(within(row('Reporting token')).getByText('tl_summary…')).toBeTruthy();
    expect(screen.getByText(TOKEN)).toBeTruthy();
    expect(screen.getByText(CONNECTION)).toBeTruthy();
    expect(within(row('Reporting token')).getByText(copy.active)).toBeTruthy();
    expect(within(row('Reporting token')).getByText(copy.neverUsed)).toBeTruthy();
    expect(within(row('Old token')).getByText(copy.expired)).toBeTruthy();
    expect(within(row('Revoked token')).queryByRole('button', { name: copy.revoke })).toBeNull();
    expect(within(row('Operations assistant')).getByText(`Connection renewal: ${copy.policyRotating}`)).toBeTruthy();
    expect(document.body.textContent).not.toContain('RAW_TOKEN_MUST_NOT_RENDER');
    expect(document.body.textContent).not.toContain('RAW_ACCESS_MUST_NOT_RENDER');
    expect(calls).toEqual([{ path: base, method: 'GET' }]);
  });

  it('requires explicit confirmation and cancelling or Escape never sends DELETE', async () => {
    mockRequests();
    render(panel());
    await screen.findByText('Reporting token');
    const trigger = revokeAction('Reporting token');
    await userEvent.click(trigger);
    expect(confirmation().textContent).toContain('Other employee');
    expect(confirmation().textContent).toContain(TOKEN);
    const cancel = within(confirmation()).getByRole('button', { name: copy.cancel });
    expect(document.activeElement).toBe(cancel);
    expect(writes()).toHaveLength(0);
    await userEvent.click(cancel);
    expect(document.activeElement).toBe(trigger);
    await userEvent.click(trigger);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('group', { name: copy.confirmTitle })).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(writes()).toHaveLength(0);
  });

  it('keeps literal template markers in a credential name from changing the confirmed employee', async () => {
    const name = 'Operations {employee}';
    mockRequests({ read: () => jsonResponse(summary({ personalTokens: [token({ name })] })) });
    render(panel());
    await screen.findByText(name);
    await userEvent.click(revokeAction(name));
    expect(confirmation().textContent).toContain('Revoke “Operations {employee}” for employee “Other employee”?');
    expect(confirmation().textContent).toContain(TOKEN);
    expect(writes()).toHaveLength(0);
  });

  it.each([
    ['Reporting token', 'personal-tokens', TOKEN],
    ['Operations assistant', 'mcp-connections', CONNECTION],
  ])('revokes exactly the confirmed %s and refreshes from the server', async (name, kind, id) => {
    mockRequests({ read: (_path, count) => jsonResponse(count === 1 ? summary() : kind === 'personal-tokens'
      ? summary({ personalTokens: [token({ revokedAt: '2026-02-03T00:00:00Z' })] })
      : summary({ mcpConnections: [] })) });
    render(panel());
    await screen.findByText(name);
    await userEvent.click(revokeAction(name));
    expect(writes()).toHaveLength(0);
    await userEvent.click(within(confirmation()).getByRole('button', { name: copy.confirmRevoke }));
    await screen.findByText(copy.revokedNotice);
    await waitFor(() => expect(calls.filter(call => call.method === 'GET')).toHaveLength(2));
    expect(writes()).toEqual([{ path: `${base}/${kind}/${id}`, method: 'DELETE' }]);
    if (kind === 'personal-tokens') expect(within(row(name)).queryByRole('button', { name: copy.revoke })).toBeNull();
    else expect(screen.queryByText(name)).toBeNull();
  });

  it('locks duplicate revocation submits while the first request is pending', async () => {
    const pending = deferred<Response>();
    mockRequests({ remove: () => pending.promise, read: (_path, count) => jsonResponse(count === 1 ? summary() : summary({ mcpConnections: [] })) });
    render(panel());
    await screen.findByText('Operations assistant');
    await userEvent.click(revokeAction('Operations assistant'));
    await userEvent.dblClick(within(confirmation()).getByRole('button', { name: copy.confirmRevoke }));
    expect(writes()).toHaveLength(1);
    expect((screen.getByRole('button', { name: copy.refresh }) as HTMLButtonElement).disabled).toBe(true);
    expect((revokeAction('Reporting token') as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { pending.resolve(jsonResponse({ ok: true })); });
    await screen.findByText(copy.revokedNotice);
    expect(writes()).toHaveLength(1);
  });

  it.each([
    ['a server rejection', () => jsonResponse({ message: 'Employee access denied' }, 403), 'Employee access denied'],
    ['an unconfirmed success body', () => jsonResponse({ ok: false }), copy.revokeError],
    ['a lost reply', () => Promise.reject(new Error('Connection lost')), 'Connection lost'],
  ])('preserves %s without inventing success or automatically repeating the write', async (_name, remove, detail) => {
    mockRequests({ remove, read: (_path, count) => jsonResponse(count === 1 ? summary() : summary({ mcpConnections: [] })) });
    render(panel());
    await screen.findByText('Operations assistant');
    await userEvent.click(revokeAction('Operations assistant'));
    await userEvent.click(within(confirmation()).getByRole('button', { name: copy.confirmRevoke }));
    expect((await screen.findByRole('alert')).textContent).toContain(detail);
    expect(screen.queryByText(copy.revokedNotice)).toBeNull();
    expect(screen.queryByRole('button', { name: copy.revoke })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: copy.refresh }));
    await screen.findByText(copy.noConnections);
    expect(writes()).toHaveLength(1);
    expect(screen.queryByText(copy.revokedNotice)).toBeNull();
  });

  it('shows loading, preserves a load error, and allows a read-only retry to reach the empty state', async () => {
    const pending = deferred<Response>();
    mockRequests({ read: (_path, count) => count === 1 ? pending.promise : jsonResponse(summary({ personalTokens: [], mcpConnections: [] })) });
    render(panel());
    expect(screen.getByText(copy.loading)).toBeTruthy();
    await act(async () => { pending.resolve(jsonResponse({ message: 'Credentials temporarily unavailable' }, 503)); });
    expect((await screen.findByRole('alert')).textContent).toContain('Credentials temporarily unavailable');
    await userEvent.click(screen.getByRole('button', { name: copy.refresh }));
    await screen.findByText(copy.noTokens);
    expect(screen.getByText(copy.noConnections)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(writes()).toHaveLength(0);
  });

  it('rejects a summary for another employee without rendering or offering its credentials', async () => {
    mockRequests({ read: () => jsonResponse(summary({ userId: 'someone-else' })) });
    render(panel());
    expect((await screen.findByRole('alert')).textContent).toContain(copy.invalidResponse);
    expect(screen.queryByText('Reporting token')).toBeNull();
    expect(screen.queryByRole('button', { name: copy.revoke })).toBeNull();
  });

  it('discards a late load after switching employees and confirms only the new employee credential', async () => {
    const pending = deferred<Response>();
    const secondBase = '/api/proxy/users/second/credentials';
    mockRequests({ read: path => path === base ? pending.promise : jsonResponse(summary({ userId: 'second', personalTokens: [token({ name: 'Second token' })], mcpConnections: [] })) });
    const view = render(panel());
    view.rerender(panel('second'));
    await screen.findByText('Second token');
    await act(async () => { pending.resolve(jsonResponse(summary())); });
    expect(screen.queryByText('Reporting token')).toBeNull();
    await userEvent.click(revokeAction('Second token'));
    expect(confirmation().textContent).toContain('Second employee');
    await userEvent.click(within(confirmation()).getByRole('button', { name: copy.confirmRevoke }));
    await waitFor(() => expect(writes()).toEqual([{ path: `${secondBase}/personal-tokens/${TOKEN}`, method: 'DELETE' }]));
  });

  it('discards a late revoke response after switching employees without showing its success or refreshing the old employee', async () => {
    const pending = deferred<Response>();
    mockRequests({ remove: () => pending.promise, read: path => jsonResponse(path === base ? summary() : summary({ userId: 'second', personalTokens: [token({ name: 'Second token' })], mcpConnections: [] })) });
    const view = render(panel());
    await screen.findByText('Reporting token');
    await userEvent.click(revokeAction('Reporting token'));
    await userEvent.click(within(confirmation()).getByRole('button', { name: copy.confirmRevoke }));
    view.rerender(panel('second'));
    await screen.findByText('Second token');
    await act(async () => { pending.resolve(jsonResponse({ ok: true })); });
    expect(screen.queryByText(copy.revokedNotice)).toBeNull();
    expect(calls.filter(call => call.path === base && call.method === 'GET')).toHaveLength(1);
    expect((revokeAction('Second token') as HTMLButtonElement).disabled).toBe(false);
  });

  it.each(['ru', 'he'] as const)('localizes %s and isolates technical values for RTL and long names', async locale => {
    mockRequests({ read: () => jsonResponse(summary({ mcpConnections: [connection({ refreshPolicy: 'future_policy' })] })) });
    render(panel(USER, locale));
    await screen.findByText('Reporting token');
    expect(screen.getByRole('region', { name: credentialsCopy[locale].title }).getAttribute('dir')).toBe(locale === 'he' ? 'rtl' : 'ltr');
    expect(screen.getByText(TOKEN).getAttribute('dir')).toBe('ltr');
    expect(screen.getByText('tl_summary…').tagName).toBe('BDI');
    expect(screen.getByText(`${credentialsCopy[locale].refreshPolicy}: ${credentialsCopy[locale].policyUnknown}`)).toBeTruthy();
  });
});
