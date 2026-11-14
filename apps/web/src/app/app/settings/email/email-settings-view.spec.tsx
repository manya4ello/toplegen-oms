/** @jest-environment jsdom */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { jsonResponse } from '@/test-support/dom-shims.test';
import { emailSettingsCopy } from './email-settings-copy';
import { EmailSettingsView } from './email-settings-view';

jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'en' }) }));

const t = emailSettingsCopy('en');
const ORG_RIGHTS = ['email.connections.organization.manage', 'email.connections.personal.manage', 'email.grants.manage', 'email.read', 'email.send'];
const PERSONAL_RIGHTS = ['email.connections.personal.manage', 'email.read', 'email.send'];
const providersAvailable = [
  { provider: 'google', personal: true, organization: true, unavailableReason: 'operator_configuration_required' },
  { provider: 'microsoft', personal: true, organization: true, unavailableReason: 'operator_configuration_required' },
];

const connector = (patch: Record<string, unknown> = {}) => ({
  id: '10000000-0000-4000-8000-000000000024',
  provider: 'GOOGLE',
  ownership: 'ORGANIZATION',
  canonicalEmail: 'sales@northwind-supply.example',
  lifecycle: 'ACTIVE',
  oauthCapability: 'READ_SEND',
  readHealth: 'HEALTHY',
  sendHealth: 'HEALTHY',
  readHealthCode: null,
  sendHealthCode: null,
  credentialGeneration: 4,
  lifecycleGeneration: 4,
  inboundCutoffAt: '2026-07-19T00:00:00.000Z',
  historySyncState: 'NOT_REQUESTED',
  historyRequestedAt: null,
  historyStartedAt: null,
  historyCompletedAt: null,
  historyProcessedCount: 0,
  historyFailureCode: null,
  updatedAt: '2026-07-19T00:00:00.000Z',
  grants: [],
  ...patch,
});
const salesGrant = { id: 'grant-sales-role', userId: null, roleCode: 'sales_manager', canRead: true, canSend: true, canManage: false, isActive: true, version: 2, role: { displayName: 'Sales manager' } };

const user = userEvent.setup({ delay: null });

