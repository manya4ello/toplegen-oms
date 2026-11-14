import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { InventoryService } from './inventory.service';

const PRODUCT = '44444444-4444-4444-8444-444444444444';
const actor = {
  id: 'u-1',
  login: 'operator',
  displayName: 'Operator',
  tenantId: 'tenant-A',
  roles: [],
  permissions: [],
} as never;

/** A manual movement request for the test product; override what the case is about. */
function request(over: Record<string, unknown> = {}) {
  return {
    productId: PRODUCT,
    productName: 'Insert CNMG 120408',
    uom: 'pcs',
    quantity: 1,
    movementType: 'opening_balance',
    ...over,
  } as never;
}

function memoryService() {
  return new InventoryService(
    {} as never,
    {} as never,
    {} as never,
    { connectionEnabled: false } as never,
    { recordEvent: jest.fn() } as never,
    { getTenantId: () => 'tenant-A' } as never,
  );
}

/** An in-memory ledger: every case writes through the public method, then reads back the balance. */
function memoryLedger() {
  const service = memoryService();
  return {
    service,
    record: (over: Record<string, unknown> = {}) =>
      service.createManualMovement(request(over), actor),
    balance: async () =>
      (await service.getInventoryWorkspace()).balances.find(
        (entry) => entry.productId === PRODUCT,
      ),
    onHand: async () =>
      (await service.getInventoryWorkspace()).balances.find(
        (entry) => entry.productId === PRODUCT,
      )?.onHandQty ?? 0,
  };
}

/**
 * A database-backed service over a small stand-in for the movement table: what
 * is written is what a later read returns. `product` carries the tracking
 * flags the database would report for the test product.
 */
