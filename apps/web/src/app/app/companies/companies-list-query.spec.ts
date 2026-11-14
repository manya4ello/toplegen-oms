import {
  buildCompaniesListRequest,
  normalizeCompaniesListSearch,
} from './companies-list-query';

describe('companies list server sorting and pagination', () => {
  it('preserves search and sort when requesting a deep page', () => {
    expect(
      buildCompaniesListRequest({
        q: 'metal',
        role: 'supplier',
        sort: 'displayName:desc',
        page: '3',
      }),
    ).toEqual({
      path: '/companies?q=metal&roles=supplier&sort=displayName%3Adesc&limit=50&offset=100',
      offset: 100,
    });
  });

  it('ignores unsupported company role filters', () => {
    expect(buildCompaniesListRequest({ role: 'administrator' }).path).toBe(
      '/companies?limit=50&offset=0',
    );
  });

  it('canonicalizes the shared search alias without losing navigation state', () => {
    expect(
      normalizeCompaniesListSearch({
        search: 'Belmont',
        role: 'supplier',
        sort: 'displayName:desc',
        page: '3',
        view: 'historical',
      }),
    ).toEqual({
      params: {
        q: 'Belmont',
        role: 'supplier',
        sort: 'displayName:desc',
        page: '3',
      },
      canonicalHref:
        '/app/companies?role=supplier&sort=displayName%3Adesc&page=3&view=historical&q=Belmont',
    });
  });

  it('keeps canonical q authoritative and removes a duplicate search alias', () => {
    expect(
      normalizeCompaniesListSearch({
        q: 'Canonical company',
        search: 'Legacy company',
        role: 'customer',
      }),
    ).toEqual({
      params: {
        q: 'Canonical company',
        role: 'customer',
        sort: undefined,
        page: undefined,
      },
      canonicalHref:
        '/app/companies?role=customer&q=Canonical+company',
    });
  });

  it('does not redirect an already canonical companies-list query', () => {
    expect(
      normalizeCompaniesListSearch({
        q: 'Belmont',
        role: 'supplier',
        page: '2',
      }),
    ).toEqual({
      params: {
        q: 'Belmont',
        role: 'supplier',
        sort: undefined,
        page: '2',
      },
    });
  });
});
