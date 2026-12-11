/** @jest-environment jsdom */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { installBrowserShims, jsonResponse as json } from '@/test-support/dom-shims.test';
import { CreateShipmentButton } from './create-shipment-button';
import { CreateClaimButton } from '../claims/create-claim-button';

const push = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh: jest.fn() }) }));
jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'ru' }) }));

const original = global.fetch;
beforeAll(installBrowserShims);
const user = userEvent.setup({ delay: null });
afterEach(() => { global.fetch = original; push.mockClear(); });

function server() {
  const fetcher = jest.fn(async (path: string, init?: RequestInit) => {
    const url = new URL(path, 'http://localhost');
    if (url.pathname === '/api/proxy/sales-orders') {
      const offset = Number(url.searchParams.get('offset'));
      const q = (url.searchParams.get('q') ?? '').toLowerCase();
      const earlier = Array.from({ length: 200 }, (_, index) => ({ id: 'old-' + index, orderNo: 'SO-Old-' + index, status: 'cancelled' }));
      const matches = [...earlier, { id: 'order-201', orderNo: 'SO-Later', status: 'confirmed' }]
        .filter(order => order.orderNo.toLowerCase().includes(q));
      return json({ items: matches.slice(offset, offset + 50), total: matches.length });
    }
    if (path === '/api/proxy/users') return json({ items: [] });
    if (path === '/api/proxy/auth/me') return json({ user: { displayName: 'Employee' } });
    if (path === '/api/proxy/companies') return json({ items: [{ id: 'customer-1', displayName: 'Fixture Buyer' }] });
    if (init?.method === 'POST' && path === '/api/proxy/claims') return json({ claim: { id: 'claim-1' } });
    if (init?.method === 'POST' && path === '/api/proxy/shipments/from-sales-order/order-201') return json({ shipment: { id: 'shipment-1' } });
    throw new Error('Unexpected request ' + path);
  });
  global.fetch = fetcher as never;
  return fetcher;
}

it('skips two hundred ineligible orders and creates the shipment from the chosen order ID', async () => {
  const fetcher = server();
  render(<CreateShipmentButton />);
  await user.click(screen.getByRole('button', { name: /Новая отгрузка/ }));
  await user.click(screen.getByRole('combobox', { name: 'Заказ клиента' }));
  await screen.findByRole('option', { name: /SO-Later/ });
  expect(screen.queryByRole('option', { name: /SO-Old/ })).toBeNull();
  await user.keyboard('{ArrowDown}{Enter}');
  await user.click(screen.getByRole('button', { name: 'Создать отгрузку' }));
  await waitFor(() => expect(push).toHaveBeenCalledWith('/app/shipments/shipment-1'));
  expect(fetcher.mock.calls.some(([url]) => url.includes('offset=200'))).toBe(true);
});

it('writes the selected order number to a claim after a later-page search', async () => {
  const fetcher = server();
  render(<CreateClaimButton />);
  await user.click(screen.getByRole('button', { name: /Новая претензия/ }));
  await user.click(screen.getByPlaceholderText(/Начните вводить название компании/));
  await user.click(await screen.findByRole('option', { name: 'Fixture Buyer' }));
  const order = screen.getByRole('combobox', { name: 'Связанный заказ' });
  await user.type(order, 'SO-Later');
  await user.click(await screen.findByRole('option', { name: /SO-Later/ }));
  await user.click(screen.getByRole('button', { name: /Создать претензию/ }));
  await waitFor(() => expect(push).toHaveBeenCalledWith('/app/claims/claim-1'));
  const submission = fetcher.mock.calls.find(([path]) => path === '/api/proxy/claims');
  expect(JSON.parse(String(submission?.[1]?.body))).toMatchObject({ linkedOrderNo: 'SO-Later', clientCompanyId: 'customer-1' });
});
