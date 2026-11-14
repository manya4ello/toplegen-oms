import { renderToStaticMarkup } from 'react-dom/server';
import { apiFetch, ApiError } from '@/lib/api';
import { redirect } from 'next/navigation';
import Page from './page';
jest.mock('next/navigation', () => ({ redirect: jest.fn(() => { throw new Error('LOGIN'); }) }));
jest.mock('@/lib/api', () => ({ ...jest.requireActual('@/lib/api'), apiFetch: jest.fn() }));
jest.mock('@/lib/session', () => ({ getSessionToken: async () => 'synthetic-token' }));
jest.mock('@/lib/server-locale', () => ({ getServerLocale: async () => ({ locale: 'en' }) }));
jest.mock('./erasure-jobs-list', () => ({ ErasureJobsList: ({ items }: { items: unknown[] }) => <div>{items.length ? 'Populated jobs' : 'No erasure jobs found.'}</div> }));
beforeEach(() => jest.clearAllMocks());
it.each([403, 404, 500, 0])('does not turn %s into an empty successful list', async status => {
  jest.mocked(apiFetch).mockImplementation(async path => {
    if (path === '/users/me/workspace') return { user: { id: 'actor' } };
    throw status ? new ApiError('private upstream body', status) : new Error('offline');
  });
  const html = renderToStaticMarkup(await Page());
  expect(html).toContain(status === 403 ? 'Access to erasure jobs is restricted' : 'Could not load erasure jobs');
  expect(html).toContain('Retry loading');
  expect(html).not.toContain('No erasure jobs found.');
  expect(html).not.toContain('>Pending<');
  expect(html).not.toContain('private upstream body');
  expect(redirect).not.toHaveBeenCalled();
});
it('keeps a real empty success and authentication failure distinct', async () => {
  jest.mocked(apiFetch).mockImplementation(async path => path === '/users/me/workspace' ? { user: { id: 'actor' } } : { items: [] });
  expect(renderToStaticMarkup(await Page())).toContain('No erasure jobs found.');
  jest.mocked(apiFetch).mockImplementation(async path => { if (path === '/users/me/workspace') return { user: { id: 'actor' } }; throw new ApiError('expired', 401); });
  await expect(Page()).rejects.toThrow('LOGIN');
});
