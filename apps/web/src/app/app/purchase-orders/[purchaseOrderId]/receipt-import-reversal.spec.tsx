/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { apiFetch } from '@/lib/api';
import { getServerLocale } from '@/lib/server-locale';
import { dict } from '@/lib/i18n';
import { installBrowserShims, jsonResponse } from '@/test-support/dom-shims.test';
import PurchaseOrderDetailPage from './page';
import { ReceiptImportReversal, RECEIPT_REVERSAL_COPY, type ReceiptHistoryError, type ReceiptImportHistory } from './receipt-import-reversal';

jest.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error {},
  apiFetch: jest.fn(),
}));
jest.mock('@/lib/session', () => ({ getSessionToken: async () => 'test-session' }));
jest.mock('@/lib/server-locale', () => ({ getServerLocale: jest.fn() }));
jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: jest.fn() }),
  notFound: jest.fn(),
  redirect: jest.fn(),
}));
jest.mock('@/components/tasks-section', () => ({ TasksSection: () => null }));
jest.mock('@/app/app/landed-cost-section', () => ({ LandedCostSection: () => null }));
jest.mock('./purchase-order-lines-grid', () => ({ PurchaseOrderLinesGrid: () => null }));

installBrowserShims();
const user = userEvent.setup({ delay: null });
const copy = RECEIPT_REVERSAL_COPY.en;

const firstImport = {
  importId: 'import-1', fileName: 'persisted-receipt.xlsx', attachmentId: 'attachment-1',
  appliedAt: '2026-10-01T09:00:00.000Z', appliedByUserId: 'buyer-1',
  appliedQuantity: '1', appliedRows: 1, reversal: null, isLatestUnreversed: true,
  movements: [{ id: 'movement-1', movementNo: 'MOV-0042', purchaseOrderLineId: 'line-1',
    productId: 'product-1', productName: 'Tracked bearing', quantity: '1', uom: 'pcs',
    serialNumber: 'SER-0042', batchNumber: 'LOT-0042' }],
};
const historyOf = (overrides: Partial<ReceiptImportHistory['imports'][number]> = {}): ReceiptImportHistory => ({
  purchaseOrderId: 'po-1', purchaseOrderNo: 'PO-2026-0042', revision: 1, stateToken: 'current-state',
  imports: [{ ...firstImport, ...overrides }],
});
const history = historyOf();

const workspace = {
  purchaseOrder: { id: 'po-1', poNo: 'PO-2026-0042', status: 'partially_received',
    supplierCompanyName: 'Supplier', responsibleUser: 'Buyer', revision: 1,
    paymentTerms: 'Net 30', incoterm: 'EXW', nextAction: 'Receive remaining quantity.' },
  lines: [], linkedSalesOrder: { id: 'so-1', orderNo: 'SO-0042', status: 'confirmed' },
  sourceOffer: { id: 'offer-1', offerNo: 'OFF-0042', supplierCompanyName: 'Supplier' },
  linkedShipments: [], timeline: [],
};

describe('purchase-order persisted receipt history', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getServerLocale).mockResolvedValue({ locale: 'en', t: dict.en });
  });
  const answerWith = (permissions: string[]) => jest.mocked(apiFetch).mockImplementation((async (path: string) => {
    if (path === '/auth/me') return { user: { permissions } };
    if (path === '/purchase-orders/po-1/receipt-imports') return history;
    if (path === '/purchase-orders/po-1/workspace') return workspace;
    throw new Error(`Unexpected read: ${path}`);
  }) as typeof apiFetch);
  const openPage = async () => render(await PurchaseOrderDetailPage({ params: Promise.resolve({ purchaseOrderId: 'po-1' }) }));

  it('shows an applied workbook and its movements on a fresh order page, without a re-upload', async () => {
    answerWith(['purchase_order.read', 'purchase_order.write', 'inventory.read', 'inventory.write', 'tasks.write']);
    await openPage();

    const link = screen.getByRole('link', { name: 'persisted-receipt.xlsx' });
    expect(link.getAttribute('href')).toBe('/api/proxy/attachments/attachment-1/download');
    expect(screen.getByText('MOV-0042')).toBeTruthy();
    expect(screen.getByText('SER-0042')).toBeTruthy();
    expect(screen.getByText('LOT-0042')).toBeTruthy();
  });

  it('does not read the history without inventory read permission', async () => {
    answerWith(['purchase_order.read']);
    await openPage();

    expect(screen.getByText(copy.denied)).toBeTruthy();
    expect(screen.queryByText('persisted-receipt.xlsx')).toBeNull();
    expect(jest.mocked(apiFetch).mock.calls.map(([path]) => path)).not.toContain('/purchase-orders/po-1/receipt-imports');
  });
});

