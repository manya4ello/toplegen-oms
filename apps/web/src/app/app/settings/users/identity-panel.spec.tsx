/** @jest-environment jsdom */
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Providers } from '@/components/providers';
import { installBrowserShims, jsonResponse, lostReply } from '@/test-support/dom-shims.test';
import { identityCopy } from './identity-copy';
import { IdentityPanel } from './identity-panel';

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));

const USER = 'user-1';
const ME = { user: { id: 'admin-1', tenantId: 'tenant-1', permissions: ['users.manage'] } };
const MARKER_KEY = `identity-change:tenant-1:admin-1:${USER}`;
const OPERATION_ID = '123e4567-e89b-42d3-a456-426614174000';
const PROPOSED = 'new.address@example.test';
const base = `/api/users/${USER}/identity`;
const marker = { key: '11111111-1111-4111-8111-111111111111', kind: 'email_request' };
const originalFetch = global.fetch;
const copy = identityCopy.en;

type Call = { url: string; method: string; key: string | null; body: Record<string, unknown> | null };
type Account = { userId: string; login: string; email: string | null; identityVersion: number; isActive: boolean; pending: { email: string; expiresAt: string; expired: boolean } | null; operation: { operationId: string; kind: string; deliveryStatus: string; status: string } | null; outcome?: string };

const pendingChange = { email: PROPOSED, expiresAt: '2030-01-01T00:00:00Z', expired: false };
const account = (over: Partial<Account> = {}): Account => ({ userId: USER, login: 'jdoe', email: 'jdoe@example.test', identityVersion: 3, isActive: true, pending: null, operation: null, ...over });
const observed = (kind: string, over: Partial<Account> = {}) => account({ outcome: 'observed', operation: { operationId: OPERATION_ID, kind, deliveryStatus: 'accepted', status: 'committed' }, pending: pendingChange, ...over });

type Script = {
  me?: () => Response;
  /** Answer to the write request. */
  write?: () => Response;
  /** Answer to each read, in order; the last one repeats. */
  reads?: Array<() => Response>;
};
let calls: Call[];
let loading = copy.loading;

async function open(script: Script, options: { marker?: typeof marker; locale?: 'en' | 'he' } = {}) {
  loading = identityCopy[options.locale ?? 'en'].loading;
  if (options.marker) sessionStorage.setItem(MARKER_KEY, JSON.stringify(options.marker));
  const reads = [...(script.reads ?? [() => jsonResponse(account())])];
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url, method, key: headers['Idempotency-Key'] ?? null, body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null });
    if (url === '/api/proxy/auth/me') return script.me ? script.me() : jsonResponse(ME);
    if (method === 'GET') return (reads.length > 1 ? reads.shift()! : reads[0]!)();
    return (script.write ?? (() => jsonResponse({ status: 'committed' })))();
  }) as typeof fetch;
  render(<Providers initialLocale={options.locale ?? 'en'}><IdentityPanel userId={USER} /></Providers>);
  await settle();
}

/** Waits until nothing on the panel is loading any more. */
const settle = () => waitFor(() => expect(screen.queryAllByText(loading)).toHaveLength(0));
const writes = () => calls.filter(call => call.method !== 'GET');
const reads = () => calls.filter(call => call.method === 'GET' && call.url.startsWith(base));
const fieldset = () => screen.queryByRole('group') as HTMLFieldSetElement | null;
const submit = () => screen.queryByRole('button', { name: copy.submit }) as HTMLButtonElement | null;
const acknowledgement = () => screen.getByRole('checkbox', { name: copy.ack }) as HTMLInputElement;
const alertText = () => screen.getByRole('alert').textContent;
const notices = () => screen.queryAllByRole('status').map(status => status.textContent).join(' | ');
const kindSelect = () => screen.getAllByRole('combobox')[0]!;
const kindOptions = () => Array.from((kindSelect() as HTMLSelectElement).options).map(option => option.value);

