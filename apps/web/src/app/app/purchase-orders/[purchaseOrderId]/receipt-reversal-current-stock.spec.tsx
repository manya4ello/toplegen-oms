/** @jest-environment jsdom */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ReceiptImportReversal, RECEIPT_REVERSAL_COPY } from './receipt-import-reversal';

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));

const copy = RECEIPT_REVERSAL_COPY.en;
const history = {
  purchaseOrderId: 'po-1', purchaseOrderNo: 'PO-2026-0042', revision: 1, stateToken: 'current-state',
  imports: [{
    importId: 'import-1', fileName: 'persisted-receipt.xlsx', attachmentId: 'attachment-1',
    appliedAt: '2026-10-01T09:00:00.000Z', appliedByUserId: 'buyer-1', appliedQuantity: '1', appliedRows: 1,
    reversal: null, isLatestUnreversed: true,
    movements: [{ id: 'movement-1', movementNo: 'MOV-0042', purchaseOrderLineId: 'line-1', productId: 'product-1',
      productName: 'Tracked bearing', quantity: '1', uom: 'pcs', serialNumber: 'SER-0042', batchNumber: 'LOT-0042' }],
  }],
};
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

describe('receipt reversal after a lost response', () => {
  const previousFetch = global.fetch;
  const previousCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  beforeEach(() => {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { randomUUID: () => 'reversal-key' } });
  });
  afterEach(() => {
    global.fetch = previousFetch;
    if (previousCrypto) Object.defineProperty(globalThis, 'crypto', previousCrypto);
  });

  it('shows the stock read afterwards, not the historical stock in the replayed answer', async () => {
    let posts = 0;
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts += 1;
        if (posts === 1) throw new TypeError('connection lost after commit');
        // Another unit arrived after the reversal committed, so this replayed zero is out of date.
        return ok({ replayed: true, stock: [{ productId: 'product-1', onHandQty: 0, reservedQty: 0, availableQty: 0, onHandQuantity: '0' }] });
      }
      if (url.endsWith('/auth/me')) return ok({ user: { permissions: ['purchase_order.read', 'purchase_order.write', 'inventory.read', 'inventory.write'] } });
      if (url.endsWith('/receipt-imports')) return ok(history);
      if (url.endsWith('/inventory-movements/workspace')) {
        return ok({ balances: [{ productId: 'product-1', productName: 'Tracked bearing', onHandQty: 1, reservedQty: 0, availableQty: 1, identities: [
          { serialNumber: 'SER-0042', batchNumber: 'LOT-0042', onHandQty: 0, reservedQty: 0, availableQty: 0 },
          { serialNumber: 'OTHER-1', batchNumber: 'OTHER-BATCH', onHandQty: 1, reservedQty: 0, availableQty: 1 },
        ] }] });
      }
      return ok({ purchaseOrder: { id: 'po-1', status: 'sent', nextAction: 'Review the order' }, lines: [] });
    }) as never;
    const user = userEvent.setup();
    render(<ReceiptImportReversal purchaseOrderId="po-1" initialHistory={history} initialError={null} canRead canReverse locale="en" />);

    await user.click(screen.getByRole('button', { name: copy.reverse }));
    await user.type(screen.getByLabelText(copy.reason), 'Wrong workbook');
    await user.click(screen.getByLabelText(copy.acknowledge));
    await user.click(screen.getByRole('button', { name: copy.confirm }));
    await screen.findByRole('button', { name: copy.retry });
    await user.click(screen.getByRole('button', { name: copy.retry }));

    await waitFor(() => expect(screen.getByRole('status').textContent).toContain(copy.success));
    expect(posts).toBe(2);
    const rows = within(screen.getByRole('table', { name: copy.current })).getAllByRole('row');
    const onHand = (row: HTMLElement) => within(row).getAllByRole('cell')[3]!.textContent;
    expect(onHand(rows[1]!)).toBe('1');
    expect(onHand(rows.find((row) => row.textContent?.includes('SER-0042'))!)).toBe('0');
    expect(onHand(rows.find((row) => row.textContent?.includes('OTHER-1'))!)).toBe('1');
  });
});
