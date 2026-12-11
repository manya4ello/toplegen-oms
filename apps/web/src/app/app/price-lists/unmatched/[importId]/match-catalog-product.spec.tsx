/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { dict } from '@/lib/i18n';
import { jsonResponse } from '@/test-support/dom-shims.test';
import UnmatchedItemsPage from './page';

jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'en', t: dict.en }) }));

it('matches a supplier line by MPN using a selected catalog ID and rereads the import', async () => {
  const original = global.fetch;
  const copy = dict.en.pages.priceLists.unmatched;
  const posts: unknown[] = [];
  const row = { id: 'row-1', supplierCode: 'SOURCE-11', productName: 'Source fixture', unitPrice: 12, currencyCode: 'EUR' };
  global.fetch = jest.fn(async (path: string, init?: RequestInit) => {
    if (path.startsWith('/api/proxy/products?')) {
      const q = new URL(path, 'http://localhost').searchParams.get('q');
      return jsonResponse({ items: q === 'MPN-88' ? [{ id: 'catalog-88', defaultName: 'Precision sleeve', internalCode: 'SKU-73', manufacturerPartNumber: 'MPN-88' }] : [] });
    }
    if (path === '/api/proxy/price-lists/match') {
      posts.push(JSON.parse(String(init?.body)));
      return jsonResponse({ ok: true });
    }
    return jsonResponse({ items: posts.length ? [] : [row], total: posts.length ? 0 : 1, offset: 0, supplierCompanyId: 'supplier-a' });
  }) as never;
  try {
    const user = userEvent.setup({ delay: null });
    render(<UnmatchedItemsPage params={Promise.resolve({ importId: 'import-1' })} />);
    const product = await screen.findByRole('combobox', { name: copy.productId });
    await user.type(product, 'MPN-88');
    await screen.findByRole('option', { name: /Precision sleeve.*SKU-73.*MPN-88/ });
    await user.keyboard('{ArrowDown}{Enter}');
    await user.click(screen.getByRole('button', { name: copy.link, exact: true }));
    await screen.findByText(copy.allMatched);
    expect(posts).toEqual([{ importId: 'import-1', unmatchedItemId: 'row-1', supplierCode: 'SOURCE-11', productId: 'catalog-88', supplierCompanyId: 'supplier-a' }]);
  } finally { global.fetch = original; }
});
