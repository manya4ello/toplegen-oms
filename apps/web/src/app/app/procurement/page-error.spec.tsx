import { notFound } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import { getSessionToken } from '@/lib/session';
import ProcurementPage from './page';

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
    t: { pages: { procurement: {}, procurementInquiryDelivery: {} } },
  })),
}));

const fetchMock = jest.mocked(apiFetch);
const notFoundMock = jest.mocked(notFound);

describe('procurement page API failures', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getSessionToken).mockResolvedValue('session-token');
    fetchMock.mockImplementation(async (path) => {
      if (path === '/procurement/workspace') return { inquiries: [] };
      if (path === '/auth/me') return { user: { permissions: [] } };
      return { items: [] };
    });
  });

  it('does not turn a comparison-service outage into an empty list', async () => {
    const failure = new ApiError('Comparison unavailable', 503);
    fetchMock.mockImplementation(async (path) => {
      if (path === '/procurement/demand-groups') throw failure;
      if (path === '/auth/me') return { user: { permissions: [] } };
      return { inquiries: [] };
    });

    await expect(ProcurementPage()).rejects.toBe(failure);
    expect(notFoundMock).not.toHaveBeenCalled();
  });

  it('keeps an actual missing procurement workspace as not found', async () => {
    fetchMock.mockImplementation(async (path) => {
      if (path === '/procurement/workspace') throw new ApiError('Missing', 404);
      if (path === '/auth/me') return { user: { permissions: [] } };
      return { items: [] };
    });

    await expect(ProcurementPage()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(notFoundMock).toHaveBeenCalledTimes(1);
  });

  it.each(['/procurement/demand-groups', '/auth/me'])(
    'does not turn an auxiliary %s 404 into a missing procurement page',
    async (missingPath) => {
      const failure = new ApiError('Auxiliary route unavailable', 404);
      fetchMock.mockImplementation(async (path) => {
        if (path === missingPath) throw failure;
        if (path === '/auth/me') return { user: { permissions: [] } };
        if (path === '/procurement/demand-groups') return { items: [] };
        return { inquiries: [] };
      });

      await expect(ProcurementPage()).rejects.toBe(failure);
      expect(notFoundMock).not.toHaveBeenCalled();
    },
  );
});
