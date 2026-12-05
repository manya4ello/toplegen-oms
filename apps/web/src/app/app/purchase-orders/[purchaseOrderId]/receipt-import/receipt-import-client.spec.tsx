/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { installBrowserShims, jsonResponse } from '@/test-support/dom-shims.test';
import { PurchaseOrderReceiptImportClient } from './receipt-import-client';

installBrowserShims();
const user = userEvent.setup({ delay: null });
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const counts = (over: Partial<Record<'total' | 'matched' | 'unmatched' | 'duplicate' | 'invalid' | 'excluded', number>> = {}) =>
  ({ total: 1, matched: 0, unmatched: 0, duplicate: 0, invalid: 0, excluded: 0, ...over });
const previewBody = (over: Record<string, unknown> = {}) => ({
  importId: 'import-1', previewHash: 'hash-1', fileName: 'receipt.xlsx',
  mapping: { supplierCode: 'A', internalSku: null, quantity: 'C', serialNumber: null, batchNumber: null, headerRow: 1, dataStartRow: 2 },
  columns: [], rows: [], counts: counts(), alreadyApplied: false, appliedResult: null, ...over,
});

function mount(locale: 'en' | 'ru' | 'he' = 'en') {
  render(<PurchaseOrderReceiptImportClient purchaseOrderId="po-1" purchaseOrderNo="PO-2026-0012" supplierName="Supplier One" locale={locale} />);
}
const chooseFile = () => user.upload(
  document.querySelector('input[type="file"]') as HTMLInputElement,
  new File(['x'], 'receipt.xlsx', { type: XLSX }),
);

describe('receipt import from Excel', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; });

  it('starts with a check-only step: a file is needed first and nothing can be applied', async () => {
    mount();

    expect(screen.getByRole('heading', { name: 'Import receipt from Excel' })).toBeTruthy();
    expect((document.querySelector('input[type="file"]') as HTMLInputElement).accept).toBe(`.xlsx,${XLSX}`);
    expect((screen.getByRole('button', { name: 'Check file' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Receive into inventory' })).toBeNull();

    await chooseFile();
    expect((screen.getByRole('button', { name: 'Check file' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('offers to apply only after a preview, and only after the excluded rows are acknowledged', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return url.endsWith('/preview')
        ? jsonResponse(previewBody({ counts: counts({ total: 2, matched: 1, excluded: 1 }) }))
        : jsonResponse({ appliedRows: 1, appliedQuantity: '4', replayed: false });
    }) as never;
    mount();
    await chooseFile();
    await user.click(screen.getByRole('button', { name: 'Check file' }));

    const apply = await screen.findByRole('button', { name: 'Receive into inventory' }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    expect(calls.map((call) => call.url)).toEqual(['/api/proxy/purchase-orders/po-1/receipt-imports/preview']);

    await user.click(screen.getByLabelText(/I reviewed the excluded rows/));
    expect(apply.disabled).toBe(false);
    await user.click(apply);

    expect(await screen.findByText('Receipt applied')).toBeTruthy();
    const confirm = calls[1]!;
    expect(confirm.url).toBe('/api/proxy/purchase-orders/po-1/receipt-imports/import-1/confirm');
    expect(JSON.parse(String(confirm.init!.body))).toMatchObject({ previewHash: 'hash-1', acknowledgeExcludedRows: true, location: 'Main' });
  });

  it('identifies the quarantine destination for all inspection-required workbook conditions', async () => {
    global.fetch = jest.fn(async () => jsonResponse(previewBody({
      mapping: { quantity: 'C', condition: 'D', inspectionRequired: true },
      rows: ['OK', 'PendingInspection', 'Damaged'].map((condition, index) => ({
        rowNumber: index + 2, condition, quantity: '1', status: 'matched', messages: [],
      })),
      counts: counts({ total: 3, matched: 3 }),
    }))) as never;
    mount('en');
    await chooseFile();
    await user.click(screen.getByRole('button', { name: 'Check file' }));
    for (const label of ['Declared OK · quarantine until inspection', 'Condition unspecified · quarantine until inspection', 'Damaged · quarantine']) {
      expect(await screen.findByText(label)).toBeTruthy();
    }
  });

  it('requires a new preview after a policy change and assigns it a new key', async () => {
    const keys: string[] = [];
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (!url.endsWith('/preview')) return jsonResponse({ code: 'PO_RECEIPT_INSPECTION_CHANGED' }, 409);
      keys.push((init?.headers as Record<string, string>)['Idempotency-Key']!);
      return jsonResponse(previewBody({ counts: counts({ matched: 1 }) }));
    }) as never;
    mount();
    await chooseFile();
    await user.click(screen.getByRole('button', { name: 'Check file' }));
    await user.click(await screen.findByRole('button', { name: 'Receive into inventory' }));
    expect(await screen.findByText('Inspection policy changed. Check the file again.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Receive into inventory' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Check file' }));
    await screen.findByRole('button', { name: 'Receive into inventory' });
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('applies a clean preview without any acknowledgement, and says none was given', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return url.endsWith('/preview')
        ? jsonResponse(previewBody({ counts: counts({ matched: 1 }) }))
        : jsonResponse({ appliedRows: 1, appliedQuantity: '4', replayed: false });
    }) as never;
    mount();
    await chooseFile();
    await user.click(screen.getByRole('button', { name: 'Check file' }));
    await user.click(await screen.findByRole('button', { name: 'Receive into inventory' }));

    expect(await screen.findByText('Receipt applied')).toBeTruthy();
    expect(JSON.parse(String(calls[1]!.init!.body)).acknowledgeExcludedRows).toBe(false);
  });

  it.each([['en', 'ltr'], ['he', 'rtl']] as const)('lays the %s workflow out %s', (locale, direction) => {
    mount(locale);

    expect(screen.getByRole('heading', { level: 1 }).closest('[dir]')!.getAttribute('dir')).toBe(direction);
  });

  describe('when the workbook was already applied and then reversed', () => {
    beforeEach(() => {
      global.fetch = jest.fn(async () => jsonResponse(previewBody({
        alreadyApplied: true,
        appliedResult: { appliedRows: 1, appliedQuantity: '1', replayed: true, reversal: {
          id: 'reversal-1', reversedAt: '2026-10-01T10:00:00.000Z', reason: 'Wrong workbook', actorUserId: 'buyer-1', compensationMovementIds: ['c-1'],
        } },
      }))) as never;
    });

    it.each([
      ['en', 'This receipt was reversed', 'Receipt applied', 'View receipt history', 'ltr'],
      ['he', 'קליטה זו בוטלה', 'הקליטה הוחלה', 'הצגת היסטוריית הקליטה', 'rtl'],
    ] as const)('says in %s that it was reversed, never that it applied, and links to the history', async (locale, reversed, applied, history, direction) => {
      mount(locale);
      await chooseFile();
      await user.click(screen.getAllByRole('button')[0]!);

      expect(await screen.findByText(reversed)).toBeTruthy();
      expect(screen.queryByText(applied)).toBeNull();
      expect(screen.getByText('Wrong workbook')).toBeTruthy();
      expect(screen.getByRole('link', { name: history }).getAttribute('href')).toBe('/app/purchase-orders/po-1#receipt-import-history-heading');
      expect(screen.getByRole('status').closest('[dir]')!.getAttribute('dir')).toBe(direction);
    });
  });
});
