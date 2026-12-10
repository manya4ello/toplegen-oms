/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { participantRoles, type TransactionParticipants } from '@/lib/transaction-participants';
import { installBrowserShims, jsonResponse } from '@/test-support/dom-shims.test';
import { ParticipantsEditor } from './transaction-participants';

installBrowserShims();

const refresh = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
jest.mock('./providers', () => ({ useLocale: () => ({ locale: 'en' }) }));

const saved = {
  schemaVersion: 1, scheme: 'direct_customer',
  ...Object.fromEntries(participantRoles.map(role => [role, { companyId: role, name: `Fixture ${role}` }])),
} as TransactionParticipants;
const renderEditor = (version: number) =>
  <ParticipantsEditor entity="rfqs" id="fixture-rfq" value={saved} version={version} actorScope="fixture-staff" canEdit />;

it.each(['refresh', 'conflict'] as const)('keeps an open routing draft bound to its original version after a %s', async trigger => {
  const staff = userEvent.setup({ delay: null });
  const attempts: unknown[] = [];
  const options = participantRoles.map(role => ({ id: role, displayName: `Fixture ${role}` }));
  const previousFetch = global.fetch;
  global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== 'PATCH') return jsonResponse({ items: options, total: options.length });
    attempts.push(JSON.parse(String(init.body)));
    return jsonResponse({ code: 'RFQ_PARTICIPANT_VERSION_CHANGED' }, 409);
  }) as typeof fetch;
  try {
    const view = render(renderEditor(3));
    await staff.click(await screen.findByRole('button', { name: 'Edit participants' }));
    const scheme = await screen.findByRole('combobox', { name: 'Transaction scheme' });
    await staff.selectOptions(scheme, 'dealer_sale');
    await staff.click(screen.getByRole('button', { name: 'Review changes' }));
    const save = screen.getByRole('button', { name: 'Confirm participants and recalculate draft prices' }) as HTMLButtonElement;

    if (trigger === 'refresh') view.rerender(renderEditor(4));
    else await staff.click(save);

    expect((await screen.findByRole('alert')).textContent).toContain('Participants changed after you opened this draft.');
    expect((screen.getByRole('combobox', { name: 'Transaction scheme' }) as HTMLSelectElement).value).toBe('dealer_sale');
    expect((screen.getByRole('button', { name: 'Confirm participants and recalculate draft prices' }) as HTMLButtonElement).disabled).toBe(true);
    expect(attempts).toEqual(trigger === 'conflict' ? [
      expect.objectContaining({ expectedVersion: 3, participants: expect.objectContaining({ scheme: 'dealer_sale' }) }),
    ] : []);
    expect(sessionStorage.length).toBe(0);
  } finally {
    global.fetch = previousFetch;
    sessionStorage.clear();
  }
});
