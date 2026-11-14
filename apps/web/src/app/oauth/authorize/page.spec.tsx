/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import OAuthAuthorizePage from './page';
import { apiFetch } from '@/lib/api';
jest.mock('@/lib/api', () => ({ apiFetch: jest.fn() }));
jest.mock('@/lib/session', () => ({ getSessionToken: async () => 'synthetic-browser-session' }));
jest.mock('next/navigation', () => ({ redirect: jest.fn() }));
jest.mock('./authorization-card', () => ({ AuthorizationCard: () => <button>Allow connection</button> }));
jest.mock('./authorization-error', () => ({ AuthorizationError: () => <p role="alert">Invalid connection request</p> }));
const description = { clientName: 'Synthetic AI', redirectHost: 'client.example:8443', redirectLoopback: false, clientVerified: false };

describe('OAuth receiver description admission', () => {
  it.each([
    undefined, {}, { ...description, redirectHost: undefined }, { ...description, redirectLoopback: 'false' },
    { ...description, clientVerified: true }, { ...description, redirectHost: 'another.example' },
    { ...description, redirectLoopback: true }, { ...description, clientName: '' },
  ])('does not offer Allow for missing or inconsistent API receiver metadata (%p)', async authorization => {
    jest.mocked(apiFetch).mockImplementation(async path => path.startsWith('/auth/me')
      ? { user: { displayName: 'Synthetic user', login: 'synthetic' } } as never : authorization as never);
    render(await OAuthAuthorizePage({ searchParams: Promise.resolve({ redirect_uri: 'https://client.example:8443/cb' }) }));
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Allow connection' })).toBeNull();
  });
  it('offers consent when the validated receiver metadata agrees with the request', async () => {
    jest.mocked(apiFetch).mockImplementation(async path => path.startsWith('/auth/me')
      ? { user: { displayName: 'Synthetic user', login: 'synthetic' } } as never : description as never);
    render(await OAuthAuthorizePage({ searchParams: Promise.resolve({ redirect_uri: 'https://client.example:8443/cb' }) }));
    expect(screen.getByRole('button', { name: 'Allow connection' })).toBeTruthy();
  });
});
