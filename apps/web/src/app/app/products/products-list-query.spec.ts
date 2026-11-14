import { buildProductsListRequest } from './products-list-query';

describe('products list server pagination', () => {
  it('requests the real deep page while preserving search, status, and sort', () => {
    expect(
      buildProductsListRequest({
        q: 'SKU-20000',
        status: 'active',
        sort: 'code:desc',
        page: '401',
      }),
    ).toEqual({
      path:
        '/products?q=SKU-20000&status=active&sort=code%3Adesc&limit=50&offset=20000',
      offset: 20_000,
    });
  });
});
