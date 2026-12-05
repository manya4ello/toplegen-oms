/**
 * LandedCostService, disconnected (in-memory) mode and the legacy margin path:
 * the rules landed-cost.service.spec.ts does not reach. Reading stored rows,
 * the per-tenant cache, how document lines are read, summary edge cases,
 * redistribution after a delete, what is saved, and the margin refresh that
 * follows a change.
 *
 * The summary's "weights disappeared"
 * warning for a by-weight entry is wrong and is deliberately not pinned here.
 */
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { LandedCostService } from './landed-cost.service';
import type { CreateLandedCostEntryRequest } from './landed-cost.types';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;

const TENANT = 'tenant-a';
const OTHER_TENANT = 'tenant-b';
const actor = { login: 'buyer@example.com' } as AuthUser;
const D = (value: string | number) => new Prisma.Decimal(value);

function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, condition]) => {
    if (key === 'OR') return (condition as Row[]).some((c) => matches(row, c));
    if (condition && typeof condition === 'object' && 'in' in condition) {
      return (condition.in as unknown[]).includes(row[key]);
    }
    return row[key] === condition;
  });
}

function project(row: Row, select: Row | undefined): Row {
  if (!select) return row;
  return Object.fromEntries(
    Object.entries(select)
      .filter(([, wanted]) => wanted === true)
      .map(([key]) => [key, row[key]]),
  );
}

function makeHarness() {
  const tenant = { id: TENANT };
  const store = {
    purchaseOrders: [] as Row[],
    shipments: [] as Row[],
    salesOrders: [] as Row[],
    entryRows: [] as Row[],
  };
  const prisma: Row = {
    connectionEnabled: false,
    connectIfConfigured: jest.fn(async () => false),
    procPurchaseOrder: {
      findUnique: jest.fn(async (args: Row = {}) => store.purchaseOrders.find((p) => matches(p, args.where)) ?? null),
      findFirst: jest.fn(async (args: Row = {}) => {
        const po = store.purchaseOrders.find((p) => matches(p, args.where));
        return po ? project(po, args.select) : null;
      }),
      findMany: jest.fn(async (args: Row = {}) =>
        store.purchaseOrders.filter((p) => matches(p, args.where)).map((p) => project(p, args.select)),
      ),
    },
    logShipment: {
      findUnique: jest.fn(async (args: Row = {}) => store.shipments.find((s) => matches(s, args.where)) ?? null),
      findFirst: jest.fn(async (args: Row = {}) => {
        const shipment = store.shipments.find((s) => matches(s, args.where));
        return shipment ? project(shipment, args.select) : null;
      }),
      findMany: jest.fn(async (args: Row = {}) =>
        store.shipments.filter((s) => matches(s, args.where)).map((s) => project(s, args.select)),
      ),
    },
    salesOrder: {
      findFirst: jest.fn(async (args: Row = {}) => store.salesOrders.find((o) => matches(o, args.where)) ?? null),
      update: jest.fn(async () => ({})),
    },
    landedCostEntry: {
      findMany: jest.fn(async (args: Row = {}) =>
        store.entryRows.filter((e) => matches(e, args.where)).map((e) => project(e, args.select)),
      ),
      upsert: jest.fn(async () => ({})),
      delete: jest.fn(async () => ({})),
    },
  };
  const service = new LandedCostService(prisma as never, { getTenantId: () => tenant.id } as never);

  const addPo = (po: Row) => {
    const row = { id: 'po-1', tenantId: TENANT, linkedOrderNo: null, linesJson: [] as Row[], ...po };
    store.purchaseOrders.push(row);
    return row;
  };
  const addShipment = (shipment: Row) => {
    const row = { id: 'shp-1', tenantId: TENANT, linkedSalesOrderNo: null, loadsJson: [] as Row[], ...shipment };
    store.shipments.push(row);
    return row;
  };
  const addOrder = (order: Row) => {
    const row = {
      id: 'so-1',
      tenantId: TENANT,
      orderNo: 'SO-1',
      origin: 'direct',
      status: 'confirmed',
      totalAmount: 'USD 1,000.00',
      linesJson: [],
      linkedQuotationJson: null,
      ...order,
    };
    store.salesOrders.push(row);
    return row;
  };
  return { service, prisma, store, tenant, addPo, addShipment, addOrder };
}

type Harness = ReturnType<typeof makeHarness>;

function request(overrides: Partial<CreateLandedCostEntryRequest> = {}): CreateLandedCostEntryRequest {
  return {
    linkedEntityType: 'purchase_order',
    linkedEntityId: 'po-1',
    linkedEntityNo: 'PO-001',
    costType: 'freight',
    description: 'Sea freight',
    amount: '100',
    currencyCode: 'USD',
    distributionMethod: 'equal',
    ...overrides,
  };
}

