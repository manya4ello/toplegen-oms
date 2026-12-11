/** @jest-environment jsdom */
import { randomUUID } from 'node:crypto';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { jsonResponse } from '@/test-support/dom-shims.test';
import { DirectTradeRecordsClient } from './direct-trade-records-client';

jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'en' }) }));
// The real router object is stable between renders; effects depend on it.
const mockRouter = { push: jest.fn(), refresh: jest.fn(), replace: jest.fn() };
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter }));

// jsdom has no crypto.randomUUID; the form mints draft line keys with it.
Object.defineProperty(globalThis.crypto, 'randomUUID', { configurable: true, value: randomUUID });
const user = userEvent.setup({ delay: null });
const existingRecordId = '85f86a29-ef34-4e6b-9e92-1d229776fb0c';


describe('historical direct-trade entry', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    window.sessionStorage.clear();
  });

  async function open(create: (body: Record<string, unknown>) => Response = () => jsonResponse({}, 500)) {
    const posts: Array<Record<string, unknown>> = [];
    global.fetch = jest.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/auth/me')) return jsonResponse({ user: { id: 'operator-a', tenantId: 'tenant-a' } });
      if (url.endsWith('/reference-data/bootstrap')) return jsonResponse({ currencies: [{ code: 'EUR' }, { code: 'ILS', name: 'Shekel' }] });
      if (url.startsWith('/api/proxy/companies')) return jsonResponse({ items: [] });
      if (url.startsWith('/api/proxy/direct-trade-drafts?')) return jsonResponse({ items: [], total: 0, nextOffset: null });
      if (url.startsWith('/api/proxy/direct-trade-records')) {
        if (init?.method === 'POST') {
          const body = JSON.parse(String(init.body));
          posts.push(body);
          return create(body);
        }
        return jsonResponse({ items: [], total: 0, totalCount: 0, voidedTotal: 0 });
      }
      throw new Error(`unexpected request ${url}`);
    }) as never;
    render(<DirectTradeRecordsClient initialMode="historical_completed" initialOpen />);
    await screen.findByRole('button', { name: 'Save trade' });
    return posts;
  }
  const field = (label: string) => screen.getByLabelText(new RegExp(`^${label}( \\*)?$`)) as HTMLInputElement; // "Supplier" must not match "Supplier SKU"
  const description = () => screen.getByLabelText('Item / description') as HTMLInputElement;
  const save = () => user.click(screen.getByRole('button', { name: 'Save trade' }));

  it('opens on the historical mode and says the entry changes no stock, balances or tasks', async () => {
    await open();
    expect((screen.getAllByRole('radio')[0] as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText('Evidence only. Inventory, balances, and tasks are not changed.')).toBeTruthy();
  });

  it('keeps the whole draft and links to the existing trade when the invoice is already registered', async () => {
    const posts = await open(() =>
      jsonResponse({ code: 'DIRECT_TRADE_INVOICE_DUPLICATE', existingRecordId, existingRecordNo: 'TRD-E2E-DUPLICATE-01', message: 'Invoice already exists' }, 409),
    );
    await user.click(screen.getAllByLabelText('Currency')[0]!);
    await user.click(await screen.findByRole('option', { name: /^EUR/ }));
    await user.type(field('Supplier'), 'E2E duplicate supplier');
    await user.type(field('Invoice / order number'), 'E2E-duplicate-invoice-409');
    await user.type(description(), 'E2E duplicate item');
    await save();

    const alert = await screen.findByRole('alert');
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      mode: 'historical_completed',
      supplierCompanyName: 'E2E duplicate supplier',
      purchaseReference: 'E2E-duplicate-invoice-409',
      lines: [expect.objectContaining({ description: 'E2E duplicate item', quantity: 1 })],
    });
    expect(alert.textContent).toContain('This invoice is already in the direct-trade register.');
    const link = within(alert).getByRole('link', { name: 'Open record TRD-E2E-DUPLICATE-01' });
    expect(link.getAttribute('href')).toBe(`/app/trade-records/${existingRecordId}`);
    expect(field('Supplier').value).toBe('E2E duplicate supplier');
    expect(field('Invoice / order number').value).toBe('E2E-duplicate-invoice-409');
    expect(description().value).toBe('E2E duplicate item');
    expect((screen.getByRole('button', { name: 'Save trade' }) as HTMLButtonElement).disabled).toBe(false);
    expect(window.sessionStorage.length).toBe(0); // a refused create leaves no "outcome unknown" marker to haunt the next reload
  });

  it('lets the user fix the invoice number after a duplicate refusal and save again', async () => {
    let calls = 0;
    const posts = await open(() => {
      calls += 1;
      return calls === 1
        ? jsonResponse({ code: 'DIRECT_TRADE_INVOICE_DUPLICATE', existingRecordId, existingRecordNo: 'TRD-1', message: 'Invoice already exists' }, 409)
        : jsonResponse({ id: 'new-record', recordNo: 'TRD-2' }, 201);
    });
    await user.type(field('Supplier'), 'E2E duplicate supplier');
    await user.click(screen.getAllByLabelText('Currency')[0]!);
    await user.click(await screen.findByRole('option', { name: /^EUR/ }));
    await user.type(field('Invoice / order number'), 'INV-1');
    await user.type(description(), 'Item');
    await save();
    await screen.findByRole('alert');
    await user.clear(field('Invoice / order number'));
    await user.type(field('Invoice / order number'), 'INV-2');
    await save();

    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts.map((body) => body.purchaseReference)).toEqual(['INV-1', 'INV-2']);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('requires and sends the sale currency for a zero amount, without buyer or sale date', async () => {
    const posts = await open(() => jsonResponse({ id: 'new-record', recordNo: 'TRD-UNSPECIFIED-DATE' }, 201));
    await user.click(screen.getAllByLabelText('Currency')[0]!);
    await user.click(await screen.findByRole('option', { name: /^EUR/ }));
    await user.type(field('Supplier'), 'Synthetic seller');
    await user.type(description(), 'Synthetic valve');
    await user.type(field('Sale amount'), '0');
    const saleCurrency = screen.getAllByLabelText('Currency').at(-1)!;
    expect((saleCurrency as HTMLInputElement).value).toBe('');
    await save();
    expect(posts).toHaveLength(0);

    await user.type(saleCurrency, 'shek');
    await user.click(await within(screen.getByRole('listbox')).findByRole('option', { name: /ILS/ }));
    await save();
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ saleTotalAmount: 0, saleCurrencyCode: 'ILS' });
    expect(posts[0]).not.toHaveProperty('customerCompanyName');
    expect(posts[0]).not.toHaveProperty('saleDate');
  });

  it('does not create anything when the supplier or the item is missing', async () => {
    const posts = await open();
    await save();

    expect((await screen.findByRole('alert')).textContent).toBe('Enter a supplier and at least one item.');
    expect(posts).toHaveLength(0);
  });
});
