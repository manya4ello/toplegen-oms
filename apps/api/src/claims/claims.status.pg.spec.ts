import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { IdempotencyService } from '../common/idempotency.service';
import { PrismaService } from '../database/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { AuditService } from '../users/audit.service';
import { ClaimsController } from './claims.controller';
import { ClaimsService } from './claims.service';

jest.setTimeout(60_000);

const postgres = process.env.CLAIMS_STATUS_PG_TESTS === 'true' && process.env.DATABASE_URL
  ? describe : describe.skip;

postgres('Claims status PostgreSQL contract', () => {
  const tenantId = randomUUID();
  const actor: AuthUser = {
    id: randomUUID(), tenantId, login: 'claim-status-pg@example.test',
    displayName: 'Claims PG operator', roles: ['system_admin'], permissions: ['claim.write', 'inventory.write'],
  };
  const tenantContext = { getTenantId: () => tenantId };
  const inventory = {
    createClaimMovement: jest.fn().mockResolvedValue({ id: randomUUID(), movementNo: 'MOV-PG' }),
    invalidateCache: jest.fn(),
  };
  const alerts = { createAlert: jest.fn().mockResolvedValue(undefined) };
  const handoffs = { createHandoff: jest.fn().mockResolvedValue(null) };
  const previousAutoConnect = process.env.DATABASE_AUTO_CONNECT;
  let prisma: PrismaService;
  let audit: AuditService;

  function makeService(context = tenantContext, stock: InventoryService | typeof inventory = inventory): ClaimsService {
    return new ClaimsService(prisma, audit, alerts as never, stock as never,
      context as never, handoffs as never);
  }

  function realInventory(): InventoryService {
    return new InventoryService({} as never, {} as never, {} as never,
      prisma, audit, tenantContext as never);
  }

  async function fixture(
    status: 'open' | 'under_review' = 'open',
    productIds: Array<string | null> = [randomUUID()],
    claimType: 'from_customer' | 'to_supplier' = 'from_customer',
  ): Promise<string> {
    const id = randomUUID();
    const ids = [...new Set(productIds.flatMap((product) => product ? [product] : []))];
    await prisma.catalogProduct.createMany({ skipDuplicates: true, data: ids.map((productId) => ({
      tenantId, id: productId, internalCode: productId, defaultName: 'Fixture product',
      baseUomCode: 'pcs', lifecycleStatus: 'active',
    })) });
    await prisma.claim.create({ data: {
      id, tenantId, claimNo: `CLM-PG-${id}`, status,
      claimType, causeType: 'defect', clientCompanyId: randomUUID(),
      clientCompanyName: 'Synthetic customer', responsibleUser: actor.displayName,
      claimAmount: '1.00', currencyCode: 'EUR', timelineJson: [],
      items: { create: productIds.map((productId, index) => ({
        id: randomUUID(), lineNo: index + 1, productId,
        productName: `Synthetic tool ${index + 1}`, quantity: 1, uomCode: 'pcs', currencyCode: 'EUR',
      })) },
    } });
    return id;
  }

  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(tenantContext as never);
    await prisma.connectIfConfigured();
    await prisma.tenant.create({ data: {
      id: tenantId, name: 'Claims PG tenant', slug: `claims-pg-${tenantId}`,
      defaultCurrency: 'EUR', trialEndsAt: new Date('2030-01-01'), isTestTenant: true,
    } });
    await prisma.authUser.create({ data: {
      id: actor.id, tenantId, login: actor.login, displayName: actor.displayName,
      rolesJson: actor.roles, permissionsJson: actor.permissions,
    } });
    audit = new AuditService(prisma, tenantContext as never, { get: () => null } as never);
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.apiIdempotencyKey.deleteMany({ where: { tenantId } });
      await prisma.authAuditEvent.deleteMany({ where: { tenantId } });
      await prisma.logInventoryMovement.deleteMany({ where: { tenantId } });
      await prisma.claim.deleteMany({ where: { tenantId } });
      await prisma.logShipmentLine.deleteMany({ where: { tenantId } });
      await prisma.logShipment.deleteMany({ where: { tenantId } });
      await prisma.salesOrder.deleteMany({ where: { tenantId } });
      await prisma.crmCompany.deleteMany({ where: { tenantId } });
      await prisma.catalogProduct.deleteMany({ where: { tenantId } });
      await prisma.authUser.deleteMany({ where: { tenantId } });
      await prisma.tenant.deleteMany({ where: { id: tenantId } });
      await prisma.$disconnect();
    }
    if (previousAutoConnect === undefined) delete process.env.DATABASE_AUTO_CONNECT;
    else process.env.DATABASE_AUTO_CONNECT = previousAutoConnect;
  });

  beforeEach(() => inventory.createClaimMovement.mockClear());

  it('persists review, rejection and resolution with one durable audit each', async () => {
    const id = await fixture();
    const service = makeService();
    const opened = await service.getClaimWorkspace(id);
    const reviewed = await service.reviewClaim(id, {
      note: 'Check defect', expectedUpdatedAt: opened.claim.updatedAt,
    }, actor);
    const rejected = await service.resolveClaim(id, {
      decision: 'rejected', resolutionNote: 'Unfounded', expectedUpdatedAt: reviewed.claim.updatedAt,
    }, actor);
    const resolved = await service.closeClaim(id, {
      resolutionNote: 'Counterparty notified', expectedUpdatedAt: rejected.claim.updatedAt,
    }, actor);
    expect(resolved.claim.status).toBe('resolved');
    expect(resolved.claim.id).toBe(id);
    expect(resolved.timeline).toHaveLength(3);
    expect((await prisma.claim.findFirstOrThrow({ where: { id, tenantId } })).status).toBe('resolved');
    expect(await prisma.authAuditEvent.count({ where: { tenantId, entityId: id } })).toBe(3);
    expect(inventory.createClaimMovement).not.toHaveBeenCalled();
  });

  it('replays the same status request key without another transition or audit', async () => {
    const id = await fixture();
    const service = makeService();
    const controller = new ClaimsController(service, new IdempotencyService(prisma));
    const body = { note: 'Review once', expectedUpdatedAt: (await service.getClaimWorkspace(id)).claim.updatedAt };
    const first = await controller.reviewClaim(id, body, actor, 'same-claim-action');
    const replay = await controller.reviewClaim(id, body, actor, 'same-claim-action');
    expect(replay).toEqual(first);
    expect(await prisma.authAuditEvent.count({ where: { tenantId, entityId: id } })).toBe(1);
    await expect(controller.reviewClaim(id, { ...body, note: 'Different' }, actor, 'same-claim-action'))
      .rejects.toThrow();
  });

  it('rolls back DB and leaves cache untouched when audit insertion fails', async () => {
    const id = await fixture();
    const service = makeService();
    const before = await service.getClaimWorkspace(id);
    const spy = jest.spyOn(audit, 'recordEventDurably').mockRejectedValueOnce(new Error('audit failed'));
    await expect(service.reviewClaim(id, { note: 'Review' }, actor)).rejects.toThrow('audit failed');
    spy.mockRestore();
    expect((await prisma.claim.findFirstOrThrow({ where: { id, tenantId } })).status).toBe('open');
    expect(await service.getClaimWorkspace(id)).toEqual(before);
    expect((await makeService().getClaimWorkspace(id)).claim.status).toBe('open');
  });

  it('makes stale versionless inventory acceptance lose to a committed rejection', async () => {
    const id = await fixture('under_review');
    const rejectService = makeService();
    const acceptService = makeService();
    await acceptService.getClaimWorkspace(id); // stale cache in the second service
    let entered!: () => void;
    let release!: () => void;
    const atAudit = new Promise<void>((resolve) => { entered = resolve; });
    const heldAudit = new Promise<void>((resolve) => { release = resolve; });
    const original = audit.recordEventDurably.bind(audit);
    const spy = jest.spyOn(audit, 'recordEventDurably').mockImplementationOnce(async (...args) => {
      entered(); await heldAudit; return original(...args);
    });
    const reject = rejectService.resolveClaim(id, { decision: 'rejected' }, actor);
    await atAudit; // reject transaction holds the claim row lock
    const accept = acceptService.resolveClaim(id, {
      decision: 'accepted', postInventoryReturn: true,
    }, actor);
    release();
    await reject;
    await expect(accept).rejects.toThrow();
    spy.mockRestore();
    expect(inventory.createClaimMovement).not.toHaveBeenCalled();
    expect((await prisma.claim.findFirstOrThrow({ where: { id, tenantId } })).status).toBe('rejected');
  });

  it('preserves an eligible legacy inventory-return acceptance behind the shared fence', async () => {
    const id = await fixture('under_review');
    const service = makeService();
    const accepted = await service.resolveClaim(id, {
      decision: 'accepted', postInventoryReturn: true,
    }, actor);
    expect(accepted.claim.status).toBe('accepted');
    expect(inventory.createClaimMovement).toHaveBeenCalledTimes(1);
    const [movement, transaction] = inventory.createClaimMovement.mock.calls[0];
    expect(movement).toEqual(expect.objectContaining({
      claimId: id, eventType: 'return_from_customer', quantity: 1,
    }));
    expect(transaction).toBeDefined();
    expect((await prisma.claim.findFirstOrThrow({ where: { id, tenantId } })).status).toBe('accepted');
    expect(await prisma.authAuditEvent.count({ where: { tenantId, entityId: id } })).toBe(1);
  });

  it('rejects stale and foreign-tenant writes without mutation', async () => {
    const id = await fixture();
    const service = makeService();
    const before = await service.getClaimWorkspace(id);
    await expect(service.reviewClaim(id, {
      expectedUpdatedAt: '2020-01-01T00:00:00.000Z',
    }, actor)).rejects.toThrow();
    const foreignTenantId = randomUUID();
    const foreign = makeService({ getTenantId: () => foreignTenantId });
    await expect(foreign.reviewClaim(id, {}, actor)).rejects.toThrow();
    expect((await prisma.claim.findFirstOrThrow({ where: { id, tenantId } })).status).toBe('open');
    expect(await service.getClaimWorkspace(id)).toEqual(before);
  });

  it('commits a two-item inventory return once and replays the same keyed decision', async () => {
    const products = [randomUUID(), randomUUID()];
    const id = await fixture('under_review', products);
    const stock = realInventory();
    const service = makeService(tenantContext, stock);
    const controller = new ClaimsController(service, new IdempotencyService(prisma));
    const body = { decision: 'accepted' as const, postInventoryReturn: true,
      expectedUpdatedAt: (await service.getClaimWorkspace(id)).claim.updatedAt };
    const before = await stock.getInventoryWorkspace();
    const first = await controller.resolveClaim(id, body, actor, `claim-return-${id}`);
    const replay = await controller.resolveClaim(id, body, actor, `claim-return-${id}`);
    expect(replay).toEqual(first);
    expect(first.claim.status).toBe('accepted');
    const rows = await prisma.logInventoryMovement.findMany({
      where: { tenantId, referenceLabel: { contains: id } },
    });
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((row) => row.productId))).toEqual(new Set(products));
    expect(new Set(rows.map((row) => row.movementNo)).size).toBe(2);
    expect(rows.every((row) => row.movementType === 'return_from_customer')).toBe(true);
    expect(await prisma.authAuditEvent.count({ where: { tenantId, entityId: id } })).toBe(1);
    const workspace = await stock.getInventoryWorkspace();
    expect(workspace.movements).toHaveLength(before.movements.length + 2);
    for (const productId of products) {
      expect(workspace.balances.find((item) => item.productId === productId)).toMatchObject({
        onHandQty: 0, availableQty: 0, quarantineQty: 1,
      });
    }
    expect((await makeService().getClaimWorkspace(id)).claim.status).toBe('accepted');
    expect((await realInventory().getInventoryWorkspace()).movements.filter((item) =>
      rows.some((row) => row.id === item.id))).toHaveLength(2);
  });

  it('rolls back the first real stock row when a later claim item fails, leaving both caches unchanged', async () => {
    const products = [randomUUID(), randomUUID()];
    const id = await fixture('under_review', products);
    const stock = realInventory();
    const service = makeService(tenantContext, stock);
    const beforeClaim = await service.getClaimWorkspace(id);
    const beforeStock = await stock.getInventoryWorkspace();
    const original = stock.createClaimMovement.bind(stock);
    let writes = 0;
    const spy = jest.spyOn(stock, 'createClaimMovement').mockImplementation(async (...args) => {
      if (++writes === 2) throw new Error('second claim stock write failed');
      return original(...args);
    });
    try {
      await expect(service.resolveClaim(id, {
        decision: 'accepted', postInventoryReturn: true,
        expectedUpdatedAt: beforeClaim.claim.updatedAt,
      }, actor)).rejects.toThrow('second claim stock write failed');
    } finally {
      spy.mockRestore();
    }
    expect(writes).toBe(2);
    expect(await prisma.logInventoryMovement.count({ where: { tenantId, referenceLabel: { contains: id } } })).toBe(0);
    expect((await prisma.claim.findFirstOrThrow({ where: { id, tenantId } })).status).toBe('under_review');
    expect(await prisma.authAuditEvent.count({ where: { tenantId, entityId: id } })).toBe(0);
    expect(await service.getClaimWorkspace(id)).toEqual(beforeClaim);
    expect(await stock.getInventoryWorkspace()).toEqual(beforeStock);
    expect((await makeService().getClaimWorkspace(id)).claim.status).toBe('under_review');
    expect((await realInventory().getInventoryWorkspace()).movements).toHaveLength(beforeStock.movements.length);
    await service.resolveClaim(id, { decision: 'accepted', postInventoryReturn: true }, actor);
    expect(await prisma.logInventoryMovement.count({ where: { tenantId, referenceLabel: { contains: id } } })).toBe(2);
  });

  it('rolls back all real stock rows when the durable claim audit fails', async () => {
    const id = await fixture('under_review', [randomUUID(), randomUUID()]);
    const stock = realInventory();
    const service = makeService(tenantContext, stock);
    const beforeClaim = await service.getClaimWorkspace(id);
    const beforeStock = await stock.getInventoryWorkspace();
    const spy = jest.spyOn(audit, 'recordEventDurably').mockRejectedValueOnce(new Error('claim audit failed'));
    try {
      await expect(service.resolveClaim(id, {
        decision: 'accepted', postInventoryReturn: true,
      }, actor)).rejects.toThrow('claim audit failed');
    } finally {
      spy.mockRestore();
    }
    expect(await prisma.logInventoryMovement.count({ where: { tenantId, referenceLabel: { contains: id } } })).toBe(0);
    expect(await prisma.authAuditEvent.count({ where: { tenantId, entityId: id } })).toBe(0);
    expect((await prisma.claim.findFirstOrThrow({ where: { id, tenantId } })).status).toBe('under_review');
    expect(await service.getClaimWorkspace(id)).toEqual(beforeClaim);
    expect(await stock.getInventoryWorkspace()).toEqual(beforeStock);
  });

  it('keeps a supplier-return claim under review when free stock is insufficient', async () => {
    const id = await fixture('under_review', [randomUUID()], 'to_supplier');
    const stock = realInventory();
    const service = makeService(tenantContext, stock);
    const before = await service.getClaimWorkspace(id);
    await expect(service.resolveClaim(id, {
      decision: 'accepted', postInventoryReturn: true,
    }, actor)).rejects.toMatchObject({
      response: { code: 'PO_RECEIPT_STOCK_UNAVAILABLE' },
    });
    expect(await prisma.logInventoryMovement.count({ where: { tenantId, referenceLabel: { contains: id } } })).toBe(0);
    expect(await prisma.authAuditEvent.count({ where: { tenantId, entityId: id } })).toBe(0);
    expect(await service.getClaimWorkspace(id)).toEqual(before);
  });

  it('accepts a productless claim without inventing a stock movement', async () => {
    const id = await fixture('under_review', [null]);
    const service = makeService(tenantContext, realInventory());
    const accepted = await service.resolveClaim(id, {
      decision: 'accepted', postInventoryReturn: true,
    }, actor);
    expect(accepted.claim.status).toBe('accepted');
    expect(await prisma.logInventoryMovement.count({ where: { tenantId, referenceLabel: { contains: id } } })).toBe(0);
    expect(await prisma.authAuditEvent.count({ where: { tenantId, entityId: id } })).toBe(1);
    const auditRow = await prisma.authAuditEvent.findFirstOrThrow({ where: { tenantId, entityId: id } });
    expect(auditRow.detailJson).toMatchObject({ inventoryReturnRequested: true, inventoryReturnPosted: false,
      inventoryReturn: { lines: [{ outcome: 'not_posted', reason: 'no_product', movementId: null }] } });
  });

  it('receives only the selected units, replays the request, and prevents excess receipts after restart', async () => {
    const productId = randomUUID();
    await prisma.catalogProduct.create({ data: { id: productId, tenantId, internalCode: productId,
      defaultName: 'Fixture insert', baseUomCode: 'pcs', lifecycleStatus: 'active', tracksBatch: true } });
    const id = await fixture('under_review', [productId]);
    await prisma.claimItem.updateMany({ where: { claimId: id }, data: { quantity: 2 } });
    const service = makeService(tenantContext, realInventory());
    const initial = await service.getClaimWorkspace(id);
    const controller = new ClaimsController(service, new IdempotencyService(prisma));
    const line = { claimItemId: initial.items[0].id, quantity: 1, batchNumber: 'LOT-A' };
    const command = { expectedUpdatedAt: initial.claim.updatedAt, lines: [line] };
    const first = await controller.receiveReturn(id, command, actor, 'receipt-' + id);
    expect(first.claim.status).toBe('under_review');
    expect(await controller.receiveReturn(id, command, actor, 'receipt-' + id)).toEqual(first);
    const observed = first.timeline[0].inventoryReturn!;
    expect(observed).toMatchObject({ requested: true, posted: true, lines: [
      { ...line, movementId: expect.any(String), movementNo: expect.any(String), outcome: 'posted' },
    ] });
    expect(await prisma.logInventoryMovement.findFirst({ where: { tenantId, id: observed.lines[0].movementId! } }))
      .toMatchObject({ batchNumber: 'LOT-A', toBucket: 'quarantine', movementNo: observed.lines[0].movementNo });
    expect((await prisma.authAuditEvent.findFirstOrThrow({ where: { tenantId, entityId: id } })).detailJson)
      .toMatchObject({ inventoryReturnPosted: true, inventoryReturn: observed });
    const renew = makeService(tenantContext, realInventory());
    const next = { ...command, expectedUpdatedAt: first.claim.updatedAt };
    await expect(renew.receiveReturn(id, { ...next, lines: [{ ...line, quantity: 2 }] }, actor))
      .rejects.toThrow('exceeds');
    const results = await Promise.allSettled([renew.receiveReturn(id, next, actor),
      makeService(tenantContext, realInventory()).receiveReturn(id, next, actor)]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(await prisma.logInventoryMovement.count({ where: { tenantId, productId } })).toBe(2);
    const final = await makeService(tenantContext, realInventory()).getClaimWorkspace(id);
    await expect(renew.receiveReturn(id, { ...command, expectedUpdatedAt: final.claim.updatedAt }, actor))
      .rejects.toThrow('exceeds');
  });

  it('rolls back an entire mixed receipt when a serial repeats; the same claim line can legitimately receive two distinct units', async () => {
    const productId = randomUUID();
    await prisma.catalogProduct.create({ data: { id: productId, tenantId, internalCode: productId,
      defaultName: 'Fixture gauge', baseUomCode: 'pcs', lifecycleStatus: 'active', tracksSerial: true, tracksBatch: true } });
    const id = await fixture('under_review', [productId]);
    await prisma.claimItem.updateMany({ where: { claimId: id }, data: { quantity: 2 } });
    const service = makeService(tenantContext, realInventory());
    const before = await service.getClaimWorkspace(id);
    const line = { claimItemId: before.items[0]!.id, quantity: 1, batchNumber: 'B1', serialNumber: 'S-' + id };
    const post = (lines: typeof line[]) => service.receiveReturn(id, { expectedUpdatedAt: before.claim.updatedAt, lines }, actor);
    await expect(post([{ ...line, quantity: 0.5 }])).rejects.toThrow('one unit');
    await expect(post([line, line])).rejects.toMatchObject({ response: { code: 'INVENTORY_SERIAL_ALREADY_HELD' } });
    expect(await prisma.logInventoryMovement.count({ where: { tenantId, productId } })).toBe(0);
    expect((await service.getClaimWorkspace(id)).claim.updatedAt).toBe(before.claim.updatedAt);
    const second = { ...line, serialNumber: 'T-' + id };
    const accepted = await post([line, second]);
    expect(accepted.timeline[0]?.inventoryReturn?.lines.map((receipt) => receipt.serialNumber))
      .toEqual([line.serialNumber, second.serialNumber]);
    const rows = await prisma.logInventoryMovement.findMany({ where: { tenantId, productId } });
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.toBucket === 'quarantine' && row.batchNumber === 'B1' && row.quantity.eq(1))).toBe(true);
  });

  it('refuses a different physical unit on explicit and legacy receipts without changing any record', async () => {
    const productId = randomUUID();
    const id = await fixture('under_review', [productId]);
    await prisma.claimItem.updateMany({ where: { claimId: id }, data: { uomCode: 'box' } });
    const service = makeService(tenantContext, realInventory());
    const before = await service.getClaimWorkspace(id);
    const error = { response: { code: 'CLAIM_RETURN_UNIT_MISMATCH', claimUomCode: 'box', baseUomCode: 'pcs' } };
    expect((await service.getReceiptOptions(id)).items).toMatchObject([{ unitMatches: false, baseUomCode: 'pcs' }]);
    await expect(service.receiveReturn(id, { expectedUpdatedAt: before.claim.updatedAt,
      lines: [{ claimItemId: before.items[0]!.id, quantity: 1 }] }, actor)).rejects.toMatchObject(error);
    await expect(service.resolveClaim(id, { decision: 'accepted', postInventoryReturn: true }, actor))
      .rejects.toMatchObject(error);
    expect(await service.getClaimWorkspace(id)).toEqual(before);
    expect(await prisma.logInventoryMovement.count({ where: { tenantId, productId } })).toBe(0);
    expect(await prisma.authAuditEvent.count({ where: { tenantId, entityId: id } })).toBe(0);
  });

  it('blocks another receipt when a legacy movement has no trustworthy claim line mapping', async () => {
    const productId = randomUUID();
    const id = await fixture('under_review', [productId]);
    const service = makeService(tenantContext, realInventory());
    await service.resolveClaim(id, { decision: 'accepted', postInventoryReturn: true }, actor);
    // Simulate an older completed return: its ledger evidence exists but its timeline never named item IDs.
    await prisma.claim.updateMany({ where: { tenantId, id }, data: { timelineJson: [] } });
    const renewed = makeService(tenantContext, realInventory());
    const before = await renewed.getClaimWorkspace(id);
    await expect(renewed.receiveReturn(id, { expectedUpdatedAt: before.claim.updatedAt,
      lines: [{ claimItemId: before.items[0].id, quantity: 1 }] }, actor)).rejects.toMatchObject({
      response: { code: 'CLAIM_RETURN_HISTORY_UNVERIFIED' },
    });
    expect(await prisma.logInventoryMovement.count({ where: { tenantId, productId } })).toBe(1);
  });

  it('binds a physical receipt to its customer, shipment line and dispatched identity across claims', async () => {
    const productId = randomUUID();
    await prisma.catalogProduct.create({ data: { id: productId, tenantId, internalCode: productId,
      defaultName: 'Source fixture', baseUomCode: 'pcs', lifecycleStatus: 'active', tracksBatch: true } });
    const claimId = await fixture('under_review', [productId]);
    const claim = await prisma.claim.findFirstOrThrow({ where: { id: claimId, tenantId } });
    await prisma.crmCompany.create({ data: { tenantId, id: claim.clientCompanyId,
      legalName: 'Fixture customer', displayName: 'Fixture customer' } });
    const order = await prisma.salesOrder.create({ data: { tenantId, orderNo: 'SO-' + claimId,
      status: 'confirmed', companyId: claim.clientCompanyId, customerCompanyName: 'Fixture customer',
      responsibleUserName: actor.displayName, currencyCode: 'EUR', totalAmount: 'EUR 10', promisedDate: '',
      linkedQuotationNo: '', linkedRfqNo: '', paymentTerms: '', incoterm: '', balanceSummary: '', nextAction: '',
      linesJson: [], fulfillmentJson: {}, linkedQuotationJson: {}, linkedShipmentsJson: [], timelineJson: [] } });
    const shipment = await prisma.logShipment.create({ data: { tenantId, direction: 'outgoing',
      shipmentNo: 'SHIP-' + claimId, sourceSalesOrderId: order.id, status: 'closed', routeLabel: '',
      logisticsOwner: actor.displayName, trackingRef: '', mode: '', carrierName: '', fromLocation: '', toLocation: '',
      customsState: '', completionSummary: '', nextAction: '', milestonesJson: [], loadsJson: [], receiptsJson: [],
      summaryJson: {}, timelineJson: [] } });
    const source = await prisma.logShipmentLine.create({ data: { tenantId, shipmentId: shipment.id,
      productId, description: 'Fixture item', quantity: 1, uom: 'pcs', sourceEvidenceJson: {} } });
    await prisma.logInventoryMovement.create({ data: { tenantId, shipmentId: shipment.id, shipmentLineId: source.id,
      movementNo: 'dispatch-' + claimId, productId, productName: 'Fixture item', quantity: 1,
      uom: 'pcs', movementType: 'customer_dispatch', batchNumber: 'B1', effectiveAt: new Date(),
      referenceLabel: 'dispatch', note: '', actor: actor.displayName, inventoryEffect: '',
      productBalanceJson: {}, timelineJson: [] } });
    await prisma.claim.updateMany({ where: { tenantId, id: claimId },
      data: { linkedOrderId: order.id, linkedShipmentId: shipment.id } });
    const service = makeService(tenantContext, realInventory());
    const ws = await service.getClaimWorkspace(claimId);
    const line = { claimItemId: ws.items[0].id, quantity: 1, batchNumber: 'B1', sourceShipmentLineId: source.id };
    expect(await service.getReceiptOptions(claimId)).toMatchObject({ sourceRequired: true, sources: [{
      claimItemId: line.claimItemId, sourceShipmentLineId: source.id, shipmentNo: shipment.shipmentNo,
      remainingQuantity: 1, batchNumber: 'B1' }] });
    await expect(service.receiveReturn(claimId, { expectedUpdatedAt: ws.claim.updatedAt,
      lines: [{ ...line, batchNumber: 'WRONG' }] }, actor)).rejects.toThrow('dispatched quantity');
    const posted = await service.receiveReturn(claimId, { expectedUpdatedAt: ws.claim.updatedAt, lines: [line] }, actor);
    expect(await prisma.logInventoryMovement.findFirstOrThrow({
      where: { tenantId, id: posted.timeline[0].inventoryReturn!.lines[0].movementId! } }))
      .toMatchObject({ shipmentId: shipment.id, shipmentLineId: source.id, batchNumber: 'B1' });
    expect((await service.getReceiptOptions(claimId)).sources).toEqual([]);
    const otherId = await fixture('under_review', [productId]); // different customer
    const otherService = makeService(tenantContext, realInventory());
    const other = await otherService.getClaimWorkspace(otherId);
    await expect(otherService.receiveReturn(otherId, { expectedUpdatedAt: other.claim.updatedAt,
      lines: [{ ...line, claimItemId: other.items[0].id }] }, actor)).rejects.toThrow('does not match this claim');
    await prisma.claim.updateMany({ where: { id: otherId, tenantId }, data: { clientCompanyId: claim.clientCompanyId } });
    const again = makeService(tenantContext, realInventory());
    const sameCustomer = await again.getClaimWorkspace(otherId);
    await expect(again.receiveReturn(otherId, { expectedUpdatedAt: sameCustomer.claim.updatedAt,
      lines: [{ ...line, claimItemId: sameCustomer.items[0].id }] }, actor)).rejects.toThrow('dispatched quantity');
  });

  it('pre-locks opposite-order claim products before either claim takes a number lock', async () => {
    const firstProduct = randomUUID();
    const secondProduct = randomUUID();
    const firstId = await fixture('under_review', [firstProduct, secondProduct]);
    const secondId = await fixture('under_review', [secondProduct, firstProduct]);
    const firstStock = realInventory();
    const secondStock = realInventory();
    const firstService = makeService(tenantContext, firstStock);
    const secondService = makeService(tenantContext, secondStock);
    let firstMovementWritten!: () => void;
    let releaseFirst!: () => void;
    const firstStaged = new Promise<void>((resolve) => { firstMovementWritten = resolve; });
    const held = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const original = firstStock.createClaimMovement.bind(firstStock);
    let firstCalls = 0;
    const spy = jest.spyOn(firstStock, 'createClaimMovement').mockImplementation(async (...args) => {
      const posted = await original(...args);
      if (++firstCalls === 1) { firstMovementWritten(); await held; }
      return posted;
    });
    const first = firstService.resolveClaim(firstId, { decision: 'accepted', postInventoryReturn: true }, actor);
    await firstStaged;
    const second = secondService.resolveClaim(secondId, { decision: 'accepted', postInventoryReturn: true }, actor);
    try {
      let secondFinished = false;
      void second.then(() => { secondFinished = true; }, () => { secondFinished = true; });
      // The first claim holds both product fences and its number lock until released.
      // Observe the second claim blocked on the first sorted product fence (never on a
      // number lock) in this database, waiting on the observable lock state rather
      // than a fixed number of polls. The deadline stays below the 30s claim transaction.
      const firstFence = `inventory-product:${tenantId}:${[firstProduct, secondProduct].sort()[0]}`;
      let sawWaitingLock = false;
      const deadline = Date.now() + 20_000;
      while (!secondFinished && Date.now() < deadline) {
        const [row] = await prisma.$queryRaw<Array<{ count: number }>>(Prisma.sql`
          SELECT COUNT(*)::int AS count FROM pg_locks
          WHERE locktype = 'advisory' AND granted = false AND objsubid = 1
            AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
            AND ((classid::bigint << 32) | objid::bigint) = hashtext(${firstFence})::bigint
        `);
        if ((row?.count ?? 0) > 0) { sawWaitingLock = true; break; }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(sawWaitingLock).toBe(true);
    } finally {
      releaseFirst();
    }
    const outcomes = await Promise.allSettled([first, second]);
    spy.mockRestore();
    expect(outcomes.map((outcome) => outcome.status)).toEqual(['fulfilled', 'fulfilled']);
    for (const id of [firstId, secondId]) {
      expect((await prisma.claim.findFirstOrThrow({ where: { id, tenantId } })).status).toBe('accepted');
      expect(await prisma.logInventoryMovement.count({ where: { tenantId, referenceLabel: { contains: id } } })).toBe(2);
      expect(await prisma.authAuditEvent.count({ where: { tenantId, entityId: id } })).toBe(1);
    }
  });
});