const lastUpsert = (h: Harness) => h.prisma.landedCostEntry.upsert.mock.calls.at(-1)![0];

/* ------------------------------------------------------------------ */

describe('landed cost, reading stored entries', () => {
  const connect = (h: Harness, rows: Row[]) => {
    h.prisma.connectionEnabled = true;
    h.prisma.connectIfConfigured.mockResolvedValue(true);
    h.store.entryRows.push(...rows);
  };
  const base = {
    id: 'stored-1',
    linkedEntityType: 'purchase_order',
    linkedEntityId: 'po-1',
    linkedEntityNo: 'PO-001',
    costType: 'freight',
    description: 'Sea freight',
    currencyCode: 'USD',
    distributionMethod: 'equal',
    createdBy: 'buyer@example.com',
  };

  it('fills safe defaults for the fields an old row does not have', async () => {
    const h = makeHarness();
    connect(h, [{ ...base, createdAt: '2026-01-01T00:00:00.000Z' }]);
    await h.service.onModuleInit();
    h.prisma.landedCostEntry.findMany.mockImplementation(async () => [
      { ...base, createdAt: '2026-01-01T00:00:00.000Z' },
    ]);

    const [entry] = await h.service.getEntriesForEntity('purchase_order', 'po-1');

    expect(entry).toEqual({
      ...base,
      tenantId: 'default',
      amount: '0',
      distributionMethodActual: null,
      distributionWarning: null,
      distributedJson: null,
      notes: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      baseCurrencyCode: 'ILS',
      baseAmount: null,
      fxRate: null,
      fxRateDate: null,
      fxRateSource: null,
      status: 'active',
      revision: 1,
      allocations: [],
    });
  });

  it('keeps every stored value and turns decimals and dates into strings', async () => {
    const h = makeHarness();
    const distributed = [{ lineNo: 1, productName: 'A', quantity: 1, costShare: '12.3000', costPerUnit: '12.3000' }];
    connect(h, [
      {
        ...base,
        tenantId: TENANT,
        amount: D('12.30'),
        distributionMethodActual: 'by_weight',
        distributionWarning: 'fell back',
        distributedJson: distributed,
        notes: 'note',
        createdAt: new Date('2026-01-01T10:20:30.000Z'),
        baseCurrencyCode: 'EUR',
        baseAmount: D('44.10'),
        fxRate: D('3.6'),
        fxRateDate: new Date('2026-01-02T00:00:00.000Z'),
        fxRateSource: 'central-bank',
        status: 'voided',
        revision: 3,
        allocations: [
          {
            id: 'a-1',
            lineKey: 'purchase_order_line:l1',
            lineNo: 1,
            productName: 'A',
            quantity: D(2),
            allocationBasis: 'by_weight',
            allocationRatio: D('0.5'),
            amount: D('6.15'),
            currencyCode: 'USD',
            baseAmount: D('22.05'),
            baseCurrencyCode: 'ILS',
            salesOrderId: 'so-1',
            purchaseOrderId: 'po-1',
            purchaseOrderLineId: 'l1',
            sourceSalesOrderLineId: 'sol-1',
            productId: 'p-1',
          },
          { id: 'a-2', lineKey: 'k2', lineNo: 2, productName: 'B', quantity: D(1), allocationBasis: 'by_weight', allocationRatio: D('0.5'), amount: D('6.1'), currencyCode: 'USD', baseAmount: null, baseCurrencyCode: 'ILS', salesOrderId: null, purchaseOrderId: null, purchaseOrderLineId: null, sourceSalesOrderLineId: null, productId: null },
        ],
      },
      { ...base, id: 'stored-2', tenantId: TENANT, amount: D(1), createdAt: new Date(), fxRateDate: '2026-02-03' },
    ]);
    await h.service.onModuleInit();

    const [entry, second] = await h.service.getEntriesForEntity('purchase_order', 'po-1');

    expect(entry).toMatchObject({
      tenantId: TENANT,
      amount: '12.3',
      distributionMethodActual: 'by_weight',
      distributionWarning: 'fell back',
      distributedJson: distributed,
      notes: 'note',
      createdAt: '2026-01-01T10:20:30.000Z',
      baseCurrencyCode: 'EUR',
      baseAmount: '44.1',
      fxRate: '3.6',
      fxRateDate: '2026-01-02',
      fxRateSource: 'central-bank',
      status: 'voided',
      revision: 3,
    });
    expect(entry!.allocations).toEqual([
      {
        id: 'a-1',
        lineKey: 'purchase_order_line:l1',
        lineNo: 1,
        productName: 'A',
        quantity: '2',
        allocationBasis: 'by_weight',
        allocationRatio: '0.5',
        amount: '6.15',
        currencyCode: 'USD',
        baseAmount: '22.05',
        baseCurrencyCode: 'ILS',
        salesOrderId: 'so-1',
        purchaseOrderId: 'po-1',
        purchaseOrderLineId: 'l1',
        sourceSalesOrderLineId: 'sol-1',
        productId: 'p-1',
      },
      expect.objectContaining({ id: 'a-2', amount: '6.10', baseAmount: null }),
    ]);
    expect(second!.fxRateDate).toBe('2026-02-03');
  });

  it('starts empty instead of failing when the database cannot be read', async () => {
    const h = makeHarness();
    connect(h, []);
    h.prisma.landedCostEntry.findMany.mockRejectedValue(new Error('db down'));
    await expect(h.service.onModuleInit()).resolves.toBeUndefined();
    await expect(h.service.getEntriesForEntity('purchase_order', 'po-1')).resolves.toEqual([]);
  });

  it('reads the database once per tenant and again when the tenant changes', async () => {
    const h = makeHarness();
    connect(h, [
      { ...base, tenantId: TENANT, amount: D(1), createdAt: new Date() },
      { ...base, id: 'b-1', tenantId: OTHER_TENANT, amount: D(2), createdAt: new Date() },
    ]);

    const first = await h.service.getEntriesForEntity('purchase_order', 'po-1');
    await h.service.getEntriesForEntity('purchase_order', 'po-1');
    expect(h.prisma.landedCostEntry.findMany).toHaveBeenCalledTimes(1);
    expect(first.map((e) => e.id)).toEqual(['stored-1']);

    h.tenant.id = OTHER_TENANT;
    const second = await h.service.getEntriesForEntity('purchase_order', 'po-1');
    expect(h.prisma.landedCostEntry.findMany).toHaveBeenCalledTimes(2);
    expect(h.prisma.landedCostEntry.findMany.mock.calls[1]![0].where).toEqual({ tenantId: OTHER_TENANT });
    expect(second.map((e) => e.id)).toEqual(['b-1']);
  });

  it('never reads the database without a connection', async () => {
    const h = makeHarness();
    await h.service.getEntriesForEntity('purchase_order', 'po-1');
    h.tenant.id = OTHER_TENANT;
    await h.service.getEntriesForEntity('purchase_order', 'po-1');
    expect(h.prisma.landedCostEntry.findMany).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ */

describe('landed cost, reading document lines (in-memory mode)', () => {
  it('looks the purchase order up by its id', async () => {
    const h = makeHarness();
    h.addPo({ id: 'decoy', linesJson: [{ quantity: 1 }, { quantity: 1 }, { quantity: 1 }] });
    h.addPo({ linesJson: [{ quantity: 1 }, { quantity: 1 }] });
    const entry = await h.service.addEntry(request(), actor);
    expect(entry.distributedJson).toHaveLength(2);
  });

  it('looks the shipment up by its id', async () => {
    const h = makeHarness();
    h.addShipment({ id: 'decoy', loadsJson: [{ quantity: 1 }, { quantity: 1 }, { quantity: 1 }] });
    h.addShipment({ loadsJson: [{ quantity: 1 }, { quantity: 1 }] });
    const entry = await h.service.addEntry(request({ linkedEntityType: 'shipment', linkedEntityId: 'shp-1' }), actor);
    expect(entry.distributedJson).toHaveLength(2);
  });

  it('keeps the line numbers and names of the purchase order, numbering and naming missing ones by position', async () => {
    const h = makeHarness();
    h.addPo({ linesJson: [{ lineNo: 10, productName: 'Drill', quantity: 2 }, {}] });
    const entry = await h.service.addEntry(request({ amount: '30' }), actor);
    expect(entry.distributedJson).toEqual([
      { lineNo: 10, productName: 'Drill', quantity: 2, costShare: '15.0000', costPerUnit: '7.5000' },
      { lineNo: 2, productName: 'Line 2', quantity: 1, costShare: '15.0000', costPerUnit: '15.0000' },
    ]);
  });

  it('keeps the line numbers and names of shipment loads, numbering and naming missing ones by position', async () => {
    const h = makeHarness();
    h.addShipment({ loadsJson: [{ lineNo: 7, productName: 'Pallet', quantity: 1 }, {}] });
    const entry = await h.service.addEntry(request({ linkedEntityType: 'shipment', linkedEntityId: 'shp-1' }), actor);
    expect(entry.distributedJson?.map((l) => [l.lineNo, l.productName, l.quantity])).toEqual([
      [7, 'Pallet', 1],
      [2, 'Load 2', 1],
    ]);
  });

  it('shows a zero purchase price for a line without one', async () => {
    const h = makeHarness();
    h.addPo({ linesJson: [{ quantity: 1 }] });
    await h.service.addEntry(request(), actor);
    const summary = await h.service.getLandedCostSummary('purchase_order', 'po-1');
    expect(summary.perLineSummary[0]!.poUnitPrice).toBe('0');
  });

  it('reads no lines for a document type it does not know', async () => {
    const h = makeHarness();
    h.addShipment({ id: 'x-1', loadsJson: [{ quantity: 1 }] });
    h.addPo({ id: 'x-1', linesJson: [{ quantity: 1 }] });
    const entry = await h.service.addEntry(request({ linkedEntityType: 'invoice' as never, linkedEntityId: 'x-1' }), actor);
    expect(entry.distributedJson).toBeNull();
  });

  it('stores the notes given and no notes otherwise', async () => {
    const h = makeHarness();
    expect((await h.service.addEntry(request({ notes: 'by sea' }), actor)).notes).toBe('by sea');
    expect((await h.service.addEntry(request(), actor)).notes).toBeNull();
  });
});

/* ------------------------------------------------------------------ */

describe('landed cost, in-memory summary edge cases', () => {
  it('ignores an entry that was saved without a distribution once the lines are known', async () => {
    const h = makeHarness();
    await h.service.addEntry(request({ amount: '50' }), actor); // no PO yet
    h.addPo({ linesJson: [{ quantity: 2, unitCost: '10' }] });
    await h.service.addEntry(request({ amount: '20' }), actor);

    const summary = await h.service.getLandedCostSummary('purchase_order', 'po-1');

    expect(summary.totalLandedCost).toBe('70.00');
    expect(summary.perLineSummary).toEqual([
      { lineNo: 1, productName: 'Line 1', poUnitPrice: '10', landedCostAdded: '10.0000', totalLandedCostPerUnit: '20.0000' },
    ]);
  });

  it('shows nothing added for a line that an entry did not cover', async () => {
    const h = makeHarness();
    const po = h.addPo({ linesJson: [{ quantity: 1, unitCost: '5' }] });
    await h.service.addEntry(request({ amount: '8' }), actor);
    po.linesJson = [...po.linesJson, { quantity: 1, unitCost: '7' }];

    const summary = await h.service.getLandedCostSummary('purchase_order', 'po-1');

    expect(summary.perLineSummary.map((l) => [l.lineNo, l.landedCostAdded, l.totalLandedCostPerUnit])).toEqual([
      [1, '8.0000', '13.0000'],
      [2, '0.0000', '7.0000'],
    ]);
  });

  it('gives no per-line figures, and does not fail, when the lines cannot be read', async () => {
    const h = makeHarness();
    h.addPo({ linesJson: [{ quantity: 1 }] });
    await h.service.addEntry(request(), actor);
    h.prisma.procPurchaseOrder.findUnique.mockRejectedValue(new Error('db down'));
    const summary = await h.service.getLandedCostSummary('purchase_order', 'po-1');
    expect(summary.perLineSummary).toEqual([]);
    expect(summary.totalLandedCost).toBe('100.00');
  });

  it('has no warnings for entries distributed as requested', async () => {
    const h = makeHarness();
    h.addPo({ linesJson: [{ quantity: 1, unitCost: '10' }, { quantity: 1, unitCost: '30' }] });
    await h.service.addEntry(request(), actor);
    await h.service.addEntry(request({ distributionMethod: 'by_value' }), actor);
    const summary = await h.service.getLandedCostSummary('purchase_order', 'po-1');
    expect(summary.distributionWarnings).toEqual([]);
  });

  it('does not warn about a by-weight entry when some lines carry a weight', async () => {
    const h = makeHarness();
    h.addPo({ linesJson: [{ quantity: 1, weightKg: 4 }, { quantity: 1 }] });
    const entry = await h.service.addEntry(request({ distributionMethod: 'by_weight' }), actor);
    expect(entry.distributedJson?.map((l) => l.costShare)).toEqual(['100.0000', '0.0000']);
    const summary = await h.service.getLandedCostSummary('purchase_order', 'po-1');
    expect(summary.distributionWarnings).toEqual([]);
  });

  it('keeps the saved weighted split when weights disappear later', async () => {
    const h = makeHarness();
    const po = h.addPo({ linesJson: [{ quantity: 1, weightKg: 3 }, { quantity: 1, weightKg: 1 }] });
    await h.service.addEntry(request({ amount: '100', distributionMethod: 'by_weight' }), actor);
    po.linesJson = [{ quantity: 1 }, { quantity: 1 }];
    const summary = await h.service.getLandedCostSummary('purchase_order', 'po-1');
    expect(summary.distributionWarnings).toEqual([]);
    expect(summary.perLineSummary.map((line) => line.landedCostAdded)).toEqual(['75.0000', '25.0000']);
  });

  it('does not warn about a by-weight entry while the document lines are unknown', async () => {
    const h = makeHarness();
    await h.service.addEntry(request({ distributionMethod: 'by_weight' }), actor);
    const summary = await h.service.getLandedCostSummary('purchase_order', 'po-1');
    expect(summary.distributionWarnings).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */

describe('landed cost, in-memory delete redistributes the other entries of the document', () => {
  it('recomputes and saves the remaining entries over the current lines', async () => {
    const h = makeHarness();
    const po = h.addPo({ linesJson: [{ quantity: 1 }, { quantity: 1 }] });
    const keep = await h.service.addEntry(request({ amount: '30' }), actor);
    const doomed = await h.service.addEntry(request({ amount: '10' }), actor);
    po.linesJson = [{ quantity: 1 }, { quantity: 1 }, { quantity: 1 }];
    h.prisma.landedCostEntry.upsert.mockClear();

    await h.service.deleteEntry(doomed.id, actor);

    const [stored] = await h.service.getEntriesForEntity('purchase_order', 'po-1');
    expect(stored!.id).toBe(keep.id);
    expect(stored!.distributedJson?.map((l) => l.costShare)).toEqual(['10.0000', '10.0000', '10.0000']);
    expect(h.prisma.landedCostEntry.upsert).toHaveBeenCalledTimes(1);
    expect(lastUpsert(h).where).toEqual({ id: keep.id });
    expect(lastUpsert(h).update.distributedJson).toHaveLength(3);
  });

  it('leaves the remaining entries alone when the lines can no longer be read', async () => {
    const h = makeHarness();
    h.addPo({ linesJson: [{ quantity: 1 }, { quantity: 1 }] });
    await h.service.addEntry(request({ amount: '30' }), actor);
    const doomed = await h.service.addEntry(request({ amount: '10' }), actor);
    h.store.purchaseOrders.length = 0;
    h.prisma.landedCostEntry.upsert.mockClear();

    await h.service.deleteEntry(doomed.id, actor);

    const [stored] = await h.service.getEntriesForEntity('purchase_order', 'po-1');
    expect(stored!.distributedJson?.map((l) => l.costShare)).toEqual(['15.0000', '15.0000']);
    expect(h.prisma.landedCostEntry.upsert).not.toHaveBeenCalled();
  });

  it('does not touch entries of other documents', async () => {
    const h = makeHarness();
    h.addPo({ linesJson: [{ quantity: 1 }] });
    await h.service.addEntry(request({ linkedEntityId: 'po-2' }), actor);
    const doomed = await h.service.addEntry(request(), actor);
    h.prisma.landedCostEntry.upsert.mockClear();
    h.prisma.procPurchaseOrder.findUnique.mockClear();
    await h.service.deleteEntry(doomed.id, actor);
    expect(h.prisma.landedCostEntry.upsert).not.toHaveBeenCalled();
    expect(h.prisma.procPurchaseOrder.findUnique).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ */

describe('landed cost, what the in-memory mode saves', () => {
  it('saves the whole entry on create and the changeable fields on update', async () => {
    const h = makeHarness();
    h.addPo({ linesJson: [{ quantity: 1 }, { quantity: 1 }] });
    const entry = await h.service.addEntry(
      request({ distributionMethod: 'by_weight', notes: 'note', amount: '20' }),
      actor,
    );
    const call = lastUpsert(h);
    expect(call.where).toEqual({ id: entry.id });
    expect(call.create).toEqual({
      id: entry.id,
      tenantId: TENANT,
      linkedEntityType: 'purchase_order',
      linkedEntityId: 'po-1',
      linkedEntityNo: 'PO-001',
      costType: 'freight',
      description: 'Sea freight',
      amount: '20',
      currencyCode: 'USD',
      distributionMethod: 'by_weight',
      distributionMethodActual: 'equal',
      distributionWarning: entry.distributionWarning,
      distributedJson: entry.distributedJson,
      notes: 'note',
      createdBy: 'buyer@example.com',
    });
    expect(call.update).toEqual({
      distributionMethodActual: 'equal',
      distributionWarning: entry.distributionWarning,
      distributedJson: entry.distributedJson,
      notes: 'note',
    });
    expect(entry.distributionWarning).toEqual(expect.any(String));
  });

  it('leaves optional fields out rather than writing nulls', async () => {
    const h = makeHarness();
    await h.service.addEntry(request(), actor);
    const call = lastUpsert(h);
    for (const field of ['distributionMethodActual', 'distributionWarning', 'distributedJson', 'notes']) {
      expect(call.create[field]).toBeUndefined();
      expect(call.update[field]).toBeUndefined();
    }
  });
});

/* ------------------------------------------------------------------ */

describe('landed cost, margin refresh after an in-memory change', () => {
  it('refreshes the margins of the sales order linked to the purchase order', async () => {
    const h = makeHarness();
    h.addOrder({ totalAmount: 'USD 1000', linesJson: [{ qty: 1, unitCostPrice: '400' }] });
    h.addPo({ linkedOrderNo: 'SO-1', linesJson: [{ quantity: 1 }] });
    h.store.entryRows.push({ tenantId: TENANT, linkedEntityType: 'purchase_order', linkedEntityId: 'po-1', amount: '100' });

    await h.service.addEntry(request(), actor);

    expect(h.prisma.procPurchaseOrder.findFirst).toHaveBeenCalledWith({
      where: { id: 'po-1', tenantId: TENANT },
      select: { linkedOrderNo: true },
    });
    expect(h.prisma.salesOrder.update).toHaveBeenCalledWith({
      where: { id: 'so-1' },
      data: { plannedMarginPct: 60, actualMarginPct: 50 },
    });
  });

  it('refreshes the margins of the sales order linked to the shipment', async () => {
    const h = makeHarness();
    h.addOrder({ totalAmount: 'USD 1000', linesJson: [{ qty: 1, unitCostPrice: '400' }] });
    h.addShipment({ linkedSalesOrderNo: 'SO-1', loadsJson: [{ quantity: 1 }] });
    h.store.entryRows.push({ tenantId: TENANT, linkedEntityType: 'shipment', linkedEntityId: 'shp-1', amount: '200' });

    await h.service.addEntry(request({ linkedEntityType: 'shipment', linkedEntityId: 'shp-1' }), actor);

    expect(h.prisma.logShipment.findFirst).toHaveBeenCalledWith({
      where: { id: 'shp-1', tenantId: TENANT },
      select: { linkedSalesOrderNo: true },
    });
    expect(h.prisma.procPurchaseOrder.findFirst).not.toHaveBeenCalled();
    expect(h.prisma.salesOrder.update).toHaveBeenCalledWith({
      where: { id: 'so-1' },
      data: { plannedMarginPct: 60, actualMarginPct: 40 },
    });
  });

  it('refreshes the margins again after a delete', async () => {
    const h = makeHarness();
    h.addOrder({});
    h.addPo({ linkedOrderNo: 'SO-1' });
    const entry = await h.service.addEntry(request(), actor);
    h.prisma.salesOrder.update.mockClear();
    await h.service.deleteEntry(entry.id, actor);
    expect(h.prisma.salesOrder.update).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the purchase order belongs to another tenant', { tenantId: OTHER_TENANT, linkedOrderNo: 'SO-1' }],
    ['the purchase order is not linked to a sales order', { linkedOrderNo: null }],
  ])('refreshes nothing when %s', async (_label, po) => {
    const h = makeHarness();
    h.addOrder({});
    h.addPo(po);
    await h.service.addEntry(request(), actor);
    expect(h.prisma.salesOrder.findFirst).not.toHaveBeenCalled();
    expect(h.prisma.salesOrder.update).not.toHaveBeenCalled();
  });

  it("refreshes nothing for another tenant's shipment", async () => {
    const h = makeHarness();
    h.addOrder({});
    h.addShipment({ tenantId: OTHER_TENANT, linkedSalesOrderNo: 'SO-1' });
    await h.service.addEntry(request({ linkedEntityType: 'shipment', linkedEntityId: 'shp-1' }), actor);
    expect(h.prisma.salesOrder.update).not.toHaveBeenCalled();
  });

  it('keeps the entry when the margin refresh fails', async () => {
    const h = makeHarness();
    h.addPo({ linkedOrderNo: 'SO-1' });
    h.prisma.salesOrder.findFirst.mockRejectedValue(new Error('db down'));
    const entry = await h.service.addEntry(request(), actor);
    await expect(h.service.getEntriesForEntity('purchase_order', 'po-1')).resolves.toEqual([entry]);
  });
});

/* ------------------------------------------------------------------ */

describe('landed cost, legacy margin calculation (no margin snapshot table)', () => {
  /** Revenue 1000; cost 2*100 + 3*50 + 1*10 = 360; landed 40 (PO) + 60 (shipment) = 100. */
  function scenario(order: Row = {}) {
    const h = makeHarness();
    h.addOrder({
      linesJson: [
        { qty: 2, unitCostPrice: 'USD 100.00' },
        { quantity: 3, costPrice: '50' },
        { qty: 0, unitCostPrice: '10' }, // a missing or zero quantity counts as one
        { note: 'no cost' },
      ],
      ...order,
    });
    h.addPo({ id: 'po-a', linkedOrderNo: 'SO-1' });
    h.addPo({ id: 'po-other', linkedOrderNo: 'SO-2' });
    h.addPo({ id: 'po-foreign', tenantId: OTHER_TENANT, linkedOrderNo: 'SO-1' });
    h.addShipment({ id: 'shp-a', linkedSalesOrderNo: 'SO-1' });
    h.addShipment({ id: 'shp-other', linkedSalesOrderNo: 'SO-2' });
    h.store.entryRows.push(
      { tenantId: TENANT, linkedEntityType: 'purchase_order', linkedEntityId: 'po-a', amount: '40' },
      { tenantId: TENANT, linkedEntityType: 'shipment', linkedEntityId: 'shp-a', amount: D('60') },
      { tenantId: TENANT, linkedEntityType: 'purchase_order', linkedEntityId: 'po-a', amount: 'not a number' },
      { tenantId: TENANT, linkedEntityType: 'shipment', linkedEntityId: 'po-a', amount: '1000' },
      { tenantId: TENANT, linkedEntityType: 'purchase_order', linkedEntityId: 'shp-a', amount: '1000' },
      { tenantId: TENANT, linkedEntityType: 'purchase_order', linkedEntityId: 'po-other', amount: '1000' },
      { tenantId: TENANT, linkedEntityType: 'shipment', linkedEntityId: 'shp-other', amount: '1000' },
      { tenantId: OTHER_TENANT, linkedEntityType: 'purchase_order', linkedEntityId: 'po-a', amount: '1000' },
    );
    return h;
  }

  it('computes revenue, cost, landed cost and planned and actual margin', async () => {
    const h = scenario();
    await expect(h.service.computeActualMargin('so-1')).resolves.toEqual({
      plannedMarginPct: 64,
      actualMarginPct: 54,
      totalRevenue: 1000,
      totalCost: 360,
      totalLandedCost: 100,
    });
  });

  it('only collects documents of the active tenant', async () => {
    const h = scenario();
    await h.service.computeActualMargin('so-1');
    expect(h.prisma.procPurchaseOrder.findMany).toHaveBeenCalledWith({
      where: { tenantId: TENANT, linkedOrderNo: 'SO-1' },
      select: { id: true },
    });
    expect(h.prisma.logShipment.findMany).toHaveBeenCalledWith({
      where: { tenantId: TENANT, linkedSalesOrderNo: 'SO-1' },
      select: { id: true },
    });
  });

  it.each([
    ['a number', { marginPct: 30 }, 30],
    ['text', { marginPct: '30.5' }, 30.5],
    ['zero', { marginPct: 0 }, 0],
  ])('takes the planned margin from the quotation when it gives one as %s', async (_label, quotation, expected) => {
    const h = scenario({ linkedQuotationJson: quotation });
    expect((await h.service.computeActualMargin('so-1')).plannedMarginPct).toBe(expected);
  });

  it('computes the planned margin when the quotation has none', async () => {
    const h = scenario({ linkedQuotationJson: { marginPct: null } });
    expect((await h.service.computeActualMargin('so-1')).plannedMarginPct).toBe(64);
  });

  it('has no margins without revenue', async () => {
    const h = scenario({ totalAmount: 'USD 0' });
    await expect(h.service.computeActualMargin('so-1')).resolves.toMatchObject({
      plannedMarginPct: null,
      actualMarginPct: null,
      totalRevenue: 0,
      totalCost: 360,
    });
  });

  it('has no planned margin without a known cost, but still an actual margin', async () => {
    const h = scenario({ linesJson: [] });
    await expect(h.service.computeActualMargin('so-1')).resolves.toMatchObject({
      plannedMarginPct: null,
      actualMarginPct: 90,
      totalCost: 0,
    });
  });

  it.each([
    ['missing', null],
    ['historical', { status: 'historical_executed' }],
    ['of another tenant', { tenantId: OTHER_TENANT }],
  ])('returns no margin for a sales order that is %s', async (_label, extra) => {
    const h = makeHarness();
    if (extra) h.addOrder(extra);
    await expect(h.service.computeActualMargin('so-1')).resolves.toEqual({
      plannedMarginPct: null,
      actualMarginPct: null,
      totalRevenue: 0,
      totalCost: 0,
      totalLandedCost: 0,
    });
  });

  it('returns no margin rather than failing when the database fails', async () => {
    const h = scenario();
    h.prisma.landedCostEntry.findMany.mockRejectedValue(new Error('db down'));
    await expect(h.service.computeActualMargin('so-1')).resolves.toEqual({
      plannedMarginPct: null,
      actualMarginPct: null,
      totalRevenue: 0,
      totalCost: 0,
      totalLandedCost: 0,
    });
  });

  it('is used when the database is connected but has no margin snapshot table', async () => {
    const h = scenario();
    h.prisma.connectionEnabled = true;
    await expect(h.service.computeActualMargin('so-1')).resolves.toMatchObject({ actualMarginPct: 54 });
    h.prisma.finMarginSnapshot = { findFirst: 'not a function' };
    await expect(h.service.computeActualMargin('so-1')).resolves.toMatchObject({ actualMarginPct: 54 });
  });

  it('refreshOrderMargins writes the computed margins onto the order', async () => {
    const h = scenario();
    await h.service.refreshOrderMargins('SO-1');
    expect(h.prisma.salesOrder.findFirst).toHaveBeenCalledWith({ where: { orderNo: 'SO-1', tenantId: TENANT } });
    expect(h.prisma.salesOrder.update).toHaveBeenCalledWith({
      where: { id: 'so-1' },
      data: { plannedMarginPct: 64, actualMarginPct: 54 },
    });
  });

  it.each([
    ['missing', 'SO-404'],
    ['historical', 'SO-1'],
  ])('refreshOrderMargins leaves a %s order alone', async (_label, orderNo) => {
    const h = scenario({ origin: 'external_history' });
    await h.service.refreshOrderMargins(orderNo);
    expect(h.prisma.salesOrder.update).not.toHaveBeenCalled();
  });

  it('refreshOrderMargins swallows a failed write', async () => {
    const h = scenario();
    h.prisma.salesOrder.update.mockRejectedValue(new Error('db down'));
    await expect(h.service.refreshOrderMargins('SO-1')).resolves.toBeUndefined();
  });
});

/* ------------------------------------------------------------------ */
/* Regression cases for small amounts and zero quantities         */
/* ------------------------------------------------------------------ */

describe('landed cost, in-memory distribution: suspected product bugs', () => {
  // SUSPECTED BUG (landed-cost.service.ts:353-359, same at 380-386 for by_weight):
  // every line is rounded to the nearest cent and the whole drift is pushed onto
  // the last line. 0.03 over five equal lines rounds each to 0.01 (0.05 in total)
  // and leaves the last line with -0.01. Expected: no line ever gets a negative
  // share; the shares still add up to the amount (largest remainder, as the
  // database path does).
  it('never gives a line a negative share when splitting by value', async () => {
    const h = makeHarness();
    h.addPo({ linesJson: Array.from({ length: 5 }, () => ({ quantity: 1, unitCost: '10' })) });
    const entry = await h.service.addEntry(request({ amount: '0.03', distributionMethod: 'by_value' }), actor);
    const shares = entry.distributedJson!.map((l) => Math.round(parseFloat(l.costShare) * 100));
    expect(shares.reduce((a, b) => a + b, 0)).toBe(3);
    expect(Math.min(...shares)).toBeGreaterThanOrEqual(0);
  });

  it('never gives a line a negative share when splitting by weight', async () => {
    const h = makeHarness();
    h.addPo({ linesJson: Array.from({ length: 5 }, () => ({ quantity: 1, weightKg: 2 })) });
    const entry = await h.service.addEntry(request({ amount: '0.03', distributionMethod: 'by_weight' }), actor);
    const shares = entry.distributedJson!.map((l) => Math.round(parseFloat(l.costShare) * 100));
    expect(Math.min(...shares)).toBeGreaterThanOrEqual(0);
  });

  // SUSPECTED BUG (landed-cost.service.ts:362, 389, 404): the cost per unit is
  // share / quantity with no zero check, so a line with quantity 0 shows
  // "Infinity" (and the summary then shows "Infinity" too). Expected: a number,
  // "0.0000" like the database path (line 816).
  it('shows a numeric cost per unit for a line with quantity 0', async () => {
    const h = makeHarness();
    h.addPo({ linesJson: [{ quantity: 0 }, { quantity: 1 }] });
    const entry = await h.service.addEntry(request({ amount: '10' }), actor);
    expect(entry.distributedJson!.map((l) => l.costPerUnit)).toEqual(['0.0000', '5.0000']);
  });
});
