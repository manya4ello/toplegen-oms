import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { AuditService } from '../users/audit.service';
import { ProductsService } from './products.service';
import { InventoryService } from '../inventory/inventory.service';
import { InventoryAgentActionsService } from '../inventory/inventory-agent-actions.service';
import * as stockLocks from '../inventory/inventory-stock-lock';
import type { AuthUser } from '../auth/auth.types';

const describePg = process.env.BUG238_INVENTORY_AGENT_PG_TESTS === 'true' ? describe : describe.skip;
function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}
describePg('BUG-238 ordinary catalog updates serialize with inventory intake', () => {
  const tenantId = randomUUID(), context = new TenantContextService();
  const run = <T>(work: () => T) => context.run(tenantId, work);
  const actor: AuthUser = { id: randomUUID(), tenantId, login: 'synthetic', displayName: 'Synthetic', roles: [],
    permissions: ['products.read', 'products.write', 'inventory.read', 'inventory.write'] };
  let prisma: PrismaService, products: ProductsService, actions: InventoryAgentActionsService;
  beforeAll(async () => {
    if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true')
      throw new Error('Requires explicit disposable DATABASE_URL=TEST_POSTGRES_URL');
    prisma = new PrismaService(context); await prisma.connectIfConfigured();
    await prisma.tenant.create({ data: { id: tenantId, slug: `bug238-race-${tenantId}`, name: 'Synthetic races', isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    const audit = new AuditService(prisma, context, new RequestContextService());
    products = new ProductsService(prisma, audit, context);
    const inventory = new InventoryService({} as never, {} as never, {} as never, prisma, audit, context);
    actions = new InventoryAgentActionsService(prisma, context, products, inventory, audit);
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => prisma?.$disconnect());
  it.each([
    ['tracking', { tracksBatch: true }, 'PRODUCT_TRACKING_LOCKED_BY_STOCK'],
    ['unit', { baseUom: 'kg' }, 'PRODUCT_UNIT_LOCKED_BY_STOCK'],
  ] as const)('intake-first rejects concurrent %s change after its earlier empty-stock read', (_label, patch, code) => run(async () => {
    const product = await products.createProduct({ internalCode: `RACE-${randomUUID()}`, defaultName: 'Race item', baseUom: 'pcs', isActive: true }, actor);
    const id = product.product.id;
    const prepared = await actions.prepare(actor, { kind: 'inventory.current_balance', operationId: randomUUID(), mode: 'current_balance',
      sourceReference: 'Synthetic', observedAt: new Date().toISOString(), lines: [{ productId: id, uom: 'pcs', countedQuantity: 8, wholeProductAcknowledged: true }], kits: [], excludedProductIds: [] });
    const held = barrier(), release = barrier(), secondEntered = barrier();
    const original = stockLocks.lockInventoryStock; let calls = 0;
    jest.spyOn(stockLocks, 'lockInventoryStock').mockImplementation(async (...args) => {
      const index = ++calls;
      if (index === 2) secondEntered.resolve();
      await original(...args);
      if (index === 1) { held.resolve(); await release.promise; }
    });
    const intake = actions.confirm(actor, prepared.actionId, { operationId: randomUUID(), previewHash: prepared.previewHash, confirmed: true });
    await held.promise;
    const update = products.updateProduct(id, patch, actor);
    const outcome = update.then(() => ({ code: 'unexpected success' }), (error) => error.response);
    await secondEntered.promise;
    release.resolve();
    expect((await intake).status).toBe('committed');
    expect(await outcome).toMatchObject({ code });
    expect(await prisma.catalogProduct.findFirst({ where: { tenantId, id } })).toMatchObject({ baseUomCode: 'pcs', tracksBatch: false });
  }));
  it.each([['tracking', { tracksBatch: true }], ['unit', { baseUom: 'kg' }]] as const)(
    'update-first invalidates concurrent count preview for %s', (_label, patch) => run(async () => {
      const product = await products.createProduct({ internalCode: `RACE-${randomUUID()}`, defaultName: 'Race item', baseUom: 'pcs', isActive: true }, actor);
      const id = product.product.id;
      const prepared = await actions.prepare(actor, { kind: 'inventory.current_balance', operationId: randomUUID(), mode: 'current_balance',
        sourceReference: 'Synthetic', observedAt: new Date().toISOString(), lines: [{ productId: id, uom: 'pcs', countedQuantity: 8, wholeProductAcknowledged: true }], kits: [], excludedProductIds: [] });
      const held = barrier(), release = barrier(), secondEntered = barrier();
      const original = stockLocks.lockInventoryStock; let calls = 0;
      jest.spyOn(stockLocks, 'lockInventoryStock').mockImplementation(async (...args) => {
        const index = ++calls;
        if (index === 2) secondEntered.resolve();
        await original(...args);
        if (index === 1) { held.resolve(); await release.promise; }
      });
      const update = products.updateProduct(id, patch, actor);
      await held.promise;
      const intake = actions.confirm(actor, prepared.actionId, { operationId: randomUUID(), previewHash: prepared.previewHash, confirmed: true });
      const outcome = intake.then(() => ({ code: 'unexpected success' }), (error) => error.response);
      await secondEntered.promise;
      release.resolve();
      await update;
      expect(await outcome).toMatchObject({ code: 'INVENTORY_ACTION_STATE_CHANGED' });
      expect(await prisma.logInventoryMovement.count({ where: { tenantId, productId: id } })).toBe(0);
    }));
});