function durableLedger(options: {
  product?: { tracksSerial?: boolean; tracksBatch?: boolean };
  catalogNames?: () => Array<{ id: string; defaultName: string }>;
  failWrite?: Error;
} = {}) {
  const tenant = { id: 'tenant-A' };
  const stored: Array<Record<string, unknown>> = [];
  const create = jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
    if (options.failWrite) throw options.failWrite;
    stored.push({ ...data });
    return data;
  });
  const tx = {
    catalogProduct: {
      findFirst: jest.fn().mockResolvedValue({
        tracksSerial: false,
        tracksBatch: false,
        ...options.product,
      }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    logInventoryMovement: {
      create,
      findMany: jest.fn(async ({ where }: { where?: Record<string, unknown> }) =>
        stored.filter((row) =>
          Object.entries(where ?? {}).every(([key, value]) =>
            value === undefined
              ? true
              : value && typeof value === 'object' && 'startsWith' in value
                ? String(row[key]).startsWith(String(value.startsWith))
                : row[key] === value,
          ),
        ),
      ),
    },
    logInventoryAllocation: { findMany: jest.fn().mockResolvedValue([]) },
    $executeRaw: jest.fn().mockResolvedValue(0),
  };
  const prisma = {
    connectionEnabled: true,
    ...tx,
    catalogProduct: {
      ...tx.catalogProduct,
      findMany: jest.fn(async () => options.catalogNames?.() ?? []),
    },
    $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
  };
  const service = new InventoryService(
    {} as never,
    {} as never,
    {} as never,
    prisma as never,
    {
      recordEvent: jest.fn(),
      recordEventDurably: jest.fn().mockResolvedValue({ id: 'audit-1' }),
      rememberEvent: jest.fn(),
    } as never,
    { getTenantId: () => tenant.id } as never,
  );
  return {
    service,
    tenant,
    stored,
    create,
    catalogLookup: prisma.catalogProduct.findMany,
    record: (over: Record<string, unknown> = {}) =>
      service.createManualMovement(request(over), actor),
    balance: async () =>
      (await service.getInventoryWorkspace()).balances.find(
        (entry) => entry.productId === PRODUCT,
      ),
    onHand: async () =>
      (await service.getInventoryWorkspace()).balances.find(
        (entry) => entry.productId === PRODUCT,
      )?.onHandQty ?? 0,
  };
}

describe('InventoryService seed-link validation', () => {
  // The seeded ledger links movements to shipments, purchase orders and sales orders.
  function serviceWithLookups(lookups: {
    shipment?: () => Promise<unknown>;
    salesOrder?: () => Promise<unknown>;
  }) {
    return new InventoryService(
      { getShipmentWorkspace: lookups.shipment ?? (async () => ({})) } as never,
      { getPurchaseOrderWorkspace: async () => ({}) } as never,
      { getSalesOrderWorkspace: lookups.salesOrder ?? (async () => ({})) } as never,
      { connectionEnabled: false } as never,
      {} as never,
      { getTenantId: () => 'tenant-A' } as never,
    );
  }

  it('does not resolve before linked workspace lookups finish', async () => {
    let release!: () => void;
    const deferred = new Promise<void>((resolve) => {
      release = resolve;
    });
    const service = serviceWithLookups({ salesOrder: () => deferred });

    let settled = false;
    const validation = service.validateSeedLinks().then(() => {
      settled = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);

    release();
    await validation;
    expect(settled).toBe(true);
  });

  it('rejects when a linked workspace lookup rejects', async () => {
    const error = new Error('linked shipment missing');
    const service = serviceWithLookups({ shipment: () => Promise.reject(error) });

    await expect(service.validateSeedLinks()).rejects.toBe(error);
  });
});

describe('InventoryService decimal ledger', () => {
  it('adds 0.1 and 0.2 to an exact 0.3 balance', async () => {
    const ledger = memoryLedger();
    await ledger.record({ quantity: 0.1, uom: 'kg' });
    await ledger.record({ quantity: 0.2, uom: 'kg', movementType: 'purchase_order_receipt_import' });

    expect(await ledger.onHand()).toBe(0.3);
  });

  it('writes 0.1 and 0.2 durably and reads the same 0.3 balance back, after each write and after a restart', async () => {
    const ledger = durableLedger();
    await ledger.record({ quantity: 0.1 });
    expect(await ledger.onHand()).toBe(0.1);
    await ledger.record({ quantity: 0.2 });

    expect(ledger.stored.map((row) => (row.quantity as Prisma.Decimal).toString())).toEqual(['0.1', '0.2']);
    expect(await ledger.onHand()).toBe(0.3);

    const restarted = new InventoryService(
      {} as never, {} as never, {} as never,
      { connectionEnabled: true, connectIfConfigured: async () => true, catalogProduct: { findMany: async () => [] }, logInventoryMovement: { count: async () => 2, findMany: async () => ledger.stored } } as never,
      {} as never,
      { getTenantId: () => 'tenant-A' } as never,
    );
    await restarted.onModuleInit();
    expect((await restarted.getInventoryWorkspace()).balances.find((entry) => entry.productId === PRODUCT)?.onHandQty).toBe(0.3);
  });

  it.each([
    ['manual', (service: InventoryService) => service.createManualMovement(request({ quantity: 0.1234567, movementType: 'manual_adjustment', direction: 'increase' }), actor)],
    ['shipment', (service: InventoryService) => service.createShipmentMovement({ shipment: { id: 'shipment', shipmentNo: 'SHP-1', status: 'in_transit' }, linkedPurchaseOrder: null, linkedSalesOrder: null, product: { id: 'product', name: 'Item' }, eventType: 'receipt', quantity: 0.1234567, uom: 'kg', location: 'Main', note: '', actorName: 'Actor' }, actor)],
    ['trial', (service: InventoryService) => service.createTrialMovement({ caseId: 'case', caseNo: 'TR-1', productId: 'product', productName: 'Item', quantity: 0.1234567, uomCode: 'kg', eventType: 'trial_out', actorName: 'Actor' })],
    ['claim', (service: InventoryService) => service.createClaimMovement({ claimId: 'claim', claimNo: 'CL-1', productId: 'product', productName: 'Item', quantity: 0.1234567, uomCode: 'kg', eventType: 'return_from_customer', actorName: 'Actor' })],
  ])('refuses a %s quantity with more than six decimals and records nothing', async (_writer, invoke) => {
    const service = memoryService();
    const before = (await service.listMovements()).length;

    await expect(invoke(service)).rejects.toBeInstanceOf(BadRequestException);

    expect(await service.listMovements()).toHaveLength(before);
  });

  it('refuses a quantity beyond Decimal(18,6) before anything is written', async () => {
    const ledger = durableLedger();

    await expect(ledger.record({ quantity: 1_000_000_000_000 })).rejects.toBeInstanceOf(BadRequestException);

    expect(ledger.create).not.toHaveBeenCalled();
    expect(ledger.stored).toHaveLength(0);
  });

  it('shows each tenant only its own movements, even through one service', async () => {
    const ledger = durableLedger();
    await ledger.record({ quantity: 1 });
    expect(await ledger.service.listMovements()).toHaveLength(1);

    ledger.tenant.id = 'tenant-B';
    expect(await ledger.service.listMovements()).toEqual([]);

    ledger.tenant.id = 'tenant-A';
    expect(await ledger.service.listMovements()).toHaveLength(1);
  });

  it('shows no movement when the durable write fails', async () => {
    const ledger = durableLedger({ failWrite: new Error('database rejected movement') });

    await expect(ledger.record({ quantity: 1 })).rejects.toThrow('database rejected movement');

    expect(await ledger.service.listMovements()).toEqual([]);
  });
});

describe('InventoryService balances', () => {
  it('sums every bucket the balance rule moves, and keeps available as on-hand minus reserved', async () => {
    const ledger = memoryLedger();
    await ledger.record({ quantity: 10 });
    await ledger.record({ quantity: 3, movementType: 'reservation' });
    await ledger.record({ quantity: 4, movementType: 'damage_quarantine' });

    const balance = await ledger.balance();

    expect(balance).toMatchObject({ onHandQty: 6, reservedQty: 3, availableQty: 3, quarantineQty: 4 });
  });

  it('sums what is on its way in and what has left for the customer', async () => {
    const ledger = memoryLedger();
    await ledger.record({ quantity: 10 });
    await ledger.record({ quantity: 5, movementType: 'inbound_in_transit' });
    await ledger.record({ quantity: 2, movementType: 'warehouse_receipt' });
    await ledger.record({ quantity: 1, movementType: 'reservation' });
    await ledger.record({ quantity: 1, movementType: 'customer_dispatch' });

    expect(await ledger.balance()).toMatchObject({ onHandQty: 11, inboundQty: 3, outboundQty: 1, reservedQty: 0 });
  });

  it('shows a write-off leaving the shelf, down to nothing', async () => {
    const ledger = memoryLedger();
    await ledger.record({ quantity: 10 });
    const writeOff = await ledger.record({ quantity: 3, movementType: 'write_off' });
    expect(writeOff.movement.inventoryEffect).toBe('decrease');
    expect(await ledger.balance()).toMatchObject({ onHandQty: 7, availableQty: 7 });

    await ledger.record({ quantity: 7, movementType: 'write_off' });
    expect(await ledger.balance()).toMatchObject({ onHandQty: 0, availableQty: 0 });
    // The product is no longer offered for allocation: nothing of it is free.
    const offered = (await ledger.service.getInventoryWorkspace()).balances.filter(
      (entry) => entry.productId === PRODUCT && entry.availableQty > 0,
    );
    expect(offered).toEqual([]);
  });
});

describe('InventoryService reading the ledger', () => {
  it('dates a balance by its latest movement', async () => {
    jest.useFakeTimers();
    try {
      const ledger = memoryLedger();
      jest.setSystemTime(new Date('2026-08-27T10:00:00.000Z'));
      await ledger.record({ quantity: 1 });
      jest.setSystemTime(new Date('2026-08-27T11:00:00.000Z'));
      await ledger.record({ quantity: 1 });

      expect((await ledger.balance())?.lastMovementAt).toBe('2026-08-27T11:00:00.000Z');
    } finally {
      jest.useRealTimers();
    }
  });

  it('opens a movement by id and refuses an unknown one', async () => {
    const ledger = memoryLedger();
    const created = await ledger.record({ quantity: 2 });

    expect((await ledger.service.getMovementWorkspace(created.movement.id)).movement.quantity).toBe(2);
    await expect(ledger.service.getMovementWorkspace('no-such-movement')).rejects.toMatchObject({ status: 404 });
  });

  it('lists the movements of one shipment, and none for an unknown shipment', async () => {
    const shipmentIds: string[] = [];
    const service = new InventoryService(
      { getShipmentWorkspace: async (id: string) => void shipmentIds.push(id) } as never,
      { getPurchaseOrderWorkspace: async () => ({}) } as never,
      { getSalesOrderWorkspace: async () => ({}) } as never,
      { connectionEnabled: false } as never,
      {} as never,
      { getTenantId: () => 'tenant-A' } as never,
    );
    await service.validateSeedLinks();
    expect(shipmentIds.length).toBeGreaterThan(0);

    const summaries = await service.listMovementSummariesForShipment(shipmentIds[0]!);
    const detail = await Promise.all(summaries.map((summary) => service.getMovementWorkspace(summary.id)));

    expect(summaries.length).toBeGreaterThan(0);
    expect(detail.every((movement) => movement.linkedShipment?.id === shipmentIds[0])).toBe(true);
    expect(await service.listMovementSummariesForShipment('unknown-shipment')).toEqual([]);
  });
});

describe('InventoryService current catalog names', () => {
  it('shows today\'s catalog name on balances and detail while history keeps the name it was typed with', async () => {
    const productId = 'A7777777-7777-4777-8777-77777777777A';
    const legacyId = 'legacy-SKU';
    let currentName: string | null = 'Current catalog name';
    const ledger = durableLedger({
      catalogNames: () => (currentName ? [{ id: productId.toLowerCase(), defaultName: currentName }] : []),
    });
    const opening = await ledger.record({ productId, productName: 'Name typed on the order', quantity: 10 });
    await ledger.record({ productId, productName: 'Another typed name', quantity: 3, movementType: 'reservation' });
    await ledger.record({ productId: legacyId, productName: 'Private legacy name', quantity: 2 });
    const balanceOf = async (id: string) =>
      (await ledger.service.getInventoryWorkspace()).balances.find((entry) => entry.productId === id);
    const detailName = async () =>
      (await ledger.service.getMovementWorkspace(opening.movement.id)).productBalance.productName;

    expect(await balanceOf(productId)).toMatchObject({ productName: 'Current catalog name', onHandQty: 10, reservedQty: 3, availableQty: 7 });
    expect(await balanceOf(legacyId)).toMatchObject({ productName: legacyId, onHandQty: 2 });
    expect(await detailName()).toBe('Current catalog name');
    expect((await ledger.service.getMovementWorkspace(opening.movement.id)).movement.productName).toBe('Name typed on the order');
    expect((await ledger.service.getInventoryWorkspace()).movements.map((movement) => movement.productName)).toEqual(
      expect.arrayContaining(['Name typed on the order', 'Another typed name', 'Private legacy name']),
    );

    currentName = 'Renamed catalog product';
    expect((await balanceOf(productId))?.productName).toBe('Renamed catalog product');
    expect(await detailName()).toBe('Renamed catalog product');

    currentName = null;
    expect((await balanceOf(productId))?.productName).toBe(productId);
    expect(await detailName()).toBe(productId);
  });

  it('asks the catalog only about this tenant\'s catalog ids, never about a legacy id', async () => {
    const productId = 'A7777777-7777-4777-8777-77777777777A';
    const ledger = durableLedger();
    await ledger.record({ productId, quantity: 1 });
    await ledger.record({ productId: 'legacy-SKU', quantity: 1 });

    await ledger.service.getInventoryWorkspace();

    const lookups = ledger.catalogLookup.mock.calls as unknown as Array<[{ where: { tenantId: string; id: { in: string[] } } }]>;
    expect(lookups.length).toBeGreaterThan(0);
    for (const [{ where }] of lookups) {
      expect(where.tenantId).toBe('tenant-A');
      expect(where.id.in).toEqual([productId.toLowerCase()]);
    }
  });
});

describe('InventoryService manual corrections', () => {
  it.each([
    ['adds stock when an adjustment says it adds', { movementType: 'manual_adjustment', quantity: 3, direction: 'increase' }, 13],
    ['removes stock when an adjustment says it removes', { movementType: 'manual_adjustment', quantity: 4, direction: 'decrease' }, 6],
    ['levels the balance down to what a count found', { movementType: 'stock_count', countedQuantity: 7 }, 7],
    ['levels the balance up to what a count found', { movementType: 'stock_count', countedQuantity: 15 }, 15],
    ['leaves the balance alone when a count agrees', { movementType: 'stock_count', countedQuantity: 10 }, 10],
  ])('%s', async (_name, correction, expectedOnHand) => {
    const ledger = memoryLedger();
    await ledger.record({ quantity: 10 });

    await ledger.record(correction);

    expect(await ledger.onHand()).toBe(expectedOnHand);
  });

  it('writes a count as the correction it implies and keeps the counted figure as the reason', async () => {
    const ledger = memoryLedger();
    await ledger.record({ quantity: 10 });

    const counted = await ledger.record({ movementType: 'stock_count', countedQuantity: 7 });

    expect(counted.movement.quantity).toBe(3);
    expect(counted.movement.referenceLabel).toContain('counted 7');
    expect(counted.movement.referenceLabel).toContain('ledger held 10');
  });

  it('records a count that agrees as a zero movement', async () => {
    const ledger = memoryLedger();
    await ledger.record({ quantity: 5 });

    const counted = await ledger.record({ movementType: 'stock_count', countedQuantity: 5 });

    expect(counted.movement.quantity).toBe(0);
  });

  it('counts only the batch it was told to count', async () => {
    const ledger = memoryLedger();
    await ledger.record({ quantity: 6, batchNumber: 'LOT-A' });
    await ledger.record({ quantity: 4, batchNumber: 'LOT-B' });

    await ledger.record({ movementType: 'stock_count', countedQuantity: 5, batchNumber: 'LOT-A' });

    expect(await ledger.onHand()).toBe(9);
  });

  it('counts only the serial it was told to count', async () => {
    const ledger = memoryLedger();
    await ledger.record({ quantity: 1, serialNumber: 'SER-1' });
    await ledger.record({ quantity: 1, serialNumber: 'SER-2' });

    await ledger.record({ movementType: 'stock_count', countedQuantity: 0, serialNumber: 'SER-1' });

    expect(await ledger.onHand()).toBe(1);
  });

  it('counts only the product it was told to count', async () => {
    const ledger = memoryLedger();
    await ledger.record({ quantity: 10 });
    await ledger.record({ quantity: 50, productId: 'other-product', productName: 'Another product' });

    await ledger.record({ movementType: 'stock_count', countedQuantity: 8 });

    expect(await ledger.onHand()).toBe(8);
  });

  it('refuses an adjustment that states no direction and changes nothing', async () => {
    const ledger = memoryLedger();
    await ledger.record({ quantity: 5 });

    await expect(ledger.record({ movementType: 'manual_adjustment', quantity: 2 })).rejects.toThrow(/adds or removes/i);

    expect(await ledger.onHand()).toBe(5);
  });

  it('writes the correction down in the audit trail', async () => {
    const audit = { recordEvent: jest.fn() };
    const service = new InventoryService(
      {} as never, {} as never, {} as never,
      { connectionEnabled: false } as never,
      audit as never,
      { getTenantId: () => 'tenant-A' } as never,
    );

    await service.createManualMovement(request({ quantity: 2, movementType: 'write_off' }), actor);

    expect(audit.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'inventory.manual_movement', detail: expect.objectContaining({ movementType: 'write_off', quantity: 2 }) }),
    );
  });

  it('numbers movements after the highest number in the ledger', async () => {
    const ledger = memoryLedger();
    const first = await ledger.record({ quantity: 1 });
    const second = await ledger.record({ quantity: 1 });

    const year = new Date().getFullYear();
    expect(first.movement.movementNo).toMatch(new RegExp(`^INV-${year}-\\d{5}$`));
    expect(Number(second.movement.movementNo.slice(-5))).toBe(Number(first.movement.movementNo.slice(-5)) + 1);
  });
});

