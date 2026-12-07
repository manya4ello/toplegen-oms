import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import { AuditService } from '../users/audit.service';
import { DeliveryQualityService } from './delivery-quality.service';
import { LogisticsService } from './logistics.service';
import { ShipmentWorkspaceBuilder } from './shipment-workspace-builder.service';

const url = process.env.TEST_POSTGRES_URL;
const pg = process.env.U17_LOGISTICS_PG_TESTS === 'true' && url ? describe : describe.skip;
jest.setTimeout(60000);

pg('customer agreement, legacy issue and proof in PostgreSQL', () => {
  const tenantId = 'delivery-quality-' + randomUUID();
  const context = { getTenantId: () => tenantId } as never;
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'reviewer@example.test',
    displayName: 'Receiving clerk',
    roles: [],
    permissions: [],
  };
  const productId = randomUUID(),
    orderId = randomUUID(),
    lineId = randomUUID(),
    shipmentId = randomUUID(),
    loadId = randomUUID();
  const proposal = {
    expectedRevision: 0,
    source: 'PO revision A',
    agreedOn: '2024-01-02',
    dueDate: '2024-02-10',
    timeZone: 'UTC',
    criteria: [{ lineId, criteria: 'Inspect the seal' }],
  };
  const line = {
    id: lineId,
    productId,
    quantity: 3,
    uom: 'pcs',
    productName: 'Sample',
    requestedText: 'Seal A',
    unitPrice: 'USD 1',
    lineTotal: 'USD 3',
    reservedQty: 0,
    procuredQty: 3,
    shippedQty: 0,
    deliveredQty: 0,
    openQty: 3,
    backOrderQty: 0,
  };
  const load = {
    id: loadId,
    loadRef: 'LOAD-1',
    productId,
    productName: 'Sample',
    quantity: 3,
    uom: 'pcs',
    linkedSalesOrderLineId: lineId,
    linkedPurchaseOrderLineId: randomUUID(),
    dispatchedQty: 3,
    receivedQty: 3,
    deliveredQty: 0,
  };
  const original = { url: process.env.DATABASE_URL, auto: process.env.DATABASE_AUTO_CONNECT };
  let db: PrismaService, quality: DeliveryQualityService, legacy: LogisticsService;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    db = new PrismaService(context);
    await db.connectIfConfigured();
    const audit = new AuditService(db, context, { get: () => undefined } as never);
    const sales = new SalesOrdersService(
      db,
      {} as never,
      audit,
      {} as never,
      {} as never,
      context,
      { notifyOrderStatusChange: jest.fn() } as never,
      {} as never,
    );
    const inventory = new InventoryService({} as never, {} as never, sales, db, audit, context);
    const builder = new ShipmentWorkspaceBuilder({} as never, sales);
    legacy = new LogisticsService(
      builder,
      {} as never,
      sales,
      {} as never,
      {} as never,
      inventory,
      db,
      audit,
      {} as never,
      {} as never,
      context,
      {} as never,
    );
    quality = new DeliveryQualityService(db, context);
    await db.authUser.create({
      data: {
        id: actor.id,
        tenantId,
        login: actor.login,
        email: actor.login,
        displayName: actor.displayName,
        rolesJson: [],
        permissionsJson: [],
      },
    });
    await db.catalogProduct.create({
      data: {
        id: productId,
        tenantId,
        internalCode: 'SAMPLE',
        defaultName: 'Sample',
        baseUomCode: 'pcs',
        lifecycleStatus: 'active',
      },
    });
  });

  beforeEach(async () => {
    legacy.invalidateTenantCache();
    // The runner gives each suite a disposable database. Keep individual cases independently repeatable.
    await db.shipmentDeliveryProof.deleteMany({ where: { tenantId } });
    await db.shipmentQualityRelease.deleteMany({ where: { tenantId } });
    await db.salesDeliveryCommitment.deleteMany({ where: { tenantId } });
    await db.logInventoryMovement.deleteMany({ where: { tenantId } });
    await db.logShipmentLine.deleteMany({ where: { tenantId } });
    await db.logInventoryAllocation.deleteMany({ where: { tenantId } });
    await db.logShipmentOperation.deleteMany({ where: { tenantId } });
    await db.logShipment.deleteMany({ where: { tenantId } });
    await db.salesOrder.deleteMany({ where: { tenantId } });
    await db.catalogProduct.update({ where: { id: productId }, data: { tracksBatch: false } });
    await db.salesOrder.create({
      data: {
        id: orderId,
        tenantId,
        orderNo: 'SO-1',
        status: 'confirmed',
        origin: 'legacy',
        customerCompanyName: 'Sample customer',
        responsibleUserId: actor.id,
        responsibleUserName: actor.displayName,
        currencyCode: 'USD',
        totalAmount: 'USD 3',
        promisedDate: '2024-01-01',
        linkedQuotationNo: '',
        linkedRfqNo: '',
        paymentTerms: 'Prepaid',
        incoterm: 'DAP',
        balanceSummary: '',
        nextAction: '',
        linesJson: [line],
        fulfillmentJson: { deliveredQty: 0, openQty: 3 },
        linkedQuotationJson: {},
        linkedShipmentsJson: [],
        timelineJson: [],
      },
    });
  });
  afterAll(async () => {
    if (db) await db.$disconnect();
    if (original.url === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = original.url;
    if (original.auto === undefined) delete process.env.DATABASE_AUTO_CONNECT;
    else process.env.DATABASE_AUTO_CONNECT = original.auto;
  });

  it('rejects stale customer evidence after a specification change and classifies the confirmed unshipped order only after a fresh agreement', async () => {
    const stale = await quality.order(orderId, actor);
    await db.salesOrder.update({
      where: { id: orderId },
      data: { linesJson: [{ ...line, requestedText: 'Seal B' }] },
    });
    await expect(
      quality.commit(
        orderId,
        { ...proposal, operationId: randomUUID(), expectedFactsHash: stale.factsHash },
        actor,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(await db.salesDeliveryCommitment.count({ where: { tenantId } })).toBe(0);
    expect((await quality.performance('2024-02-01', '2024-02-29', actor)).unclassified).toEqual([
      { id: orderId, orderNo: 'SO-1' },
    ]);
    const fresh = await quality.order(orderId, actor);
    const command = { ...proposal, operationId: randomUUID(), expectedFactsHash: fresh.factsHash };
    const version = await quality.commit(orderId, command, actor);
    expect(version).toEqual((await quality.order(orderId, actor)).versions[0]);
    await expect(quality.commit(orderId, command, actor)).resolves.toEqual(version);
    expect(await quality.performance('2024-02-01', '2024-02-29', actor)).toMatchObject({
      n: 1,
      f: 1,
      p: 0,
      u: 0,
    });
  });

  async function seedPhysicalShipment() {
    await db.logShipment.create({
      data: {
        id: shipmentId,
        tenantId,
        shipmentNo: 'SHP-1',
        status: 'received',
        routeLabel: 'Dock',
        logisticsOwner: 'Receiving clerk',
        trackingRef: '',
        mode: 'road',
        carrierName: '',
        fromLocation: 'Store',
        toLocation: 'Dock',
        customsState: 'clear',
        completionSummary: '',
        nextAction: '',
        linkedSalesOrderJson: { id: orderId, orderNo: 'SO-1' },
        milestonesJson: [],
        loadsJson: [load],
        receiptsJson: [],
        packagingJson: [],
        summaryJson: { dispatchedQty: 3, receivedQty: 3, deliveredQty: 0, inTransitQty: 0 },
        timelineJson: [],
      },
    });
    await db.logInventoryMovement.create({
      data: {
        tenantId,
        movementNo: 'MOV-1',
        movementType: 'warehouse_receipt',
        productId,
        productName: 'Sample',
        quantity: 3,
        uom: 'pcs',
        fromBucket: 'inbound_transit',
        toBucket: 'main_warehouse_on_hand',
        effectiveAt: new Date(),
        referenceLabel: 'Receipt',
        note: '',
        actor: actor.displayName,
        inventoryEffect: '',
        productBalanceJson: {},
        timelineJson: [],
      },
    });
  }

  it('distinguishes supplier inbound transport from a legacy customer shipment linked only by order number', async () => {
    const { factsHash } = await quality.order(orderId, actor);
    await quality.commit(orderId, { ...proposal, expectedFactsHash: factsHash, operationId: randomUUID() }, actor);
    await seedPhysicalShipment();
    const report = () => quality.performance('2024-02-01', '2024-02-29', actor);
    await db.logShipment.update({ where: { id: shipmentId }, data: {
      direction: 'incoming', sourceSalesOrderId: orderId,
    } });
    await db.salesOrder.update({ where: { id: orderId }, data: { linkedShipmentsJson: [{ id: shipmentId }] } });
    expect(await report()).toMatchObject({ n: 1, f: 1, u: 0 });
    await db.salesOrder.update({ where: { id: orderId }, data: { linkedShipmentsJson: [{ id: randomUUID() }] } });
    expect(await report()).toMatchObject({ n: 1, f: 0, u: 1 });
    await db.salesOrder.update({ where: { id: orderId }, data: { linkedShipmentsJson: [] } });
    await db.logShipment.update({ where: { id: shipmentId }, data: {
      direction: 'legacy', sourceSalesOrderId: null, linkedSalesOrderJson: { orderNo: 'SO-1' },
    } });
    expect(await report()).toMatchObject({ n: 1, f: 0, u: 1 });
    await db.logShipment.update({ where: { id: shipmentId }, data: { linkedSalesOrderJson: { orderNo: 'SO-2' } } });
    expect(await report()).toMatchObject({ n: 1, f: 1, u: 0 });
    await db.salesOrder.update({ where: { id: orderId }, data: { linesJson: [null] } });
    expect(await report()).toMatchObject({ n: 1, f: 0, u: 1 });
  });

  it('keeps an outbound shipment in the report when only its document or allocation links the order', async () => {
    const { factsHash } = await quality.order(orderId, actor);
    await quality.commit(orderId, { ...proposal, expectedFactsHash: factsHash, operationId: randomUUID() }, actor);
    await seedPhysicalShipment();
    const report = () => quality.performance('2024-02-01', '2024-02-29', actor);
    await db.logShipment.update({ where: { id: shipmentId }, data: { direction: 'outgoing' } });
    expect(await report()).toMatchObject({ f: 0, u: 1 });

    await db.logShipment.update({ where: { id: shipmentId }, data: { linkedSalesOrderJson: {} } });
    expect(await report()).toMatchObject({ f: 1, u: 0 });
    const operation = await db.logShipmentOperation.create({ data: {
      tenantId, kind: 'allocate', actorUserId: actor.id, operationKeyHash: randomUUID(),
      requestHash: randomUUID(), responseJson: {},
    } });
    const allocation = await db.logInventoryAllocation.create({ data: {
      tenantId, operationId: operation.id, salesOrderId: orderId, sourceSalesOrderLineId: lineId,
      productId, productName: line.productName, quantity: 1, uom: line.uom, note: '', createdByUserId: actor.id,
    } });
    // Stock reserved for the order still has to be assigned to a customer shipment.
    expect(await report()).toMatchObject({ f: 1, u: 0 });
    await db.logShipmentLine.create({ data: {
      tenantId, shipmentId, inventoryAllocationId: allocation.id, sourceSalesOrderLineId: lineId,
      productId, description: line.productName, quantity: 1, uom: line.uom, sourceEvidenceJson: {},
    } });
    expect(await report()).toMatchObject({ f: 0, u: 1 });
  });

  it('reads a committed hold before issuing, invalidates previous inspection and preserves packaging, POD and issue on retry', async () => {
    const { factsHash } = await quality.order(orderId, actor);
    await quality.commit(
      orderId,
      { ...proposal, expectedFactsHash: factsHash, operationId: randomUUID() },
      actor,
    );
    await seedPhysicalShipment();
    // Old rows may reference the order only from the shipment's JSON. Zero order counters cannot prove no dispatch.
    expect(await quality.performance('2024-02-01', '2024-02-29', actor)).toMatchObject({
      n: 1,
      p: 0,
      f: 0,
      u: 1,
    });
    const first = (await quality.shipment(shipmentId, actor)).loads[0]!;
    const inspection = {
      loadId,
      expectedRevision: 1,
      quantity: 2,
      finding: 'Seal verified',
      evidence: 'Card 1',
      expectedLoadHash: first.loadFactsHash,
    };
    const permit = await quality.release(shipmentId, { ...inspection, operationId: randomUUID() }, actor);
    const issue = { loadId, quantity: 1, location: 'Dock' };
    // Both ordinary commands start without awaiting each other. The hold obtains the common command queue first.
    const [held, blocked] = await Promise.allSettled([
      legacy.holdLoad(shipmentId, { loadId, reason: 'Broken seal' }, actor),
      legacy.registerDelivery(shipmentId, issue, actor, randomUUID()),
    ]);
    expect(held.status).toBe('fulfilled');
    expect(blocked.status).toBe('rejected');
    await expect(
      quality.release(shipmentId, { ...inspection, operationId: randomUUID() }, actor),
    ).rejects.toThrow('Reinspect');
    await legacy.releaseLoad(shipmentId, { loadId }, actor);
    await expect(legacy.registerDelivery(shipmentId, issue, actor, randomUUID())).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(
      (await db.shipmentQualityRelease.findUniqueOrThrow({ where: { id: permit.id } })).consumed.toFixed(),
    ).toBe('0');
    const current = (await quality.shipment(shipmentId, actor)).loads[0]!;
    await quality.release(
      shipmentId,
      { ...inspection, operationId: randomUUID(), expectedLoadHash: current.loadFactsHash },
      actor,
    );
    await expect(
      legacy.registerDelivery(shipmentId, { ...issue, loadId: 'unknown-load' }, actor, randomUUID()),
    ).rejects.toThrow('Unknown shipment load');
    const op = randomUUID();
    await Promise.all([
      legacy.registerDelivery(shipmentId, issue, actor, op),
      legacy.addPackagingUnit(shipmentId, { type: 'box', label: 'Box A' }, actor),
    ]);
    await legacy.registerDelivery(shipmentId, issue, actor, op);
    const posted = await db.logShipment.findUniqueOrThrow({ where: { id: shipmentId } });
    expect(posted.receiptsJson).toHaveLength(1);
    expect(posted.packagingJson).toMatchObject([{ label: 'Box A' }]);
    expect(
      await db.logInventoryMovement.count({ where: { tenantId, movementType: 'customer_delivery' } }),
    ).toBe(1);
    const [event] = (await quality.shipment(shipmentId, actor)).events;
    const proof = {
      operationId: randomUUID(),
      eventId: event!.id,
      quantity: 1,
      source: 'POD-17 / 1',
      receiver: 'Dock clerk',
      receivedOn: '2024-02-09',
    };
    const recorded = await quality.prove(shipmentId, proof, actor);
    await expect(quality.prove(shipmentId, proof, actor)).resolves.toEqual(recorded);
    expect(await quality.performance('2024-02-01', '2024-02-29', actor)).toMatchObject({
      n: 1,
      f: 0,
      p: 0,
      u: 1,
      coveragePct: 0,
    });
  });

  it('requires a traceable allocation when a tracked SKU has a quarantine balance even without customer release criteria', async () => {
    await seedPhysicalShipment();
    expect(await db.salesDeliveryCommitment.count({ where: { tenantId, orderId } })).toBe(0);
    await db.catalogProduct.update({ where: { id: productId }, data: { tracksBatch: true } });
    await db.logInventoryMovement.create({
      data: {
        tenantId,
        movementNo: 'HOLD-1',
        movementType: 'purchase_order_receipt_import',
        productId,
        productName: 'Sample',
        quantity: 1,
        uom: 'pcs',
        batchNumber: 'HELD',
        toBucket: 'quarantine',
        effectiveAt: new Date(),
        referenceLabel: 'Inspect',
        note: 'Seal',
        actor: actor.displayName,
        inventoryEffect: '',
        productBalanceJson: {},
        timelineJson: [],
      },
    });
    const before = await db.logInventoryMovement.count({
      where: { tenantId, movementType: 'customer_delivery' },
    });
    await expect(
      legacy.registerDelivery(shipmentId, { loadId, quantity: 1, location: 'Dock' }, actor, randomUUID()),
    ).rejects.toThrow('batch or serial');
    expect(
      await db.logInventoryMovement.count({ where: { tenantId, movementType: 'customer_delivery' } }),
    ).toBe(before);
    const saved = await db.logShipment.findUniqueOrThrow({ where: { id: shipmentId } });
    expect(saved.receiptsJson).toEqual([]);
  });
});
