/** @jest-environment jsdom */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Providers } from '@/components/providers';
import { RfqIntakeLauncher } from './rfq-intake-form';
import { RFQ_INTAKE_COPY } from './rfq-intake-ui';

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }) }));

const copy = RFQ_INTAKE_COPY.en;
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const page = () => render(<Providers initialLocale="en"><RfqIntakeLauncher mode="phone" /></Providers>);

describe('phone RFQ intake draft', () => {
  const previousFetch = global.fetch;
  beforeEach(() => {
    localStorage.clear();
    global.fetch = jest.fn(async (url: string) => (url === '/api/proxy/auth/me'
      ? ok({ user: { id: 'user-1', tenantId: 'tenant-1' } })
      : ok({ items: [] }))) as never;
  });
  afterEach(() => { global.fetch = previousFetch; });

  it('brings back what the user typed after the page is reloaded', async () => {
    const user = userEvent.setup();
    const first = page();
    await user.click(await screen.findByRole('button', { name: copy.newRfq }));
    const note = await screen.findByLabelText(new RegExp(copy.sourceNote));
    await waitFor(() => expect((note as HTMLTextAreaElement).disabled).toBe(false));
    await user.type(note, 'Phone request: DHP486, 12 pcs');
    first.unmount();

    page();
    await waitFor(() => expect((screen.getByLabelText(new RegExp(copy.sourceNote)) as HTMLTextAreaElement).value)
      .toBe('Phone request: DHP486, 12 pcs'));
  });
});
