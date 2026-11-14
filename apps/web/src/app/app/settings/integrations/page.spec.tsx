/** @jest-environment jsdom */
import { render, screen, waitFor } from '@testing-library/react';
import { dict } from '@/lib/i18n';
import { jsonResponse } from '@/test-support/dom-shims.test';
import IntegrationsPage from './page';

jest.mock('@/components/providers', () => ({ useLocale: () => ({ t: dict.en, locale: 'en' }) }));

const i = dict.en.integrations;
const mailbox = (patch: Record<string, unknown> = {}) => ({
  ownership: 'ORGANIZATION',
  lifecycle: 'ACTIVE',
  canonicalEmail: 'operations@northwind-supply.example',
  readHealth: 'HEALTHY',
  sendHealth: 'HEALTHY',
  ...patch,
});

describe('integrations status cards', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  async function open(emailResponse: () => Response) {
    global.fetch = jest.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/messenger/connections')) {
        return jsonResponse({ connections: [{ id: 't', platform: 'telegram', webhookUrl: 'https://erp.example.test/hook', isActive: true, credentialConfigured: true }] });
      }
      if (url.includes('/quickbooks/account-mapping')) return jsonResponse({ mapping: null });
      if (url.endsWith('/email/connectors')) return emailResponse();
      if (url.endsWith('/integrations/config')) return jsonResponse({ items: [] });
      throw new Error(`unexpected request ${url}`);
    }) as never;
    render(<IntegrationsPage />);
    await waitFor(() => expect(screen.queryAllByText(i.checking)).toHaveLength(0));
  }
  const emailCard = () => (screen.getByRole('heading', { name: 'Organization email' }).closest('article') as HTMLElement).textContent ?? '';

  it('shows the organization email card and the Telegram card', async () => {
    await open(() => jsonResponse([]));
    expect(screen.getByRole('heading', { name: 'Organization email' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Telegram' })).toBeTruthy();
  });

  it('keeps a mailbox that needs reauthorization visible with its address instead of calling it connected', async () => {
    await open(() => jsonResponse([mailbox({ lifecycle: 'REAUTH_REQUIRED', readHealth: 'BLOCKED', sendHealth: 'BLOCKED' })]));
    expect(emailCard()).toContain('The email connection needs recovery to be completed. — operations@northwind-supply.example');
    expect(emailCard()).not.toContain(`${i.connected} —`);
  });

  it('counts only live organization mailboxes: personal and disconnected ones leave it not configured', async () => {
    await open(() => jsonResponse([mailbox({ ownership: 'PERSONAL' }), mailbox({ lifecycle: 'DISCONNECTED' })]));
    expect(emailCard()).toContain(i.notConfigured);
    expect(emailCard()).not.toContain('operations@northwind-supply.example');
  });

  it.each([
    ['healthy', {}, `${i.connected} — operations@northwind-supply.example`],
    ['blocked', { sendHealth: 'BLOCKED' }, 'A mailbox is blocked — reauthorization is required.'],
    ['degraded', { readHealth: 'DEGRADED' }, 'One email capability needs attention — operations@northwind-supply.example'],
    ['not yet checked', { readHealth: 'UNKNOWN' }, 'Connected, awaiting the first health check — operations@northwind-supply.example'],
  ])('reports a %s mailbox for what it is', async (_name, patch, expected) => {
    await open(() => jsonResponse([mailbox(patch)]));
    expect(emailCard()).toContain(expected);
  });

  it('lets one blocked mailbox decide the card even when another mailbox is healthy', async () => {
    await open(() => jsonResponse([mailbox(), mailbox({ canonicalEmail: 'sales@northwind-supply.example', sendHealth: 'BLOCKED' })]));
    expect(emailCard()).toContain('A mailbox is blocked — reauthorization is required.');
  });

  it('keeps the other cards working and says so when the mailbox list cannot be read', async () => {
    await open(() => jsonResponse({}, 503));
    expect(await screen.findByText('Email connections could not be checked.')).toBeTruthy();
    expect(screen.getByText(i.webhookActive.trim(), { exact: false })).toBeTruthy();
    expect(emailCard()).not.toContain(i.connected);
  });
});
