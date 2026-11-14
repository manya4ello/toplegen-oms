/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import MigrationPage from './page';
import wire from './sync-wire.fixture.json';
jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'en' }) }));

describe('migration consumes native sync arrays', () => {
  let runBody: unknown, logsBody: unknown;
  beforeEach(() => {
    runBody = wire.results; logsBody = wire.logs;
    global.fetch = jest.fn(async input => {
      const path = String(input);
      const body = path.includes('/sync/run') ? runBody : path.includes('/sync/logs') ? logsBody : { companies: 0, products: 0, balanceEntries: 0, lastImportAt: null };
      return { ok: true, json: async () => body } as Response;
    });
  });
  afterEach(() => jest.restoreAllMocks());

  it('renders done/partial/failed bare results and real log statuses/startedAt without hiding failed records', async () => {
    render(<MigrationPage />);
    expect(await screen.findByText('Running')).toBeTruthy();
    expect(screen.getByText('Partial')).toBeTruthy();
    expect(screen.getByText(new Date(wire.logs[0].startedAt).toLocaleString('en-GB'))).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Run sync' }));
    const results = within(await screen.findByRole('region', { name: 'Synchronization results' }));
    expect(results.getByText('Two source records could not be read')).toBeTruthy();
    expect(results.getByText('Provider unavailable')).toBeTruthy();
    expect(results.getByText(/Counts are not fully confirmed/)).toBeTruthy();
    expect(results.getByText(/Remaining: unknown/)).toBeTruthy();
    expect(results.getAllByText('2').length).toBeGreaterThan(0);
  });

  it.each([{ results: wire.results }, [{ ...wire.results[0], recordsCreated: '2' }], null])(
    'shows an invalid run response and removes previous successful results (%p)', async malformed => {
      render(<MigrationPage />);
      fireEvent.click(screen.getByRole('button', { name: 'Run sync' }));
      await screen.findByRole('region', { name: 'Synchronization results' });
      runBody = malformed;
      fireEvent.click(screen.getByRole('button', { name: 'Run sync' }));
      expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('Invalid synchronization response'));
      expect(screen.queryByRole('region', { name: 'Synchronization results' })).toBeNull();
    },
  );

  it('shows invalid log responses instead of silently removing history', async () => {
    logsBody = { items: wire.logs };
    render(<MigrationPage />);
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('Could not load recent syncs'));
    expect(screen.queryByText('Invalid Date')).toBeNull();
  });

  it.each([undefined, { outcome: 'matched', clientLedger: { outcome: 'incomplete', phase: 'verified' } }])(
    'does not declare document history done without both completed checks (%p)', async reportJson => {
      logsBody = [{ ...wire.logs[0], entityType: 'documents', reportJson }];
      render(<MigrationPage />);
      expect(await screen.findByText('Unconfirmed')).toBeTruthy();
      expect(screen.queryByText('Done')).toBeNull();
    },
  );
  it('accepts a verified document log without the run-only receiptPersisted field', async () => {
    logsBody = [{ ...wire.logs[0], entityType: 'documents', reportJson: { outcome: 'matched', clientLedger: { outcome: 'matched', phase: 'verified' } } }];
    render(<MigrationPage />);
    expect(await screen.findByText('Done')).toBeTruthy();
  });
});
