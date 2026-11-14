import { notFound } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import { getSessionToken } from '@/lib/session';
import SalesOrdersPage from './page';
import SalesOrderDetailPage from './[orderId]/page';

jest.mock('next/navigation', () => ({
  notFound: jest.fn(() => { throw new Error('NEXT_NOT_FOUND'); }),
  redirect: jest.fn(() => { throw new Error('NEXT_REDIRECT'); }),
}));
jest.mock('@/lib/api', () => {
  const actual = jest.requireActual('@/lib/api');
  return { ...actual, apiFetch: jest.fn() };
});
jest.mock('@/lib/session', () => ({ getSessionToken: jest.fn() }));
jest.mock('@/lib/server-locale', () => ({
  getServerLocale: jest.fn(async () => ({
    locale: 'en',
    t: { common: {}, pages: { salesOrders: {}, salesOrderDetail: {} } },
  })),
}));

const fetchMock = jest.mocked(apiFetch);
const notFoundMock = jest.mocked(notFound);

describe('sales order page API failures', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getSessionToken).mockResolvedValue('session-token');
  });

  it.each([
    ['list', () => SalesOrdersPage({ searchParams: Promise.resolve({}) })],
    [
      'detail',
      () =>
        SalesOrderDetailPage({
          params: Promise.resolve({ orderId: 'order-1' }),
          searchParams: Promise.resolve({}),
        }),
    ],
  ])('rethrows a non-404 %s service failure', async (_kind, renderPage) => {
    const failure = new ApiError('Service unavailable', 503);
    fetchMock.mockRejectedValue(failure);

    await expect(renderPage()).rejects.toBe(failure);
    expect(notFoundMock).not.toHaveBeenCalled();
  });

  it.each([
    ['list', () => SalesOrdersPage({ searchParams: Promise.resolve({}) })],
    [
      'detail',
      () =>
        SalesOrderDetailPage({
          params: Promise.resolve({ orderId: 'missing-order' }),
          searchParams: Promise.resolve({}),
        }),
    ],
  ])('keeps a 404 %s response as not found', async (_kind, renderPage) => {
    fetchMock.mockRejectedValue(new ApiError('Missing', 404));

    await expect(renderPage()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(notFoundMock).toHaveBeenCalledTimes(1);
  });

  it('does not turn a tenant-profile 404 into a missing sales-order list', async () => {
    const failure = new ApiError('Tenant profile missing', 404);
    fetchMock.mockImplementation((path) => path.startsWith('/sales-orders?')
      ? Promise.resolve({ items: [], total: 0, limit: 50, offset: 0 })
      : Promise.reject(failure));

    await expect(SalesOrdersPage({ searchParams: Promise.resolve({}) })).rejects.toBe(failure);
    expect(notFoundMock).not.toHaveBeenCalled();
  });
});
