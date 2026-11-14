import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { ProductsService, ReviewedSupplierPriceCommand } from './products.service';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { AuditService } from '../users/audit.service';
import type { AuthUser } from '../auth/auth.types';

const pg = process.env.FEAT066_SUPPLIER_PRICE_PG_TESTS === 'true' ? describe : describe.skip;
jest.setTimeout(30000);
pg('U6 supplier price native transaction', () => {
  const tenant = new TenantContextService(), tenantId = randomUUID();
  const actor = { id: randomUUID(), tenantId, login: 'synthetic', displayName: 'Synthetic', roles: [], permissions: [] } as AuthUser;
  let db: PrismaService, service: ProductsService, audit: AuditService;
  const run = <T>(fn: () => T) => tenant.run(tenantId, fn);
  beforeAll(async () => {
    if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true')
      throw new Error('Explicit disposable PostgreSQL required');
    db = new PrismaService(tenant); await db.connectIfConfigured();
    await db.tenant.create({ data: { id: tenantId, slug: tenantId, name: 'Synthetic U6', isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    audit = new AuditService(db, tenant, new RequestContextService()); service = new ProductsService(db, audit, tenant);
  });
  afterAll(async () => { if (db) { await db.tenant.delete({ where: { id: tenantId } }); await db.$disconnect(); } });
  async function fixture() { return run(async () => {
    await db.refCurrency.upsert({ where: { code: 'EUR' }, create: { code: 'EUR', name: 'Euro', symbol: '€' }, update: {} });
    const supplier = await db.crmCompany.create({ data: { tenantId, legalName: 'Supplier', displayName: 'Supplier', roles: { create: { roleType: 'supplier' } } } });
    const other = await db.crmCompany.create({ data: { tenantId, legalName: 'Other', displayName: 'Other', roles: { create: { roleType: 'supplier' } } } });
    const product = await db.catalogProduct.create({ data: { tenantId, defaultName: 'Synthetic', baseUomCode: 'pcs', costPrice: '8.123456', msrpPrice: '20' } });
    const link = await db.catalogSupplierProductLink.create({ data: { supplierCompanyId: supplier.id, productId: product.id,
      supplierProductCode: 'KEEP', moq: '2.1234', qtyMultiple: '3', leadTimeDays: 7, preferredFlag: true,
      lastKnownPrice: '9.123456', lastPriceCurrencyCode: 'EUR', effectiveFrom: new Date('2020-01-01'), effectiveUntil: new Date('2030-01-01'), notes: 'KEEP notes' } });
    const neighbor = await db.catalogSupplierProductLink.create({ data: { supplierCompanyId: other.id, productId: product.id, lastKnownPrice: '7' } });
    const command: ReviewedSupplierPriceCommand = { productId: product.id, supplierCompanyId: supplier.id,
      target: { id: link.id, updatedAt: link.updatedAt.toISOString(), lastKnownPrice: link.lastKnownPrice!.toString(), currencyCode: 'EUR' },
      price: '999999999999.999999', currencyCode: 'EUR', reason: 'Reviewed supplier price' };
    return { product, supplier, link, neighbor, command };
  }); }
  it('updates only exact Decimal price/currency and preserves stable links and product costs, including fresh-service reads', async () => {
    const f = await fixture();
    await run(() => db.$transaction(async tx => {
      const p = await service.prepareReviewedSupplierPriceInTransaction(f.command, actor, tx);
      await service.applyReviewedSupplierPriceInTransaction(f.command, p, actor, tx, { actionId: randomUUID() });
    }));
    const changed = await run(() => db.catalogSupplierProductLink.findUniqueOrThrow({ where: { id: f.link.id } }));
    expect(changed.lastKnownPrice?.toString()).toBe('999999999999.999999');
    expect({ ...changed, lastKnownPrice: f.link.lastKnownPrice, updatedAt: f.link.updatedAt }).toEqual(f.link);
    expect(await run(() => db.catalogSupplierProductLink.findUnique({ where: { id: f.neighbor.id } }))).toEqual(f.neighbor);
    expect(await run(() => db.catalogProduct.findUnique({ where: { id: f.product.id } }))).toEqual(f.product);
    const fresh = new ProductsService(db, audit, tenant);
    expect((await run(() => fresh.getProductWorkspace(f.product.id))).supplierLinks.find(l => l.supplierCompanyId === f.supplier.id)?.lastKnownPrice)
      .toBe('EUR 999999999999.999999');
  });
  it('rolls back price and durable audit together when the caller fails', async () => {
    const f = await fixture();
    const before = await run(() => db.authAuditEvent.count({ where: { tenantId } }));
    await expect(run(() => db.$transaction(async tx => {
      const p = await service.prepareReviewedSupplierPriceInTransaction(f.command, actor, tx);
      await service.applyReviewedSupplierPriceInTransaction(f.command, p, actor, tx, {}); throw new Error('receipt failed');
    }))).rejects.toThrow('receipt failed');
    expect(await run(() => db.catalogSupplierProductLink.findUnique({ where: { id: f.link.id } }))).toEqual(f.link);
    expect(await run(() => db.authAuditEvent.count({ where: { tenantId } }))).toBe(before);
  });
  it.each(['stale', 'inactive', 'future', 'missing', 'foreign', 'currency', 'negative', 'overflow', 'precision'])('rejects %s without writing', async kind => {
    const f = await fixture(), command = structuredClone(f.command);
    if (kind === 'stale') command.target.lastKnownPrice = '8';
    if (kind === 'inactive') await run(() => db.catalogProduct.update({ where: { id: f.product.id }, data: { isActive: false } }));
    if (kind === 'future') await run(() => db.catalogSupplierProductLink.update({ where: { id: f.link.id }, data: { effectiveFrom: new Date('2099-01-01') } }));
    if (kind === 'missing') command.target.id = randomUUID();
    if (kind === 'foreign') command.supplierCompanyId = randomUUID();
    if (kind === 'currency') command.currencyCode = 'ZZZ';
    if (kind === 'negative') command.price = '-1';
    if (kind === 'overflow') command.price = '1000000000000';
    if (kind === 'precision') command.price = '1.1234567';
    const expected = kind === 'stale' ? { status: 409, message: 'Supplier product link changed' }
      : kind === 'inactive' ? { status: 404, message: 'Active product not found' }
      : kind === 'future' ? { status: 409, message: 'Supplier product link is not effective' }
      : kind === 'missing' ? { status: 404, message: 'Supplier product link not found' }
      : kind === 'foreign' ? { status: 404, message: 'Active supplier not found' }
      : { status: 400, message: 'Exact supplier price, currency and reason required' };
    await expect(run(() => db.$transaction(tx => service.prepareReviewedSupplierPriceInTransaction(command, actor, tx)))).rejects.toMatchObject(expected);
    expect((await run(() => db.catalogSupplierProductLink.findUniqueOrThrow({ where: { id: f.link.id } }))).lastKnownPrice?.toString()).toBe('9.123456');
  });
  it('ordinary update preserves stable ID, neighboring links, effectivity and notes', async () => {
    const f = await fixture();
    await run(() => service.updateSupplierLink(f.product.id, f.supplier.id, { supplierCompanyId: f.supplier.id,
      supplierProductCode: 'CHANGED', moq: 2, qtyMultiple: 3, leadTimeDays: 4, preferred: true, lastKnownPrice: 'EUR 11.123456' }, actor));
    const changed = await run(() => db.catalogSupplierProductLink.findUniqueOrThrow({ where: { id: f.link.id } }));
    expect(changed).toMatchObject({ id: f.link.id, notes: f.link.notes, effectiveFrom: f.link.effectiveFrom, effectiveUntil: f.link.effectiveUntil });
    expect(changed.lastKnownPrice?.toString()).toBe('11.123456');
    expect(await run(() => db.catalogSupplierProductLink.findUnique({ where: { id: f.neighbor.id } }))).toEqual(f.neighbor);
    await expect(run(() => db.$transaction(tx => service.prepareReviewedSupplierPriceInTransaction(f.command, actor, tx)))).rejects.toThrow('changed');
  });
  it('ordinary optional blank price is stored as unknown rather than fabricated zero', async () => {
    const f = await fixture();
    await run(() => service.updateSupplierLink(f.product.id, f.supplier.id, { supplierCompanyId: f.supplier.id,
      supplierProductCode: 'KEEP', moq: 2, qtyMultiple: 3, leadTimeDays: 4, preferred: true, lastKnownPrice: '' }, actor));
    expect(await run(() => db.catalogSupplierProductLink.findUniqueOrThrow({ where: { id: f.link.id } })))
      .toMatchObject({ lastKnownPrice: null, lastPriceCurrencyCode: null, notes: 'KEEP notes' });
    const product = await run(() => db.catalogProduct.create({ data: { tenantId, defaultName: 'Unpriced link', baseUomCode: 'pcs' } }));
    await run(() => service.createSupplierLink(product.id, { supplierCompanyId: f.supplier.id,
      supplierProductCode: 'UNPRICED', moq: 1, qtyMultiple: 1, leadTimeDays: 0, preferred: false, lastKnownPrice: '' }, actor));
    expect(await run(() => db.catalogSupplierProductLink.findFirstOrThrow({ where: { productId: product.id, supplierCompanyId: f.supplier.id } })))
      .toMatchObject({ lastKnownPrice: null, lastPriceCurrencyCode: null });
    const fresh = new ProductsService(db, audit, tenant);
    expect((await run(() => fresh.getProductWorkspace(product.id))).supplierLinks[0]?.lastKnownPrice).toBe('');
    await run(() => service.updateSupplierLink(product.id, f.supplier.id, { supplierCompanyId: f.supplier.id,
      supplierProductCode: 'ZERO', moq: 1, qtyMultiple: 1, leadTimeDays: 0, preferred: false, lastKnownPrice: 'EUR 0' }, actor));
    expect((await run(() => fresh.getProductWorkspace(product.id))).supplierLinks[0]?.lastKnownPrice).toBe('EUR 0');
  });
  it('rejects an ordinary writer already in flight when reviewed price commits first', async () => {
    const f = await fixture();
    let observed!: () => void, release!: () => void;
    const atTransaction = new Promise<void>(resolve => { observed = resolve; });
    const resume = new Promise<void>(resolve => { release = resolve; });
    const delayed = new Proxy(db, { get(target, key) {
      if (key === '$transaction') return async (callback: any) => { observed(); await resume; return target.$transaction(callback); };
      const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
    } });
    const ordinary = new ProductsService(delayed, audit, tenant);
    const pending = run(() => ordinary.updateSupplierLink(f.product.id, f.supplier.id, { supplierCompanyId: f.supplier.id,
      supplierProductCode: 'STALE', moq: 2, qtyMultiple: 3, leadTimeDays: 4, preferred: true, lastKnownPrice: 'EUR 1' }, actor));
    const rejected = expect(pending).rejects.toThrow('changed');
    await atTransaction;
    try {
      await run(() => db.$transaction(async tx => {
        const preview = await service.prepareReviewedSupplierPriceInTransaction(f.command, actor, tx);
        await service.applyReviewedSupplierPriceInTransaction(f.command, preview, actor, tx, {});
      }));
    } finally { release(); }
    await rejected;
    const saved = await run(() => db.catalogSupplierProductLink.findUniqueOrThrow({ where: { id: f.link.id } }));
    expect(saved.lastKnownPrice?.toString()).toBe(f.command.price); expect(saved.supplierProductCode).toBe('KEEP');
  });
});

