import { apiFetch, ApiError } from '@/lib/api';
import { getSessionToken } from '@/lib/session';
import SupportPage from './page';
import { getServerLocale } from '@/lib/server-locale';
import { dict } from '@/lib/i18n';

jest.mock('next/navigation', () => ({ redirect: jest.fn(() => { throw new Error('NEXT_REDIRECT'); }) }));
jest.mock('@/lib/api', () => {
  const actual = jest.requireActual('@/lib/api');
  return { ...actual, apiFetch: jest.fn() };
});
jest.mock('@/lib/session', () => ({ getSessionToken: jest.fn() }));
jest.mock('@/lib/server-locale', () => ({ getServerLocale: jest.fn() }));
jest.mock('./support-table', () => ({ SupportTable: () => null }));
jest.mock('./create-ticket-button', () => ({ CreateTicketButton: () => null }));

it('does not present unavailable tickets as an empty support list', async () => {
  jest.mocked(getSessionToken).mockResolvedValue('token');
  jest.mocked(getServerLocale).mockResolvedValue({ locale: 'en', t: dict.en });
  const failure = new ApiError('Unavailable', 503);
  jest.mocked(apiFetch).mockRejectedValueOnce(failure);

  await expect(SupportPage()).rejects.toBe(failure);
});
