import { redirect } from 'next/navigation';
import { apiFetch, ApiError } from '@/lib/api';
import { getPortalSessionToken } from '@/lib/session';
import PortalLayout from './layout';

jest.mock('next/navigation', () => ({
  redirect: jest.fn(() => { throw new Error('NEXT_REDIRECT'); }),
}));
jest.mock('next/headers', () => ({
  headers: jest.fn(async () => ({ get: () => '/portal' })),
}));
jest.mock('@/lib/api', () => {
  const actual = jest.requireActual('@/lib/api');
  return { ...actual, apiFetch: jest.fn() };
});
jest.mock('@/lib/session', () => ({ getPortalSessionToken: jest.fn() }));
jest.mock('./portal-top-bar', () => ({ PortalTopBar: () => null }));
jest.mock('./portal-sidebar', () => ({ PortalSidebar: () => null }));

const fetchMock = jest.mocked(apiFetch);
const redirectMock = jest.mocked(redirect);

describe('portal layout API errors', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getPortalSessionToken).mockResolvedValue('portal-token');
  });

  it('does not log a customer out when the profile API is unavailable', async () => {
    const failure = new ApiError('Unavailable', 503);
    fetchMock.mockRejectedValueOnce(failure);

    await expect(PortalLayout({ children: null })).rejects.toBe(failure);
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it('redirects to expired-login only on a real profile 401', async () => {
    fetchMock.mockRejectedValueOnce(new ApiError('Expired', 401));

    await expect(PortalLayout({ children: null })).rejects.toThrow('NEXT_REDIRECT');
    expect(redirectMock).toHaveBeenCalledWith('/portal/login?expired=1');
  });

  it('does not replace unavailable tenant memberships with an empty switcher', async () => {
    const failure = new ApiError('Unavailable', 503);
    fetchMock.mockResolvedValueOnce({ name: 'Oleg', companyName: 'Delta', canPlaceOrders: true });
    fetchMock.mockRejectedValueOnce(failure);

    await expect(PortalLayout({ children: null })).rejects.toBe(failure);
    expect(redirectMock).not.toHaveBeenCalled();
  });
});
