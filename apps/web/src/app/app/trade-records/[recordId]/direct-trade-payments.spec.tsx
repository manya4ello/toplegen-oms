/** @jest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { installBrowserShims, jsonResponse } from '@/test-support/dom-shims.test';
import type { DirectTradeRecordItem } from '@/lib/domain';
import { buildDirectTradeRequest, buildDirectTradeSearch, DEFAULT_DIRECT_TRADE_QUERY, DirectTradeRecordsClient } from '../direct-trade-records-client';
import { DirectTradePayments } from './direct-trade-payments';

jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'en' }) }));
const mockRouter = { replace: jest.fn(), refresh: jest.fn(), push: jest.fn() };
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter }));
const record = { id: 'trade', mode: 'direct_active', saleCurrencyCode: 'EUR', purchaseCurrencyCode: 'USD' } as DirectTradeRecordItem;
const data = { incoming: [{ id: 'entry', referenceNo: 'INV-12', openAmount: '30', currencyCode: 'EUR', revision: 2, events: [
  { id: 'prior-event', signedAmount: '-10', occurredAt: '2026-10-10', evidenceDocumentNo: 'Receipt 1' },
] }], outgoing: [], payments: [], attachments: [{ id: 'attachment', fileName: 'proof.pdf' }] };
beforeAll(installBrowserShims);
afterEach(cleanup);

it('posts the reviewed existing settlement and selected evidence, then reloads payment history', async () => {
  const fetcher = jest.fn().mockImplementation(async (_: string, args: RequestInit) => jsonResponse(args.method === 'POST' ? { id: 'new' } : data));
  global.fetch = fetcher;
  render(<DirectTradePayments record={record} canEdit canSeeCost />);
  fireEvent.click(await screen.findByRole('button', { name: 'Record payment' }));
  for (const [label, value] of Object.entries({ 'Payment date': '2026-10-10', Amount: '10', Payer: 'Buyer', Payee: 'Distributor',
    Bank: 'Bank', 'Payment reference': 'Receipt 1', 'Supporting file': 'attachment', 'Balance allocation': 'prior-event' })) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  expect(screen.getByRole('option', { name: /Settle open balance/ })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Save payment' }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
  const [, request] = fetcher.mock.calls[1];
  expect(request.headers['Idempotency-Key']).toBeTruthy();
  expect(JSON.parse(request.body)).toMatchObject({ attachmentId: 'attachment', allocation: { entryId: 'entry', eventId: 'prior-event' } });
});

it('limits historical trades to recording evidence and linking previous settlements, with outgoing actions hidden without cost access', async () => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse(data));
  render(<DirectTradePayments record={{ ...record, mode: 'historical_completed' }} canEdit canSeeCost={false} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Record payment' }));
  fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '10' } });
  expect(screen.getByText(/Convert this trade to Current/)).toBeTruthy();
  expect(screen.getByRole('option', { name: /Link existing settlement/ })).toBeTruthy();
  expect(screen.queryByRole('option', { name: /Settle open balance/ })).toBeNull();
  expect(screen.queryByRole('option', { name: 'Outgoing' })).toBeNull();
});
it('retains the payment filter in register requests and navigation', () => {
  const query = { ...DEFAULT_DIRECT_TRADE_QUERY, paymentStatus: 'outgoing_partial' };
  expect(new URLSearchParams(buildDirectTradeSearch(query)).get('paymentStatus')).toBe('outgoing_partial');
  expect(new URLSearchParams(buildDirectTradeRequest(query)).get('paymentStatus')).toBe('outgoing_partial');
});

it.each([
  [[], false, false],
  [['balances.read'], true, false],
  [['balances.read', 'pricing.cost.read'], true, true],
] as const)('renders payment filters and row statuses for permissions %p', async (permissions, incoming, outgoing) => {
  global.fetch = jest.fn().mockImplementation(async (url: string) => {
    if (url.includes('/auth/me')) return jsonResponse({ user: { id: 'operator', tenantId: 'tenant', permissions } });
    if (url.includes('/companies')) return jsonResponse({ items: [], total: 0 });
    if (url.includes('/reference-data/bootstrap')) return jsonResponse({ currencies: [] });
    if (url.includes('/direct-trade-drafts?')) return jsonResponse({ items: [], total: 0, nextOffset: null });
    if (url.includes('/direct-trade-records?')) return jsonResponse({ items: [{ ...record, recordNo: 'TRD-visible', incomingPaymentStatus: 'partial', outgoingPaymentStatus: 'paid' }], total: 1, voidedTotal: 0 });
    throw new Error('Unexpected payment register request: ' + url);
  });
  render(<DirectTradeRecordsClient />);
  await screen.findByText('TRD-visible');
  await waitFor(() => {
    expect(Boolean(screen.queryByRole('combobox', { name: /Payment status/ }))).toBe(incoming);
    expect(Boolean(screen.queryByRole('cell', { name: /Incoming · Partially paid/ }))).toBe(incoming);
    expect(Boolean(screen.queryByRole('cell', { name: /Outgoing · Paid in full/ }))).toBe(outgoing);
    expect(Boolean(screen.queryByRole('option', { name: 'Outgoing · Paid in full' }))).toBe(outgoing);
  });
});
