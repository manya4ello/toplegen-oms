/** @jest-environment jsdom */
import { randomUUID } from 'node:crypto';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { DirectTradeRecordItem } from '@/lib/domain';
import { jsonResponse } from '@/test-support/dom-shims.test';
import { DirectTradeFinancialForm } from './direct-trade-financial-form';

jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'en' }) }));
const mockRouter = { refresh: jest.fn(), push: jest.fn(), replace: jest.fn() };
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter }));

// jsdom has no crypto.randomUUID (the form mints its idempotency key with it) and no AbortSignal.timeout.
Object.defineProperty(globalThis.crypto, 'randomUUID', { configurable: true, value: randomUUID });
Object.defineProperty(AbortSignal, 'timeout', { configurable: true, value: () => new AbortController().signal });
const user = userEvent.setup({ delay: null });

const record = {
  id: '85f86a29-ef34-4e6b-9e92-1d229776fb0c', recordNo: 'TRD-1', mode: 'historical_completed', status: 'recorded',
  supplierCompanyId: null, supplierCompanyName: 'Supplier', customerCompanyId: null, customerCompanyName: null,
  purchaseReference: 'INV-1', purchaseDate: null, purchaseCurrencyCode: 'EUR', purchaseGoodsAmount: '100.00', purchaseAdditionalCost: null,
  purchaseTotalAmount: '100.00', saleReference: null, saleDate: null, saleCurrencyCode: null, saleTotalAmount: null, incoterm: null,
  carrierName: null, trackingRef: null, lines: [{ description: 'Item', quantity: 1, uom: 'pcs' }], notes: null, sourceThreadId: null,
  sourceMessageId: null, sourceActivityId: null, createdByUserId: 'u1', createdByName: 'Operator', voidedAt: null, voidedByUserId: null,
  voidedByName: null, voidReason: null, createdAt: '2026-07-01T00:00:00.000Z', updatedAt: '2026-07-02T00:00:00.000Z',
} as unknown as DirectTradeRecordItem;
const storageKey = `trade-financial:operator-a:${record.id}`;
const receiptUrl = `/api/trade-records/${record.id}/financial-correction`;

describe('historical financial correction with a lost reply', () => {
  const originalFetch = global.fetch;
  let patches: Array<{ key: string; body: Record<string, unknown> }>;
  let receipts: Array<{ key: string }>;
  let patchOutcome: () => Response;
  let receiptOutcome: () => Response;

  beforeEach(() => {
    patches = [];
    receipts = [];
    patchOutcome = () => { throw new TypeError('connection lost'); };
    receiptOutcome = () => jsonResponse({ status: 'committed' });
    mockRouter.refresh.mockClear();
    global.fetch = jest.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/auth/me')) return jsonResponse({ user: { id: 'operator-a' } });
      if (url.startsWith('/api/proxy/companies')) return jsonResponse({ items: [], total: 0 });
      if (url === receiptUrl && init?.method === 'PATCH') {
        patches.push({ key: (init.headers as Record<string, string>)['Idempotency-Key'] ?? '', body: JSON.parse(String(init.body)) });
        return patchOutcome();
      }
      if (url === receiptUrl) {
        receipts.push({ key: (init?.headers as Record<string, string>)['Idempotency-Key'] ?? '' });
        return receiptOutcome();
      }
      throw new Error(`unexpected request ${url}`);
    }) as never;
  });
  afterEach(() => {
    global.fetch = originalFetch;
    window.sessionStorage.clear();
  });

  async function open(item: DirectTradeRecordItem = record) {
    const view = render(<DirectTradeFinancialForm record={item} />);
    // The operator's identity decides the recovery marker's key; let that request settle before the form is used.
    await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
    return view;
  }
  const button = (label: string) => screen.getByRole('button', { name: label }) as HTMLButtonElement;
  const gone = (label: string) => expect(screen.queryByRole('button', { name: label })).toBeNull();
  const acknowledge = () => user.click(screen.getByRole('checkbox'));

  async function reviewCorrection() {
    await user.click(button('Correct financial facts'));
    const total = await screen.findByLabelText(/^Purchase total/);
    await user.clear(total);
    await user.type(total, '987.65');
    await user.type(screen.getByLabelText(/^Correction reason/), 'Synthetic independent correction');
    await user.click(button('Review changes'));
  }
  async function confirm() {
    await acknowledge();
    await user.click(button('Confirm correction'));
  }

  it('shows what will change and keeps Confirm off until the reviewer acknowledges it is historical evidence only', async () => {
    await open();
    await reviewCorrection();

    expect(document.body.textContent).toContain('100.00');
    expect(document.body.textContent).toContain('987.65');
    expect(button('Confirm correction').disabled).toBe(true);
    await acknowledge();
    expect(button('Confirm correction').disabled).toBe(false);
    expect(patches).toHaveLength(0);
  });

  it('after a lost reply it offers only to read the receipt, survives a reload, and settles on the receipt without a second PATCH', async () => {
    const first = await open();
    await reviewCorrection();
    await confirm();

    expect((await screen.findAllByText('Outcome unknown. Read the operation receipt first.')).length).toBeGreaterThan(0);
    expect(patches).toHaveLength(1);
    expect(patches[0]?.body).toEqual({
      expectedUpdatedAt: record.updatedAt, reason: 'Synthetic independent correction', evidenceOnly: true, facts: { purchaseTotalAmount: '987.65' },
    });
    expect(patches[0]?.key).toMatch(/^[0-9a-f-]{36}$/i);
    expect(screen.queryByText('Action unavailable.', { exact: false })).toBeNull(); // a lost reply is not a refusal
    gone('Repeat the same request');
    expect(JSON.parse(window.sessionStorage.getItem(storageKey) ?? '{}').key).toBe(patches[0]?.key);

    first.unmount();
    await open();
    expect(button('Read receipt')).toBeTruthy();
    gone('Repeat the same request');

    await user.click(button('Read receipt'));
    expect(await screen.findByText('Historical facts corrected.')).toBeTruthy();
    expect(receipts).toEqual([{ key: patches[0]?.key }]);
    gone('Read receipt');
    expect(window.sessionStorage.getItem(storageKey)).toBeNull();
    expect(mockRouter.refresh).toHaveBeenCalled();
    expect(patches).toHaveLength(1);
  });

  it('when no receipt is found it allows repeating only the very same request, after an explicit acknowledgement', async () => {
    receiptOutcome = () => jsonResponse({ status: 'not_observed' });
    await open();
    await reviewCorrection();
    await confirm();
    await user.click(await screen.findByRole('button', { name: 'Read receipt' }));

    expect(await screen.findByText('Receipt not observed yet.', { exact: false })).toBeTruthy();
    expect(button('Repeat the same request').disabled).toBe(true);
    await acknowledge();
    await user.click(button('Repeat the same request'));

    expect(patches).toHaveLength(2);
    expect(patches[1]).toEqual(patches[0]);
  });

  it('forgets a correction the server refused for good, so it is not offered for recovery', async () => {
    patchOutcome = () => jsonResponse({ code: 'DIRECT_TRADE_CHANGED' }, 409);
    await open();
    await reviewCorrection();
    await confirm();

    expect(await screen.findByText('Action unavailable.', { exact: false })).toBeTruthy();
    expect(patches).toHaveLength(1);
    expect(window.sessionStorage.getItem(storageKey)).toBeNull();
    gone('Read receipt');
  });

  it('offers no correction on a record that is not a recorded historical trade', async () => {
    const { container } = await open({ ...record, status: 'voided' } as DirectTradeRecordItem);
    expect(container.innerHTML).toBe('');
  });
});
