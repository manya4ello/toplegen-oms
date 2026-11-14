/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import { ICountClientLedgerReport, type ClientStatementReport } from './client-ledger-report';
let mockLocale: 'en' | 'ru' | 'he' = 'en';
jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: mockLocale }) }));
afterEach(() => { mockLocale = 'en'; });
const report = (): ClientStatementReport => ({ phase: 'verified', outcome: 'matched',
  requestedPeriod: { startDate: '2026-10-01', endDate: '2026-10-31' }, retrievedFrom: '2026-11-04T10:00:00Z', retrievedThrough: '2026-11-04T10:00:01Z',
  sourceClientCount: 1, attemptedCount: 1, notAttemptedCount: 0, clientSetStable: true, reasons: [],
  clients: [{ sourceClientId: '77', companyId: 'customer-id', mapping: 'mapped', outcome: 'matched', entryCount: 3, differenceCount: 0, detailsOmitted: 0,
    presentation: { binding: 'confirmed', companyId: 'customer-id', companyDisplayName: 'Current Synthetic Customer' },
    opening: { amount: '0', date: '2026-10-01' }, source: { debit: '100', credit: '30', closing: '-70', closingDate: '2026-10-20' }, computed: { debit: '100', credit: '30', closing: '-70' } }] });

it('shows signed external summaries, actual period/closing date and the unverified ISO separately from native AR', () => {
  render(<ICountClientLedgerReport report={report()} receiptConfirmed />);
  expect(screen.getAllByText('Statement summaries agree with iCount')).toHaveLength(2);
  expect(screen.getAllByText('-70')).toHaveLength(2);
  expect(screen.getByText('2026-10-20')).toBeTruthy();
  expect(screen.getByText(/iCount base unit; ISO currency is unverified/)).toBeTruthy();
  expect(screen.getByText(/Negative closing amounts mean debt/)).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Current Synthetic Customer' }).getAttribute('href')).toBe('/app/companies/customer-id');
  expect(screen.queryByRole('link', { name: '77' })).toBeNull();
  expect(screen.queryByText('ILS')).toBeNull();
});
it('does not turn legacy/missing or unconfirmed statements into a matched result', () => {
  const view = render(<ICountClientLedgerReport receiptConfirmed={false} />);
  expect(screen.getByText('Customer statement reconciliation has not run.')).toBeTruthy();
  view.rerender(<ICountClientLedgerReport report={report()} receiptConfirmed={false} />);
  expect(screen.queryByText('Statement summaries agree with iCount')).toBeNull();
  expect(screen.getByText('The final receipt is unconfirmed.')).toBeTruthy();
});
it('shows source coverage gaps, null amounts and unbound customers without assuming zero', () => {
  const value = report(); value.outcome = 'incomplete'; value.sourceClientCount = 2; value.notAttemptedCount = 1;
  Object.assign(value.clients[0], { sourceClientId: '78', companyId: null, mapping: 'unmapped', outcome: 'incomplete', source: null, computed: null, opening: null,
    presentation: { binding: 'unmapped', companyId: null, companyDisplayName: null } });
  render(<ICountClientLedgerReport report={value} receiptConfirmed />);
  expect(screen.getByText('Customers attempted / in source: 1 / 2 · Not checked: 1')).toBeTruthy();
  expect(screen.getByText('iCount customer #78 — not linked')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Import iCount customers' }).getAttribute('href')).toBe('/app/settings/migration');
  expect(screen.getByText(/select Clients and choose Run sync/)).toBeTruthy();
  expect(screen.getAllByText('—')).toHaveLength(3);
});

it('does not reuse a stale snapshot link or pretend an unchecked legacy row has a current CRM name', () => {
  const value = report(); value.clients[0].presentation = { binding: 'changed', companyId: null, companyDisplayName: null };
  const view = render(<ICountClientLedgerReport report={value} receiptConfirmed />);
  expect(screen.getByText('iCount customer #77 — CRM link changed')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Check CRM customers' }).getAttribute('href')).toBe('/app/companies');
  expect(screen.queryByRole('link', { name: 'Current Synthetic Customer' })).toBeNull();
  delete value.clients[0].presentation;
  view.rerender(<ICountClientLedgerReport report={value} receiptConfirmed />);
  expect(screen.getByText('iCount customer #77 — current CRM link not checked')).toBeTruthy();
});

it('keeps the 200-row RTL amount region keyboard focusable with an accessible name', () => {
  mockLocale = 'he';
  const value = report();
  const amount = '123456789012345678901234.123456789012';
  value.clients = Array.from({ length: 200 }, (_, n) => ({ ...value.clients[0], sourceClientId: String(n + 1),
    source: { ...value.clients[0].source!, closing: `-${amount}` }, computed: { ...value.clients[0].computed!, closing: `-${amount}` } }));
  value.sourceClientCount = value.attemptedCount = 200;
  render(<ICountClientLedgerReport report={value} receiptConfirmed />);
  const scroll = screen.getByRole('region', { name: 'סכומי כרטסות לקוחות' });
  scroll.focus();
  expect(document.activeElement).toBe(scroll);
  expect(scroll.closest('section')?.getAttribute('dir')).toBe('rtl');
  expect(screen.getAllByRole('row')).toHaveLength(201);
});
