/** @jest-environment jsdom */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { dict } from '@/lib/i18n';
import { jsonResponse } from '@/test-support/dom-shims.test';
import { CreateMovementButton } from './create-movement-button';

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));

const user = userEvent.setup({ delay: null });
const labels = dict.en.pages.inventory.createMovement;
const zeroStockCutter = {
  id: 'zero-stock-product', defaultName: 'Zero-stock cutter', internalCode: 'ZERO',
  baseUom: 'pcs', tracksSerial: false, tracksBatch: false,
};
const PRODUCT_OPTIONS = '/api/proxy/inventory-movements/product-options?limit=200';

describe('warehouse manual movement product lookup', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; });

  type Request = { url: string; init?: RequestInit };
  async function open(answer: (request: Request) => Response, sourceTrade?: string) {
    const requests: Request[] = [];
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      requests.push({ url, init });
      return answer({ url, init });
    }) as never;
    render(<CreateMovementButton sourceTrade={sourceTrade} availability="available" blockedReason="Denied" balances={[]} labels={labels} locale="en" />);
    if (sourceTrade) expect(screen.getByText(sourceTrade)).toBeTruthy();
    else await user.click(screen.getByRole('button', { name: labels.openAction }));
    return requests;
  }

  it('offers a product with no stock, taken from the inventory-owned projection and not the catalog', async () => {
    const requests = await open(() => jsonResponse({ items: [zeroStockCutter] }));

    expect(await screen.findByRole('option', { name: 'ZERO · Zero-stock cutter' })).toBeTruthy();
    expect(requests.map((request) => request.url)).toEqual([PRODUCT_OPTIONS]);
  });

  it.each([undefined, 'TRD-2026-0042'])('posts the selected product with its reviewed source trade (%s)', async sourceTrade => {
    const requests = await open(({ init }) => (init?.method === 'POST' ? jsonResponse({}, 201) : jsonResponse({ items: [zeroStockCutter] })), sourceTrade);
    await user.selectOptions(screen.getByLabelText(labels.productLabel), await screen.findByRole('option', { name: /Zero-stock cutter/ }));
    await user.type(screen.getByRole('spinbutton'), '3');
    await user.click(screen.getByRole('button', { name: labels.submit }));

    await waitFor(() => expect(requests.some((request) => request.init?.method === 'POST')).toBe(true));
    const post = requests.find((request) => request.init?.method === 'POST')!;
    expect(post.url).toBe('/api/proxy/inventory-movements');
    expect(JSON.parse(String(post.init!.body)).sourceDirectTradeNo).toBe(sourceTrade);
    expect(JSON.parse(String(post.init!.body))).toMatchObject({
      productId: 'zero-stock-product', productName: 'Zero-stock cutter', quantity: 3, movementType: 'manual_adjustment',
    });
  });

  it('will not save without a product while the lookup has failed, and retries through the same projection', async () => {
    let attempt = 0;
    const requests = await open(() => (++attempt === 1 ? jsonResponse({}, 500) : jsonResponse({ items: [zeroStockCutter] })));

    expect((await screen.findByRole('alert')).textContent).toBe(labels.loadProductsError);
    expect((screen.getByRole('button', { name: labels.submit }) as HTMLButtonElement).disabled).toBe(true);

    await user.click(screen.getByRole('button', { name: labels.retry }));

    expect(await screen.findByRole('option', { name: /Zero-stock cutter/ })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(requests.map((request) => request.url)).toEqual([PRODUCT_OPTIONS, PRODUCT_OPTIONS]);
  });
});
