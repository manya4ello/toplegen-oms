/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import { jsonResponse } from '@/test-support/dom-shims.test';
import { ICountSyncStatus } from './sync-status';

jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'en' }) }));

describe('iCount sync status', () => {
  const oldFetch = global.fetch;
  afterEach(() => { global.fetch = oldFetch; });
  it('shows an unavailable response as an error rather than no runs or a match', async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({}, 403));
    render(<ICountSyncStatus />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText('Imported documents match iCount')).toBeNull();
    expect(screen.queryByText('Document synchronization has not run yet.')).toBeNull();
  });
  it('distinguishes a disabled schedule and an empty history', async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ schedule: { enabled: false, intervalMinutes: 60 }, lastRun: null }));
    render(<ICountSyncStatus />);
    expect(await screen.findByText('Automatic sync is off')).toBeTruthy();
    expect(screen.getByText('Document synchronization has not run yet.')).toBeTruthy();
  });
  it('shows incomplete evidence and keeps native receivables outside the mirror claim', async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ schedule: { enabled: true, intervalMinutes: 60 }, lastRun: {
      status: 'done', startedAt: '2026-11-04T10:00:00Z', finishedAt: '2026-11-04T10:00:01Z', errorNote: null,
      recordsCreated: 0, recordsUpdated: 3, reportJson: { outcome: 'incomplete', sourceCount: 3, localCount: 3, missingCount: 0, unexpectedCount: 0, unknownFinancialCount: 1, differences: [] },
    } }));
    render(<ICountSyncStatus />);
    expect(await screen.findByText('Reconciliation is incomplete')).toBeTruthy();
    expect(screen.getByText(/Native ledger receivables require a separate reconciliation/)).toBeTruthy();
    expect(screen.queryByText('Imported documents match iCount')).toBeNull();
  });
  it('identifies the customer with a difference and links to their actual company card', async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ schedule: { enabled: true, intervalMinutes: 60 }, lastRun: {
      status: 'done', startedAt: '2026-11-04T10:00:00Z', recordsCreated: 0, recordsUpdated: 1,
      reportJson: { outcome: 'mismatch', sourceCount: 1, localCount: 1, missingCount: 0, unexpectedCount: 0, unknownFinancialCount: 0, documentMismatchCount: 1,
        differences: [{ companyId: 'synthetic-company', companyName: 'Synthetic Customer', currencyCode: 'ILS', sourceRemaining: '100.00', localRemaining: '80.00' }] },
    } }));
    render(<ICountSyncStatus />);
    const link = await screen.findByRole('link', { name: 'Synthetic Customer' });
    expect(link.getAttribute('href')).toBe('/app/companies/synthetic-company');
    expect(screen.getByText('Status or amount differences: 1')).toBeTruthy();
  });
  it('shows interrupted writes and unknown reconciliation counts without replacing them with zero', async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ schedule: { enabled: true, intervalMinutes: 60 }, lastRun: {
      status: 'failed', startedAt: '2026-11-04T10:00:00Z', recordsCreated: 1, recordsUpdated: 0,
      reportJson: { outcome: 'incomplete', sourceCount: 2, localCount: null, missingCount: null, unexpectedCount: null,
        unknownFinancialCount: null, documentMismatchCount: null, differences: [],
        writeProgress: { phase: 'interrupted', countsExact: false, pending: null } },
    } }));
    render(<ICountSyncStatus />);
    expect(await screen.findByText('Synchronization failed')).toBeTruthy();
    expect(screen.getByText(/Missing: —/)).toBeTruthy();
    expect(screen.getByText(/Run it again: previously imported documents will be updated without duplicates/)).toBeTruthy();
    expect(screen.getByText('Some write outcomes could not be confirmed.')).toBeTruthy();
    expect(screen.queryByText('Imported documents match iCount')).toBeNull();
  });
});