describe('InventoryService finding stock by a number a customer quoted', () => {
  async function ledgerWithQuotedNumbers() {
    const ledger = memoryLedger();
    await ledger.record({ serialNumber: 'SER-0001' });
    await ledger.record({ serialNumber: 'SER-0002' });
    await ledger.record({ batchNumber: 'LOT-7' });
    await ledger.record({ batchNumber: 'LOT-7' });
    await ledger.record({ batchNumber: 'LOT-8' });
    await ledger.record({ productName: 'Plain product' });
    return ledger.service;
  }

  it.each([
    ['a serial number', 'SER-0002', 1],
    ['a batch, which is how a recall starts', 'LOT-7', 2],
    ['a serial typed in another case', 'ser-0001', 1],
    ['the product name of a movement with no identity', 'Plain product', 1],
  ])('finds a movement by %s', async (_name, query, expected) => {
    const service = await ledgerWithQuotedNumbers();

    expect(await service.listMovements(query)).toHaveLength(expected);
  });

  it('returns the whole register for an empty search', async () => {
    const service = await ledgerWithQuotedNumbers();

    expect((await service.listMovements('  ')).length).toBe((await service.listMovements()).length);
  });
});

describe('InventoryService balance by batch', () => {
  it('reports each batch separately, in a stable order, so one can be chosen', async () => {
    const ledger = memoryLedger();
    await ledger.record({ quantity: 6, batchNumber: 'LOT-A' });
    await ledger.record({ quantity: 4, batchNumber: 'LOT-B' });

    const balance = await ledger.balance();

    expect(balance?.onHandQty).toBe(10);
    expect(balance?.identities).toEqual([
      expect.objectContaining({ batchNumber: 'LOT-A', availableQty: 6 }),
      expect.objectContaining({ batchNumber: 'LOT-B', availableQty: 4 }),
    ]);
  });

  it('leaves a damaged batch with nothing free while the other keeps its stock', async () => {
    const ledger = memoryLedger();
    await ledger.record({ quantity: 6, batchNumber: 'LOT-A' });
    await ledger.record({ quantity: 4, batchNumber: 'LOT-B' });
    await ledger.record({ quantity: 6, batchNumber: 'LOT-A', movementType: 'damage_quarantine' });
    await ledger.record({ quantity: 1, batchNumber: 'LOT-B', movementType: 'reservation' });

    const byBatch = new Map((await ledger.balance())?.identities.map((row) => [row.batchNumber, row]));

    expect(byBatch.get('LOT-A')).toMatchObject({ availableQty: 0, quarantineQty: 6 });
    expect(byBatch.get('LOT-B')).toMatchObject({ onHandQty: 4, reservedQty: 1, availableQty: 3 });
  });

  it('breaks nothing down for stock that carries no batch or serial', async () => {
    const ledger = memoryLedger();
    await ledger.record({ quantity: 5 });

    const balance = await ledger.balance();

    expect(balance?.onHandQty).toBe(5);
    expect(balance?.identities).toEqual([]);
  });
});

