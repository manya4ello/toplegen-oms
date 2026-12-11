/** @jest-environment jsdom */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { jsonResponse } from '@/test-support/dom-shims.test';
import NotificationsSettingsPage from './page';

jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'en' }) }));

const rule = {
  id: 'rule-u24', name: 'Existing email rule', triggerCategory: 'low_margin', delayMinutes: 0, recipientType: 'responsible_user',
  recipientValue: null, channels: ['email'], senderIdentityId: 'google:organization-sales', senderActorUserId: 'employee-u24', isActive: true,
};
const identity = (patch: Record<string, unknown>) => ({
  id: 'google:organization-sales', fromEmail: 'sales@northwind-supply.example', displayName: 'Delta sales', ownership: 'organization', ready: true, ...patch,
});

const user = userEvent.setup({ delay: null });

describe('notification rule senders', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  async function open(identities: () => Response) {
    const fetcher = jest.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return jsonResponse({ ...JSON.parse(String(init.body)), id: 'rule-new', isActive: true }, 201);
      if (url.endsWith('/roles')) return jsonResponse({ items: [{ code: 'sales_manager', displayName: 'Sales manager' }] });
      if (url.endsWith('/assignees')) return jsonResponse({ items: [{ id: 'staff-241', displayName: 'Fixture Operator' }] });
      if (url.endsWith('/notifications/rules')) return jsonResponse({ items: [rule] });
      if (url.endsWith('/communication/email-identities')) return identities();
      throw new Error(`unexpected request ${url}`);
    });
    global.fetch = fetcher as never;
    render(<NotificationsSettingsPage />);
    await screen.findByText('Existing email rule');
    return fetcher;
  }
  const posts = (fetcher: jest.Mock) => fetcher.mock.calls.filter(([, init]) => init?.method === 'POST');
  const alerts = () => screen.queryAllByRole('alert').map((el) => el.textContent);
  async function startEmailRule(name = 'Margin watch') {
    await user.click(screen.getByRole('button', { name: '+ Add rule' }));
    await user.type(screen.getByPlaceholderText(/^e\.g\./), name);
    await user.click(screen.getByRole('checkbox', { name: 'Email' }));
  }

  it('keeps the loaded rules and explains the problem when available senders cannot be loaded', async () => {
    await open(() => jsonResponse({}, 503));
    expect(screen.getByText('Existing email rule')).toBeTruthy();

    await startEmailRule();
    expect(alerts()).toContain('Available senders could not be loaded. Existing rules are still shown.');
    expect(alerts().join(' ')).not.toContain('Failed to load notification rules');
  });

  it('refuses an email rule that names no sender before saving anything, and moves focus to the sender field', async () => {
    const fetcher = await open(() => jsonResponse({ items: [identity({})] }));
    await startEmailRule();
    await user.click(screen.getByRole('button', { name: 'Create rule' }));

    expect(posts(fetcher)).toHaveLength(0);
    expect(alerts()).toContain('Choose an organization sender for email notifications.');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Organization sender')));
  });

  it('offers only ready organization mailboxes and saves the sender the operator chose', async () => {
    const fetcher = await open(() =>
      jsonResponse({
        items: [
          identity({}),
          identity({ id: 'google:personal-ann', fromEmail: 'ann@northwind-supply.example', ownership: 'personal' }),
          identity({ id: 'smtp:legacy', fromEmail: 'legacy@northwind-supply.example', ownership: 'legacy' }),
          identity({ id: 'google:organization-stuck', fromEmail: 'stuck@northwind-supply.example', ready: false }),
        ],
      }),
    );
    await startEmailRule();
    const sender = screen.getByLabelText('Organization sender') as HTMLSelectElement;
    const offered = Array.from(sender.options).map((option) => option.value).filter(Boolean);
    expect(offered).toEqual(['google:organization-sales']);

    await user.selectOptions(sender, 'google:organization-sales');
    await user.click(screen.getByRole('button', { name: 'Create rule' }));

    await screen.findByText('Margin watch');
    expect(posts(fetcher)).toHaveLength(1);
    expect(JSON.parse(posts(fetcher)[0][1].body)).toMatchObject({ name: 'Margin watch', channels: ['in_app', 'email'], senderIdentityId: 'google:organization-sales' });
  });

  it('resets a role on recipient-type change and saves the selected employee by ID', async () => {
    const fetcher = await open(() => jsonResponse({ items: [] }));
    await user.click(screen.getByRole('button', { name: '+ Add rule' }));
    await user.type(screen.getByPlaceholderText(/^e\.g\./), 'Warehouse alert');
    const recipient = screen.getByLabelText('Recipient');
    await user.selectOptions(recipient, 'role');
    await user.type(screen.getByRole('combobox', { name: 'Role name' }), 'manager');
    await user.click(await screen.findByRole('option', { name: /Sales manager/ }));
    await user.selectOptions(recipient, 'specific_user');
    const employee = screen.getByRole('combobox', { name: 'Employee' }) as HTMLInputElement;
    expect(employee.value).toBe('');
    await user.type(employee, 'fixture');
    await screen.findByRole('option', { name: /Fixture Operator/ });
    await user.keyboard('{ArrowDown}{Enter}');
    await user.click(screen.getByRole('button', { name: 'Create rule' }));
    await screen.findByText('Warehouse alert');
    expect(JSON.parse(posts(fetcher)[0][1].body)).toMatchObject({ recipientType: 'specific_user', recipientValue: 'staff-241' });
    expect(screen.getByText(/Fixture Operator/)).toBeTruthy();
  });

  it('says no organization mailbox is available when none is ready', async () => {
    await open(() => jsonResponse({ items: [identity({ ready: false })] }));
    await startEmailRule();
    expect(alerts()).toContain('No ready organization mailbox is available. Connect or grant one in Email settings first.');
  });
});
