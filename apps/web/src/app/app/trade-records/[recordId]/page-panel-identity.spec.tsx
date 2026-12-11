/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { loadDirectTradeRecordPageData } from './direct-trade-record-page-loader';
import Page from './page';

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));
jest.mock('@/lib/session', () => ({ getSessionToken: async () => 'synthetic-session' }));
jest.mock('@/lib/server-locale', () => ({ getServerLocale: async () => ({ locale: 'en' }) }));
jest.mock('./direct-trade-record-page-loader', () => ({ loadDirectTradeRecordPageData: jest.fn() }));
jest.mock('@/components/entity-attachments', () => ({ EntityAttachments: () => null }));
jest.mock('./direct-trade-details-form', () => ({ DirectTradeDetailsForm: () => null }));
jest.mock('./direct-trade-correction-panel', () => ({ DirectTradeCorrectionPanel: () => null }));
jest.mock('./direct-trade-source-mail-panel', () => ({ DirectTradeSourceMailPanel: () => null }));
jest.mock('../direct-trade-contract', () => ({ TradeContractPanel: () => <input aria-label="Contract draft" /> }));
jest.mock('./direct-trade-mode-panel', () => ({ DirectTradeModePanel: () => <input aria-label="Mode draft" /> }));
jest.mock('./direct-trade-financial-form', () => ({ DirectTradeFinancialForm: () => <input aria-label="Financial draft" /> }));

type RecordItem = Awaited<ReturnType<typeof loadDirectTradeRecordPageData>>['record'];
const record = {
  id: 'synthetic-trade', recordNo: 'TRD-SYNTHETIC', lines: [], mode: 'historical_completed',
  status: 'recorded', updatedAt: '2026-12-11T00:00:00.000Z',
} as RecordItem;

async function pageFor(trade: RecordItem) {
  jest.mocked(loadDirectTradeRecordPageData).mockResolvedValue({
    record: trade, permissions: ['companies.read', 'purchase_order.read', 'purchase_order.write', 'pricing.cost.read'],
    permissionState: 'loaded',
  });
  return Page({ params: Promise.resolve({ recordId: trade.id }), searchParams: Promise.resolve({}) });
}

it('keeps each panel draft across refreshes of the same revision and resets it on a new revision', async () => {
  const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const view = render(await pageFor(record));
    const inputs = () => screen.getAllByRole('textbox') as HTMLInputElement[];
    expect(inputs()).toHaveLength(3);
    inputs().forEach(input => fireEvent.change(input, { target: { value: input.getAttribute('aria-label') } }));
    view.rerender(await pageFor(record));
    expect(inputs().map(input => input.value)).toEqual(['Contract draft', 'Mode draft', 'Financial draft']);
    view.rerender(await pageFor({ ...record, updatedAt: '2026-12-11T01:00:00.000Z' }));
    expect(inputs().map(input => input.value)).toEqual(['', '', '']);
    expect(errors.mock.calls.map(args => args.join(' ')).filter(message => /same key/i.test(message))).toEqual([]);
  } finally {
    errors.mockRestore();
  }
});
