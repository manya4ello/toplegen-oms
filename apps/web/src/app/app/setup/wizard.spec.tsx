/** @jest-environment jsdom */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { jsonResponse } from '@/test-support/dom-shims.test';
import { emailSettingsCopy } from '../settings/email/email-settings-copy';
import { isOrganizationEmailReady, OnboardingWizard } from './wizard';

const mockReplace = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: jest.fn(),
    refresh: jest.fn(),
    replace: mockReplace,
  }),
}));

jest.mock('@/components/providers', () => ({
  useLocale: () => ({ locale: 'en' }),
}));

const tenant = {
  id: 'tenant-1',
  name: 'Northwind Supply',
  country: 'IL',
  defaultLocale: 'en',
  defaultCurrency: 'ILS',
  activeCurrencies: ['ILS', 'USD'],
  plan: 'self_hosted',
  onboardingCompleted: false,
  createdAt: '2026-07-18T00:00:00.000Z',
};

// The embedded email view is loaded once its "Other mail server" fallback is on screen.
const emailViewLoaded = () => screen.findByText(emailSettingsCopy('en').other);

const mailbox = (patch: Record<string, unknown> = {}) => ({
  id: 'mailbox-1', provider: 'GOOGLE', ownership: 'ORGANIZATION', canonicalEmail: 'operations@northwind-supply.example',
  lifecycle: 'ACTIVE', readHealth: 'HEALTHY', sendHealth: 'HEALTHY', inboundCutoffAt: '2026-07-19T00:00:00.000Z',
  historySyncState: 'NOT_REQUESTED', historyProcessedCount: 0, grants: [], ...patch,
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  mockReplace.mockClear();
});

function open(initialStep: 1 | 2 | 3 | 4, connectors: () => Response = () => jsonResponse([])) {
  global.fetch = jest.fn().mockImplementation(async (url: string) => {
    if (url.endsWith('/email/connectors')) return connectors();
    if (url.endsWith('/auth/me')) return jsonResponse({ user: { permissions: ['email.connections.organization.manage'] } });
    if (url.endsWith('/email/oauth/providers')) return jsonResponse({ items: [] });
    if (url.endsWith('/email/oauth/authorizations')) return jsonResponse({ items: [] });
    if (url.endsWith('/proxy/users') || url.endsWith('/proxy/roles')) return jsonResponse({ items: [] });
    throw new Error(`unexpected request ${url}`);
  }) as never;
  return render(<OnboardingWizard tenant={tenant} initialStep={initialStep} />);
}

describe('OnboardingWizard navigation continuity', () => {
  it('resumes the Users step and keeps settings in the same tab', () => {
    const { container } = open(2);

    expect(screen.getByText('Invite your team')).toBeTruthy();
    expect(container.querySelector('a[href="/app/settings/users"]')).not.toBeNull();
    expect(container.querySelector('a[target="_blank"]')).toBeNull();
  });

  it('resumes the embedded organization-email step without leaving setup', async () => {
    const { container } = open(3);

    expect(screen.getByText('Connect organization email')).toBeTruthy();
    await emailViewLoaded();
    expect(screen.getByRole('button', { name: 'Skip for now' })).toBeTruthy();
    expect(container.textContent).toContain('Email is not ready');
    expect(container.querySelector('a[href="/app/settings/integrations"]')).toBeNull();
  });

  it('does not report a degraded connector with a blocked capability as ready', () => {
    expect(
      isOrganizationEmailReady({
        ownership: 'ORGANIZATION',
        lifecycle: 'DEGRADED',
        readHealth: 'HEALTHY',
        sendHealth: 'BLOCKED',
      }),
    ).toBe(false);
    expect(
      isOrganizationEmailReady({
        ownership: 'ORGANIZATION',
        lifecycle: 'ACTIVE',
        readHealth: 'HEALTHY',
        sendHealth: 'HEALTHY',
      }),
    ).toBe(true);
  });

  it('keeps the four-step progress in a four-column grid on narrow screens so Hebrew labels cannot overflow', async () => {
    const { container } = open(3);
    await emailViewLoaded();
    const nav = container.querySelector('nav') as HTMLElement;
    expect(nav.className).toMatch(/\bgrid grid-cols-4\b.*\bsm:flex\b/);
    expect(nav.querySelector('.min-w-0')).not.toBeNull();
  });
});

describe('OnboardingWizard email readiness', () => {
  it('reads Finish readiness from the connector list, and trusts only an operational organization mailbox', async () => {
    const ready = open(4, () => jsonResponse([mailbox()]));
    expect(await screen.findByText('✓ Organization email is ready')).toBeTruthy();
    expect(screen.queryByText(/Email is not ready/)).toBeNull();
    ready.unmount();

    open(4, () => jsonResponse([mailbox({ ownership: 'PERSONAL' })]));
    expect(await screen.findByText('○ Email is not ready')).toBeTruthy();
    expect(screen.queryByText('✓ Organization email is ready')).toBeNull();
  });

  it('says readiness is unknown, not ready, when the connector list cannot be read', async () => {
    open(4, () => jsonResponse({}, 503));
    expect(await screen.findByText('○ Email readiness could not be confirmed')).toBeTruthy();
    expect(screen.getByText('You can finish setup and check Email settings afterward.', { exact: false })).toBeTruthy();
    expect(screen.queryByText('✓ Organization email is ready')).toBeNull();
    expect(screen.queryByText('○ Email is not ready')).toBeNull();
  });

  it('skipping organization email moves to Finish, which then shows email as not ready', async () => {
    open(3);
    await emailViewLoaded();
    await userEvent.click(screen.getByRole('button', { name: 'Skip for now' }));

    expect(mockReplace).toHaveBeenCalledWith('/app/setup?step=finish', { scroll: false });
    expect(await screen.findByText('○ Email is not ready')).toBeTruthy();
    expect(screen.getByText(/all set!/)).toBeTruthy();
    expect(screen.getAllByRole('status').length).toBeGreaterThan(0);
  });

  it('offers Continue instead of Skip once the embedded organization mailbox is ready', async () => {
    open(3, () => jsonResponse([mailbox()]));
    await emailViewLoaded();
    expect(await screen.findByRole('button', { name: 'Continue' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Skip for now' })).toBeNull();
  });
});
