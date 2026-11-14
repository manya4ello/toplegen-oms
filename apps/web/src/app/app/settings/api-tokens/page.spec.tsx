/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { dict } from '@/lib/i18n';
import { jsonResponse } from '@/test-support/dom-shims.test';
import ApiTokensSettingsPage from './page';

jest.mock('@/components/providers', () => ({ useLocale: () => ({ t: dict.en, locale: 'en' }) }));

describe('AI & API settings', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  async function open(resourceUrl?: string) {
    global.fetch = jest.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/auth/me')) return jsonResponse({ user: { id: 'user-1', tenantId: 'tenant-1' } });
      if (url === '/api/api-tokens') return jsonResponse({ items: [] });
      if (url.endsWith('/oauth/connections')) return jsonResponse({ items: [], ...(resourceUrl ? { resourceUrl } : {}) });
      throw new Error(`unexpected request ${url}`);
    }) as never;
    render(<ApiTokensSettingsPage />);
    await screen.findByRole('heading', { level: 1, name: 'AI & API' });
  }

  it('leads with the remote MCP address and the copy-for-AI instructions, and keeps personal API tokens collapsed under Developer access', async () => {
    await open();

    expect(screen.getByText('https://api.toplegen.com/mcp', { selector: 'code' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Copy instructions for AI' })).toHaveLength(1);
    const address = screen.getByText('https://api.toplegen.com/mcp', { selector: 'code' });
    const developer = screen.getByText('Developer access').closest('details') as HTMLDetailsElement;
    expect(address.compareDocumentPosition(developer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(developer.open).toBe(false);
  });

  it('puts the installation\'s own MCP address into the instructions and never lets the AI ask for a password', async () => {
    await open('https://customer.example/mcp');
    const preview = document.querySelector('pre')?.textContent ?? '';

    expect(screen.getByText('https://customer.example/mcp', { selector: 'code' })).toBeTruthy();
    expect(preview).toContain('https://customer.example/mcp');
    expect(preview).toContain('Never ask me to send you a password');
  });

  it('shows the Claude connector steps and the completion check when Claude is chosen', async () => {
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Claude' }));

    expect(screen.getByText('Open Customize → Connectors in Claude.')).toBeTruthy();
    expect(screen.getByText('Add custom connector', { exact: false })).toBeTruthy();
    expect(screen.getByText('You are done when this client appears below under Connected AI clients.')).toBeTruthy();
  });
});
