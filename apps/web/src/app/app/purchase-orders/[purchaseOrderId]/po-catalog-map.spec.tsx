import { renderToStaticMarkup } from 'react-dom/server';
import type { PurchaseOrderWorkspace } from '@/lib/domain';
import { PoCatalogMap, selectCatalogProducts } from './po-catalog-map';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: jest.fn() }),
}));

const order = {
  id: '11111111-1111-4111-8111-111111111111',
  origin: 'external_document',
  status: 'partially_received',
  supplierConfirmedAt: '2026-10-09T12:00:00.000Z',
  revision: 3,
} as PurchaseOrderWorkspace['purchaseOrder'];

const lines = [
  { id: 'unmatched', requestedText: 'Source line', productId: null, quantity: 2, receivedQty: 0, uom: 'pcs' },
  { id: 'received', requestedText: 'Other line', productId: null, quantity: 2, receivedQty: 1, uom: 'pcs' },
] as PurchaseOrderWorkspace['lines'];

function render(
  purchaseOrder: PurchaseOrderWorkspace['purchaseOrder'] = order,
  canWrite = true,
  locale: 'ru' | 'en' | 'he' = 'en',
) {
  return renderToStaticMarkup(<PoCatalogMap
    purchaseOrder={purchaseOrder} lines={lines} canWrite={canWrite}
    canCreateProduct={false} locale={locale}
  />);
}

describe('imported PO catalog mapping entry', () => {
  it('does not declare the catalog empty when a matching product is beyond the first page', () => {
    const wrongUom = { id: 'wrong', internalCode: 'WRONG', defaultName: 'Other unit', baseUom: 'kg', isActive: true };
    const firstPage = selectCatalogProducts({ items: Array.from({ length: 50 }, (_, index) => ({ ...wrongUom, id: String(index) })), total: 51, limit: 50, offset: 0 }, 'pcs');
    expect(firstPage).toEqual({ products: [], exhaustive: false });
    const nextPage = selectCatalogProducts({ items: [{ ...wrongUom, id: 'match', baseUom: 'pcs' }], total: 51, limit: 50, offset: 50 }, 'pcs');
    expect(nextPage.products.map(product => product.id)).toEqual(['match']);
  });

  it('distinguishes a proven empty result from missing pagination metadata', () => {
    expect(selectCatalogProducts({ items: [], total: 0, limit: 50, offset: 0 }, 'pcs').exhaustive).toBe(true);
    expect(selectCatalogProducts({ items: [], total: Number.NaN, limit: 50, offset: 0 }, 'pcs').exhaustive).toBe(false);
  });

  it('allows an unreceived line on a partially received supplier-confirmed PO without opening a received sibling', () => {
    const html = render();
    expect(html).toContain('Map unmatched PO lines');
    expect(html).toMatch(/Source line[\s\S]*?<button[^>]*>Map product<\/button>/);
    expect(html).toMatch(/Other line[\s\S]*?Mapping is available only/);
  });

  it('shows read-only guidance instead of an action without purchase-order write authority', () => {
    const html = render(order, false, 'ru');
    expect(html).toContain('Попросите сотрудника с правом записи заказа');
    expect(html).not.toContain('<button');
  });

  it.each(['sent', 'received'] as const)('does not offer mapping for %s status', status => {
    const html = render({ ...order, status });
    expect(html).toContain('Mapping is available only');
    expect(html).not.toContain('<button');
  });

  it('requires recorded supplier confirmation even if status says confirmed', () => {
    const html = render({ ...order, status: 'confirmed_by_supplier', supplierConfirmedAt: null });
    expect(html).not.toContain('<button');
  });
});
