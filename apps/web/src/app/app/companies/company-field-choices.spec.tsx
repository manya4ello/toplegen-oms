/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { dict } from '@/lib/i18n';
import { CompanyUpsertForm } from './company-upsert-form';
import NewCompany from './new/page';
import type { CompanyWorkspace } from '@/lib/domain';

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn(), push: jest.fn() }) }));
jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'en', t: dict.en }) }));
jest.mock('@/hooks/use-unsaved-changes-guard', () => ({ useUnsavedChangesGuard: jest.fn() }));

const company = {
  id: 'test-company',
  legalName: 'Example Ltd',
  displayName: 'Example',
  countryCode: 'OLD',
  city: 'Imported locality',
  manager: 'Former employee',
  roles: ['customer'],
  isActive: true,
} as CompanyWorkspace['company'];
let sent: Record<string, unknown> | undefined;
let directoryUnavailable = false;
beforeEach(() => {
  sent = undefined;
  directoryUnavailable = false;
  global.fetch = jest.fn(async (input, init) => {
    const url = String(input);
    if (init?.method === 'PATCH' || init?.method === 'POST') {
      sent = JSON.parse(String(init.body));
      return { ok: true, json: async () => ({ ok: true, company: { id: 'new-company' } }) } as Response;
    }
    if (url.startsWith('/geography/IL'))
      return { ok: true, json: async () => [[1, 'Haifa', 'Хайфа', 'חיפה', '']] } as Response;
    if (url.startsWith('/geography/US'))
      return {
        ok: true,
        json: async () => [
          [2, 'Springfield', 'Спрингфилд', '', 'Illinois'],
          [3, 'Springfield', 'Спрингфилд', '', 'Missouri'],
        ],
      } as Response;
    if (url.includes('manager-options') && !directoryUnavailable) {
      const query = new URL(url, 'https://example.test').searchParams.get('q') || '';
      return {
        ok: true,
        json: async () => ({
          items:
            query && !'example operator'.includes(query.toLowerCase())
              ? []
              : [{ id: 'employee-id', displayName: 'Example Operator' }],
          selfOnly: false,
        }),
      } as Response;
    }
    return { ok: false } as Response;
  });
});

it('retains imported values, permits explicit removal and omits untouched selections from PATCH', async () => {
  const user = userEvent.setup();
  render(<CompanyUpsertForm company={company} />);
  expect((screen.getByRole('combobox', { name: 'Country' }) as HTMLInputElement).value).toBe('OLD');
  expect((screen.getByRole('combobox', { name: 'City' }) as HTMLInputElement).value).toBe(
    'Imported locality',
  );
  expect((screen.getByRole('combobox', { name: 'Manager' }) as HTMLInputElement).value).toBe(
    'Former employee',
  );
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(sent).toBeDefined());
  for (const key of ['countryCode', 'city', 'manager', 'managerUserId']) expect(sent).not.toHaveProperty(key);
  await user.click(screen.getByRole('button', { name: 'Clear · Manager' }));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(sent).toHaveProperty('managerUserId', null));
});

it('changes country by keyboard, keeps the old city visible and requires a deliberate city decision', async () => {
  const user = userEvent.setup();
  render(<CompanyUpsertForm company={company} />);
  const country = screen.getByRole('combobox', { name: 'Country' });
  await user.type(country, 'israe');
  await screen.findByRole('option', { name: /Israel/ });
  await user.keyboard('{ArrowDown}{Enter}');
  const city = screen.getByRole('combobox', { name: 'City' }) as HTMLInputElement;
  expect(city.value).toBe('Imported locality');
  expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  await user.type(city, 'Haif');
  await screen.findByRole('option', { name: /Haifa/ });
  await user.keyboard('{ArrowDown}{Enter}');
  const manager = screen.getByRole('combobox', { name: 'Manager' });
  await user.type(manager, 'Operator');
  await screen.findByRole('option', { name: 'Example Operator' });
  await user.keyboard('{ArrowDown}{Enter}');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(sent).toMatchObject({ countryCode: 'IL', city: 'Haifa', managerUserId: 'employee-id' }),
  );
  expect(sent).not.toHaveProperty('manager');
});

it('handles directory failure and empty searches in the new-company wizard without committing typed names', async () => {
  const user = userEvent.setup();
  directoryUnavailable = true;
  render(<NewCompany />);
  const manager = screen.getByRole('combobox', { name: 'Manager' });
  await user.click(manager);
  await screen.findByText(/Could not load options/);
  directoryUnavailable = false;
  await user.type(manager, 'unavailable');
  await screen.findByText('No matches');
  await user.keyboard('{Escape}');
  const name = screen.getByPlaceholderText('e.g. Acme Corp');
  fireEvent.change(name, { target: { value: 'Example org' } });
  await user.click(screen.getByRole('button', { name: dict.en.pages.newCompany.btnNext }));
  await waitFor(() => expect(sent).toMatchObject({ displayName: 'Example org', managerUserId: null }));
  expect(sent).not.toHaveProperty('manager');
});

it.each(['Illinois', 'Missouri'])(
  'preserves the selected Springfield in %s after saving and reopening',
  async (district) => {
    const user = userEvent.setup();
    const original = { ...company, countryCode: 'US', city: '' };
    const view = render(<CompanyUpsertForm company={original} />);
    await user.type(screen.getByRole('combobox', { name: 'City' }), 'Springfield');
    await user.click(await screen.findByRole('option', { name: 'Springfield (' + district + ')' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const city = 'Springfield (' + district + ')';
    await waitFor(() => expect(sent).toHaveProperty('city', city));
    view.unmount();
    render(<CompanyUpsertForm company={{ ...original, city: sent!.city as string }} />);
    expect((screen.getByRole('combobox', { name: 'City' }) as HTMLInputElement).value).toBe(city);
    sent = undefined;
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toBeDefined());
    expect(sent).not.toHaveProperty('city');
  },
);
