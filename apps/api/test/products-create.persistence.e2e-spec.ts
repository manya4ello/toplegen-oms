import { BadRequestException, INestApplication } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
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
import { SalesOrdersService } from '../src/sales-orders/sales-orders.service';
import type { SalesOrderRecord } from '../src/sales-orders/sales-orders.seed';
import { AuditService } from '../src/users/audit.service';

const persistenceDescribe = process.env.PRODUCT_CREATE_DATABASE_E2E === 'true'
  ? describe : describe.skip;
const runId = randomUUID();
const tenantId = `product-create-${runId}`;
const otherTenantId = `product-create-other-${runId}`;
const actor: AuthUser = {
  id: randomUUID(), tenantId, login: 'product-create@example.test',
  displayName: 'Product Create E2E', roles: ['director'],
  permissions: ['products.read', 'products.write'],
};

persistenceDescribe('Product create PostgreSQL persistence (e2e)', () => {
  let app: INestApplication<App>;
  let base: PrismaService;
  let prisma: PrismaService;
  let tenantContext: TenantContextService;
  let requestContext: RequestContextService;
  let activeId: string;
  let inactiveId: string;
  const previousEnv = {
    DATABASE_AUTO_CONNECT: process.env.DATABASE_AUTO_CONNECT,
    DATABASE_BASELINE_SEED: process.env.DATABASE_BASELINE_SEED,
    TENANT_GUARD_GLOBAL: process.env.TENANT_GUARD_GLOBAL,
  };

  async function createApp() {
    const moduleFixture = await Test.createTestingModule({
      controllers: [ProductsController],
      providers: [
        AuthGuard, PermissionsGuard, ProductsService, AuditService,
        { provide: PrismaService, useValue: prisma },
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

  it('commits the exact alias and canonical payloads and real audit rows', async () => {
    const alias = await request(app.getHttpServer()).post('/products')
      .set('Authorization', 'Bearer writer')
      .send({ code: ` alias-${runId} `, name: ' Test short ', uom: ' PCS ', isActive: true })
      .expect(201);
    activeId = alias.body.product.id;
    const canonical = await request(app.getHttpServer()).post('/products')
      .set('Authorization', 'Bearer writer')
      .send({ defaultName: ' Canonical ', baseUom: ' PCS ', isActive: false,
        brand: null, manufacturer: null, category: null, description: null })
      .expect(201);
    inactiveId = canonical.body.product.id;
    // PrismaPromise is lazy: await inside ALS so the guard observes this tenant.
    const row = await tenantContext.run(tenantId, async () => await prisma.catalogProduct.findFirstOrThrow({
      where: { id: activeId },
    }));
    expect(row).toMatchObject({ id: activeId, tenantId, internalCode: `ALIAS-${runId.toUpperCase()}`,
      defaultName: 'Test short', baseUomCode: 'pcs', brandName: '', manufacturerName: '',
      categoryName: '', description: '', isActive: true, tracksSerial: false, tracksBatch: false });
    expect(await counts()).toEqual({ products: 2, audit: 2 });
    expect(base.lastGuardInjection).toMatchObject({ model: 'AuthAuditEvent', operation: 'count', tenantId });
  });

  it('reads persisted catalog/search/workspace from a new app and supports Direct SO active selection', async () => {
    await app.close();
    base = new PrismaService(tenantContext);
    prisma = wrapPrismaServiceWithTenantGuard(base);
    await prisma.connectIfConfigured();
    app = await createApp();
    const search = await request(app.getHttpServer()).get(`/products?q=ALIAS-${runId}&status=active`)
      .set('Authorization', 'Bearer writer').expect(200);
    expect(search.body.items.map((item: { id: string }) => item.id)).toEqual([activeId]);
    const workspace = await request(app.getHttpServer()).get(`/products/${activeId}/workspace`)
      .set('Authorization', 'Bearer writer').expect(200);
    expect(workspace.body.product).toMatchObject({ id: activeId, defaultName: 'Test short', isActive: true });
    const inactive = await request(app.getHttpServer()).get(`/products/${inactiveId}/workspace`)
      .set('Authorization', 'Bearer writer').expect(200);
    expect(inactive.body.product.isActive).toBe(false);
    // Same read predicate used by SalesOrdersService.validateDirectOrderProducts;
    // select eligibility without writing an order, RFQ or purchase order.
    const selectable = await tenantContext.run(tenantId, async () => await prisma.catalogProduct.findMany({
      where: { tenantId, id: { in: [activeId, inactiveId] }, isActive: true },
      select: { id: true, defaultName: true },
    }));
    expect(selectable).toEqual([{ id: activeId, defaultName: 'Test short' }]);

    // Exercise the real consumer without constructing or saving an order.
    // This method depends only on the supplied transaction and memory record.
    const consumer = SalesOrdersService.prototype as unknown as {
      validateDirectOrderProducts(
        tx: Prisma.TransactionClient, order: SalesOrderRecord,
        ids: string[], tid: string,
      ): Promise<void>;
    };
    const order = {
      order: { commitmentSnapshot: { lines: [] } },
      lines: [{ productId: activeId, productName: 'Stale entered name' }],
    } as unknown as SalesOrderRecord;
    await tenantContext.run(tenantId, async () => {
      const before = await prisma.salesOrder.count();
      await prisma.$transaction(async (tx) => {
        await consumer.validateDirectOrderProducts(tx, order, [activeId], tenantId);
        expect(order.lines[0].productName).toBe('Test short');
        expect(order.order.commitmentSnapshot?.lines[0].productName).toBe('Test short');
        await expect(consumer.validateDirectOrderProducts(tx, order, [inactiveId], tenantId))
          .rejects.toBeInstanceOf(BadRequestException);
      });
      expect(await prisma.salesOrder.count()).toBe(before);
    });
    await tenantContext.run(otherTenantId, async () => {
      await prisma.$transaction(async (tx) => {
        await expect(consumer.validateDirectOrderProducts(tx, order, [activeId], otherTenantId))
          .rejects.toBeInstanceOf(BadRequestException);
      });
    });
  });

  it('rejects invalid or conflicting HTTP input with no product or success audit', async () => {
    const before = await counts();
    for (const input of [
      { name: 'Name', uom: 'pcs', isActive: 'true' },
      { name: 'Name', uom: 'pcs', isActive: true, brand: 7 },
      { defaultName: 'Name', name: 'Conflict', baseUom: 'pcs', isActive: true },
      { name: 'Name', baseUom: 'pcs', uom: 'kg', isActive: true },
      { name: 'Name', uom: 'pcs', internalCode: 'A', code: 'B', isActive: true },
      { name: ' ', uom: 'pcs', isActive: true },
      [],
    ]) {
      await request(app.getHttpServer()).post('/products')
        .set('Authorization', 'Bearer writer').send(input).expect(400);
    }
    expect(await counts()).toEqual(before);
  });

  it('keeps products.write and tenant read isolation', async () => {
    const before = await counts();
    await request(app.getHttpServer()).post('/products')
      .set('Authorization', 'Bearer reader')
      .send({ name: 'Forbidden', uom: 'pcs', isActive: true }).expect(403);
    await request(app.getHttpServer()).get(`/products/${activeId}/workspace`)
      .set('Authorization', 'Bearer other').expect(404);
    const foreign = await request(app.getHttpServer()).get(`/products?q=ALIAS-${runId}`)
      .set('Authorization', 'Bearer other').expect(200);
    expect(foreign.body.items).toEqual([]);
    expect(await tenantContext.run(otherTenantId, async () => await prisma.catalogProduct.count())).toBe(0);
    expect(base.lastGuardInjection).toMatchObject({ model: 'CatalogProduct', operation: 'count', tenantId: otherTenantId });
    expect(await counts()).toEqual(before);
  });
});
