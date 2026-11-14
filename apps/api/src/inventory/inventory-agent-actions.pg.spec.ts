import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { AuditService } from '../users/audit.service';
import { ProductsService } from '../products/products.service';
import { InventoryService } from './inventory.service';
import { InventoryAgentActionsService } from './inventory-agent-actions.service';
import type { AuthUser } from '../auth/auth.types';

const describePg = process.env.BUG238_INVENTORY_AGENT_PG_TESTS === 'true' ? describe : describe.skip;
describePg('BUG-238 native agent actions PostgreSQL', () => {
  const tenantId = randomUUID(), context = new TenantContextService();
  const run = <T>(work: () => T) => context.run(tenantId, work);
  const actor: AuthUser = { id: randomUUID(), tenantId, login: 'synthetic', displayName: 'Synthetic agent', roles: [],
    permissions: ['products.read', 'products.write', 'inventory.read', 'inventory.write'] };
  let prisma: PrismaService, audit: AuditService, products: ProductsService, inventory: InventoryService, actions: InventoryAgentActionsService;
  const productInput = () => ({ kind: 'product.create', operationId: randomUUID(), product: {
    internalCode: `AGENT-${randomUUID()}`, defaultName: 'Synthetic component', baseUom: 'pcs', isActive: true,
  } });
  const countInput = (productId: string, countedQuantity = 8) => ({ kind: 'inventory.current_balance', operationId: randomUUID(), mode: 'current_balance',
    sourceReference: 'Synthetic count only', observedAt: new Date().toISOString(),
    lines: [{ productId, uom: 'pcs', countedQuantity, wholeProductAcknowledged: true }], excludedProductIds: [], kits: [] });
  const confirm = (action: { actionId: string; previewHash: string }, operationId = randomUUID()) =>
    actions.confirm(actor, action.actionId, { operationId, previewHash: action.previewHash, confirmed: true });
  const createProduct = async () => {
    const preview = await actions.prepare(actor, productInput());
    const result = await confirm(preview);
    return (result.receipt as any).effects[0].id as string;
  };
  beforeAll(async () => {
    if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true')
      throw new Error('Requires explicit disposable DATABASE_URL=TEST_POSTGRES_URL');
    prisma = new PrismaService(context); await prisma.connectIfConfigured();
    await prisma.tenant.create({ data: { id: tenantId, slug: `bug238-${tenantId}`, name: 'Synthetic BUG238', isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    audit = new AuditService(prisma, context, new RequestContextService());
    products = new ProductsService(prisma, audit, context);
    inventory = new InventoryService({} as never, {} as never, {} as never, prisma, audit, context);
    actions = new InventoryAgentActionsService(prisma, context, products, inventory, audit);
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => prisma?.$disconnect());

  it('prepares without product effects, confirms once concurrently and recovers after new service instance', () => run(async () => {
    const input = productInput();
    const prepared = await actions.prepare(actor, input);
    expect(await prisma.catalogProduct.count({ where: { tenantId, internalCode: input.product.internalCode.toUpperCase() } })).toBe(0);
    const key = randomUUID();
    const [first, second] = await Promise.all([confirm(prepared, key), confirm(prepared, key)]);
    expect(first.receipt).toEqual(second.receipt);
    expect(await prisma.catalogProduct.count({ where: { tenantId, internalCode: input.product.internalCode.toUpperCase() } })).toBe(1);
    const restarted = new InventoryAgentActionsService(prisma, context, products, inventory, audit);
    expect((await restarted.lookup(actor, input.kind, key, 'confirm')).status).toBe('committed');
    await expect(confirm(prepared)).rejects.toMatchObject({ response: { code: 'INVENTORY_ACTION_ALREADY_COMMITTED' } });
    await expect(actions.prepare(actor, { ...input, product: { ...input.product, defaultName: 'Different' } })).rejects.toMatchObject({ response: { code: 'INVENTORY_ACTION_KEY_CONFLICT' } });
  }));
  it('different product action keys cannot create the same code twice', () => run(async () => {
    const input = productInput();
    const one = await actions.prepare(actor, input), two = await actions.prepare(actor, { ...input, operationId: randomUUID() });
    const results = await Promise.allSettled([confirm(one), confirm(two)]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(await prisma.catalogProduct.count({ where: { tenantId, internalCode: input.product.internalCode.toUpperCase() } })).toBe(1);
    expect((await actions.prepare(actor, { ...input, operationId: randomUUID() })).status).toBe('blocked');
  }));
  it('records a current remainder, not receipt plus remainder; no-op does not create extra movement', () => run(async () => {
    const id = await createProduct();
    const beforeFinance = await prisma.finBalanceEntry.count({ where: { tenantId } });
    const input = countInput(id), prepared = await actions.prepare(actor, input), key = randomUUID();
    const results = await Promise.all([confirm(prepared, key), confirm(prepared, key)]);
    expect(results[0].receipt).toEqual(results[1].receipt);
    expect(await prisma.logInventoryMovement.count({ where: { tenantId, productId: id } })).toBe(1);
    expect((await prisma.logInventoryMovement.findFirst({ where: { tenantId, productId: id } }))?.quantity.toNumber()).toBe(8);
    const again = await actions.prepare(actor, countInput(id));
    expect((await confirm(again)).receipt).toMatchObject({ effects: [] });
    expect(await prisma.finBalanceEntry.count({ where: { tenantId } })).toBe(beforeFinance);
  }));
  it('rejects source mode, whole-product ambiguity, excluded/kit double-count without applying', () => run(async () => {
    const id = await createProduct(), input = countInput(id);
    expect((await actions.prepare(actor, { ...input, mode: 'historical_receipts_and_issues' })).status).toBe('blocked');
    const blocked = await actions.prepare(actor, { ...input, operationId: randomUUID(), lines: [{ ...input.lines[0], wholeProductAcknowledged: false }] });
    expect(blocked.status).toBe('blocked'); await expect(confirm(blocked)).rejects.toThrow();
    const kit = await actions.prepare(actor, { ...input, operationId: randomUUID(), excludedProductIds: [id], kits: [{ kitProductId: id, complete: false, compositionConfirmed: false, componentProductIds: [] }] });
    expect(kit.status).toBe('blocked');
    expect(await prisma.logInventoryMovement.count({ where: { tenantId, productId: id } })).toBe(0);
  }));
  it('retains prior receipt/issue history when counting the actual remainder', () => run(async () => {
    const id = await createProduct();
    await inventory.createManualMovement({ productId: id, productName: 'Synthetic', movementType: 'manual_adjustment', direction: 'increase', quantity: 12, uom: 'pcs' }, actor);
    await inventory.createManualMovement({ productId: id, productName: 'Synthetic', movementType: 'write_off', quantity: 4, uom: 'pcs' }, actor);
    const prepared = await actions.prepare(actor, countInput(id, 8));
    expect(prepared.preview.lines[0]).toMatchObject({ before: 8, countedQuantity: 8, delta: 0 });
    expect((await confirm(prepared)).receipt).toMatchObject({ effects: [] });
    expect(await prisma.logInventoryMovement.count({ where: { tenantId, productId: id } })).toBe(2);
  }));
  it('records only confirmed remaining components of a broken synthetic kit', () => run(async () => {
    const kitId = await createProduct(), remainingId = await createProduct(), issuedId = await createProduct();
    const input = countInput(remainingId, 3);
    const prepared = await actions.prepare(actor, { ...input, excludedProductIds: [issuedId, kitId],
      kits: [{ kitProductId: kitId, complete: false, compositionConfirmed: true, componentProductIds: [remainingId, issuedId] }] });
    expect(prepared.status).toBe('prepared');
    await confirm(prepared);
    expect(await prisma.logInventoryMovement.count({ where: { tenantId, productId: { in: [kitId, issuedId] } } })).toBe(0);
    expect(await prisma.logInventoryMovement.count({ where: { tenantId, productId: remainingId } })).toBe(1);
  }));
  it('rolls every count line back when final durable audit fails', () => run(async () => {
    const first = await createProduct(), second = await createProduct();
    const input = countInput(first);
    const prepared = await actions.prepare(actor, { ...input, lines: [...input.lines, { ...input.lines[0], productId: second }] });
    const original = audit.recordEventDurably.bind(audit);
    jest.spyOn(audit, 'recordEventDurably').mockImplementation(async (...args) => {
      if (args[0].action === 'inventory_agent.confirmed') throw new Error('synthetic batch failure');
      return original(...args);
    });
    await expect(confirm(prepared)).rejects.toThrow('synthetic batch failure');
    expect(await prisma.logInventoryMovement.count({ where: { tenantId, productId: { in: [first, second] } } })).toBe(0);
  }));
  it('rolls the native product back if receipt/audit persistence fails', () => run(async () => {
    const input = productInput(), prepared = await actions.prepare(actor, input);
    const original = audit.recordEventDurably.bind(audit);
    jest.spyOn(audit, 'recordEventDurably').mockImplementation(async (...args) => {
      if (args[0].action === 'inventory_agent.confirmed') throw new Error('synthetic receipt failure');
      return original(...args);
    });
    await expect(confirm(prepared)).rejects.toThrow('synthetic receipt failure');
    expect(await prisma.catalogProduct.count({ where: { tenantId, internalCode: input.product.internalCode.toUpperCase() } })).toBe(0);
    expect((await actions.lookup(actor, input.kind, input.operationId)).status).toBe('prepared');
  }));
  it('denies read-only prepare/confirm and hides another actor receipts', () => run(async () => {
    const input = productInput(), prepared = await actions.prepare(actor, input);
    const reader = { ...actor, permissions: ['products.read', 'inventory.read'] as AuthUser['permissions'] };
    await expect(actions.prepare(reader, input)).rejects.toMatchObject({ response: { code: 'MISSING_PERMISSION' } });
    await expect(actions.confirm(reader, prepared.actionId, { operationId: randomUUID(), previewHash: prepared.previewHash, confirmed: true })).rejects.toThrow();
    expect((await actions.lookup({ ...actor, id: randomUUID() }, input.kind, input.operationId)).status).toBe('missing');
    expect((await actions.lookup(reader, input.kind, input.operationId)).status).toBe('prepared');
  }));
  it('rejects a count preview when ordinary stock changes first', () => run(async () => {
    const id = await createProduct(), prepared = await actions.prepare(actor, countInput(id));
    await inventory.createManualMovement({ productId: id, productName: 'Synthetic', movementType: 'manual_adjustment', direction: 'increase', quantity: 2, uom: 'pcs' }, actor);
    await expect(confirm(prepared)).rejects.toMatchObject({ response: { code: 'INVENTORY_ACTION_STATE_CHANGED' } });
    expect(await prisma.logInventoryMovement.count({ where: { tenantId, productId: id } })).toBe(1);
  }));
});

// Moved from inventory-agent-actions.audit.pg.spec.ts.
const describeAuditPg = process.env.BUG238_INVENTORY_AGENT_PG_TESTS === 'true' ? describe : describe.skip;
describeAuditPg('BUG238 independent durable audit visibility', () => {
  const tenantId=randomUUID(), context=new TenantContextService();
  const run=<T>(fn:()=>T)=>context.run(tenantId,fn);
  const actor:AuthUser={id:randomUUID(),tenantId,login:'independent',displayName:'Synthetic reviewer',roles:[],permissions:['products.read','products.write','inventory.read','inventory.write']};
  let prisma:PrismaService,audit:AuditService,actions:InventoryAgentActionsService;
  beforeAll(async()=>{
    if(!process.env.DATABASE_URL||process.env.DATABASE_URL!==process.env.TEST_POSTGRES_URL||process.env.DATABASE_AUTO_CONNECT!=='true')throw new Error('Requires explicit disposable DATABASE_URL=TEST_POSTGRES_URL');
    prisma=new PrismaService(context);await prisma.connectIfConfigured();
    await prisma.tenant.create({data:{id:tenantId,slug:`independent-${tenantId}`,name:'Synthetic independent audit',isTestTenant:true,trialEndsAt:new Date('2030-01-01')}});
    audit=new AuditService(prisma,context,new RequestContextService());
    const products=new ProductsService(prisma,audit,context);
    const inventory=new InventoryService({} as never,{} as never,{} as never,prisma,audit,context);
    actions=new InventoryAgentActionsService(prisma,context,products,inventory,audit);
  });
  afterAll(async()=>prisma?.$disconnect());
  afterEach(()=>jest.restoreAllMocks());
  const input=()=>({kind:'product.create',operationId:randomUUID(),product:{internalCode:`INDEP-${randomUUID()}`,defaultName:'Synthetic independent product',baseUom:'pcs',isActive:true}});
  it('publishes committed product and count audits to warm cache, replay adds none',()=>run(async()=>{
    expect(await audit.listEvents()).toHaveLength(0);
    const prepared=await actions.prepare(actor,input()), command={operationId:randomUUID(),previewHash:prepared.previewHash,confirmed:true};
    const result=await actions.confirm(actor,prepared.actionId,command);
    const productId=(result.receipt as any).effects[0].id;
    expect(await prisma.authAuditEvent.count({where:{tenantId}})).toBe(2);
    expect(await audit.listEvents()).toHaveLength(2);
    await actions.confirm(actor,prepared.actionId,command);
    expect(await audit.listEvents()).toHaveLength(2);
    const count=await actions.prepare(actor,{kind:'inventory.current_balance',operationId:randomUUID(),mode:'current_balance',sourceReference:'Synthetic',observedAt:new Date().toISOString(),lines:[{productId,uom:'pcs',countedQuantity:3,wholeProductAcknowledged:true}],kits:[],excludedProductIds:[]});
    await actions.confirm(actor,count.actionId,{operationId:randomUUID(),previewHash:count.previewHash,confirmed:true});
    expect(await audit.listEvents()).toHaveLength(4);
  }));
  it('failed final audit publishes no uncommitted product event',()=>run(async()=>{
    const before=(await audit.listEvents()).length, prepared=await actions.prepare(actor,input());
    const original=audit.recordEventDurably.bind(audit);
    jest.spyOn(audit,'recordEventDurably').mockImplementation(async(...args)=>{if(args[0].action==='inventory_agent.confirmed')throw new Error('Independent rollback');return original(...args);});
    await expect(actions.confirm(actor,prepared.actionId,{operationId:randomUUID(),previewHash:prepared.previewHash,confirmed:true})).rejects.toThrow('Independent rollback');
    expect(await audit.listEvents()).toHaveLength(before);
  }));
});
