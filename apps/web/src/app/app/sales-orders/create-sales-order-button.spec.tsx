/** @jest-environment jsdom */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { dict } from '@/lib/i18n';
import { jsonResponse as json } from '@/test-support/dom-shims.test';
import { CreateSalesOrderButton } from './create-sales-order-button';

const user = userEvent.setup({ delay: null });
const push = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh: jest.fn() }) }));
jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'en', t: dict.en }) }));

const copy = dict.en.pages.salesOrders.createOrder;
const customerId = '11111111-1111-4111-8111-111111111111';
const ownerId = '22222222-2222-4222-8222-222222222222';
const canonical = { id: 'order-1', orderNo: 'SO-2026-0001' };
const description = '216-01398 1A1 D175 T15 X10 H76 D46';
const openOrderLink = copy.duplicate.openOrder.replace('{orderNo}', 'SO-2026-0001');

describe('direct customer order form', () => {
  const saved = { fetch: global.fetch, crypto: Object.getOwnPropertyDescriptor(globalThis, 'crypto') };
  let keys: string[];
  let uploads: number;

  beforeEach(() => {
    jest.clearAllMocks();
    keys = [];
    uploads = 0;
    let next = 0;
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { randomUUID: () => `key-${++next}` } });
  });
  afterEach(() => {
    global.fetch = saved.fetch;
    if (saved.crypto) Object.defineProperty(globalThis, 'crypto', saved.crypto);
  });

  // The order is posted to `answer`; the customer and owner pickers are fed by the form's own list requests.
  function server(answer: (attempt: number) => Promise<Response> = async () => json({ order: canonical }, 201)) {
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/proxy/quotations?')) {
        const params = new URL(url, 'http://localhost').searchParams;
        expect(params.get('status')).toBe('accepted');
        return json({ items: params.get('q') === 'Later' ? [{ id: 'quote-201', quotationNo: 'Q-Later-201', requesterCompanyName: 'Atlas Industrial' }] : [] });
      }
      if (url.startsWith('/api/proxy/products?')) {
        const params = new URL(url, 'http://localhost').searchParams;
        return json({ items: params.get('q') === 'SKU-202' ? [{ id: 'product-202', defaultName: 'Fixture cutter', internalCode: 'SKU-202' }] : [] });
      }
      if (url.startsWith('/api/proxy/companies')) return json({ items: [{ id: customerId, displayName: 'Atlas Industrial' }] });
      if (url.startsWith('/api/proxy/tasks/assignees')) return json({ items: [{ id: ownerId, displayName: 'Sales Manager', login: 'sales' }] });
      if (url === '/api/proxy/attachments/upload') { uploads += 1; return json({ id: 'file-1' }, 201); }
      if (init?.method !== 'POST') return json({ items: [] });
      if (url === '/api/proxy/sales-orders') keys.push((init.headers as Record<string, string>)['Idempotency-Key']!);
      return answer(keys.length);
    }) as never;
  }

  const field = (label: string) => screen.getByLabelText(new RegExp(`^${label}`)) as HTMLInputElement;
  const line = (label: string) => screen.getByLabelText(`${label} 1`) as HTMLInputElement;
  const submit = () => screen.getByRole('button', { name: copy.submit }) as HTMLButtonElement;
  async function pick(label: string, option: string) {
    await user.click(field(label));
    await user.click(await screen.findByRole('option', { name: new RegExp(option) }));
  }
  async function fillOrder(price = '2787') {
    render(<CreateSalesOrderButton defaultCurrency="USD" activeCurrencies={['USD']} />);
    await user.click(screen.getByRole('button', { name: copy.button }));
    await user.click(screen.getByRole('button', { name: copy.direct }));
    await pick(copy.customer, 'Atlas Industrial');
    await pick(copy.owner, 'Sales Manager');
    await user.type(field(copy.sourceReference), 'PO-96043213');
    await user.type(field(copy.approvalReason), 'Customer PO verified');
    await user.type(line(copy.description), description);
    await user.clear(line(copy.quantity));
    await user.type(line(copy.quantity), '2');
    await user.type(line(copy.unitPrice), price);
  }
  const attachSource = () => user.upload(screen.getByLabelText(copy.sourceDocument), new File(['pdf'], 'customer-po.pdf'));

  it('keeps every field as typed and shows the line and order total once a price is entered', async () => {
    server();
    await fillOrder();

    expect(line(copy.description).value).toBe(description);
    expect(line(copy.quantity).value).toBe('2');
    expect(field(copy.approvalReason).value).toBe('Customer PO verified');
    expect(field(copy.sourceReference).value).toBe('PO-96043213');
    expect(line(copy.unitPrice).value).toBe('2787');
    expect(screen.getAllByText('USD 5,574.00')).toHaveLength(2); // line amount and order total
    expect(submit().disabled).toBe(false);
  });

  it('submits the chosen accepted quotation found by a partial number', async () => {
    server();
    render(<CreateSalesOrderButton defaultCurrency="USD" activeCurrencies={['USD']} />);
    await user.click(screen.getByRole('button', { name: copy.button }));
    await user.type(screen.getByRole('combobox', { name: new RegExp(copy.acceptedQuotation) }), 'Later');
    await screen.findByRole('option', { name: /Q-Later-201/ });
    await user.keyboard('{ArrowDown}{Enter}');
    await user.click(submit());
    await waitFor(() => expect(push).toHaveBeenCalledWith('/app/sales-orders/order-1'));
    expect(global.fetch).toHaveBeenCalledWith('/api/proxy/sales-orders/from-quotation/quote-201', expect.objectContaining({ method: 'POST' }));
  });

  it('submits a direct order with the chosen customer and catalog product IDs', async () => {
    server();
    await fillOrder();
    await user.type(screen.getByRole('combobox', { name: copy.productPlaceholder + ' 1' }), 'SKU-202');
    await screen.findByRole('option', { name: /Fixture cutter/ });
    await user.keyboard('{ArrowDown}{Enter}');
    await user.click(submit());
    await waitFor(() => expect(push).toHaveBeenCalledWith('/app/sales-orders/order-1'));
    const request = jest.mocked(global.fetch).mock.calls.find(([path]) => path === '/api/proxy/sales-orders');
    expect(JSON.parse(String(request?.[1]?.body))).toMatchObject({ customerCompanyId: customerId, lines: [{ productId: 'product-202' }] });
  });

  it('cannot be submitted while the order total is zero', async () => {
    server();
    await fillOrder('0');

    expect(screen.getAllByText('USD 0.00').length).toBeGreaterThan(0);
    expect(submit().disabled).toBe(true);
  });

  it('uploads the source file once and opens a newly created order', async () => {
    server();
    await fillOrder();
    await attachSource();
    await user.click(submit());

    await waitFor(() => expect(push).toHaveBeenCalledWith('/app/sales-orders/order-1'));
    expect(uploads).toBe(1);
  });

  it('shows the existing order on a replay and does not upload the file again', async () => {
    server(async () => json({ replayed: true, order: canonical }, 201));
    await fillOrder();
    await attachSource();
    await user.click(submit());

    expect((await screen.findByRole('alert')).textContent).toContain('SO-2026-0001');
    expect(screen.getByText(copy.duplicate.sourceFileNotice.replace('{file}', 'customer-po.pdf'))).toBeTruthy();
    expect(screen.getByRole('link', { name: openOrderLink }).getAttribute('href')).toBe('/app/sales-orders/order-1');
    expect(uploads).toBe(0);
    expect(push).not.toHaveBeenCalled();
  });

  it('keeps the typed form open with a link to the existing order on a source conflict', async () => {
    server(async () => json({ code: 'SALES_ORDER_SOURCE_CONFLICT', salesOrderId: 'order-1', orderNo: 'SO-2026-0001' }, 409));
    await fillOrder();
    await attachSource();
    await user.click(submit());

    expect((await screen.findByRole('link', { name: openOrderLink })).getAttribute('href')).toBe('/app/sales-orders/order-1');
    expect(field(copy.sourceReference).value).toBe('PO-96043213');
    expect(uploads).toBe(0);
    expect(push).not.toHaveBeenCalled();
  });

  it('retries a lost response with the same key, so the server replays one order', async () => {
    server(async (attempt) => {
      if (attempt === 1) throw new TypeError('connection lost after commit');
      return json({ replayed: true, order: canonical }, 201);
    });
    await fillOrder();
    await user.click(submit());
    await screen.findByText('connection lost after commit');
    await user.click(submit());

    expect(await screen.findByRole('link', { name: openOrderLink })).toBeTruthy();
    expect(keys).toEqual(['key-1', 'key-1']);
  });
});