async function chooseEmailChange(value = PROPOSED) {
  await userEvent.selectOptions(kindSelect(), 'email_request');
  await userEvent.clear(screen.getByLabelText(copy.email));
  await userEvent.paste(value);
}
async function requestEmailChange(value = PROPOSED) {
  await chooseEmailChange(value);
  await userEvent.click(acknowledgement());
  await userEvent.click(submit()!);
  await settle();
}

beforeAll(installBrowserShims);
beforeEach(() => { calls = []; sessionStorage.clear(); localStorage.clear(); });
afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

describe('administrator identity panel', () => {
  it('offers no write controls without the users.manage right', async () => {
    await open({ me: () => jsonResponse({ user: { id: 'reader', tenantId: 'tenant-1', permissions: [] } }) });
    expect(alertText()).toBe(copy.error);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(fieldset()).toBeNull();
    expect(calls.filter(call => call.url.startsWith(base))).toHaveLength(0);
  });

  it('keeps Confirm locked until the administrator ticks the acknowledgement, and editing the value clears it', async () => {
    await open({});
    await chooseEmailChange();
    expect(submit()!.disabled).toBe(true);
    await userEvent.click(acknowledgement());
    expect(submit()!.disabled).toBe(false);
    await userEvent.type(screen.getByLabelText(copy.email), 'x');
    expect(acknowledgement().checked).toBe(false);
    expect(submit()!.disabled).toBe(true);
    await userEvent.click(submit()!);
    expect(writes()).toHaveLength(0);
  });

  it('sends the email change with a single idempotency key, then reads the scoped receipt before showing it', async () => {
    await open({ reads: [() => jsonResponse(account()), () => jsonResponse(observed('email_request'))] });
    await requestEmailChange();
    const write = writes()[0]!;
    expect(write.url).toBe(`${base}/email`);
    expect(write.body).toEqual({ expectedVersion: 3, reason: 'correction', confirmed: true, value: PROPOSED });
    expect(write.key).toMatch(/^[0-9a-f-]{36}$/);
    const receiptRead = reads().at(-1)!;
    expect(receiptRead.url).toBe(`${base}?kind=email_request`);
    expect(receiptRead.key).toBe(write.key);
    expect(screen.getByText(PROPOSED).closest('p')!.textContent).toContain(`${copy.pending}:`);
    expect(sessionStorage.getItem(MARKER_KEY)).toBeNull();
    expect(notices()).not.toContain(copy.unknown);
  });

  it('never writes the proposed email into session storage', async () => {
    await open({ write: lostReply });
    await requestEmailChange();
    const stored = sessionStorage.getItem(MARKER_KEY)!;
    expect(JSON.parse(stored)).toEqual({ key: expect.stringMatching(/^[0-9a-f-]{36}$/), kind: 'email_request' });
    expect(stored).not.toContain(PROPOSED);
  });

  it('after a lost reply blocks every new action, keeps the marker and does not resend', async () => {
    await open({ write: lostReply });
    await requestEmailChange();
    expect(notices()).toContain(copy.unknown);
    expect(alertText()).toBe(copy.error);
    expect(fieldset()!.disabled).toBe(true);
    expect(sessionStorage.getItem(MARKER_KEY)).not.toBeNull();
    await userEvent.click(submit()!);
    expect(writes()).toHaveLength(1);
  });

  it('after a reload recovers a committed-but-unseen change by reading, without resending, and unlocks', async () => {
    await open({ reads: [() => jsonResponse(observed('email_request'))] }, { marker });
    expect(writes()).toHaveLength(0);
    expect(reads()[0]).toMatchObject({ url: `${base}?kind=email_request`, key: marker.key });
    expect(screen.getByText(PROPOSED).closest('p')!.textContent).toContain(`${copy.pending}:`);
    expect(notices()).not.toContain(copy.unknown);
    expect(sessionStorage.getItem(MARKER_KEY)).toBeNull();
    expect(fieldset()!.disabled).toBe(false);
  });

  it('after a reload keeps the controls locked while the receipt cannot be read or was not observed', async () => {
    await open({ reads: [lostReply] }, { marker });
    expect(notices()).toContain(copy.unknown);
    expect(fieldset()).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(sessionStorage.getItem(MARKER_KEY)).not.toBeNull();
    cleanup();

    await open({ reads: [() => jsonResponse(account({ outcome: 'not_found' }))] }, { marker });
    expect(notices()).toContain(copy.unknown);
    expect(fieldset()!.disabled).toBe(true);
    expect(sessionStorage.getItem(MARKER_KEY)).not.toBeNull();
  });

  it.each([
    ['an empty acknowledgement', () => jsonResponse({})],
    ['an acknowledgement for another operation kind', () => jsonResponse({ operationId: 'foreign-operation', kind: 'email_cancel', status: 'committed' })],
  ])('does not unlock on %s when the receipt lookup fails', async (_name, write) => {
    await open({ write, reads: [() => jsonResponse(account()), lostReply] });
    await requestEmailChange();
    expect(notices()).toContain(copy.unknown);
    expect(fieldset()!.disabled).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: copy.refresh }));
    await settle();
    expect(writes()).toHaveLength(1);
    expect(sessionStorage.getItem(MARKER_KEY)).not.toBeNull();
    expect(notices()).toContain(copy.unknown);
  });

  it('does not accept a receipt for a different operation kind or user', async () => {
    await open({ reads: [() => jsonResponse(account()), () => jsonResponse(observed('login_change'))] });
    await requestEmailChange();
    expect(notices()).toContain(copy.unknown);
    expect(sessionStorage.getItem(MARKER_KEY)).not.toBeNull();
    cleanup();
    sessionStorage.clear();

    await open({ reads: [() => jsonResponse(account()), () => jsonResponse(observed('email_request', { userId: 'someone-else' }))] });
    await requestEmailChange();
    expect(notices()).toContain(copy.unknown);
    expect(sessionStorage.getItem(MARKER_KEY)).not.toBeNull();
  });

  it('treats a definite rejection as final: drops the marker, reloads the account and unlocks', async () => {
    await open({ write: () => jsonResponse({ message: 'Version conflict' }, 409), reads: [() => jsonResponse(account()), () => jsonResponse(account({ identityVersion: 4 }))] });
    await requestEmailChange();
    expect(sessionStorage.getItem(MARKER_KEY)).toBeNull();
    expect(alertText()).toBe(copy.error);
    expect(fieldset()!.disabled).toBe(false);
    expect(writes()).toHaveLength(1);
    expect(reads().at(-1)!.url).toBe(base);
  });

  it('offers cancelling only when a change is pending, and sends no value with it', async () => {
    await open({});
    expect(kindOptions()).not.toContain('email_cancel');
    cleanup();
    calls = [];

    await open({ reads: [() => jsonResponse(account({ pending: pendingChange })), () => jsonResponse(observed('email_cancel', { pending: null }))] });
    expect(kindOptions()).toContain('email_cancel');
    await userEvent.selectOptions(kindSelect(), 'email_cancel');
    await userEvent.click(acknowledgement());
    await userEvent.click(submit()!);
    await settle();
    expect(writes()[0]).toMatchObject({ url: `${base}/email/cancel`, body: { expectedVersion: 3, reason: 'correction', confirmed: true } });
    expect(writes()[0]!.body).not.toHaveProperty('value');
  });

  it('refuses to act when session storage cannot hold the recovery marker', async () => {
    const setItem = Storage.prototype.setItem;
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (this === sessionStorage) throw new Error('storage denied');
      setItem.call(this, key, value);
    });
    await open({});
    expect(alertText()).toBe(copy.storage);
    expect(submit()).toBeNull();
    expect(writes()).toHaveLength(0);
  });

  it('shows identity values as isolated text and lays out right-to-left in Hebrew', async () => {
    await open({}, { locale: 'he' });
    expect(screen.getByRole('region').getAttribute('dir')).toBe('rtl');
    expect([screen.getByText('jdoe'), screen.getByText('jdoe@example.test')].map(element => element.tagName)).toEqual(['BDI', 'BDI']);
    cleanup();
    localStorage.clear();
    await open({});
    expect(screen.getByRole('region').getAttribute('dir')).toBe('ltr');
  });
});
