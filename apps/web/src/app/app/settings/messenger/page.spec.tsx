/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { MessengerWorkspace } from '@/lib/domain';
import { dict } from '@/lib/i18n';
import { jsonResponse } from '@/test-support/dom-shims.test';
import MessengerSettingsPage from './page';

jest.mock('@/components/providers', () => ({ useLocale: () => ({ t: dict.en, locale: 'en' }) }));

const copy = dict.en.messenger;
const webhookUrl = 'https://erp.example.test/api/messenger/webhook/telegram';
const telegram = { id: 'telegram-1', platform: 'telegram', webhookUrl, isActive: true, credentialConfigured: true };

describe('messenger settings page', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  async function open(workspace: MessengerWorkspace, expectedHeading: string) {
    const fetcher = jest.fn().mockImplementation(async (url: string) =>
      jsonResponse(url.endsWith('/communication/policies') ? { items: [] } : url.endsWith('/users') ? { items: [] } : workspace),
    );
    global.fetch = fetcher as never;
    render(<MessengerSettingsPage />);
    await screen.findByText(expectedHeading);
    return fetcher;
  }
  const methods = (fetcher: jest.Mock) => fetcher.mock.calls.map(([, init]) => init?.method ?? 'GET');
  // The pill beside the "Status" row, not the other "Active" labels on the page.
  const status = () => screen.getByText(copy.step4Status).nextElementSibling?.textContent;
  const done = () => userEvent.click(screen.getByRole('button', { name: copy.step3Done }));

  it('resumes at linking team members when a Telegram bot is already active, and Done shows it as connected with its webhook', async () => {
    await open({ connections: [telegram], userLinks: [] }, copy.step3Heading);

    await done();

    expect(await screen.findByText(copy.step4Heading)).toBeTruthy();
    expect(status()).toBe(copy.step4Active);
    expect(screen.getByText(webhookUrl)).toBeTruthy();
    expect(screen.getByText(copy.policyHeading)).toBeTruthy();
  });

  it('starts the Telegram setup from step 1 when no bot is connected', async () => {
    await open({ connections: [], userLinks: [] }, copy.step1Heading);
    expect(screen.queryByText(copy.step3Heading)).toBeNull();
  });

  it.each([
    ['has no confirmed webhook', { webhookUrl: null }],
    ['has no stored credential', { credentialConfigured: false }],
  ])('does not report Telegram as active when the active connection %s', async (_name, patch) => {
    await open({ connections: [{ ...telegram, ...patch }], userLinks: [] }, copy.step3Heading);
    await done();

    expect(await screen.findByText(copy.step4WebhookMissing)).toBeTruthy();
    expect(status()).toBe(copy.step4NeedsAttention);
  });

  it('treats an inactive connection as not connected and restarts at step 1', async () => {
    await open({ connections: [{ ...telegram, isActive: false }], userLinks: [] }, copy.step1Heading);
    expect(screen.queryByText(copy.step3Heading)).toBeNull();
  });

  it('only reads while the page loads and the operator walks the steps (read-only holders trigger no writes)', async () => {
    const fetcher = await open({ connections: [telegram], userLinks: [] }, copy.step3Heading);
    await done();
    await screen.findByText(copy.step4Heading);
    expect(methods(fetcher).every((method) => method === 'GET')).toBe(true);
  });
});
