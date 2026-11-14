import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import CompaniesPage from './page';

jest.mock('next/navigation', () => ({
  notFound: jest.fn(),
  redirect: jest.fn(),
}));

jest.mock('@/lib/api', () => ({
  apiFetch: jest.fn(),
}));

jest.mock('@/lib/session', () => ({
  getSessionToken: jest.fn(async () => 'session-token'),
}));

describe('CompaniesPage shared-link navigation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (redirect as unknown as jest.Mock).mockImplementation((href: string) => {
      throw new Error(`NEXT_REDIRECT:${href}`);
    });
  });

  it('redirects search alias links to canonical q while preserving other params', async () => {
    await expect(
      CompaniesPage({
        searchParams: Promise.resolve({
          search: 'Belmont',
          role: 'supplier',
          sort: 'displayName:desc',
          page: '2',
          view: 'historical',
        }),
      }),
    ).rejects.toThrow(
      'NEXT_REDIRECT:/app/companies?role=supplier&sort=displayName%3Adesc&page=2&view=historical&q=Belmont',
    );

    expect(redirect).toHaveBeenCalledWith(
      '/app/companies?role=supplier&sort=displayName%3Adesc&page=2&view=historical&q=Belmont',
    );
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
