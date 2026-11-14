export const COMPANIES_PAGE_LIMIT = 50;

export type CompaniesListQueryValue = string | string[] | undefined;

export type CompaniesListRawSearchParams = Record<
  string,
  CompaniesListQueryValue
>;

export interface CompaniesListSearchParams {
  q?: string;
  role?: string;
  sort?: string;
  page?: string;
}

export interface NormalizedCompaniesListSearch {
  params: CompaniesListSearchParams;
  canonicalHref?: string;
}

function firstQueryValue(value: CompaniesListQueryValue): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Shared links historically used `search`, while the companies list and the
 * DataTable use `q`. Canonicalize the alias at the server-page boundary so
 * every subsequent sort, filter, saved-view and pagination navigation carries
 * one unambiguous search key.
 */
export function normalizeCompaniesListSearch(
  search: CompaniesListRawSearchParams,
): NormalizedCompaniesListSearch {
  const q = firstQueryValue(search.q) || firstQueryValue(search.search);
  const params: CompaniesListSearchParams = {
    q,
    role: firstQueryValue(search.role),
    sort: firstQueryValue(search.sort),
    page: firstQueryValue(search.page),
  };

  if (!Object.prototype.hasOwnProperty.call(search, 'search')) {
    return { params };
  }

  const canonical = new URLSearchParams();
  for (const [key, rawValue] of Object.entries(search)) {
    if (key === 'search' || rawValue === undefined) continue;
    const values = Array.isArray(rawValue) ? rawValue : [rawValue];
    for (const value of values) canonical.append(key, value);
  }

  canonical.delete('q');
  if (q) canonical.set('q', q);

  const query = canonical.toString();
  return {
    params,
    canonicalHref: query ? `/app/companies?${query}` : '/app/companies',
  };
}

export function buildCompaniesListRequest(
  search: CompaniesListSearchParams,
): { path: string; offset: number } {
  const currentPage = Math.max(1, Number.parseInt(search.page ?? '1', 10) || 1);
  const offset = (currentPage - 1) * COMPANIES_PAGE_LIMIT;
  const params = new URLSearchParams();
  if (search.q) params.set('q', search.q);
  if (search.role === 'customer' || search.role === 'supplier') {
    params.set('roles', search.role);
  }
  if (search.sort) params.set('sort', search.sort);
  params.set('limit', String(COMPANIES_PAGE_LIMIT));
  params.set('offset', String(offset));
  return { path: `/companies?${params.toString()}`, offset };
}
