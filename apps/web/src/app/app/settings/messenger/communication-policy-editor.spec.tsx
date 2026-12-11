/** @jest-environment jsdom */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CommunicationPolicyRecord } from '@/lib/domain';
import { dict } from '@/lib/i18n';
import { jsonResponse } from '@/test-support/dom-shims.test';
import { CommunicationPolicyEditor } from './communication-policy-editor';

const copy = dict.en.messenger;
const existing: CommunicationPolicyRecord = {
  id: 'policy-1',
  roleCode: 'sales_manager',
  channel: 'telegram',
  action: 'reply',
  riskLevel: 'attention',
  autonomyMode: 'approval_required',
  isActive: true,
};

const user = userEvent.setup({ delay: null });

describe('communication policy editor', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  function setup(policies: CommunicationPolicyRecord[], response: (sent: Record<string, unknown>) => Response) {
    const fetcher = jest.fn().mockImplementation(async (url: string, init?: RequestInit) => url === '/api/proxy/roles'
      ? jsonResponse({ items: [{ code: 'sales_manager', displayName: 'Sales manager' }, { code: 'director', displayName: 'Director' }] })
      : response(JSON.parse(String(init?.body ?? '{}'))));
    global.fetch = fetcher as never;
    render(<CommunicationPolicyEditor locale="en" initialPolicies={policies} />);
    return fetcher;
  }
  const putBodies = (fetcher: jest.Mock) =>
    fetcher.mock.calls.filter(([, init]) => init?.method === 'PUT').map(([, init]) => JSON.parse(init.body));
  const save = () => user.click(screen.getByRole('button', { name: copy.policySave }));
  const rows = () => within(screen.getByRole('table')).getAllByRole('row').slice(1) as HTMLElement[];

  it('a policy saved without touching the form asks for approval on every role, for email replies', async () => {
    const fetcher = setup([], () => jsonResponse({ id: 'policy-new', roleCode: '*', channel: 'email', action: 'reply', riskLevel: 'normal', autonomyMode: 'approval_required', isActive: true }));

    await save();

    expect(await screen.findByText(copy.policySaved)).toBeTruthy();
    expect(fetcher.mock.calls[0][0]).toBe('/api/proxy/communication/policies');
    expect(putBodies(fetcher)).toEqual([
      { roleCode: '*', channel: 'email', action: 'reply', riskLevel: 'normal', autonomyMode: 'approval_required', isActive: true },
    ]);
    expect(within(rows()[0] as HTMLElement).getAllByRole('cell')[0]?.textContent).toBe('*');
  });

  it('sends the whole role/channel/action/risk/mode matrix the operator picked, with the selected role code', async () => {
    const fetcher = setup([], () => jsonResponse({ id: 'policy-new' }));

    const role = screen.getByLabelText(copy.policyRole);
    await user.clear(role);
    await user.type(role, 'manager');
    await user.click(await screen.findByRole('option', { name: /Sales manager/ }));
    await user.selectOptions(screen.getByLabelText(copy.policyChannel), 'telegram');
    await user.selectOptions(screen.getByLabelText(copy.policyAction), 'alert');
    await user.selectOptions(screen.getByLabelText(copy.policyRisk), 'urgent');
    await user.selectOptions(screen.getByLabelText(copy.policyMode), 'draft_only');
    await user.click(screen.getByLabelText(copy.policyActive));
    await save();

    expect(await screen.findByText(copy.policySaved)).toBeTruthy();
    expect(putBodies(fetcher)).toEqual([
      { roleCode: 'sales_manager', channel: 'telegram', action: 'alert', riskLevel: 'urgent', autonomyMode: 'draft_only', isActive: false },
    ]);
  });

  it('replaces the row of an identical scope but keeps scopes that differ only by risk as separate rows', async () => {
    const echo = (sent: Record<string, unknown>) => jsonResponse({ id: `saved-${String(sent.riskLevel)}-${String(sent.autonomyMode)}`, ...sent });
    setup([existing], echo);

    await user.click(screen.getByRole('button', { name: copy.policyEdit }));
    await user.selectOptions(screen.getByLabelText(copy.policyMode), 'draft_only');
    await save();
    expect(await screen.findByText(copy.policySaved)).toBeTruthy();
    expect(rows()).toHaveLength(1);
    expect(rows()[0]?.textContent).toContain(copy.policyDraftOnly);

    await user.click(screen.getByRole('button', { name: copy.policyEdit }));
    await user.selectOptions(screen.getByLabelText(copy.policyRisk), 'urgent');
    await save();
    await screen.findByText(copy.policyUrgent, { selector: 'td' });
    expect(rows()).toHaveLength(2);
  });

  it('shows the save error and keeps the operator input when the API refuses the policy', async () => {
    setup([], () => jsonResponse({ message: 'nope' }, 400));
    const role = screen.getByLabelText(copy.policyRole);
    await user.clear(role);
    await user.type(role, 'director');
    await user.click(await screen.findByRole('option', { name: /Director/ }));
    await save();

    expect((await screen.findByRole('alert')).textContent).toBe(copy.policySaveError);
    expect((role as HTMLInputElement).value).toBe('Director');
    expect((screen.getByRole('button', { name: copy.policySave }) as HTMLButtonElement).disabled).toBe(false);
  });
});
