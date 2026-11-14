export const PRODUCTS_PAGE_LIMIT = 50;

export interface ProductsListSearchParams {
  q?: string;
  status?: string;
  sort?: string;
  page?: string;
}

export function buildProductsListRequest(
  search: ProductsListSearchParams,
): { path: string; offset: number } {
  const currentPage = Math.max(1, Number.parseInt(search.page ?? '1', 10) || 1);
  const offset = (currentPage - 1) * PRODUCTS_PAGE_LIMIT;
  const params = new URLSearchParams();
  if (search.q) params.set('q', search.q);
  if (search.status) params.set('status', search.status);
  if (search.sort) params.set('sort', search.sort);
  params.set('limit', String(PRODUCTS_PAGE_LIMIT));
  params.set('offset', String(offset));
  return { path: `/products?${params.toString()}`, offset };
}
