import { redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import { getPortalSessionToken } from '@/lib/session';
import PortalDashboardPage from './page';

jest.mock('next/navigation', () => ({
  redirect: jest.fn(() => { throw new Error('NEXT_REDIRECT'); }),
}));
jest.mock('@/lib/api', () => {
  const actual = jest.requireActual('@/lib/api');
  return { ...actual, apiFetch: jest.fn() };
});
jest.mock('@/lib/session', () => ({ getPortalSessionToken: jest.fn() }));
jest.mock('./dashboard-overview', () => ({ DashboardOverview: () => null }));

const fetchMock = jest.mocked(apiFetch);
const tokenMock = jest.mocked(getPortalSessionToken);
const redirectMock = jest.mocked(redirect);

describe('portal dashboard API error handling', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    tokenMock.mockResolvedValue('portal-token');
  });

  it('sends an expired session to login', async () => {
    fetchMock.mockRejectedValueOnce(new ApiError('Expired', 401));

    await expect(PortalDashboardPage()).rejects.toThrow('NEXT_REDIRECT');
    expect(redirectMock).toHaveBeenCalledWith('/portal/login');
  });

  it('does not treat profile API outage as an expired session', async () => {
    const failure = new ApiError('Unavailable', 503);
    fetchMock.mockRejectedValueOnce(failure);

    await expect(PortalDashboardPage()).rejects.toBe(failure);
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it('does not show fake zero activity when overview API fails', async () => {
    const failure = new ApiError('Unavailable', 503);
    fetchMock.mockResolvedValueOnce({ name: 'Oleg', companyName: 'Delta', canPlaceOrders: true });
    fetchMock.mockRejectedValueOnce(failure);

    await expect(PortalDashboardPage()).rejects.toBe(failure);
    expect(redirectMock).not.toHaveBeenCalled();
  });
});