describe('email settings view', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    window.history.replaceState(null, '', '/');
  });

  async function open(
    options: {
      permissions?: string[];
      connectors?: unknown[];
      providers?: unknown[];
      authorizations?: unknown[];
      search?: string;
      props?: Record<string, unknown>;
    } = {},
  ) {
    const fetcher = jest.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method) return jsonResponse({});
      if (url.endsWith('/auth/me')) return jsonResponse({ user: { permissions: options.permissions ?? ORG_RIGHTS } });
      if (url.endsWith('/email/connectors')) return jsonResponse(options.connectors ?? []);
      if (url.endsWith('/email/oauth/providers')) return jsonResponse({ items: options.providers ?? providersAvailable });
      if (url.endsWith('/email/oauth/authorizations')) return jsonResponse({ items: options.authorizations ?? [] });
      if (url.endsWith('/proxy/users')) return jsonResponse({ items: [] });
      if (url.endsWith('/proxy/roles')) return jsonResponse({ items: [{ code: 'sales_manager', displayName: 'Sales manager' }] });
      throw new Error(`unexpected request ${url}`);
    });
    global.fetch = fetcher as never;
    window.history.replaceState(null, '', `/${options.search ?? ''}`);
    const view = render(<EmailSettingsView scope="organization" {...options.props} />);
    await waitFor(() => expect(screen.queryByText(t.loading)).toBeNull());
    return { fetcher, unmount: view.unmount };
  }

  const section = (ownership: 'organization' | 'personal') =>
    document.querySelector(`section[aria-labelledby="email-${ownership}-heading"]`) as HTMLElement;
  const oauthForm = (provider: string) =>
    document.querySelector(`form[action="/api/email/oauth/initiate"] input[name="provider"][value="${provider}"]`)?.closest('form') as HTMLFormElement | undefined;
  const intent = (form: HTMLFormElement | undefined) => Object.fromEntries(new FormData(form));
  const connect = (provider: string) => screen.getByRole('button', { name: `${t.connect} ${provider}` }) as HTMLButtonElement;
  const calls = (fetcher: jest.Mock, method: string) => fetcher.mock.calls.filter(([, init]) => init?.method === method);
  const box = (role: string, field: string) => screen.getByRole('checkbox', { name: `${role}: ${field}` }) as HTMLInputElement;

  describe('organization setup', () => {
    it('offers Google, then Microsoft 365, then a collapsed "Other mail server"', async () => {
      await open();
      const controls = Array.from(section('organization').querySelectorAll('button, summary'));
      const labels = controls.map((el) => el.getAttribute('aria-label') ?? el.textContent);
      expect(labels.slice(0, 3)).toEqual([`${t.connect} ${t.google}`, `${t.connect} ${t.microsoft}`, t.other]);
      expect((document.querySelector('details') as HTMLDetailsElement).open).toBe(false);
    });

    it('keeps the SMTP/IMAP form complete and prefilled with the secure standard ports once "Other mail server" is opened', async () => {
      await open();
      await user.click(screen.getByText(t.other));

      for (const label of [t.smtpHost, t.imapHost]) expect(screen.getByLabelText(label)).toBeTruthy();
      expect((screen.getByLabelText(t.smtpPort) as HTMLInputElement).value).toBe('587');
      expect((screen.getByLabelText(t.imapPort) as HTMLInputElement).value).toBe('993');
      expect(screen.getByRole('button', { name: t.saveVerify })).toBeTruthy();
    });

    it('posts the SMTP and IMAP credentials with the required security modes when the other mail server is saved', async () => {
      const { fetcher } = await open();
      await user.click(screen.getByText(t.other));
      await user.type(screen.getByLabelText(t.smtpHost), 'smtp.northwind-supply.example');
      await user.type(screen.getByLabelText(t.smtpLogin), 'sales@northwind-supply.example');
      await user.type(screen.getByLabelText(t.smtpPassword), 'smtp-secret');
      await user.type(screen.getByLabelText(t.imapHost), 'imap.northwind-supply.example');
      await user.type(screen.getByLabelText(t.imapLogin), 'sales@northwind-supply.example');
      await user.type(screen.getByLabelText(t.imapPassword), 'imap-secret');
      await user.type(screen.getByLabelText(t.fromName), 'Delta sales');
      await user.type(screen.getByLabelText(t.fromEmail), 'sales@northwind-supply.example');
      await user.click(screen.getByRole('button', { name: t.saveVerify }));

      await waitFor(() => expect(calls(fetcher, 'POST')).toHaveLength(1));
      const [url, init] = calls(fetcher, 'POST')[0];
      expect(url).toBe('/api/email/connectors/smtp');
      expect(JSON.parse(init.body)).toMatchObject({
        ownership: 'ORGANIZATION',
        smtpHost: 'smtp.northwind-supply.example',
        smtpPort: 587,
        smtpSecurityMode: 'STARTTLS_REQUIRED',
        smtpUser: 'sales@northwind-supply.example',
        smtpPass: 'smtp-secret',
        imapHost: 'imap.northwind-supply.example',
        imapPort: 993,
        imapSecurityMode: 'IMPLICIT_TLS',
        imapSsl: true,
        imapUser: 'sales@northwind-supply.example',
        imapPass: 'imap-secret',
        fromEmail: 'sales@northwind-supply.example',
      });
    });

    it('connect Google posts an organization intent that returns to organization settings', async () => {
      await open();
      expect(intent(oauthForm('google'))).toEqual({
        provider: 'google',
        ownership: 'organization',
        capability: 'read_send',
        returnContext: 'organization-settings',
      });
    });

    it('returns to the setup wizard when embedded there', async () => {
      await open({ props: { returnContext: 'organization-setup', embedded: true } });
      expect(intent(oauthForm('google')).returnContext).toBe('organization-setup');
    });

    it('needs a valid company mailbox address before Microsoft 365 can start, and posts it as the target mailbox', async () => {
      await open();
      const mailbox = screen.getByLabelText(t.microsoftMailbox, { exact: false });
      expect(connect(t.microsoft).disabled).toBe(true);

      await user.type(mailbox, 'not-an-address');
      expect(connect(t.microsoft).disabled).toBe(true);

      await user.clear(mailbox);
      await user.type(mailbox, '  sales@northwind-supply.example ');
      expect(connect(t.microsoft).disabled).toBe(false);
      expect(intent(oauthForm('microsoft'))).toMatchObject({ ownership: 'organization', targetMailbox: 'sales@northwind-supply.example' });
    });

    it('shows disabled providers as unavailable with the operator action and no connect button, but keeps the other mail server', async () => {
      await open({ providers: providersAvailable.map((p) => ({ ...p, personal: false, organization: false })) });
      expect(within(section('organization')).getAllByText(t.operatorPrerequisite)).toHaveLength(2);
      expect(oauthForm('google')).toBeUndefined();
      expect(oauthForm('microsoft')).toBeUndefined();
      expect(screen.getByText(t.other)).toBeTruthy();
    });

    it('with no right to manage email it says so and shows no mailbox section', async () => {
      await open({ permissions: ['email.read'] });
      expect(screen.getByText(t.noPermission)).toBeTruthy();
      expect(screen.queryByRole('region')).toBeNull();
    });
  });

  describe('personal mailbox boundary', () => {
    it('an employee with only the personal right sees My email, never the organization section, and starts a personal OAuth', async () => {
      await open({ permissions: PERSONAL_RIGHTS, props: { scope: 'personal' } });
      expect(within(section('personal')).getByText(t.personalTitle)).toBeTruthy();
      expect(section('organization')).toBeNull();
      expect(document.body.textContent).not.toMatch(/grants/i);
      expect(intent(oauthForm('google'))).toMatchObject({ ownership: 'personal', returnContext: 'personal-settings' });
    });

    it('even on the all-scope page the personal right never reveals organization mailboxes', async () => {
      await open({ permissions: PERSONAL_RIGHTS, connectors: [connector()], props: { scope: 'all' } });
      expect(screen.queryByText('sales@northwind-supply.example')).toBeNull();
      expect(section('organization')).toBeNull();
    });
  });

  describe('returning from the provider', () => {
    const cases = [
      ['denied', t.oauthDenied],
      ['cancelled', t.oauthCancelled],
      ['expired', t.oauthExpired],
      ['wrong_account', t.oauthWrongAccount],
      ['failed', t.oauthFailed],
    ] as const;

    it.each(cases)('%s is an alert on the same page that offers a retry and takes focus', async (result, message) => {
      await open({ search: `?emailOAuth=${result}&provider=google` });
      const region = screen.getByTestId('email-oauth-result');
      expect(region.getAttribute('role')).toBe('alert');
      expect(region.textContent).toBe(`${t.google}: ${message}`);
      expect(document.activeElement).toBe(region);
      expect(screen.getAllByRole('button', { name: `${t.retry} ${t.google}` }).length).toBeGreaterThan(0);
    });

    it('connected is a status, not an alert, and offers no retry', async () => {
      await open({ search: '?emailOAuth=connected&provider=google', connectors: [connector()] });
      const region = screen.getByTestId('email-oauth-result');
      expect(region.getAttribute('role')).toBe('status');
      expect(region.textContent).toBe(`${t.google}: ${t.oauthConnected}`);
      expect(screen.queryByRole('button', { name: new RegExp(`^${t.retry}`) })).toBeNull();
    });
  });

  describe('connected mailboxes', () => {
    it('blocks a second authorization while one is pending and lets the user cancel exactly that one', async () => {
      const { fetcher } = await open({
        authorizations: [{ id: 'pending-google', provider: 'GOOGLE', ownership: 'ORGANIZATION', status: 'PENDING', expiresAt: '2026-07-19T04:00:00.000Z' }],
      });
      expect(within(section('organization')).getByText(t.pending)).toBeTruthy();
      expect(oauthForm('google')).toBeUndefined();
      expect(oauthForm('microsoft')).toBeDefined();

      await user.click(screen.getByRole('button', { name: t.cancelAuthorization }));
      await waitFor(() => expect(calls(fetcher, 'DELETE').map(([url]) => url)).toEqual(['/api/email/oauth/authorizations/pending-google']));
    });

    it('shows the address with separate incoming and outgoing health', async () => {
      await open({ connectors: [connector({ readHealth: 'HEALTHY', sendHealth: 'BLOCKED' })] });
      const card = (screen.getByText('sales@northwind-supply.example').closest('article') as HTMLElement).textContent;
      expect(card).toContain(`${t.read}${t.healthy}`);
      expect(card).toContain(`${t.send}${t.blocked}`);
    });

    it('lists the roles that hold the mailbox with each right independently', async () => {
      await open({ connectors: [connector({ grants: [salesGrant] })] });
      expect(box('Sales manager', t.read).checked).toBe(true);
      expect(box('Sales manager', t.send).checked).toBe(true);
      expect(box('Sales manager', t.manage).checked).toBe(false);
    });

    it('changing one right posts the whole grant for that role with the version it was read at', async () => {
      const { fetcher } = await open({ connectors: [connector({ grants: [salesGrant] })] });
      await user.click(box('Sales manager', t.send));

      await waitFor(() => expect(calls(fetcher, 'POST')).toHaveLength(1));
      const [url, init] = calls(fetcher, 'POST')[0];
      expect(url).toBe('/api/email/connectors/10000000-0000-4000-8000-000000000024/grants');
      expect(JSON.parse(init.body)).toEqual({
        subject: { roleCode: 'sales_manager' },
        canRead: true,
        canSend: false,
        canManage: false,
        isActive: true,
        expectedVersion: 2,
      });
    });

    it('does not switch on a right that was off when another right of the same grant changes', async () => {
      const outgoingOnly = { ...salesGrant, id: 'grant-outgoing', canRead: false, canSend: true, canManage: false, isActive: false, version: 7 };
      const { fetcher } = await open({ connectors: [connector({ grants: [outgoingOnly] })] });
      await user.click(box('Sales manager', t.manage));

      await waitFor(() => expect(calls(fetcher, 'POST')).toHaveLength(1));
      expect(JSON.parse(calls(fetcher, 'POST')[0][1].body)).toEqual({
        subject: { roleCode: 'sales_manager' },
        canRead: false,
        canSend: true,
        canManage: true,
        isActive: false,
        expectedVersion: 7,
      });
    });

    it('keeps the other rights as they were when a grant is paused', async () => {
      const manager = { ...salesGrant, id: 'grant-manager', canRead: true, canSend: false, canManage: true, isActive: true, version: 3 };
      const { fetcher } = await open({ connectors: [connector({ grants: [manager] })] });
      await user.click(box('Sales manager', t.active));

      await waitFor(() => expect(calls(fetcher, 'POST')).toHaveLength(1));
      expect(JSON.parse(calls(fetcher, 'POST')[0][1].body)).toMatchObject({ canRead: true, canSend: false, canManage: true, isActive: false, expectedVersion: 3 });
    });

    it.each([
      ['LOCALLY_DISABLED', t.disconnected],
      ['REVOCATION_PENDING', t.disconnecting],
    ])('%s shows the disconnect progress and offers no second disconnect', async (lifecycle, label) => {
      await open({ connectors: [connector({ lifecycle })] });
      expect(within(screen.getByRole('article')).getByText(label)).toBeTruthy();
      expect(screen.queryByRole('button', { name: t.disconnect })).toBeNull();
    });

    it('disconnect asks for confirmation and then deletes that connector', async () => {
      const { fetcher } = await open({ connectors: [connector()] });
      await user.click(screen.getByRole('button', { name: t.disconnect }));
      expect(calls(fetcher, 'DELETE')).toHaveLength(0);
      await user.click(screen.getByRole('button', { name: t.confirm }));
      await waitFor(() => expect(calls(fetcher, 'DELETE').map(([url]) => url)).toEqual(['/api/email/connectors/10000000-0000-4000-8000-000000000024']));
    });

    it('reports the organization as ready only while a connector is operational with usable incoming and outgoing mail', async () => {
      const ready = jest.fn();
      const first = await open({ connectors: [connector()], props: { onReadyChange: ready } });
      expect(ready).toHaveBeenLastCalledWith(true);
      first.unmount();

      const notReady = jest.fn();
      await open({ connectors: [connector({ lifecycle: 'DEGRADED', sendHealth: 'BLOCKED' })], props: { onReadyChange: notReady } });
      expect(notReady).toHaveBeenLastCalledWith(false);
    });
  });
});
