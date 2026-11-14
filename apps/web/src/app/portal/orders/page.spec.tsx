import { notFound } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import { getPortalSessionToken } from '@/lib/session';
import PortalOrdersPage from './page';

jest.mock('next/navigation', () => ({
  notFound: jest.fn(() => { throw new Error('NEXT_NOT_FOUND'); }),
  redirect: jest.fn(() => { throw new Error('NEXT_REDIRECT'); }),
}));
jest.mock('@/lib/api', () => {
  const actual = jest.requireActual('@/lib/api');
  return { ...actual, apiFetch: jest.fn() };
});
jest.mock('@/lib/session', () => ({ getPortalSessionToken: jest.fn() }));
jest.mock('./orders-list', () => ({ OrdersList: () => null }));

const fetchMock = jest.mocked(apiFetch);
const tokenMock = jest.mocked(getPortalSessionToken);
const notFoundMock = jest.mocked(notFound);

describe('portal orders API error handling', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    tokenMock.mockResolvedValue('portal-token');
    fetchMock.mockResolvedValue({ canPlaceOrders: false });
  });

  it('uses the not-found route only for a real API 404', async () => {
    fetchMock.mockRejectedValueOnce(new ApiError('No orders', 404));

    await expect(PortalOrdersPage()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(notFoundMock).toHaveBeenCalledTimes(1);
  });

  it('lets a server failure reach the retryable portal error boundary', async () => {
    const failure = new ApiError('API unavailable', 503);
    fetchMock.mockRejectedValueOnce(failure);

    await expect(PortalOrdersPage()).rejects.toBe(failure);
    expect(notFoundMock).not.toHaveBeenCalled();
  });

  it('does not pretend a transport failure is a missing page', async () => {
    const failure = new Error('connection refused');
    fetchMock.mockRejectedValueOnce(failure);

    await expect(PortalOrdersPage()).rejects.toBe(failure);
    expect(notFoundMock).not.toHaveBeenCalled();
  });

  it('does not pretend a failed capability lookup means order creation is disabled', async () => {
    const failure = new ApiError('Membership unavailable', 503);
    fetchMock.mockResolvedValueOnce({ items: [] });
    fetchMock.mockRejectedValueOnce(failure);

    await expect(PortalOrdersPage()).rejects.toBe(failure);
    expect(notFoundMock).not.toHaveBeenCalled();
  });

  it('does not turn a missing auxiliary profile into a missing orders page', async () => {
    const failure = new ApiError('Profile route unavailable', 404);
    fetchMock.mockResolvedValueOnce({ items: [] });
    fetchMock.mockRejectedValueOnce(failure);

    await expect(PortalOrdersPage()).rejects.toBe(failure);
    expect(notFoundMock).not.toHaveBeenCalled();
  });
});
