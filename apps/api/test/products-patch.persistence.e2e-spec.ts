import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AuthGuard } from '../src/auth/auth.guard';
import { AuthService } from '../src/auth/auth.service';
import { PermissionsGuard } from '../src/auth/permissions.guard';
import type { AuthUser } from '../src/auth/auth.types';
import { RequestContextService } from '../src/common/request-context.service';
import { TenantContextService } from '../src/common/tenant-context.service';
import { PrismaService } from '../src/database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../src/database/tenant-guard.proxy';
import { ProductsController } from '../src/products/products.controller';
import { ProductsService } from '../src/products/products.service';
import { AuditService } from '../src/users/audit.service';

const persistenceDescribe = process.env.PRODUCT_PATCH_DATABASE_E2E === 'true'
  ? describe : describe.skip;
const runId = randomUUID();
const tenantId = `product-patch-${runId}`;
const otherTenantId = `product-patch-other-${runId}`;
const actor: AuthUser = {
  id: randomUUID(), tenantId, login: 'product-patch@example.test',
  displayName: 'Product Patch E2E', roles: ['director'],
  permissions: ['products.read', 'products.write'],
};

persistenceDescribe('Product PATCH guarded PostgreSQL persistence (e2e)', () => {
  let app: INestApplication<App>;
  let base: PrismaService;
  let prisma: PrismaService;
  let tenantContext: TenantContextService;
  let requestContext: RequestContextService;
  let activeId: string;
  const companyId = randomUUID();
  let transactionFailure: 'write' | 'audit' | null = null;
  const previousEnv = {
    DATABASE_AUTO_CONNECT: process.env.DATABASE_AUTO_CONNECT,
    DATABASE_BASELINE_SEED: process.env.DATABASE_BASELINE_SEED,
    TENANT_GUARD_GLOBAL: process.env.TENANT_GUARD_GLOBAL,
  };

  async function createApp() {
    // A fixture-only wrapper preserves the actual guarded PostgreSQL transaction.
    // Prisma's production guard binds method reads, so spying on that proxy cannot
    // replace $transaction. Faults are injected at the DI boundary instead.
    const fixturePrisma = new Proxy(prisma, { get(target, key) {
      if (key !== '$transaction' || transactionFailure === null) return Reflect.get(target, key);
      const failure = transactionFailure;
      return (work: any) => target.$transaction(async (tx) => {
        const client = failure === 'write' ? new Proxy(tx, { get(transaction, prop) {
          if (prop !== 'catalogProduct') return Reflect.get(transaction, prop);
          return new Proxy(transaction.catalogProduct, { get(delegate, method) {
            if (method !== 'updateMany') return Reflect.get(delegate, method);
            return (args: any) => delegate.updateMany({ ...args, data: { ...args.data, defaultName: null } });
          } });
        } }) : tx;
        const result = await work(client);
        if (failure === 'audit') throw new Error('Controlled failure after durable audit insert');
        return result;
      });
    } });
    const moduleFixture = await Test.createTestingModule({
      controllers: [ProductsController],
      providers: [
        AuthGuard, PermissionsGuard, ProductsService, AuditService,
        { provide: PrismaService, useValue: fixturePrisma },
        { provide: TenantContextService, useValue: tenantContext },
        { provide: RequestContextService, useValue: requestContext },
        { provide: AuthService, useValue: {
          authenticateBearerToken: async (token: string) => ({
            user: {
              ...actor,
              tenantId: token === 'other' ? otherTenantId : tenantId,
              permissions: token === 'reader' ? ['products.read'] : actor.permissions,
            },
            auth: { source: 'session', actorUserId: actor.id },
          }),
        } },
      ],
    }).compile();
    const result = moduleFixture.createNestApplication<App>();
    result.use((req: { headers: { authorization?: string } }, _res: unknown, next: () => void) => {
      const tid = req.headers.authorization === 'Bearer other' ? otherTenantId : tenantId;
      tenantContext.run(tid, () => requestContext.run({ requestId: randomUUID() }, next));
    });
    await tenantContext.run(tenantId, () => result.init());
    return result;
  }

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) throw new Error('Dedicated test DATABASE_URL required');
    process.env.DATABASE_AUTO_CONNECT = 'true';
    process.env.DATABASE_BASELINE_SEED = 'false';
    process.env.TENANT_GUARD_GLOBAL = 'true';
    tenantContext = new TenantContextService();
    requestContext = new RequestContextService();
    base = new PrismaService(tenantContext);
    prisma = wrapPrismaServiceWithTenantGuard(base);
    await prisma.connectIfConfigured();
    app = await createApp();
  });

  afterAll(async () => {
    if (prisma) {
      await tenantContext.runUnscoped(async () => {
        const fixtureTenants = [tenantId, otherTenantId];
        const products = await prisma.catalogProduct.findMany({
          where: { tenantId: { in: fixtureTenants } }, select: { id: true },
        });
        const ids = products.map(({ id }) => id);
        await prisma.authAuditEvent.deleteMany({
          where: { tenantId: { in: fixtureTenants }, actorUserId: actor.id },
        });
        await prisma.catalogProduct.deleteMany({
          where: { id: { in: ids }, tenantId: { in: fixtureTenants } },
        });
        await prisma.crmCompany.deleteMany({ where: { id: companyId, tenantId } });
        expect(await prisma.catalogProduct.count({ where: { tenantId: { in: fixtureTenants } } })).toBe(0);
        expect(await prisma.authAuditEvent.count({ where: { tenantId: { in: fixtureTenants } } })).toBe(0);
      });
    }
    if (app) await app.close();
    if (base) await base.$disconnect();
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  async function counts() {
    return tenantContext.run(tenantId, async () => ({
      products: await prisma.catalogProduct.count(),
      audit: await prisma.authAuditEvent.count(),
    }));
  }

  const canonical = {
    internalCode: `PATCH-${runId}`, defaultName: 'Rich original', baseUom: 'pcs',
    brand: 'Brand', manufacturer: 'Maker', category: 'Tools',
    description: 'Keep description', isActive: true, tracksSerial: true, tracksBatch: true,
  };

  async function storedProduct() {
    return tenantContext.run(tenantId, async () => await prisma.catalogProduct.findFirstOrThrow({
      where: { id: activeId }, include: { identifiers: true, supplierLinks: true },
    }));
  }

  function stableSnapshot(row: Awaited<ReturnType<typeof storedProduct>>) {
    const { updatedAt: _updatedAt, ...stable } = row;
    return stable;
  }

  function patch(input: unknown, token = 'writer', id = activeId) {
    return request(app.getHttpServer()).patch(`/products/${id}`)
      .set('Authorization', `Bearer ${token}`).send(input);
  }

  async function workspace() {
    const result = await request(app.getHttpServer()).get(`/products/${activeId}/workspace`)
      .set('Authorization', 'Bearer writer').expect(200);
    return result.body;
  }

  it('POST201 → minimal PATCH200 persists deactivation and every omitted scalar/relation', async () => {
    const created = await request(app.getHttpServer()).post('/products')
      .set('Authorization', 'Bearer writer').send(canonical).expect(201);
    activeId = created.body.product.id;
    await tenantContext.run(tenantId, async () => {
      await prisma.crmCompany.create({ data: { id: companyId, tenantId,
        legalName: 'Fixture supplier', displayName: 'Fixture supplier' } });
      await prisma.catalogProduct.updateMany({ where: { id: activeId, tenantId }, data: {
        manufacturerPartNumber: 'MPN-keep', lifecycleStatus: 'verified', completenessScore: 91,
        costPrice: '123.456789', costCurrencyCode: 'EUR', msrpPrice: '987.654321', msrpCurrencyCode: 'USD',
        packagingJson: [{ packageName: 'Box', unitQty: 3, minOrderQty: 6, qtyMultiple: 3 }],
        availabilityJson: { onHand: 10, reserved: 3, available: 7 },
        procurementContextJson: { activeRfqs: 2, openPurchaseOrders: 4, pendingSupplierOffers: 1 },
      } });
      await prisma.catalogProductIdentifier.create({ data: { productId: activeId,
        identifierType: 'barcode', identifierValue: `barcode-${runId}`, isPrimary: true, companyId } });
      await prisma.catalogSupplierProductLink.create({ data: { productId: activeId,
        supplierCompanyId: companyId, supplierProductCode: 'SUP-keep', moq: '1.2345',
        qtyMultiple: '2.3456', lastKnownPrice: '123.456789', lastPriceCurrencyCode: 'EUR',
        preferredFlag: true, notes: 'Keep notes' } });
    });
    const beforeRow = await storedProduct();
    const beforeWorkspace = await workspace();
    const beforeCounts = await counts();
    const result = await patch({ isActive: false }).expect(200);
    expect(result.body).toEqual({ ...beforeWorkspace,
      product: { ...beforeWorkspace.product, isActive: false } });
    expect(stableSnapshot(await storedProduct())).toEqual({ ...stableSnapshot(beforeRow), isActive: false });
    expect(await counts()).toEqual({ products: beforeCounts.products, audit: beforeCounts.audit + 1 });
    expect((await workspace()).product.isActive).toBe(false);
    const active = await request(app.getHttpServer()).get(`/products?q=PATCH-${runId}&status=active`)
      .set('Authorization', 'Bearer writer').expect(200);
    expect(active.body.items).toEqual([]);
    await patch({ isActive: false }).expect(200);
    expect(stableSnapshot(await storedProduct())).toEqual({ ...stableSnapshot(beforeRow), isActive: false });
  });

  it('supports full canonical/name-only edits and refreshes barcode/matching caches', async () => {
    const service = app.get(ProductsService);
    await tenantContext.run(tenantId, async () => {
      expect((await service.findProductsByBarcode(`barcode-${runId}`))[0].defaultName).toBe('Rich original');
    });
    const before = stableSnapshot(await storedProduct());
    await patch({ defaultName: ' Renamed ' }).expect(200);
    expect(stableSnapshot(await storedProduct())).toEqual({ ...before, defaultName: 'Renamed' });
    await tenantContext.run(tenantId, async () => {
      expect((await service.findProductsByBarcode(`barcode-${runId}`))[0].defaultName).toBe('Renamed');
      expect((await service.matchBulk([canonical.internalCode]))[0].best?.defaultName).toBe('Renamed');
    });
    await patch({ ...canonical, defaultName: ' Full edit ', baseUom: ' PCS ',
      internalCode: canonical.internalCode.toLowerCase(), isActive: false }).expect(200);
    expect(stableSnapshot(await storedProduct())).toEqual({ ...before,
      internalCode: canonical.internalCode.toUpperCase(), defaultName: 'Full edit' });
    await patch({ brand: '', description: null }).expect(200);
    expect((await storedProduct()).description).toBe('');
    expect((await storedProduct()).brandName).toBe('');
  });

  it('rejects invalid input/reader/foreign/missing IDs without writes or success audit; no-op is unchanged', async () => {
    const before = stableSnapshot(await storedProduct());
    const beforeCounts = await counts();
    for (const input of [[], { isActive: 'false' }, { isActive: null }, { defaultName: ' ' },
      { baseUom: '' }, { brand: 7 }, { tracksSerial: null }]) {
      await patch(input).expect(400);
    }
    await patch({ isActive: true }, 'reader').expect(403);
    await patch({ isActive: true }, 'other').expect(404);
    await patch({ isActive: true }, 'writer', randomUUID()).expect(404);
    for (const input of [{}, { arbitrary: 'ignored' }]) await patch(input).expect(200);
    expect(stableSnapshot(await storedProduct())).toEqual(before);
    expect(await counts()).toEqual(beforeCounts);
    expect(await tenantContext.run(otherTenantId, async () => await prisma.catalogProduct.count())).toBe(0);
    expect(base.lastGuardInjection).toMatchObject({ model: 'CatalogProduct', operation: 'count', tenantId: otherTenantId });
  });

  it.each(['write', 'audit'] as const)('rolls back a controlled %s failure and retains authoritative/cache reads', async (failure) => {
    const before = stableSnapshot(await storedProduct());
    const beforeCounts = await counts();
    const beforeWorkspace = await workspace();
    const service = app.get(ProductsService);
    await tenantContext.run(tenantId, async () => await service.findProductsByBarcode(`barcode-${runId}`));
    const audit = app.get(AuditService);
    const remember = jest.spyOn(audit, 'rememberEvent');
    // Exercise the real transaction: trigger a real guarded DB write error, or
    // throw after a real durable audit insert so both inserts and updates roll back.
    transactionFailure = failure;
    try {
      await patch({ ...canonical, defaultName: 'Must roll back' }).expect(500);
    } finally {
      transactionFailure = null;
    }
    expect(stableSnapshot(await storedProduct())).toEqual(before);
    expect(await workspace()).toEqual(beforeWorkspace);
    expect(await counts()).toEqual(beforeCounts);
    expect(remember).not.toHaveBeenCalled();
    remember.mockRestore();
    await tenantContext.run(tenantId, async () => {
      expect((await service.findProductsByBarcode(`barcode-${runId}`))[0].defaultName).toBe(before.defaultName);
      expect((await service.matchBulk([canonical.internalCode]))[0].best?.defaultName).toBe(before.defaultName);
    });
  });

  it('preserves two concurrent edits of different scalar fields without rewriting unrelated data', async () => {
    const before = stableSnapshot(await storedProduct());
    // Barrier at the existing read makes both PATCHes use the same old workspace.
    const service = app.get(ProductsService);
    const read = service.getProductWorkspace.bind(service);
    let arrivals = 0;
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    const intercepted = jest.spyOn(service, 'getProductWorkspace').mockImplementation(async (id) => {
      const value = await read(id);
      if (++arrivals <= 2) { if (arrivals === 2) release(); await barrier; }
      return value;
    });
    try {
      await Promise.all([patch({ defaultName: 'Concurrent name' }).expect(200),
        patch({ category: 'Concurrent category' }).expect(200)]);
    } finally { intercepted.mockRestore(); }
    expect(stableSnapshot(await storedProduct())).toEqual({ ...before,
      defaultName: 'Concurrent name', categoryName: 'Concurrent category' });
  });

  it('rereads the committed result from a fresh app/service instance', async () => {
    await app.close();
    base = new PrismaService(tenantContext);
    prisma = wrapPrismaServiceWithTenantGuard(base);
    await prisma.connectIfConfigured();
    app = await createApp();
    expect((await workspace()).product).toMatchObject({ id: activeId,
      isActive: false, defaultName: 'Concurrent name', category: 'Concurrent category',
      tracksSerial: true, tracksBatch: true, manufacturerPartNumber: 'MPN-keep' });
    const active = await request(app.getHttpServer()).get(`/products?q=PATCH-${runId}&status=active`)
      .set('Authorization', 'Bearer writer').expect(200);
    expect(active.body.items).toEqual([]);
  });
});

