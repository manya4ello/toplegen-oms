import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { PublicApiController } from '../public-api/public-api.controller';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';

const actor = { id: 'reader', tenantId: 'tenant-a', roles: ['sales_manager'], permissions:
  ['products.read', 'companies.read', 'pricing.cost.read', 'pricing.supplier_terms.read'] } as AuthUser;

function harness(price: string | null = '123.123456', managerUserId = actor.id) {
  const updatedAt = new Date('2026-10-24T01:02:03Z');
  const row = { id: 'product', tenantId: actor.tenantId, defaultName: 'Product', identifiers: [],
    supplierLinks: [{ id: 'link', updatedAt, supplierCompanyId: 'supplier',
      supplierCompany: { tenantId: actor.tenantId, managerUserId, displayName: 'Supplier' },
      lastKnownPrice: price === null ? null : new Prisma.Decimal(price), lastPriceCurrencyCode: price === null ? null : 'EUR' }] };
  const prisma = { connectionEnabled: true, catalogProduct: { findFirst: jest.fn(async (_query: any) => row) } };
  const service = new ProductsService(prisma as never, {} as never, { getTenantId: () => actor.tenantId } as never);
  const internal = new ProductsController(service);
  const external = new PublicApiController({} as never, service, {} as never, {} as never);
  return { prisma, internal, external, updatedAt };
}

describe('reviewed supplier price target GET projection', () => {
  it.each(['123.123456', '0', null])('preserves raw persisted decimal/null in internal and public GET: %s', async price => {
    const h = harness(price);
    for (const result of [await h.internal.getProductWorkspace('product', actor), await h.external.getProduct(actor, 'product')]) {
      expect((result as any).supplierLinks[0].reviewedPriceTarget).toEqual({
        id: 'link', updatedAt: h.updatedAt.toISOString(), lastKnownPrice: price, currencyCode: price === null ? null : 'EUR',
      });
    }
    expect(h.prisma.catalogProduct.findFirst.mock.calls[0][0].where).toEqual({ id: 'product', tenantId: actor.tenantId });
  });

  it.each(['products.read', 'companies.read', 'pricing.cost.read', 'pricing.supplier_terms.read'])('withholds new target without %s', async permission => {
    const h = harness();
    const denied = { ...actor, permissions: actor.permissions.filter(value => value !== permission) };
    for (const result of [await h.internal.getProductWorkspace('product', denied), await h.external.getProduct(denied, 'product')]) {
      expect((result as any).supplierLinks[0]).not.toHaveProperty('reviewedPriceTarget');
    }
  });

  it('withholds new target when supplier CRM visibility is denied', async () => {
    const h = harness('12', 'another-manager');
    for (const result of [await h.internal.getProductWorkspace('product', actor), await h.external.getProduct(actor, 'product')]) {
      expect((result as any).supplierLinks[0]).not.toHaveProperty('reviewedPriceTarget');
    }
  });
});