describe('InventoryService tracked identity on manual corrections', () => {
  it('refuses a tracked write-off that names no batch, and says what is missing', async () => {
    const ledger = durableLedger({ product: { tracksBatch: true } });

    await expect(ledger.record({ movementType: 'write_off' })).rejects.toMatchObject({
      response: {
        code: 'INVENTORY_IDENTITY_REQUIRED',
        message: 'This product is tracked, so the batch must be named',
        missing: ['batchNumber'],
      },
    });
  });

  it('takes a tracked write-off only off the batch it names', async () => {
    const ledger = durableLedger({ product: { tracksBatch: true } });
    await ledger.record({ batchNumber: 'LOT-A', quantity: 6 });
    await ledger.record({ batchNumber: 'LOT-B', quantity: 4 });

    await ledger.record({ movementType: 'write_off', batchNumber: 'LOT-A', quantity: 2 });

    const balance = await ledger.balance();
    const byBatch = new Map(balance?.identities.map((row) => [row.batchNumber, row]));
    expect(byBatch.get('LOT-A')).toMatchObject({ onHandQty: 4 });
    expect(byBatch.get('LOT-B')).toMatchObject({ onHandQty: 4 });
    expect(balance?.onHandQty).toBe(8);
  });

  it('refuses a write-off larger than the named batch holds, and says how much it holds', async () => {
    const ledger = durableLedger({ product: { tracksBatch: true } });
    await ledger.record({ batchNumber: 'LOT-A', quantity: 3 });

    await expect(
      ledger.record({ movementType: 'write_off', batchNumber: 'LOT-A', quantity: 5 }),
    ).rejects.toMatchObject({ response: { code: 'INVENTORY_IDENTITY_INSUFFICIENT', available: 3 } });
  });

  it.each([
    ['a write-off of more than one unit', { movementType: 'write_off', quantity: 2 }],
    ['a count of anything but 0 or 1', { movementType: 'stock_count', countedQuantity: 2 }],
  ])('refuses %s of a serial', async (_name, correction) => {
    const ledger = durableLedger({ product: { tracksSerial: true } });
    await ledger.record({ serialNumber: 'SER-1' });

    await expect(ledger.record({ serialNumber: 'SER-1', ...correction })).rejects.toMatchObject({
      response: { code: 'INVENTORY_SERIAL_SINGLE_UNIT' },
    });
  });

  it('levels a named batch to what the count found and leaves the other batch alone', async () => {
    const ledger = durableLedger({ product: { tracksBatch: true } });
    await ledger.record({ batchNumber: 'LOT-A', quantity: 6 });
    await ledger.record({ batchNumber: 'LOT-B', quantity: 4 });

    await ledger.record({ movementType: 'stock_count', countedQuantity: 5, batchNumber: 'LOT-A' });

    expect(await ledger.onHand()).toBe(9);
  });

  it('lets a count say a named batch is gone, but not the whole product with no batch named', async () => {
    const ledger = durableLedger({ product: { tracksBatch: true } });
    await ledger.record({ batchNumber: 'LOT-A', quantity: 4 });

    await ledger.record({ movementType: 'stock_count', countedQuantity: 0, batchNumber: 'LOT-A' });
    expect(await ledger.onHand()).toBe(0);

    await expect(ledger.record({ movementType: 'stock_count', countedQuantity: 0 })).rejects.toThrow(
      'countedQuantity must be greater than zero',
    );
  });

  it('refuses an adjustment that adds a serial already on hand', async () => {
    const ledger = durableLedger({ product: { tracksSerial: true } });
    await ledger.record({ serialNumber: 'SER-1' });

    await expect(
      ledger.record({ movementType: 'manual_adjustment', direction: 'increase', serialNumber: 'SER-1' }),
    ).rejects.toMatchObject({
      response: { code: 'INVENTORY_SERIAL_ALREADY_HELD', serialNumber: 'SER-1' },
    });
  });

  it('allows an adjustment that adds a serial not currently on hand', async () => {
    const ledger = durableLedger({ product: { tracksSerial: true } });

    await ledger.record({ movementType: 'manual_adjustment', direction: 'increase', serialNumber: 'SER-2' });

    expect(await ledger.onHand()).toBe(1);
  });

  it('lets other kinds of movement through a tracked product without asking for a batch', async () => {
    const ledger = durableLedger({ product: { tracksBatch: true } });

    await ledger.record({ movementType: 'opening_balance', quantity: 4 });

    expect(await ledger.onHand()).toBe(4);
  });

  it('asks nothing of an untracked product', async () => {
    const ledger = durableLedger({ product: { tracksSerial: false, tracksBatch: false } });
    await ledger.record({ quantity: 10 });

    await ledger.record({ movementType: 'write_off', quantity: 3 });

    expect(await ledger.onHand()).toBe(7);
  });
});
