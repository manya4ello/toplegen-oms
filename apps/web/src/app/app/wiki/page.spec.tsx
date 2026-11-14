import { apiFetch, ApiError } from '@/lib/api';
import { getSessionToken } from '@/lib/session';
import WikiPage from './page';

jest.mock('next/navigation', () => ({ redirect: jest.fn(() => { throw new Error('NEXT_REDIRECT'); }) }));
jest.mock('@/lib/api', () => {
  const actual = jest.requireActual('@/lib/api');
  return { ...actual, apiFetch: jest.fn() };
});
jest.mock('@/lib/session', () => ({ getSessionToken: jest.fn() }));
jest.mock('./wiki-document-list', () => ({ WikiDocumentList: () => null }));

it('does not present unavailable wiki documents as an empty knowledge base', async () => {
  jest.mocked(getSessionToken).mockResolvedValue('token');
  const failure = new ApiError('Unavailable', 503);
  jest.mocked(apiFetch).mockImplementation(async (path) => {
    if (path === '/wiki/locales') return [];
    throw failure;
  });

  await expect(WikiPage({ searchParams: Promise.resolve({}) })).rejects.toBe(failure);
});
