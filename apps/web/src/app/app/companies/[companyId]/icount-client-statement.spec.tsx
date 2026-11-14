/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import { jsonResponse } from '@/test-support/dom-shims.test';
import { CompanyICountStatement } from './icount-client-statement';
jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'en' }) }));
const oldFetch = global.fetch;
afterEach(() => { global.fetch = oldFetch; });

it('uses the authorized customer-balances projection and labels an external credit separately from native balances', async () => {
  const fetchMock = jest.fn().mockResolvedValue(jsonResponse({ source: 'toplegen_balance_ledger', totals: [], externalStatement: {
    available: true, outcome: 'matched', receiptConfirmed: true, requestedPeriod: { startDate: '2026-10-01', endDate: '2026-10-31' },
    retrievedFrom: '2026-11-04T10:00:00Z', retrievedThrough: '2026-11-04T10:00:01Z',
    opening: { amount: '20', date: '2026-10-01' }, source: { closing: '50', closingDate: '2026-10-20' }, computed: { closing: '50' },
  } })); global.fetch = fetchMock;
  render(<CompanyICountStatement companyId="customer-id" />);
  expect(await screen.findByText('Statement summary matches')).toBeTruthy();
  expect(fetchMock.mock.calls[0][0]).toBe('/api/proxy/api/v1/companies/customer-id/customer-balances?limit=1');
  expect(screen.getByText(/ISO currency is unverified. This is separate from native receivables/)).toBeTruthy();
  expect(screen.getByText('Negative closing: debt. Positive closing: customer credit.')).toBeTruthy();
  expect(screen.queryByText('ILS')).toBeNull();
});
it('does not show a denied request or absent legacy child as a matched zero balance', async () => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({}, 403));
  const view = render(<CompanyICountStatement companyId="customer-id" />);
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByText('Statement summary matches')).toBeNull();
  view.unmount(); global.fetch = jest.fn().mockResolvedValue(jsonResponse({ totals: [] }));
  render(<CompanyICountStatement companyId="customer-id" />);
  expect(await screen.findByText('No verified statement is available for this customer.')).toBeTruthy();
});
it('shows known mismatching amounts with incomplete state when the latest receipt is unconfirmed', async () => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ externalStatement: { available: true, outcome: 'matched', receiptConfirmed: false,
    source: { closing: '-70', closingDate: '2026-10-20' }, computed: null, opening: null, requestedPeriod: null } }));
  render(<CompanyICountStatement companyId="customer-id" />);
  expect(await screen.findByText('Statement reconciliation is incomplete')).toBeTruthy();
  expect(screen.queryByText('Statement summary matches')).toBeNull();
  expect(screen.getAllByText('—')).toHaveLength(2);
});
