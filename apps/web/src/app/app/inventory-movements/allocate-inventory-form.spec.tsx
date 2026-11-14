/** @jest-environment jsdom */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { installBrowserShims, jsonResponse } from '@/test-support/dom-shims.test';
import { AllocateInventoryForm } from './allocate-inventory-form';

const refresh = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

installBrowserShims();
const user = userEvent.setup({ delay: null });

const labels = {
  action: 'Allocate', heading: 'Allocate stock', description: 'Select order line',
  product: 'Product', salesOrder: 'Order', salesOrderLine: 'Line', quantity: 'Quantity',
  selectProduct: 'Select product', selectOrder: 'Select order', selectLine: 'Select line',
  submit: 'Save', submitting: 'Saving', noEligibleLine: 'No eligible line', blockedReason: 'Denied',
  serialNumber: 'Serial', batchNumber: 'Batch', identityHint: 'Choose identity', selectIdentity: 'Choose',
  loadingOptions: 'Loading', loadOptionsError: 'Unable to load order lines', retry: 'Retry',
  quantityError: 'Quantity must be greater than 0 and no more than {max}', allocateError: 'Unable to allocate', close: 'Close',
};
const stock = (productId: string, productName: string, availableQty = 20) => ({
  productId, productName, onHandQty: availableQty, reservedQty: 0, availableQty, inboundQty: 0, outboundQty: 0,
  quarantineQty: 0, identities: [], lastMovementAt: '2026-10-02T00:00:00Z',
});
const CUTTER = '11111111-1111-4111-8111-111111111111';
const DRILL = '22222222-2222-4222-8222-222222222222';
const demand = (id: string, orderNo: string, productId: string, remainingQty = 5) => ({
  id, orderNo, lines: [{ id: `${id}-line`, productId, productName: 'Item', uom: 'pcs', remainingQty }],
});
const label = (text: string) => screen.getByLabelText(new RegExp(`^${text}`));

describe('warehouse allocation order lookup', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; refresh.mockClear(); });

  type Answer = Response | Promise<Response>;
  function open(balances: ReturnType<typeof stock>[], answer: (url: string, init?: RequestInit) => Answer) {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      requests.push({ url, init });
      return answer(url, init);
    }) as never;
    render(<AllocateInventoryForm balances={balances} labels={labels} permissions={['inventory.read', 'inventory.write']} />);
    return { requests, start: () => user.click(screen.getByRole('button', { name: labels.action })) };
  }
  const reads = (requests: Array<{ url: string; init?: RequestInit }>) => requests.filter((request) => !request.init?.method);
  const optionsFor = (productId: string) => `/api/proxy/inventory-movements/allocation-options?productId=${productId}&limit=200`;

  it('finds order lines only through the warehouse projection for the selected product', async () => {
    const { requests, start } = open([stock(CUTTER, 'Cutter')], () => jsonResponse({ items: [demand('order-a', 'SO-1', CUTTER)] }));
    await start();

    expect(await screen.findByRole('option', { name: 'SO-1' })).toBeTruthy();
    expect(reads(requests).map((request) => request.url)).toEqual([optionsFor(CUTTER)]);
  });

  it('keeps the loaded orders when the same product is chosen again', async () => {
    const { requests, start } = open([stock(CUTTER, 'Cutter')], () => jsonResponse({ items: [demand('order-a', 'SO-1', CUTTER)] }));
    await start();
    await screen.findByRole('option', { name: 'SO-1' });

    await user.selectOptions(label(labels.product), CUTTER);

    expect(screen.getByRole('option', { name: 'SO-1' })).toBeTruthy();
    expect(reads(requests)).toHaveLength(1);
  });

  it('allocates the chosen line, then reads demand again so the filled order disappears', async () => {
    let demandNow = [demand('order-a', 'SO-1', CUTTER)];
    const { requests, start } = open([stock(CUTTER, 'Cutter')], (_url, init) => {
      if (init?.method === 'POST') { demandNow = []; return jsonResponse({}); }
      return jsonResponse({ items: demandNow });
    });
    await start();
    await user.selectOptions(label(labels.salesOrder), await screen.findByRole('option', { name: 'SO-1' }));
    await user.type(label(labels.quantity), '5');
    await user.click(screen.getByRole('button', { name: labels.submit }));

    await waitFor(() => expect(screen.queryByRole('option', { name: 'SO-1' })).toBeNull());
    const posts = requests.filter((request) => request.init?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0]!.url).toBe('/api/proxy/inventory-movements/allocations');
    expect(JSON.parse(String(posts[0]!.init!.body))).toMatchObject({
      salesOrderId: 'order-a', salesOrderLineId: 'order-a-line', productId: CUTTER, quantity: 5, uom: 'pcs',
    });
    expect(reads(requests)).toHaveLength(2);
    expect(await screen.findByText(labels.noEligibleLine, { selector: 'p' })).toBeTruthy();
    expect((screen.getByRole('button', { name: labels.submit }) as HTMLButtonElement).disabled).toBe(true);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('caps the quantity at the smaller of free stock and remaining demand and posts nothing above it', async () => {
    const { requests, start } = open([stock(CUTTER, 'Cutter', 20)], () => jsonResponse({ items: [demand('order-a', 'SO-1', CUTTER, 5)] }));
    await start();
    await user.selectOptions(label(labels.salesOrder), await screen.findByRole('option', { name: 'SO-1' }));
    const quantity = label(labels.quantity) as HTMLInputElement;
    expect(quantity.max).toBe('5');

    await user.type(quantity, '6');
    await user.click(screen.getByRole('button', { name: labels.submit }));

    expect(requests.some((request) => request.init?.method === 'POST')).toBe(false);
  });

  it('ignores an older order lookup that arrives after the operator switched product', async () => {
    let releaseOlder!: (value: Response) => void;
    const older = new Promise<Response>((done) => { releaseOlder = done; });
    const { start } = open([stock(CUTTER, 'Cutter'), stock(DRILL, 'Drill')], (url) => (url.includes(CUTTER)
      ? older
      : jsonResponse({ items: [demand('order-new', 'SO-NEW', DRILL)] })));
    await start();
    await user.selectOptions(label(labels.product), DRILL);
    expect(await screen.findByRole('option', { name: 'SO-NEW' })).toBeTruthy();

    releaseOlder(jsonResponse({ items: [demand('order-old', 'SO-OLD', CUTTER)] }));
    await new Promise((done) => setTimeout(done, 20));

    expect(screen.getByRole('option', { name: 'SO-NEW' })).toBeTruthy();
    expect(screen.queryByRole('option', { name: 'SO-OLD' })).toBeNull();
  });

  it('shows a failed lookup, blocks saving, and retries through the same projection', async () => {
    let attempt = 0;
    const { requests, start } = open([stock(CUTTER, 'Cutter')], () => (++attempt === 1 ? jsonResponse({}, 500) : jsonResponse({ items: [] })));
    await start();

    expect((await screen.findByRole('alert')).textContent).toBe(labels.loadOptionsError);
    expect((screen.getByRole('button', { name: labels.submit }) as HTMLButtonElement).disabled).toBe(true);

    await user.click(screen.getByRole('button', { name: labels.retry }));

    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.getByText(labels.noEligibleLine, { selector: 'p' })).toBeTruthy();
    expect(reads(requests).map((request) => request.url)).toEqual([optionsFor(CUTTER), optionsFor(CUTTER)]);
  });
});
