/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { jsonResponse } from '@/test-support/dom-shims.test';
import ICountSettingsPage from './page';

jest.mock('./sync-status', () => ({ ICountSyncStatus: () => null }));

describe('iCount selected authentication form', () => {
  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;
  let rejectSave: boolean;
  beforeEach(() => {
    rejectSave = false;
    fetchMock = jest.fn(async (_url, init?: RequestInit) => init?.method === 'PUT'
      ? jsonResponse(rejectSave ? { message: 'iCount credentials could not be verified. Nothing was saved.' } : {}, rejectSave ? 400 : 200)
      : jsonResponse({ items: [] }));
    global.fetch = fetchMock;
  });
  afterEach(() => { global.fetch = originalFetch; });
  const puts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT');
  const fill = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

  it('verifies a token with blank CID and never sends a fake CID/login credential', async () => {
    render(<ICountSettingsPage />);
    const token = await screen.findByLabelText(/^API Token/);
    expect(screen.getByLabelText(/Account name \(CID\)/).getAttribute('aria-required')).toBe('false');
    expect(screen.getByText(/Token authentication does not require CID/)).toBeTruthy();
    fireEvent.change(token, { target: { value: 'synthetic-ui-token' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save & verify' }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(JSON.parse(puts()[0][1].body)).toEqual({ provider: 'icount', credentials: { apiToken: 'synthetic-ui-token' }, isActive: true });
    expect(await screen.findByText('Connection verified — iCount configuration saved.')).toBeTruthy();
    expect((screen.getByLabelText(/^API Token/) as HTMLInputElement).value).toBe('');
  });

  it('requires CID for session login and preserves password characters without sending an old token', async () => {
    render(<ICountSettingsPage />); await screen.findByLabelText(/^API Token/);
    fill(/^API Token/, 'stale-ui-token');
    fireEvent.click(screen.getByRole('button', { name: 'Email + Password' }));
    fill(/Email or username/, 'user@example.test'); fill(/^Password/, ' password stays exact ');
    expect(screen.getByLabelText(/Account name \(CID\)/).getAttribute('aria-required')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Save & verify' }));
    expect(screen.getByText('Account name (CID) is required.')).toBeTruthy(); expect(puts()).toHaveLength(0);
    fill(/Account name \(CID\)/, 'legacy-account');
    fireEvent.click(screen.getByRole('button', { name: 'Save & verify' }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(JSON.parse(puts()[0][1].body).credentials).toEqual({ cid: 'legacy-account', user: 'user@example.test', pass: ' password stays exact ' });
    await screen.findByText('Connection verified — iCount configuration saved.');
  });

  it('retains a supplied legacy CID in token mode while excluding stale login inputs', async () => {
    render(<ICountSettingsPage />); await screen.findByLabelText(/^API Token/);
    fireEvent.click(screen.getByRole('button', { name: 'Email + Password' }));
    fill(/Account name \(CID\)/, 'legacy-account'); fill(/Email or username/, 'stale-user'); fill(/^Password/, 'stale-password');
    fireEvent.click(screen.getByRole('button', { name: 'API Token (recommended)' })); fill(/^API Token/, 'synthetic-ui-token');
    fireEvent.click(screen.getByRole('button', { name: 'Save & verify' }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(JSON.parse(puts()[0][1].body).credentials).toEqual({ cid: 'legacy-account', apiToken: 'synthetic-ui-token' });
    await screen.findByText('Connection verified — iCount configuration saved.');
  });

  it('does not show a successful save or clear the correction input when verification is rejected', async () => {
    rejectSave = true;
    render(<ICountSettingsPage />); await screen.findByLabelText(/^API Token/); fill(/^API Token/, 'rejected-synthetic-token');
    fireEvent.click(screen.getByRole('button', { name: 'Save & verify' }));
    expect(await screen.findByText('iCount credentials could not be verified. Nothing was saved.')).toBeTruthy();
    expect(screen.queryByText('Connection verified — iCount configuration saved.')).toBeNull();
    expect((screen.getByLabelText(/^API Token/) as HTMLInputElement).value).toBe('rejected-synthetic-token');
  });

  it('rejects a blank token without a request instead of asking token users for CID', async () => {
    render(<ICountSettingsPage />); await screen.findByLabelText(/^API Token/); fill(/^API Token/, '   ');
    fireEvent.click(screen.getByRole('button', { name: 'Save & verify' }));
    expect(screen.getByText('API token is required for this method.')).toBeTruthy();
    expect(screen.queryByText('Account name (CID) is required.')).toBeNull(); expect(puts()).toHaveLength(0);
  });
});
