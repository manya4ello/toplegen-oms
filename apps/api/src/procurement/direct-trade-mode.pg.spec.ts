import { randomUUID } from 'node:crypto';
import type { AuthUser } from '../auth/auth.types';
import { IdempotencyService } from '../common/idempotency.service';
import { PrismaService } from '../database/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { AuditService } from '../users/audit.service';
import { DirectTradeModeService } from './direct-trade-mode.service';
import { DirectTradeRecordService } from './direct-trade-record.service';

const database = process.env.TEST_POSTGRES_URL;
const describePg = database ? describe : describe.skip;

describePg('direct trade mode PostgreSQL contract', () => {
  const tenantId = randomUUID();
  const context = { getTenantId: () => tenantId } as never;
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: `synthetic-purchaser-${tenantId}`,
    displayName: 'Synthetic purchaser',
    roles: ['purchaser'],
    permissions: ['purchase_order.read', 'purchase_order.write', 'inventory.read', 'inventory.write'],
  };
  const previousUrl = process.env.DATABASE_URL,
    previousConnect = process.env.DATABASE_AUTO_CONNECT;
  let db: PrismaService,
    modes: DirectTradeModeService,
    records: DirectTradeRecordService,
    inventory: InventoryService;
  const productId = randomUUID();
  beforeAll(async () => {
    process.env.DATABASE_URL = database;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    db = new PrismaService(context);
    await db.connectIfConfigured();
    await db.tenant.create({
      data: {
        id: tenantId,
        name: 'Synthetic mode test',
        slug: tenantId,
        defaultCurrency: 'EUR',
        trialEndsAt: new Date('2030-01-01'),
      },
    });
    await db.authUser.create({
      data: {
        id: actor.id,
        tenantId,
        login: actor.login,
        displayName: actor.displayName,
        rolesJson: actor.roles,
        permissionsJson: actor.permissions,
      },
    });
    await db.catalogProduct.create({
      data: { tenantId, id: productId, defaultName: 'Synthetic part', baseUomCode: 'pcs' },
    });
    const audit = new AuditService(db, context, { get: () => null } as never);
    modes = new DirectTradeModeService(db, context, audit);
    records = new DirectTradeRecordService(db, context, audit, new IdempotencyService(db));
    inventory = new InventoryService(null as never, null as never, null as never, db, audit, context);
  });
  afterAll(async () => {
    await db?.$disconnect();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
    if (previousConnect === undefined) delete process.env.DATABASE_AUTO_CONNECT;
    else process.env.DATABASE_AUTO_CONNECT = previousConnect;
  });
  const create = (mode: 'historical_completed' | 'direct_active' = 'historical_completed') =>
    records.create(
      {
        mode,
        supplierCompanyName: 'Synthetic supplier',
        customerCompanyName: 'Synthetic buyer',
        purchaseReference: randomUUID(),
        purchaseCurrencyCode: 'EUR',
        purchaseTotalAmount: 80,
        saleCurrencyCode: 'EUR',
        saleTotalAmount: 100,
        lines: [
          {
            productId,
            description: 'Synthetic part',
            quantity: 2,
            uom: 'pcs',
            purchaseUnitPrice: 40,
            saleUnitPrice: 50,
          },
        ],
      },
      actor,
      randomUUID(),
    );
  const command = async (id: string) => {
    const { toMode, previewHash } = await modes.preview(id, actor);
    return { toMode, previewHash, reason: 'Source confirms the order is still open' };
  };
  const postStock = (sourceDirectTradeNo: string) =>
    inventory.createManualMovement(
      {
        productId,
        productName: 'Synthetic part',
        quantity: 1,
        uom: 'pcs',
        direction: 'increase',
        movementType: 'manual_adjustment',
        sourceDirectTradeNo,
        note: 'Synthetic receipt confirmation',
      },
      actor,
    );

  it('preserves the evidence, previews actual effects and replays one receipt after concurrent clicks and reversal', async () => {
    const trade = await create();
    const where = { id: trade.id, tenantId };
    const attachment = await db.attachment.create({
      data: {
        tenantId,
        entityType: 'direct_trade_record',
        entityId: trade.id,
        fileName: 'source.pdf',
        fileSize: 32,
        uploadedBy: actor.displayName,
        uploadedByUserId: actor.id,
      },
    });
    const before = await db.procDirectTradeRecord.findFirstOrThrow({ where });
    const counts = () =>
      Promise.all([
        db.logInventoryMovement.count({ where: { tenantId } }),
        db.finBalanceEntry.count({ where: { tenantId } }),
      ]);
    const countsBefore = await counts();
    expect(await modes.preview(trade.id, actor)).toMatchObject({
      statusAfter: 'needs_follow_up',
      blockedByMovements: false,
      inventoryMovementsToCreate: 0,
      balanceEntriesToCreate: 0,
    });
    const change = await command(trade.id),
      key = randomUUID();
    const [a, b] = await Promise.all([
      modes.confirm(trade.id, change, actor, key),
      modes.confirm(trade.id.toUpperCase(), change, actor, key),
    ]);
    expect(a).toEqual(b);
    expect(await db.procDirectTradeRecord.findFirst({ where })).toEqual({
      ...before,
      mode: 'direct_active',
      status: 'needs_follow_up',
      updatedAt: new Date(a.updatedAt),
    });
    expect(await db.attachment.findFirst({ where: { tenantId, id: attachment.id } })).toEqual(attachment);
    expect(await counts()).toEqual(countsBefore);
    expect((await records.get(trade.id, actor)).modeHistory).toEqual([
      expect.objectContaining({ reason: change.reason, actorLogin: actor.login, toMode: 'direct_active' }),
    ]);
    await expect(
      modes.confirm(trade.id, { ...change, reason: 'Different reason' }, actor, key),
    ).rejects.toMatchObject({ response: { code: 'DIRECT_TRADE_OPERATION_CONFLICT' } });
    await expect(modes.confirm(trade.id, change, actor, randomUUID())).rejects.toMatchObject({
      response: { code: 'DIRECT_TRADE_CHANGED' },
    });
    await modes.confirm(trade.id, await command(trade.id), actor, randomUUID());
    expect(await modes.confirm(trade.id, change, actor, key)).toEqual(a);
    expect((await records.get(trade.id, actor)).mode).toBe('historical_completed');
    expect((await records.get(trade.id, actor)).modeHistory).toHaveLength(2);
  });

  it('rechecks linked warehouse and payment movements at confirmation, independently of the trade revision', async () => {
    const trade = await create('direct_active');
    const reverse = await command(trade.id);
    await postStock(trade.recordNo);
    expect(await db.logInventoryMovement.count({ where: { tenantId, sourceDirectTradeNo: trade.recordNo } })).toBe(
      1,
    );
    expect(await modes.preview(trade.id, actor)).toMatchObject({ blockedByMovements: true });
    await expect(modes.confirm(trade.id, reverse, actor, randomUUID())).rejects.toMatchObject({
      response: { code: 'DIRECT_TRADE_HAS_MOVEMENTS' },
    });

    const paid = await create('direct_active');
    const beforePayment = await command(paid.id);
    await db.procDirectTradePayment.create({
      data: {
        tenantId,
        recordId: paid.id,
        direction: 'incoming',
        paymentDate: new Date(),
        amount: 80,
        currencyCode: 'EUR',
        payer: 'Synthetic buyer',
        payee: 'Synthetic seller',
        bank: 'Synthetic bank',
        reference: 'SYNTHETIC',
        createdBy: actor.id,
        operationHash: randomUUID(),
        requestHash: randomUUID(),
      },
    });
    await expect(modes.confirm(paid.id, beforePayment, actor, randomUUID())).rejects.toMatchObject({
      response: { code: 'DIRECT_TRADE_HAS_MOVEMENTS' },
    });
  });

  it('serializes linked inventory posting with a simultaneous reverse', async () => {
    const trade = await create('direct_active');
    const reverse = await command(trade.id);
    const results = await Promise.allSettled([
      postStock(trade.recordNo),
      modes.confirm(trade.id, reverse, actor, randomUUID()),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const historic = (await records.get(trade.id)).mode === 'historical_completed';
    expect(await db.logInventoryMovement.count({ where: { tenantId, sourceDirectTradeNo: trade.recordNo } })).toBe(
      historic ? 0 : 1,
    );
  });

  it('blocks a linked shipment receipt even when the inventory has no direct trade number', async () => {
    const trade = await create('direct_active');
    const shipment = await db.logShipment.create({
      data: {
        tenantId,
        shipmentNo: randomUUID(),
        status: 'received',
        routeLabel: '',
        logisticsOwner: '',
        trackingRef: '',
        mode: 'road',
        carrierName: '',
        fromLocation: '',
        toLocation: '',
        customsState: '',
        completionSummary: '',
        nextAction: '',
        milestonesJson: [],
        loadsJson: [],
        receiptsJson: [],
        summaryJson: {},
        timelineJson: [],
      },
    });
    await db.directTradeShipmentLink.create({ data: { tenantId, tradeId: trade.id, shipmentId: shipment.id } });
    const beforeReceipt = await command(trade.id);
    await db.logInventoryMovement.create({
      data: {
        tenantId,
        shipmentId: shipment.id,
        movementNo: randomUUID(),
        movementType: 'warehouse_receipt',
        productId,
        productName: 'Synthetic part',
        quantity: 2,
        uom: 'pcs',
        effectiveAt: new Date(),
        referenceLabel: 'Synthetic receipt',
        note: '',
        actor: actor.login,
        inventoryEffect: 'increase',
        productBalanceJson: {},
        timelineJson: [],
      },
    });
    await expect(modes.confirm(trade.id, beforeReceipt, actor, randomUUID())).rejects.toMatchObject({
      response: { code: 'DIRECT_TRADE_HAS_MOVEMENTS' },
    });
  });

  it('requires a live record, tenant staff permission, a fresh preview and a reason', async () => {
    const trade = await create();
    await expect(postStock(trade.recordNo)).rejects.toMatchObject({
      response: { code: 'DIRECT_TRADE_NOT_CURRENT' },
    });
    const change = await command(trade.id);
    for (const denied of [
      { ...actor, tenantId: randomUUID() },
      { ...actor, permissions: [] },
      { ...actor, principalType: 'service' as const },
    ]) {
      await expect(modes.confirm(trade.id, change, denied, randomUUID())).rejects.toMatchObject({ status: 403 });
    }
    await expect(modes.confirm(trade.id, { ...change, reason: ' ' }, actor, randomUUID())).rejects.toMatchObject({
      status: 400,
    });
    await expect(modes.confirm(trade.id, change, actor)).rejects.toMatchObject({ status: 400 });
    await db.procDirectTradeRecord.update({
      where: { id: trade.id },
      data: { notes: 'A subsequent correction', updatedAt: new Date(Date.now() + 1000) },
    });
    await expect(modes.confirm(trade.id, change, actor, randomUUID())).rejects.toMatchObject({
      response: { code: 'DIRECT_TRADE_CHANGED' },
    });
    await records.void(trade.id, { reason: 'Synthetic duplicate confirmed' }, actor, randomUUID());
    await expect(modes.preview(trade.id, actor)).rejects.toMatchObject({
      response: { code: 'DIRECT_TRADE_READ_ONLY' },
    });
  });
});