describe('receipt reversal offer', () => {
  const renderHistory = (value: ReceiptImportHistory, props: { canReverse?: boolean; locale?: 'en' | 'ru' | 'he'; error?: ReceiptHistoryError | null } = {}) =>
    render(<ReceiptImportReversal purchaseOrderId="po-1" initialHistory={value} initialError={props.error ?? null}
      canRead canReverse={props.canReverse ?? true} locale={props.locale ?? 'en'} />);
  const reverseButton = () => screen.queryByRole('button', { name: copy.reverse });

  it('reopens the receiving document separately from the posting actor and timestamp', () => {
    renderHistory(historyOf({ sourceRows: [2, 4], recordedByName: 'System operator', document: {
      receivedBy: 'Warehouse receiver', receivedOn: '2026-09-30', carrier: 'Carrier A',
      customerName: 'Buyer on invoice', linkedSalesOrderId: 'so-a', linkedSalesOrderNo: 'SO-A',
    } }));
    for (const fact of ['Warehouse receiver', '2026-09-30', 'Carrier A', 'Buyer on invoice', '2, 4', 'System operator']) {
      expect(screen.getByText(fact)).toBeTruthy();
    }
    expect(screen.getByRole('link', { name: 'SO-A' }).getAttribute('href')).toBe('/app/sales-orders/so-a');
  });

  it('offers reversal for the latest unreversed import and nothing to upload', () => {
    renderHistory(history);

    expect(reverseButton()).not.toBeNull();
    expect(screen.getByText(copy.latest)).toBeTruthy();
    expect(document.querySelector('input[type="file"]')).toBeNull();
  });

  it('keeps the evidence but no reversal for a read-only operator', () => {
    renderHistory(history, { canReverse: false });

    expect(screen.getByText('persisted-receipt.xlsx')).toBeTruthy();
    expect(screen.getByText('MOV-0042')).toBeTruthy();
    expect(screen.getByText(copy.readOnly)).toBeTruthy();
    expect(reverseButton()).toBeNull();
  });

  it('shows the reversal reason and compensating movements of a reversed import, with no second reversal', () => {
    renderHistory(historyOf({ reversal: {
      id: 'reversal-1', reason: 'Wrong workbook', reversedAt: '2026-10-01T10:00:00.000Z',
      actorUserId: 'buyer-1', compensationMovementIds: ['compensation-1'],
    } }));

    expect(screen.getByText(new RegExp(copy.reversed))).toBeTruthy();
    expect(screen.getByText(new RegExp('Wrong workbook'))).toBeTruthy();
    expect(screen.getByRole('link', { name: 'compensation-1' }).getAttribute('href')).toBe('/app/inventory-movements/compensation-1');
    expect(screen.getByText('persisted-receipt.xlsx')).toBeTruthy();
    expect(reverseButton()).toBeNull();
  });

  it('never offers an older import and says to reverse the more recent receipt first', () => {
    renderHistory(historyOf({ isLatestUnreversed: false }));

    expect(screen.getByText(copy.older)).toBeTruthy();
    expect(reverseButton()).toBeNull();
  });

  it('presents an ambiguous legacy chronology as a reconciliation task, not as newer-first work', () => {
    renderHistory(historyOf({ isLatestUnreversed: false, blocker: {
      code: 'PO_RECEIPT_SOURCE_INVALID',
      message: 'Legacy receipt order is ambiguous. Reconcile the immutable receipt chronology before reversal.',
    } }));

    expect(screen.getByText(copy.sourceInvalid)).toBeTruthy();
    expect(screen.queryByText(copy.older)).toBeNull();
    expect(screen.getByText('persisted-receipt.xlsx')).toBeTruthy();
    expect(reverseButton()).toBeNull();
  });

  it('offers nothing for an import the server has blocked, even when it is the latest', () => {
    renderHistory(historyOf({ isLatestUnreversed: true, blocker: { code: 'PO_RECEIPT_BASELINE_UNKNOWN', message: 'Baseline unknown' } }));

    expect(screen.getByText(copy.baseline)).toBeTruthy();
    expect(reverseButton()).toBeNull();
  });

  it.each<[ReceiptHistoryError, string]>([
    [{ status: 403 }, 'You do not have permission'],
    [{ status: 404 }, 'The order or receipt source is unavailable'],
    [{ status: 409, code: 'PO_RECEIPT_STOCK_UNAVAILABLE' }, 'Reconcile available stock'],
    [{ status: 409, code: 'PO_RECEIPT_BASELINE_UNKNOWN' }, 'Reconcile the original order history'],
    [{ status: 409, code: 'PO_RECEIPT_STATE_CHANGED' }, 'The order changed'],
  ])('tells history failure %j apart and blocks a stale reversal', (error, message) => {
    renderHistory(history, { error });

    expect((screen.getByRole('alert')).textContent).toContain(message);
    expect((reverseButton() as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText('No Excel receipt has been applied to this order.')).toBeNull();
  });

  it.each([['ru', 'ltr'], ['en', 'ltr'], ['he', 'rtl']] as const)('lays the %s history out %s', (locale, direction) => {
    renderHistory(history, { locale });

    expect(screen.getByRole('region').getAttribute('dir')).toBe(direction);
    expect(screen.getByRole('button', { name: RECEIPT_REVERSAL_COPY[locale].reverse })).toBeTruthy();
  });
});

describe('receipt reversal confirmation', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; jest.restoreAllMocks(); });

  async function openForm() {
    render(<ReceiptImportReversal purchaseOrderId="po-1" initialHistory={history} initialError={null} canRead canReverse locale="en" />);
    await user.click(screen.getByRole('button', { name: copy.reverse }));
    await user.click(screen.getByLabelText(copy.acknowledge));
  }
  const confirm = () => screen.getByRole('button', { name: new RegExp(`^(${copy.confirm}|${copy.retry})$`) }) as HTMLButtonElement;
  const reasonBox = () => screen.getByLabelText(copy.reason) as HTMLTextAreaElement;

  it('cannot be confirmed with a blank reason', async () => {
    await openForm();
    await user.type(reasonBox(), '   ');
    expect(confirm().disabled).toBe(true);

    await user.type(reasonBox(), 'Wrong workbook');
    expect(confirm().disabled).toBe(false);
  });

  it('resends a lost reversal with the same key and body and locks the reason meanwhile', async () => {
    let minted = 0;
    jest.spyOn(globalThis.crypto, 'randomUUID').mockImplementation((() => `reversal-key-${++minted}`) as never);
    const reversals: Array<{ key: string; body: string }> = [];
    global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return jsonResponse({}, 500);
      reversals.push({ key: (init.headers as Record<string, string>)['Idempotency-Key']!, body: String(init.body) });
      if (reversals.length === 1) throw new TypeError('connection lost after commit');
      return jsonResponse({ replayed: true });
    }) as never;
    await openForm();
    await user.type(reasonBox(), 'Wrong workbook');

    await user.click(confirm());

    expect((await screen.findByRole('alert')).textContent).toBe(copy.failed);
    expect(reasonBox().disabled).toBe(true);
    expect(confirm().textContent).toBe(copy.retry);

    await user.click(confirm());

    expect(await screen.findByText(copy.recorded)).toBeTruthy();
    expect(reversals).toHaveLength(2);
    expect(reversals[1]).toEqual(reversals[0]);
    expect(reversals[0]!.key).toBe('reversal-key-1');
    expect(JSON.parse(reversals[0]!.body)).toEqual({ reason: 'Wrong workbook', expectedRevision: 1, expectedStateToken: 'current-state' });
  });
});
