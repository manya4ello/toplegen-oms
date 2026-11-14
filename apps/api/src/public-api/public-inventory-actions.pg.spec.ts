import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { TenantInjectionMiddleware } from '../common/tenant-injection.middleware';
import { AuditService } from '../users/audit.service';
import { AuthService } from '../auth/auth.service';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { ProductsService } from '../products/products.service';
import { InventoryService } from '../inventory/inventory.service';
import { InventoryAgentActionsService } from '../inventory/inventory-agent-actions.service';
import { PublicInventoryActionsController } from './public-inventory-actions.controller';
import type { AuthUser } from '../auth/auth.types';

const describePg = process.env.BUG238_INVENTORY_AGENT_PG_TESTS === 'true' ? describe : describe.skip;
describePg('agent inventory actions over public HTTP with a real API token and tenant guard', () => {
  const tenantId = randomUUID(), context = new TenantContextService(), requestContext = new RequestContextService();
  const run = <T>(work: () => T) => context.run(tenantId, work);
  const actor: AuthUser = { id: randomUUID(), tenantId, login: `bug238-${randomUUID()}@example.test`, displayName: 'Synthetic writer', roles: [`bug238-writer-${randomUUID()}`],
    permissions: ['products.read', 'products.write', 'inventory.read', 'inventory.write'] };
  const reader: AuthUser = { ...actor, id: randomUUID(), login: `reader-${randomUUID()}@example.test`, roles: [`bug238-reader-${randomUUID()}`], permissions: ['products.read', 'inventory.read'] };
  let base: PrismaService, prisma: PrismaService, app: INestApplication, token: string, readerToken: string;
  let previousAuthSessionSecret: string | undefined;
  beforeAll(async () => {
    previousAuthSessionSecret = process.env.AUTH_SESSION_SECRET;
    process.env.AUTH_SESSION_SECRET = 'bug238-synthetic-http-session-secret-for-isolated-tests-only';
    if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true' || process.env.TENANT_GUARD_GLOBAL !== 'true')
      throw new Error('Requires explicit isolated PostgreSQL and enabled tenant guard');
    base = new PrismaService(context); await base.connectIfConfigured(); prisma = wrapPrismaServiceWithTenantGuard(base);
    await base.tenant.create({ data: { id: tenantId, slug: `http-${tenantId}`, name: 'Synthetic HTTP', isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    for (const user of [actor, reader]) {
      await base.authRole.create({ data: { code: user.roles[0]!, tenantId, displayName: 'Synthetic', description: 'BUG238', permissionsJson: user.permissions } });
      await base.authUser.create({ data: { id: user.id, tenantId, login: user.login, email: user.login, displayName: user.displayName, rolesJson: user.roles, permissionsJson: user.permissions } });
    }
    const audit = new AuditService(prisma, context, requestContext);
    const products = new ProductsService(prisma, audit, context);
    const inventory = new InventoryService({} as never, {} as never, {} as never, prisma, audit, context);
    const actions = new InventoryAgentActionsService(prisma, context, products, inventory, audit);
    const profile = new DeploymentProfileService({ NODE_ENV: 'test', DEPLOYMENT_PROFILE: 'legacy_saas' });
    const auth = new AuthService(prisma, audit, {} as never, context, {} as never, {} as never, undefined, profile);
    await run(() => auth.reloadFromDb());
    token = (await run(() => auth.createApiToken(actor, { name: 'Synthetic BUG238' }, undefined, { source: 'session', actorUserId: (actor).id, sessionId: 'synthetic-fixture-session', authorizationEpoch: 0 }))).token;
    readerToken = (await run(() => auth.createApiToken(reader, { name: 'Synthetic BUG238 read' }, undefined, { source: 'session', actorUserId: (reader).id, sessionId: 'synthetic-fixture-session', authorizationEpoch: 0 }))).token;
    const module = await Test.createTestingModule({ controllers: [PublicInventoryActionsController], providers: [
      AuthGuard, PermissionsGuard,
      { provide: AuthService, useValue: { authenticateBearerToken: auth.authenticateBearerToken.bind(auth) } },
      { provide: TenantContextService, useValue: context }, { provide: RequestContextService, useValue: requestContext },
      { provide: InventoryAgentActionsService, useValue: actions },
      { provide: InventoryService, useValue: { getInventoryWorkspace: inventory.getInventoryWorkspace.bind(inventory), listMovements: inventory.listMovements.bind(inventory) } },
    ] }).compile();
    app = module.createNestApplication();
    const middleware = new TenantInjectionMiddleware(auth, context, prisma, profile);
    app.use((req: any, res: any, next: () => void) => requestContext.run({ requestId: randomUUID() }, () => middleware.use(req, res, next)));
    await app.init();
  });
  afterAll(async () => {
    try { await app?.close(); await base?.$disconnect(); }
    finally {
      if (previousAuthSessionSecret === undefined) delete process.env.AUTH_SESSION_SECRET;
      else process.env.AUTH_SESSION_SECRET = previousAuthSessionSecret;
    }
  });
  const api = '/api/v1/inventory';
  const prepareBody = () => ({ kind: 'product.create', operationId: randomUUID(), product: {
    internalCode: `HTTP-${randomUUID()}`, defaultName: 'HTTP synthetic component', baseUom: 'pcs', isActive: true,
  } });
  it('rejects missing/invalid bearer and reports supported-but-denied capability to a reader', async () => {
    await request(app.getHttpServer()).get(`${api}/capabilities`).expect(401);
    await request(app.getHttpServer()).get(`${api}/capabilities`).set('Authorization', 'Bearer invalid').expect(401);
    const result = await request(app.getHttpServer()).get(`${api}/capabilities`).set('Authorization', `Bearer ${readerToken}`).expect(200);
    expect(result.body.capabilities.find((item: any) => item.kind === 'product.create')).toMatchObject({ supported: true, permitted: false, missingPermissions: ['products.write'] });
    await request(app.getHttpServer()).post(`${api}/actions/prepare`).set('Authorization', `Bearer ${readerToken}`).send(prepareBody()).expect(403);
  });
  it('creates a product and current remainder through authenticated HTTP and reads the original receipt', async () => {
    const input = prepareBody();
    const prepared = await request(app.getHttpServer()).post(`${api}/actions/prepare`).set('Authorization', `Bearer ${token}`).send(input).expect(201);
    const operationId = randomUUID();
    const body = { operationId, previewHash: prepared.body.previewHash, confirmed: true };
    const confirmed = await request(app.getHttpServer()).post(`${api}/actions/${prepared.body.actionId}/confirm`).set('Authorization', `Bearer ${token}`).send(body).expect(201);
    const productId = confirmed.body.receipt.effects[0].id;
    const recovered = await request(app.getHttpServer()).get(`${api}/actions/lookup`).set('Authorization', `Bearer ${token}`).query({ kind: input.kind, operationId, by: 'confirm' }).expect(200);
    expect(recovered.body.receipt).toEqual(confirmed.body.receipt);
    const foreignActorRead = await request(app.getHttpServer()).get(`${api}/actions/lookup`).set('Authorization', `Bearer ${readerToken}`).query({ kind: input.kind, operationId, by: 'confirm' }).expect(200);
    expect(foreignActorRead.body.status).toBe('missing');
    const stock = await request(app.getHttpServer()).post(`${api}/actions/prepare`).set('Authorization', `Bearer ${token}`).send({ kind: 'inventory.current_balance', operationId: randomUUID(),
      mode: 'current_balance', sourceReference: 'Synthetic physical count', observedAt: new Date().toISOString(),
      lines: [{ productId, uom: 'pcs', countedQuantity: 3, wholeProductAcknowledged: true }], kits: [], excludedProductIds: [] }).expect(201);
    await request(app.getHttpServer()).post(`${api}/actions/${stock.body.actionId}/confirm`).set('Authorization', `Bearer ${token}`).send({ operationId: randomUUID(), previewHash: stock.body.previewHash, confirmed: true }).expect(201);
    const balances = await request(app.getHttpServer()).get(`${api}/balances`).query({ productId }).set('Authorization', `Bearer ${readerToken}`).expect(200);
    expect(balances.body.items).toHaveLength(1);
    expect(balances.body.items[0]).toMatchObject({ productId, onHandQty: 3 });
    const movements = await request(app.getHttpServer()).get(`${api}/movements`).query({ productId }).set('Authorization', `Bearer ${readerToken}`).expect(200);
    expect(movements.body.items).toHaveLength(1);
    expect(movements.body.items[0]).not.toHaveProperty('linkedSalesOrder');
  });
});
