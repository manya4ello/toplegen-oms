/**
 * LandedCostService, database-backed mode, against an in-memory fake of the
 * Prisma tables it touches (no PostgreSQL needed).
 *
 * Covers what landed-cost.pg.spec.ts checks on a real database, so that the
 * rules are also guarded where no database runs: input validation, parent
 * checks, distribution by largest remainder in the cost currency and in the
 * base currency, FX, what is written, idempotency, voiding, the durable
 * summary and the margin snapshot.
 */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { stableStringify } from '../common/idempotency.service';
import { LandedCostService } from './landed-cost.service';
import type { CreateLandedCostEntryRequest } from './landed-cost.types';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;

const D = (value: string | number) => new Prisma.Decimal(value);
const TENANT = 'tenant-a';
const OTHER_TENANT = 'tenant-b';
const TODAY = '2026-03-15';
const ACTOR_ID = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
const OTHER_ACTOR_ID = '7a1b2c3d-4e5f-4a6b-9c7d-8e9f0a1b2c3d';
const KEY = 'test-operation-1';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const actor = {
  id: ACTOR_ID,
  tenantId: TENANT,
  login: 'buyer@example.com',
  displayName: 'Buyer',
  roles: [],
  permissions: [],
} as AuthUser;

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

/* ------------------------------------------------------------------ */
/* Fake database                                                      */
/* ------------------------------------------------------------------ */

function isPlainObject(value: unknown): value is Row {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !Prisma.Decimal.isDecimal(value)
  );
}

function matches(row: Row, where: Row | undefined, resolve?: (row: Row, key: string) => unknown): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, condition]) => {
    if (key === 'OR') return (condition as Row[]).some((c) => matches(row, c, resolve));
    const value = key in row ? row[key] : resolve?.(row, key);
    if (isPlainObject(condition)) {
      if ('in' in condition) return (condition.in as unknown[]).includes(value);
      if ('not' in condition) return value !== condition.not;
      if (!isPlainObject(value)) return false;
      return matches(value, condition, resolve);
    }
    return value === condition;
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

interface PoLineFixture {
  id: string;
  quantity: string | number;
  lineTotal?: string | number;
  unitCost?: string | number;
  weightKg?: unknown;
  evidence?: unknown;
  description?: string;
  createdAt?: Date;
  productId?: string | null;
  sourceSalesOrderLineId?: string | null;
}

function makeDb(options: { currencies?: boolean; audit?: boolean } = {}) {
  const db = {
    purchaseOrders: [] as Row[],
    purchaseOrderLines: [] as Row[],
    shipments: [] as Row[],
    salesOrders: [] as Row[],
    entries: [] as Row[],
    allocations: [] as Row[],
    snapshots: [] as Row[],
    balanceEvents: [] as Row[],
    locks: [] as string[],
    txOptions: [] as Row[],
  };
  const rates: Record<string, string> = {};
  let clock = 0;

  const resolveAllocation = (row: Row, key: string) =>
    key === 'landedCostEntry' ? db.entries.find((e) => e.id === row.landedCostEntryId) : undefined;
  const allocationsOf = (entryId: string, include: Row | undefined) => {
    const rows = db.allocations.filter((a) => a.landedCostEntryId === entryId);
    return include?.allocations?.orderBy ? [...rows].sort((a, b) => a.lineNo - b.lineNo) : rows;
  };
  const withAllocations = (entry: Row, include: Row | undefined) =>
    include?.allocations ? { ...entry, allocations: allocationsOf(entry.id, include) } : { ...entry };
  const sortByCreatedAt = (rows: Row[]) =>
    [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

  const prisma: Row = {
    connectionEnabled: true,
    connectIfConfigured: jest.fn(async () => true),
    $transaction: jest.fn(async (handler: (tx: unknown) => unknown, txOptions: Row) => {
      db.txOptions.push(txOptions);
      return handler(prisma);
    }),
    $executeRaw: jest.fn(async (sql: Prisma.Sql) => {
      db.locks.push(String(sql.values[0]));
      return 1;
    }),
    landedCostEntry: {
      findMany: jest.fn(async ({ where, include, orderBy }: Row = {}) => {
        const rows = db.entries.filter((e) => matches(e, where));
        return (orderBy?.createdAt ? sortByCreatedAt(rows) : rows).map((e) => withAllocations(e, include));
      }),
      findFirst: jest.fn(async ({ where, include }: Row = {}) => {
        const entry = db.entries.find((e) => matches(e, where));
        return entry ? withAllocations(entry, include) : null;
      }),
      create: jest.fn(async ({ data }: Row) => {
        clock += 1;
        const row = { createdAt: new Date(Date.UTC(2026, 2, 15, 0, 0, clock)), ...data };
        db.entries.push(row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: Row) => {
        const row = db.entries.find((e) => matches(e, where));
        if (!row) throw new Error('row not found');
        for (const [key, value] of Object.entries(data)) {
          row[key] = isPlainObject(value) && 'increment' in value ? row[key] + value.increment : value;
        }
        return row;
      }),
      upsert: jest.fn(),
      delete: jest.fn(),
    },
    landedCostAllocation: {
      createMany: jest.fn(async ({ data }: Row) => {
        db.allocations.push(...data);
        return { count: data.length };
      }),
      findMany: jest.fn(async ({ where, select, distinct }: Row = {}) => {
        let rows = db.allocations.filter((a) => matches(a, where, resolveAllocation));
        if (distinct) {
          const seen = new Set<string>();
          rows = rows.filter((row) => {
            const key = (distinct as string[]).map((field) => String(row[field])).join('|');
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          });
        }
        return rows.map((row) => project(row, select));
      }),
    },
    procPurchaseOrder: {
      findFirst: jest.fn(async ({ where, include }: Row = {}) => {
        const po = db.purchaseOrders.find((p) => matches(p, where));
        if (!po) return null;
        const lines = include?.lines?.orderBy?.createdAt ? sortByCreatedAt(po.lines) : po.lines;
        return { ...po, lines };
      }),
    },
    procPurchaseOrderLine: {
      findMany: jest.fn(async ({ where }: Row = {}) => db.purchaseOrderLines.filter((l) => matches(l, where))),
    },
    logShipment: {
      findFirst: jest.fn(async ({ where, include }: Row = {}) => {
        const shipment = db.shipments.find((s) => matches(s, where));
        if (!shipment) return null;
        const lines = include?.lines?.orderBy?.createdAt ? sortByCreatedAt(shipment.lines) : shipment.lines;
        return { ...shipment, lines };
      }),
    },
    salesOrder: {
      findFirst: jest.fn(async ({ where }: Row = {}) => db.salesOrders.find((o) => matches(o, where)) ?? null),
      update: jest.fn(async () => ({})),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    finMarginSnapshot: {
      findFirst: jest.fn(async ({ where }: Row = {}) => db.snapshots.find((s) => matches(s, where)) ?? null),
      upsert: jest.fn(async ({ where, create, update }: Row) => {
        const existing = db.snapshots.find((s) => matches(s, where));
        if (existing) Object.assign(existing, update);
        else db.snapshots.push({ ...create });
        return existing ?? create;
      }),
    },
    finBalanceEvent: {
      findMany: jest.fn(async ({ where, select }: Row = {}) =>
        db.balanceEvents.filter((e) => matches(e, where)).map((e) => project(e, select)),
      ),
    },
  };

  const currencies = {
    getRateEvidenceForDate: jest.fn(async (from: string, to: string, date: string) => {
      if (to !== 'ILS') return null;
      const rate = rates[`${from}@${date}`] ?? rates[from];
      return rate ? { rate, rateDate: date, source: 'fixture-bank' } : null;
    }),
  };
  const audit = {
    recordEventDurably: jest.fn(async (event: Row, id: string, _client?: unknown) => ({
      id,
      tenantId: TENANT,
      createdAt: '2026-03-15T12:00:00.000Z',
      ...event,
    })),
    rememberEvent: jest.fn(),
  };
  const service = new LandedCostService(
    prisma as never,
    { getTenantId: () => TENANT } as never,
    options.currencies === false ? undefined : (currencies as never),
    options.audit === false ? undefined : (audit as never),
  );

  const addPurchaseOrder = (po: {
    id?: string;
    tenantId?: string;
    poNo?: string;
    origin?: string;
    status?: string;
    salesOrderId?: string | null;
    lines: PoLineFixture[];
  }) => {
    const row = {
      id: po.id ?? 'po-1',
      tenantId: po.tenantId ?? TENANT,
      poNo: po.poNo ?? 'PO-0001',
      status: po.status ?? 'confirmed_by_supplier',
      ...('origin' in po ? { origin: po.origin } : { origin: 'sourced' }),
      sourceDemandGroup:
        po.salesOrderId === undefined ? null : { sourceSalesOrderId: po.salesOrderId },
      lines: po.lines.map((line, index) => ({
        id: line.id,
        description: line.description ?? `Product ${line.id}`,
        quantity: D(line.quantity),
        lineTotal: D(line.lineTotal ?? 0),
        unitCost: D(line.unitCost ?? 0),
        sourceEvidenceJson:
          'evidence' in line
            ? line.evidence
            : line.weightKg === undefined
              ? null
              : { weightKg: line.weightKg },
        sourceSalesOrderLineId: line.sourceSalesOrderLineId ?? null,
        productId: line.productId ?? null,
        createdAt: line.createdAt ?? new Date(Date.UTC(2026, 0, 1, 0, 0, index)),
      })),
    };
    db.purchaseOrders.push(row);
    return row;
  };

  const addSalesOrder = (order: Partial<Row> & { id: string }) => {
    const row = {
      tenantId: TENANT,
      orderNo: `SO-${order.id}`,
      origin: 'direct',
      status: 'confirmed',
      currencyCode: 'ILS',
      totalAmount: 'ILS 0.00',
      linesJson: [],
      linkedQuotationJson: null,
      createdAt: new Date('2026-01-01T08:00:00.000Z'),
      confirmedAt: null,
      ...order,
    };
    db.salesOrders.push(row);
    return row;
  };

  return { db, prisma, service, currencies, audit, rates, addPurchaseOrder, addSalesOrder };
}

type Harness = ReturnType<typeof makeDb>;

function request(overrides: Partial<CreateLandedCostEntryRequest> = {}): CreateLandedCostEntryRequest {
  return {
    linkedEntityType: 'purchase_order',
    linkedEntityId: 'po-1',
    linkedEntityNo: 'typed-by-user',
    costType: 'freight',
    description: 'Sea freight',
    amount: '100.00',
    currencyCode: 'ILS',
    distributionMethod: 'equal',
    ...overrides,
  };
}

const threeLinePo = (h: Harness, extra: Partial<Parameters<Harness['addPurchaseOrder']>[0]> = {}) =>
  h.addPurchaseOrder({
    lines: [
      { id: 'l1', quantity: 1, lineTotal: 100 },
      { id: 'l2', quantity: 1, lineTotal: 100 },
      { id: 'l3', quantity: 1, lineTotal: 100 },
    ],
    ...extra,
  });

const amounts = (h: Harness) => h.db.allocations.map((a) => (a.amount as Prisma.Decimal).toFixed(2));
const baseAmounts = (h: Harness) =>
  h.db.allocations.map((a) => (a.baseAmount === null ? null : (a.baseAmount as Prisma.Decimal).toFixed(2)));
const centsOf = (values: Array<string | null>) =>
  values.reduce((sum, value) => sum + Math.round(parseFloat(value ?? '0') * 100), 0);

beforeEach(() => {
  jest.useFakeTimers({ now: new Date(`${TODAY}T12:00:00.000Z`) });
});
afterEach(() => {
  jest.useRealTimers();
});

/* ------------------------------------------------------------------ */
/* Input validation                                                   */
/* ------------------------------------------------------------------ */

describe('landed cost, durable create: input is checked before anything is read or written', () => {
  const expectRefusedEarly = async (h: Harness, promise: Promise<unknown>, type: new (...args: any[]) => Error) => {
    await expect(promise).rejects.toBeInstanceOf(type);
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
    expect(h.db.entries).toHaveLength(0);
  };

  it('refuses an actor from another tenant than the active one', async () => {
    const h = makeDb();
    threeLinePo(h);
    await expectRefusedEarly(
      h,
      h.service.addEntry(request(), { ...actor, tenantId: OTHER_TENANT }, KEY),
      ForbiddenException,
    );
  });

  it.each([
    ['not a uuid', 'not-a-uuid'],
    ['version digit 0', '3f2b8c1e-4d5a-0b6c-8d7e-9f0a1b2c3d4e'],
    ['version digit 9', '3f2b8c1e-4d5a-9b6c-8d7e-9f0a1b2c3d4e'],
    ['variant digit c', '3f2b8c1e-4d5a-4b6c-cd7e-9f0a1b2c3d4e'],
    ['leading garbage', `x${ACTOR_ID}`],
    ['trailing garbage', `${ACTOR_ID}x`],
    ['a number', 12345 as unknown as string],
  ])('refuses an actor id that is not a UUID (%s)', async (_label, id) => {
    const h = makeDb();
    threeLinePo(h);
    await expectRefusedEarly(h, h.service.addEntry(request(), { ...actor, id }, KEY), BadRequestException);
  });

  it('accepts an upper-case UUID as the actor id', async () => {
    const h = makeDb();
    threeLinePo(h);
    await h.service.addEntry(request(), { ...actor, id: ACTOR_ID.toUpperCase() }, KEY);
    expect(h.db.entries).toHaveLength(1);
  });

  it('accepts UUID versions 1 and 8 and variant b', async () => {
    const h = makeDb();
    threeLinePo(h);
    await h.service.addEntry(request(), { ...actor, id: '3f2b8c1e-4d5a-1b6c-bd7e-9f0a1b2c3d4e' }, KEY);
    await h.service.addEntry(request(), { ...actor, id: '3f2b8c1e-4d5a-8b6c-9d7e-9f0a1b2c3d4e' }, KEY);
    expect(h.db.entries).toHaveLength(2);
  });

  it('refuses a document type other than purchase order or shipment', async () => {
    const h = makeDb();
    threeLinePo(h);
    await expectRefusedEarly(
      h,
      h.service.addEntry(request({ linkedEntityType: 'invoice' as never }), actor, KEY),
      BadRequestException,
    );
  });

  it('refuses an unknown cost type', async () => {
    const h = makeDb();
    threeLinePo(h);
    await expectRefusedEarly(
      h,
      h.service.addEntry(request({ costType: 'bribe' as never }), actor, KEY),
      BadRequestException,
    );
  });

  it.each(['freight', 'customs', 'insurance', 'handling', 'other'] as const)(
    'accepts the cost type %s and stores it',
    async (costType) => {
      const h = makeDb();
      threeLinePo(h);
      await h.service.addEntry(request({ costType }), actor, KEY);
      expect(h.db.entries[0]!.costType).toBe(costType);
    },
  );

  it('refuses an unknown distribution method', async () => {
    const h = makeDb();
    threeLinePo(h);
    await expectRefusedEarly(
      h,
      h.service.addEntry(request({ distributionMethod: 'by_volume' as never }), actor, KEY),
      BadRequestException,
    );
  });

  it.each(['by_value', 'by_weight', 'equal'] as const)('accepts the distribution method %s', async (method) => {
    const h = makeDb();
    threeLinePo(h);
    await h.service.addEntry(request({ distributionMethod: method }), actor, KEY);
    expect(h.db.entries[0]!.distributionMethod).toBe(method);
  });

  it.each([
    ['empty', ''],
    ['blank', '   '],
    ['text', 'abc'],
    ['negative', '-5'],
    ['three decimals', '10.123'],
    ['no integer part', '.5'],
    ['dangling point', '10.'],
    ['malformed grouping', '1,2,3'],
    ['leading letter', 'x5'],
    ['trailing letter', '5x'],
    ['exponent', '1e3'],
    ['missing', undefined as unknown as string],
    ['null', null as unknown as string],
  ])('refuses an amount that is not money with at most two decimals (%s)', async (_label, amount) => {
    const h = makeDb();
    threeLinePo(h);
    await expectRefusedEarly(h, h.service.addEntry(request({ amount }), actor, KEY), BadRequestException);
  });

  it.each(['0', '0.00'])('refuses a zero amount (%s)', async (amount) => {
    const h = makeDb();
    threeLinePo(h);
    await expectRefusedEarly(h, h.service.addEntry(request({ amount }), actor, KEY), BadRequestException);
  });

  it.each([
    ['decimal comma', '12,50', '12.50'],
    ['thousands with a decimal comma', '1.234,50', '1234.50'],
    ['one cent', '0.01', '0.01'],
    ['thousands separators', '1,234.50', '1234.50'],
    ['surrounding spaces', '  7.5 ', '7.50'],
    ['whole number', '42', '42.00'],
  ])('accepts an amount given as %s', async (_label, amount, stored) => {
    const h = makeDb();
    threeLinePo(h);
    await h.service.addEntry(request({ amount }), actor, KEY);
    expect((h.db.entries[0]!.amount as Prisma.Decimal).toFixed(2)).toBe(stored);
  });

  it.each(['US', 'USDX', 'XUSD', 'U5D', '', '   '])('refuses a currency that is not a 3-letter code (%j)', async (currencyCode) => {
    const h = makeDb();
    threeLinePo(h);
    await expectRefusedEarly(h, h.service.addEntry(request({ currencyCode }), actor, KEY), BadRequestException);
  });

  it('stores the currency code trimmed and in upper case', async () => {
    const h = makeDb();
    threeLinePo(h);
    h.rates.USD = '3.5';
    await h.service.addEntry(request({ currencyCode: ' usd ' }), actor, KEY);
    expect(h.db.entries[0]!.currencyCode).toBe('USD');
    expect(h.db.allocations.every((a) => a.currencyCode === 'USD')).toBe(true);
    expect(h.currencies.getRateEvidenceForDate).toHaveBeenCalledWith('USD', 'ILS', TODAY);
  });

  it.each([
    ['empty', ''],
    ['blank', '   '],
    ['not text', 42 as unknown as string],
  ])('refuses a missing description (%s)', async (_label, description) => {
    const h = makeDb();
    threeLinePo(h);
    await expectRefusedEarly(h, h.service.addEntry(request({ description }), actor, KEY), BadRequestException);
  });

  it('stores the description trimmed', async () => {
    const h = makeDb();
    threeLinePo(h);
    await h.service.addEntry(request({ description: '  Sea freight  ' }), actor, KEY);
    expect(h.db.entries[0]!.description).toBe('Sea freight');
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['7 characters', '1234567'],
    ['7 characters padded with spaces', '   1234567   '],
    ['201 characters', 'k'.repeat(201)],
  ])('refuses an idempotency key that is %s', async (_label, key) => {
    const h = makeDb();
    threeLinePo(h);
    await expectRefusedEarly(h, h.service.addEntry(request(), actor, key), BadRequestException);
  });

  it.each([
    ['8 characters', '12345678'],
    ['200 characters', 'k'.repeat(200)],
  ])('accepts an idempotency key of %s', async (_label, key) => {
    const h = makeDb();
    threeLinePo(h);
    await h.service.addEntry(request(), actor, key);
    expect(h.db.entries).toHaveLength(1);
  });

  it('checks the input before looking up the purchase order', async () => {
    const h = makeDb();
    await expect(h.service.addEntry(request({ amount: 'abc' }), actor, KEY)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(h.prisma.procPurchaseOrder.findFirst).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ */
/* Parent document checks                                             */
/* ------------------------------------------------------------------ */

describe('landed cost, durable create: the parent document must exist, be ours and be operational', () => {
  it('refuses a purchase order that does not exist, before asking for an exchange rate', async () => {
    const h = makeDb();
    await expect(h.service.addEntry(request({ currencyCode: 'USD' }), actor, KEY)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(h.currencies.getRateEvidenceForDate).not.toHaveBeenCalled();
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("refuses another tenant's purchase order with the same id", async () => {
    const h = makeDb();
    threeLinePo(h, { tenantId: OTHER_TENANT });
    await expect(h.service.addEntry(request(), actor, KEY)).rejects.toBeInstanceOf(NotFoundException);
    expect(h.db.entries).toHaveLength(0);
  });

  it.each([
    ['imported history', { origin: 'external_history' }],
    ['historically executed', { status: 'historical_executed' }],
  ])('refuses a historical purchase order (%s)', async (_label, extra) => {
    const h = makeDb();
    threeLinePo(h, extra);
    await expect(h.service.addEntry(request(), actor, KEY)).rejects.toBeInstanceOf(ConflictException);
    expect(h.db.entries).toHaveLength(0);
  });

  it('refuses a purchase order without lines and writes nothing', async () => {
    const h = makeDb();
    h.addPurchaseOrder({ lines: [] });
    await expect(h.service.addEntry(request(), actor, KEY)).rejects.toBeInstanceOf(ConflictException);
    expect(h.db.entries).toHaveLength(0);
    expect(h.db.allocations).toHaveLength(0);
  });

  it('refuses when the sales order behind the purchase order is missing', async () => {
    const h = makeDb();
    threeLinePo(h, { salesOrderId: 'so-missing' });
    await expect(h.service.addEntry(request(), actor, KEY)).rejects.toBeInstanceOf(NotFoundException);
    expect(h.db.entries).toHaveLength(0);
  });

  it("refuses when the sales order behind the purchase order belongs to another tenant", async () => {
    const h = makeDb();
    h.addSalesOrder({ id: 'so-1', tenantId: OTHER_TENANT });
    threeLinePo(h, { salesOrderId: 'so-1' });
    await expect(h.service.addEntry(request(), actor, KEY)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses when the sales order behind the purchase order is historical', async () => {
    const h = makeDb();
    h.addSalesOrder({ id: 'so-1', origin: 'external_history' });
    threeLinePo(h, { salesOrderId: 'so-1' });
    await expect(h.service.addEntry(request(), actor, KEY)).rejects.toBeInstanceOf(ConflictException);
    expect(h.db.entries).toHaveLength(0);
  });

  describe('shipments', () => {
    const shipmentRequest = (overrides: Partial<CreateLandedCostEntryRequest> = {}) =>
      request({ linkedEntityType: 'shipment', linkedEntityId: 'shp-1', ...overrides });

    const addShipment = (h: Harness, shipment: Partial<Row> = {}) => {
      const row = {
        id: 'shp-1',
        tenantId: TENANT,
        shipmentNo: 'SHP-0001',
        status: 'in_transit',
        origin: 'sourced',
        sourcePurchaseOrderId: 'po-1',
        sourceSalesOrderId: null,
        linkedPurchaseOrderJson: null,
        lines: [
          {
            id: 's1',
            description: 'Load 1',
            quantity: D(2),
            purchaseOrderLineId: 'l1',
            purchaseOrderLine: { unitCost: D('30') },
            sourceEvidenceJson: { weightKg: 5 },
            sourceSalesOrderLineId: 'sol-1',
            productId: 'prod-1',
            createdAt: new Date('2026-01-02T00:00:00.000Z'),
          },
          {
            id: 's2',
            description: 'Load 2',
            quantity: D(1),
            purchaseOrderLineId: null,
            purchaseOrderLine: null,
            sourceEvidenceJson: null,
            sourceSalesOrderLineId: null,
            productId: null,
            createdAt: new Date('2026-01-03T00:00:00.000Z'),
          },
        ],
        ...shipment,
      };
      h.db.shipments.push(row);
      return row;
    };

    it('refuses a shipment that does not exist', async () => {
      const h = makeDb();
      await expect(h.service.addEntry(shipmentRequest(), actor, KEY)).rejects.toBeInstanceOf(NotFoundException);
    });

    it("refuses another tenant's shipment with the same id", async () => {
      const h = makeDb();
      threeLinePo(h);
      addShipment(h, { tenantId: OTHER_TENANT });
      await expect(h.service.addEntry(shipmentRequest(), actor, KEY)).rejects.toBeInstanceOf(NotFoundException);
    });

    it.each([
      ['imported history', { origin: 'external_history' }],
      ['historically executed', { status: 'historical_executed' }],
    ])('refuses a historical shipment (%s)', async (_label, extra) => {
      const h = makeDb();
      threeLinePo(h);
      addShipment(h, extra);
      await expect(h.service.addEntry(shipmentRequest(), actor, KEY)).rejects.toBeInstanceOf(ConflictException);
    });

    it('refuses an external shipment that names no source purchase order', async () => {
      const h = makeDb();
      addShipment(h, { origin: 'external_document', sourcePurchaseOrderId: null });
      await expect(h.service.addEntry(shipmentRequest(), actor, KEY)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('accepts a sourced shipment that names no source purchase order', async () => {
      const h = makeDb();
      addShipment(h, { sourcePurchaseOrderId: null });
      await h.service.addEntry(shipmentRequest(), actor, KEY);
      expect(h.db.entries).toHaveLength(1);
    });

    it('treats a shipment without an origin as sourced', async () => {
      const h = makeDb();
      const row = addShipment(h, { sourcePurchaseOrderId: null });
      delete (row as Row).origin;
      await h.service.addEntry(shipmentRequest(), actor, KEY);
      expect(h.db.entries).toHaveLength(1);
    });

    it('refuses when the source purchase order is missing or belongs to another tenant', async () => {
      const h = makeDb();
      threeLinePo(h, { tenantId: OTHER_TENANT });
      addShipment(h);
      await expect(h.service.addEntry(shipmentRequest(), actor, KEY)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('refuses when the source purchase order is historical', async () => {
      const h = makeDb();
      threeLinePo(h, { status: 'historical_executed' });
      addShipment(h);
      await expect(h.service.addEntry(shipmentRequest(), actor, KEY)).rejects.toBeInstanceOf(ConflictException);
    });

    it('checks the legacy purchase order link when the source link is empty', async () => {
      const missing = makeDb();
      addShipment(missing, { sourcePurchaseOrderId: null, linkedPurchaseOrderJson: { id: 'po-gone' } });
      await expect(missing.service.addEntry(shipmentRequest(), actor, KEY)).rejects.toBeInstanceOf(
        NotFoundException,
      );

      const historical = makeDb();
      threeLinePo(historical, { id: 'po-old', origin: 'external_history' });
      addShipment(historical, {
        origin: 'external_document',
        sourcePurchaseOrderId: null,
        linkedPurchaseOrderJson: { id: 'po-old' },
      });
      await expect(historical.service.addEntry(shipmentRequest(), actor, KEY)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('prefers the source purchase order link over the legacy one', async () => {
      const h = makeDb();
      threeLinePo(h);
      addShipment(h, { linkedPurchaseOrderJson: { id: 'po-gone' } });
      await h.service.addEntry(shipmentRequest(), actor, KEY);
      expect(h.db.entries).toHaveLength(1);
    });

    it('values each load at its purchase order unit cost, zero when it has no purchase order line', async () => {
      const h = makeDb();
      threeLinePo(h);
      addShipment(h);
      await h.service.addEntry(shipmentRequest({ distributionMethod: 'by_value', amount: '10.00' }), actor, KEY);
      expect(amounts(h)).toEqual(['10.00', '0.00']);
      expect(h.db.entries[0]!.distributionMethodActual).toBe('by_value');
    });

    it('records the shipment number and its load identities on the allocations', async () => {
      const h = makeDb();
      threeLinePo(h);
      h.addSalesOrder({ id: 'so-9' });
      addShipment(h, { sourceSalesOrderId: 'so-9' });
      await h.service.addEntry(shipmentRequest({ distributionMethod: 'by_weight', amount: '10.00' }), actor, KEY);
      expect(h.db.entries[0]!.linkedEntityNo).toBe('SHP-0001');
      expect(h.db.allocations.map((a) => [a.lineKey, a.lineNo, a.productName, a.amount.toFixed(2)])).toEqual([
        ['shipment_line:s1', 1, 'Load 1', '10.00'],
        ['shipment_line:s2', 2, 'Load 2', '0.00'],
      ]);
      expect(h.db.allocations[0]).toMatchObject({
        salesOrderId: 'so-9',
        purchaseOrderId: 'po-1',
        purchaseOrderLineId: 'l1',
        sourceSalesOrderLineId: 'sol-1',
        productId: 'prod-1',
      });
    });

    it('takes the purchase order id of the allocations from the source link only, not the legacy one', async () => {
      const h = makeDb();
      threeLinePo(h, { id: 'po-legacy' });
      addShipment(h, { sourcePurchaseOrderId: null, linkedPurchaseOrderJson: { id: 'po-legacy' } });
      await h.service.addEntry(shipmentRequest(), actor, KEY);
      expect(h.db.allocations.map((a) => a.purchaseOrderId)).toEqual([null, null]);
    });

    it('orders the loads by creation time, not storage order', async () => {
      const h = makeDb();
      threeLinePo(h);
      const shipment = addShipment(h);
      shipment.lines.reverse();
      await h.service.addEntry(shipmentRequest(), actor, KEY);
      expect(h.db.allocations.map((a) => a.lineKey)).toEqual(['shipment_line:s1', 'shipment_line:s2']);
    });
  });
});

/* ------------------------------------------------------------------ */
/* Distribution                                                       */
/* ------------------------------------------------------------------ */

describe('landed cost, durable create: distribution by largest remainder', () => {
  it('splits equally and gives the odd cent to the earliest line on a tie', async () => {
    const h = makeDb();
    threeLinePo(h);
    await h.service.addEntry(request({ amount: '100.00' }), actor, KEY);
    expect(amounts(h)).toEqual(['33.34', '33.33', '33.33']);
    expect(h.db.allocations.map((a) => a.allocationRatio.toFixed(6))).toEqual(['0.333333', '0.333333', '0.333333']);
    expect(h.db.entries[0]).toMatchObject({ distributionMethodActual: 'equal', distributionWarning: null });
  });

  it('hands out more than one leftover cent, one per line in turn', async () => {
    const h = makeDb();
    threeLinePo(h);
    await h.service.addEntry(request({ amount: '0.02' }), actor, KEY);
    expect(amounts(h)).toEqual(['0.01', '0.01', '0.00']);
  });

  it('keeps the total to the cent for a large amount split three ways', async () => {
    const h = makeDb();
    threeLinePo(h);
    await h.service.addEntry(request({ amount: '1000.01' }), actor, KEY);
    expect(amounts(h)).toEqual(['333.34', '333.34', '333.33']);
  });

  it('gives the leftover cents to the lines with the largest remainders, not the first or the last', async () => {
    const h = makeDb();
    h.addPurchaseOrder({
      lines: [
        { id: 'l1', quantity: 1, lineTotal: 1 },
        { id: 'l2', quantity: 1, lineTotal: 2 },
        { id: 'l3', quantity: 1, lineTotal: 4 },
      ],
    });
    // raw cents 1.43 / 2.86 / 5.71: the two cents left go to line 2 then line 3
    await h.service.addEntry(request({ amount: '0.10', distributionMethod: 'by_value' }), actor, KEY);
    expect(amounts(h)).toEqual(['0.01', '0.03', '0.06']);
    expect(h.db.entries[0]!.distributionMethodActual).toBe('by_value');
    expect(h.db.allocations.every((a) => a.allocationBasis === 'by_value')).toBe(true);
  });

  it('distributes by value in proportion to the line totals', async () => {
    const h = makeDb();
    h.addPurchaseOrder({
      lines: [
        { id: 'l1', quantity: 2, lineTotal: 600 },
        { id: 'l2', quantity: 5, lineTotal: 300 },
        { id: 'l3', quantity: 1, lineTotal: 100 },
      ],
    });
    await h.service.addEntry(request({ amount: '50.00', distributionMethod: 'by_value' }), actor, KEY);
    expect(amounts(h)).toEqual(['30.00', '15.00', '5.00']);
    expect(h.db.allocations.map((a) => a.allocationRatio.toString())).toEqual(['0.6', '0.3', '0.1']);
  });

  it('gives nothing to a line with no value when other lines have value, without a warning', async () => {
    const h = makeDb();
    h.addPurchaseOrder({
      lines: [
        { id: 'l1', quantity: 1, lineTotal: 0 },
        { id: 'l2', quantity: 1, lineTotal: 80 },
      ],
    });
    await h.service.addEntry(request({ amount: '12.00', distributionMethod: 'by_value' }), actor, KEY);
    expect(amounts(h)).toEqual(['0.00', '12.00']);
    expect(h.db.entries[0]!.distributionWarning).toBeNull();
  });

  it('falls back to an equal split, with a warning, when no line has a value', async () => {
    const h = makeDb();
    h.addPurchaseOrder({
      lines: [
        { id: 'l1', quantity: 1, lineTotal: 0 },
        { id: 'l2', quantity: 3, lineTotal: 0 },
      ],
    });
    const entry = await h.service.addEntry(request({ amount: '9.99', distributionMethod: 'by_value' }), actor, KEY);
    expect(amounts(h)).toEqual(['5.00', '4.99']);
    expect(h.db.entries[0]).toMatchObject({ distributionMethod: 'by_value', distributionMethodActual: 'equal' });
    expect(h.db.entries[0]!.distributionWarning).toEqual(expect.stringContaining('by_value'));
    expect(h.db.allocations.every((a) => a.allocationBasis === 'equal')).toBe(true);
    expect(entry.distributionWarning).toBe(h.db.entries[0]!.distributionWarning);
  });

  it('distributes by weight times quantity, accepting a weight written as text', async () => {
    const h = makeDb();
    h.addPurchaseOrder({
      lines: [
        { id: 'l1', quantity: 3, lineTotal: 1, weightKg: 2 },
        { id: 'l2', quantity: 2, lineTotal: 1000, weightKg: '1.5' },
        { id: 'l3', quantity: 4, lineTotal: 1000 },
      ],
    });
    await h.service.addEntry(request({ amount: '90.00', distributionMethod: 'by_weight' }), actor, KEY);
    expect(amounts(h)).toEqual(['60.00', '30.00', '0.00']);
    expect(h.db.entries[0]).toMatchObject({ distributionMethodActual: 'by_weight', distributionWarning: null });
    expect(h.db.allocations.every((a) => a.allocationBasis === 'by_weight')).toBe(true);
  });

  it('falls back to an equal split, with a warning, when no line has a weight', async () => {
    const h = makeDb();
    threeLinePo(h);
    await h.service.addEntry(request({ amount: '30.00', distributionMethod: 'by_weight' }), actor, KEY);
    expect(amounts(h)).toEqual(['10.00', '10.00', '10.00']);
    expect(h.db.entries[0]).toMatchObject({ distributionMethod: 'by_weight', distributionMethodActual: 'equal' });
    expect(h.db.entries[0]!.distributionWarning).toEqual(expect.stringContaining('by_weight'));
  });

  it.each([
    ['zero', { weightKg: 0 }],
    ['negative', { weightKg: -2 }],
    ['not a number', { weightKg: 'heavy' }],
    ['a boolean', { weightKg: true }],
    ['evidence is a list', { evidence: [{ weightKg: 2 }] }],
    ['evidence is text', { evidence: 'weightKg: 2' }],
    ['evidence is empty', { evidence: {} }],
  ])('ignores a weight that is %s', async (_label, weight) => {
    const h = makeDb();
    h.addPurchaseOrder({
      lines: [
        { id: 'l1', quantity: 1, lineTotal: 1, ...weight },
        { id: 'l2', quantity: 1, lineTotal: 1 },
      ],
    });
    await h.service.addEntry(request({ amount: '10.00', distributionMethod: 'by_weight' }), actor, KEY);
    expect(h.db.entries[0]!.distributionMethodActual).toBe('equal');
    expect(amounts(h)).toEqual(['5.00', '5.00']);
  });

  it('numbers the lines by creation time, whatever order they are stored in', async () => {
    const h = makeDb();
    h.addPurchaseOrder({
      lines: [
        { id: 'late', quantity: 1, lineTotal: 1, createdAt: new Date('2026-01-03T00:00:00.000Z') },
        { id: 'early', quantity: 1, lineTotal: 3, createdAt: new Date('2026-01-01T00:00:00.000Z') },
      ],
    });
    await h.service.addEntry(request({ amount: '4.00', distributionMethod: 'by_value' }), actor, KEY);
    expect(h.db.allocations.map((a) => [a.lineKey, a.lineNo, a.amount.toFixed(2)])).toEqual([
      ['purchase_order_line:early', 1, '3.00'],
      ['purchase_order_line:late', 2, '1.00'],
    ]);
  });

  it('writes the per-line split onto the entry, with the cost per unit and zero per unit for a zero quantity', async () => {
    const h = makeDb();
    h.addPurchaseOrder({
      lines: [
        { id: 'l1', quantity: 3, lineTotal: 1, description: 'Drill' },
        { id: 'l2', quantity: 0, lineTotal: 1, description: 'Service' },
      ],
    });
    await h.service.addEntry(request({ amount: '10.00' }), actor, KEY);
    expect(h.db.entries[0]!.distributedJson).toEqual([
      { lineNo: 1, productName: 'Drill', quantity: '3', costShare: '5.00', costPerUnit: '1.6667' },
      { lineNo: 2, productName: 'Service', quantity: '0', costShare: '5.00', costPerUnit: '0.0000' },
    ]);
  });
});

/* ------------------------------------------------------------------ */
/* Exchange rates                                                     */
/* ------------------------------------------------------------------ */

describe('landed cost, durable create: base currency (ILS)', () => {
  it('uses rate 1 for a cost already in ILS without asking the rate service', async () => {
    const h = makeDb();
    threeLinePo(h);
    const entry = await h.service.addEntry(request({ amount: '100.00' }), actor, KEY);
    expect(h.currencies.getRateEvidenceForDate).not.toHaveBeenCalled();
    expect(h.db.entries[0]!.baseAmount.toFixed(2)).toBe('100.00');
    expect(h.db.entries[0]!.fxRate.toString()).toBe('1');
    expect(h.db.entries[0]!.fxRateSource).toBe('identity');
    expect(h.db.entries[0]!.fxRateDate).toEqual(new Date(`${TODAY}T00:00:00.000Z`));
    expect(entry).toMatchObject({ baseAmount: '100', fxRate: '1', fxRateDate: TODAY, fxRateSource: 'identity' });
    expect(baseAmounts(h)).toEqual(['33.34', '33.33', '33.33']);
  });

  it("converts at today's rate, rounds the base amount to the cent and splits it so it adds up exactly", async () => {
    const h = makeDb();
    threeLinePo(h);
    h.rates.USD = '3.65';
    await h.service.addEntry(request({ amount: '100.01', currencyCode: 'USD' }), actor, KEY);
    const entry = h.db.entries[0]!;
    expect(h.currencies.getRateEvidenceForDate).toHaveBeenCalledWith('USD', 'ILS', TODAY);
    expect(entry.baseAmount.toString()).toBe('365.04'); // 365.0365 rounded to the cent
    expect(entry.fxRate.toString()).toBe('3.65');
    expect(entry.fxRateSource).toBe('fixture-bank');
    expect(entry.baseCurrencyCode).toBe('ILS');
    expect(amounts(h)).toEqual(['33.34', '33.34', '33.33']);
    expect(baseAmounts(h)).toEqual(['121.68', '121.68', '121.68']);
    expect(h.db.allocations.every((a) => a.baseCurrencyCode === 'ILS')).toBe(true);
  });

  it('splits the base amount by the same ratios with its own largest remainder', async () => {
    const h = makeDb();
    threeLinePo(h);
    h.rates.USD = '3.65';
    await h.service.addEntry(request({ amount: '100.00', currencyCode: 'USD' }), actor, KEY);
    expect(baseAmounts(h)).toEqual(['121.67', '121.67', '121.66']);
    expect(centsOf(baseAmounts(h))).toBe(36500);
  });

  it('stores the date of the rate it used, not today', async () => {
    const h = makeDb();
    threeLinePo(h);
    h.currencies.getRateEvidenceForDate.mockResolvedValueOnce({
      rate: '3.5',
      rateDate: '2026-03-13',
      source: 'weekend-carry',
    } as never);
    const entry = await h.service.addEntry(request({ currencyCode: 'USD' }), actor, KEY);
    expect(h.db.entries[0]!.fxRateDate).toEqual(new Date('2026-03-13T00:00:00.000Z'));
    expect(entry.fxRateDate).toBe('2026-03-13');
    expect(entry.fxRateSource).toBe('weekend-carry');
  });

  it.each([
    ['the rate service has no rate', true],
    ['there is no rate service', false],
  ])('keeps the cost but leaves the base amount empty, never 1:1 or zero, when %s', async (_label, withService) => {
    const h = makeDb({ currencies: withService });
    threeLinePo(h);
    const entry = await h.service.addEntry(request({ amount: '50.00', currencyCode: 'EUR' }), actor, KEY);
    expect(h.db.entries[0]).toMatchObject({
      baseAmount: null,
      fxRate: null,
      fxRateDate: null,
      fxRateSource: null,
      baseCurrencyCode: 'ILS',
    });
    expect(h.db.entries[0]!.sourceEvidenceJson.fxState).toBe('unavailable');
    expect(amounts(h)).toEqual(['16.67', '16.67', '16.66']);
    expect(baseAmounts(h)).toEqual([null, null, null]);
    expect(entry).toMatchObject({ amount: '50', baseAmount: null, fxRate: null, fxRateDate: null });
  });
});

/* ------------------------------------------------------------------ */
/* What is written                                                    */
/* ------------------------------------------------------------------ */

describe('landed cost, durable create: what is written', () => {
  it('writes the entry, one allocation per line and an audit event, and returns the stored record', async () => {
    const h = makeDb();
    h.addSalesOrder({ id: 'so-1' });
    h.addPurchaseOrder({
      poNo: 'PO-7788',
      salesOrderId: 'so-1',
      lines: [
        { id: 'l1', quantity: 2, lineTotal: 300, description: 'Mill', productId: 'p-1', sourceSalesOrderLineId: 'sol-1' },
        { id: 'l2', quantity: 1, lineTotal: 100, description: 'Insert' },
      ],
    });
    h.rates.USD = '3.5';
    const input = request({
      amount: '40.00',
      currencyCode: 'USD',
      distributionMethod: 'by_value',
      costType: 'customs',
      notes: '  paid at port  ',
    });

    const entry = await h.service.addEntry(input, actor, `  ${KEY}  `);

    expect(h.db.entries).toHaveLength(1);
    const row = h.db.entries[0]!;
    expect(row.id).toMatch(UUID_RE);
    expect(row).toMatchObject({
      tenantId: TENANT,
      linkedEntityType: 'purchase_order',
      linkedEntityId: 'po-1',
      linkedEntityNo: 'PO-7788',
      costType: 'customs',
      description: 'Sea freight',
      currencyCode: 'USD',
      distributionMethod: 'by_value',
      distributionMethodActual: 'by_value',
      distributionWarning: null,
      notes: 'paid at port',
      createdBy: 'buyer@example.com',
      createdByUserId: ACTOR_ID,
      operationKeyHash: sha256(KEY),
      requestHash: sha256(stableStringify(input)),
      baseCurrencyCode: 'ILS',
      fxRateSource: 'fixture-bank',
      status: 'active',
      revision: 1,
      sourceEvidenceJson: {
        sourceEntityType: 'purchase_order',
        sourceEntityId: 'po-1',
        sourceLineKeys: ['purchase_order_line:l1', 'purchase_order_line:l2'],
        fxState: 'available',
      },
    });
    expect(row.amount.toFixed(2)).toBe('40.00');
    expect(row.baseAmount.toFixed(2)).toBe('140.00');

    expect(h.db.allocations).toHaveLength(2);
    const first = h.db.allocations[0]!;
    const second = h.db.allocations[1]!;
    expect(first.id).toMatch(UUID_RE);
    expect(first.id).not.toBe(second.id);
    expect(first).toMatchObject({
      tenantId: TENANT,
      landedCostEntryId: row.id,
      salesOrderId: 'so-1',
      purchaseOrderId: 'po-1',
      purchaseOrderLineId: 'l1',
      sourceSalesOrderLineId: 'sol-1',
      productId: 'p-1',
      lineKey: 'purchase_order_line:l1',
      lineNo: 1,
      productName: 'Mill',
      allocationBasis: 'by_value',
      currencyCode: 'USD',
      baseCurrencyCode: 'ILS',
    });
    expect(first.quantity.toString()).toBe('2');
    expect(first.allocationRatio.toString()).toBe('0.75');
    expect(first.amount.toFixed(2)).toBe('30.00');
    expect(first.baseAmount.toFixed(2)).toBe('105.00');
    expect(second).toMatchObject({ lineNo: 2, productName: 'Insert', productId: null, sourceSalesOrderLineId: null });
    expect(second.amount.toFixed(2)).toBe('10.00');
    expect(second.baseAmount.toFixed(2)).toBe('35.00');

    expect(h.audit.recordEventDurably).toHaveBeenCalledTimes(1);
    const [event, eventId, client] = h.audit.recordEventDurably.mock.calls[0]!;
    expect(event).toEqual({
      actorUserId: ACTOR_ID,
      actorLogin: 'buyer@example.com',
      action: 'landed_cost.created',
      entityType: 'landed_cost_entry',
      entityId: row.id,
      entityLabel: 'Sea freight',
      detail: {
        linkedEntityType: 'purchase_order',
        linkedEntityId: 'po-1',
        amount: '40.00',
        currencyCode: 'USD',
        baseAmount: '140.00',
        baseCurrencyCode: 'ILS',
        fxState: 'available',
      },
    });
    expect(eventId).toMatch(UUID_RE);
    expect(client).toBe(h.prisma);
    expect(h.audit.rememberEvent).toHaveBeenCalledWith(expect.objectContaining({ id: eventId }));

    expect(entry).toMatchObject({
      id: row.id,
      tenantId: TENANT,
      linkedEntityNo: 'PO-7788',
      amount: '40',
      currencyCode: 'USD',
      baseAmount: '140',
      fxRate: '3.5',
      fxRateDate: TODAY,
      status: 'active',
      revision: 1,
      notes: 'paid at port',
    });
    expect(entry.allocations?.map((a) => [a.lineNo, a.amount, a.baseAmount, a.allocationRatio, a.quantity])).toEqual([
      [1, '30.00', '105.00', '0.75', '2'],
      [2, '10.00', '35.00', '0.25', '1'],
    ]);
  });

  it('records an empty note as no note and an unavailable FX in the audit detail', async () => {
    const h = makeDb();
    threeLinePo(h);
    await h.service.addEntry(request({ notes: '   ', currencyCode: 'EUR' }), actor, KEY);
    expect(h.db.entries[0]!.notes).toBeNull();
    expect(h.audit.recordEventDurably.mock.calls[0]![0].detail).toMatchObject({
      baseAmount: null,
      fxState: 'unavailable',
    });
  });

  it('still writes the entry without an audit service', async () => {
    const h = makeDb({ audit: false });
    threeLinePo(h);
    const entry = await h.service.addEntry(request(), actor, KEY);
    expect(entry.id).toBe(h.db.entries[0]!.id);
  });

  it('refuses to return an entry it cannot read back', async () => {
    const h = makeDb();
    threeLinePo(h);
    h.prisma.landedCostEntry.findFirst
      .mockImplementationOnce(async () => null) // idempotency look-up
      .mockImplementationOnce(async () => null); // read back
    await expect(h.service.addEntry(request(), actor, KEY)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('reads the entry back in the active tenant only', async () => {
    const h = makeDb();
    threeLinePo(h);
    await h.service.addEntry(request(), actor, KEY);
    const readBack = h.prisma.landedCostEntry.findFirst.mock.calls.at(-1)![0];
    expect(readBack.where).toEqual({ id: h.db.entries[0]!.id, tenantId: TENANT });
  });

  it('lists the new entry afterwards from the database', async () => {
    const h = makeDb();
    threeLinePo(h);
    const entry = await h.service.addEntry(request(), actor, KEY);
    const listed = await h.service.getEntriesForEntity('purchase_order', 'po-1');
    expect(listed.map((e) => e.id)).toEqual([entry.id]);
  });
});

/* ------------------------------------------------------------------ */
/* Idempotency, locking, retries                                      */
/* ------------------------------------------------------------------ */

describe('landed cost, durable create: one entry per operation key', () => {
  it('returns the same entry for a repeated request with the same key and writes nothing more', async () => {
    const h = makeDb();
    threeLinePo(h);
    const first = await h.service.addEntry(request(), actor, KEY);
    const again = await h.service.addEntry(request(), actor, ` ${KEY} `);
    expect(again.id).toBe(first.id);
    expect(h.db.entries).toHaveLength(1);
    expect(h.db.allocations).toHaveLength(3);
    expect(h.audit.recordEventDurably).toHaveBeenCalledTimes(1);
    expect(h.audit.rememberEvent).toHaveBeenCalledTimes(1);
  });

  it('refuses the same key with a different request', async () => {
    const h = makeDb();
    threeLinePo(h);
    await h.service.addEntry(request(), actor, KEY);
    await expect(h.service.addEntry(request({ amount: '101.00' }), actor, KEY)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(h.db.entries).toHaveLength(1);
  });

  it('scopes the key to the actor', async () => {
    const h = makeDb();
    threeLinePo(h);
    await h.service.addEntry(request(), actor, KEY);
    await h.service.addEntry(request(), { ...actor, id: OTHER_ACTOR_ID }, KEY);
    expect(h.db.entries).toHaveLength(2);
  });

  it('refreshes the margin of the sales orders of a replayed entry again', async () => {
    const h = makeDb();
    h.addSalesOrder({ id: 'so-1' });
    threeLinePo(h, { salesOrderId: 'so-1' });
    await h.service.addEntry(request(), actor, KEY);
    h.prisma.finMarginSnapshot.upsert.mockClear();
    await h.service.addEntry(request(), actor, KEY);
    expect(h.prisma.finMarginSnapshot.upsert).toHaveBeenCalledTimes(1);
    expect(h.prisma.finMarginSnapshot.upsert.mock.calls[0]![0].where).toEqual({ salesOrderId: 'so-1' });
  });

  it('locks the operation key first, then the document, inside a serializable transaction', async () => {
    const h = makeDb();
    threeLinePo(h);
    await h.service.addEntry(request(), actor, KEY);
    expect(h.db.locks).toEqual([
      `landed-cost-operation:${TENANT}:${ACTOR_ID}:${sha256(KEY)}`,
      `landed-cost-entity:${TENANT}:purchase_order:po-1`,
    ]);
    expect(h.db.txOptions).toEqual([{ isolationLevel: Prisma.TransactionIsolationLevel.Serializable }]);
  });

  it('takes only the operation lock when replaying', async () => {
    const h = makeDb();
    threeLinePo(h);
    await h.service.addEntry(request(), actor, KEY);
    h.db.locks.length = 0;
    await h.service.addEntry(request(), actor, KEY);
    expect(h.db.locks).toEqual([`landed-cost-operation:${TENANT}:${ACTOR_ID}:${sha256(KEY)}`]);
  });

  const conflict = (code: string) =>
    new Prisma.PrismaClientKnownRequestError('conflict', { code, clientVersion: 'test' });

  it.each(['P2034', 'P2002'])('retries the transaction after a %s conflict', async (code) => {
    const h = makeDb();
    threeLinePo(h);
    const real = h.prisma.$transaction.getMockImplementation();
    h.prisma.$transaction.mockRejectedValueOnce(conflict(code)).mockImplementation(real);
    await h.service.addEntry(request(), actor, KEY);
    expect(h.prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(h.db.entries).toHaveLength(1);
  });

  it('gives up after four conflicting attempts', async () => {
    const h = makeDb();
    threeLinePo(h);
    h.prisma.$transaction.mockRejectedValue(conflict('P2034'));
    await expect(h.service.addEntry(request(), actor, KEY)).rejects.toMatchObject({ code: 'P2034' });
    expect(h.prisma.$transaction).toHaveBeenCalledTimes(4);
  });

  it.each([
    ['another database error', () => conflict('P2025')],
    ['a plain error', () => new Error('boom')],
  ])('does not retry %s', async (_label, makeError) => {
    const h = makeDb();
    threeLinePo(h);
    h.prisma.$transaction.mockRejectedValue(makeError());
    await expect(h.service.addEntry(request(), actor, KEY)).rejects.toBeDefined();
    expect(h.prisma.$transaction).toHaveBeenCalledTimes(1);
  });
});

/* ------------------------------------------------------------------ */
/* Margin refresh after create                                        */
/* ------------------------------------------------------------------ */

describe('landed cost, durable create: margin snapshot of the sales order', () => {
  it('refreshes the snapshot of the sales order behind the purchase order once, with the landed cost in ILS', async () => {
    const h = makeDb();
    h.addSalesOrder({ id: 'so-1', totalAmount: 'ILS 1000.00' });
    threeLinePo(h, { salesOrderId: 'so-1' });
    h.rates.USD = '4';
    await h.service.addEntry(request({ amount: '25.00', currencyCode: 'USD' }), actor, KEY);
    expect(h.prisma.finMarginSnapshot.upsert).toHaveBeenCalledTimes(1);
    expect(h.db.snapshots[0]).toMatchObject({ salesOrderId: 'so-1', tenantId: TENANT });
    expect(h.db.snapshots[0]!.landedCostAmount.toFixed(2)).toBe('100.00');
  });

  it('links no sales order for an externally documented purchase order', async () => {
    const h = makeDb();
    h.addSalesOrder({ id: 'so-1' });
    threeLinePo(h, { salesOrderId: 'so-1', origin: 'external_document' });
    await h.service.addEntry(request(), actor, KEY);
    expect(h.db.allocations.every((a) => a.salesOrderId === null)).toBe(true);
    expect(h.prisma.finMarginSnapshot.upsert).not.toHaveBeenCalled();
  });

  it('treats a purchase order without an origin as sourced', async () => {
    const h = makeDb();
    h.addSalesOrder({ id: 'so-1' });
    const po = threeLinePo(h, { salesOrderId: 'so-1' });
    delete (po as Row).origin;
    await h.service.addEntry(request(), actor, KEY);
    expect(h.db.allocations.every((a) => a.salesOrderId === 'so-1')).toBe(true);
  });

  it('links no sales order when the purchase order has no demand group', async () => {
    const h = makeDb();
    threeLinePo(h);
    await h.service.addEntry(request(), actor, KEY);
    expect(h.db.allocations.every((a) => a.salesOrderId === null)).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* Voiding                                                            */
/* ------------------------------------------------------------------ */

describe('landed cost, durable void', () => {
  const created = async (h: Harness) => {
    h.addSalesOrder({ id: 'so-1', totalAmount: 'ILS 1000.00' });
    threeLinePo(h, { salesOrderId: 'so-1' });
    return h.service.addEntry(request({ amount: '30.00' }), actor, KEY);
  };

  it('marks the entry voided by the actor, bumps the revision, keeps the allocations and audits it', async () => {
    const h = makeDb();
    const entry = await created(h);
    h.audit.recordEventDurably.mockClear();
    h.audit.rememberEvent.mockClear();

    await h.service.deleteEntry(entry.id, actor, 'void-key-0001');

    const row = h.db.entries[0]!;
    expect(row).toMatchObject({ status: 'voided', voidedByUserId: ACTOR_ID, revision: 2 });
    expect(row.voidedAt).toEqual(new Date(`${TODAY}T12:00:00.000Z`));
    expect(h.db.allocations).toHaveLength(3);
    expect(h.db.locks.at(-1)).toBe(`landed-cost-entry:${TENANT}:${entry.id}`);
    expect(h.audit.recordEventDurably).toHaveBeenCalledWith(
      {
        actorUserId: ACTOR_ID,
        actorLogin: 'buyer@example.com',
        action: 'landed_cost.voided',
        entityType: 'landed_cost_entry',
        entityId: entry.id,
        entityLabel: 'Sea freight',
        detail: { linkedEntityType: 'purchase_order', linkedEntityId: 'po-1', previousRevision: 1 },
      },
      expect.stringMatching(UUID_RE),
      h.prisma,
    );
    expect(h.audit.rememberEvent).toHaveBeenCalledTimes(1);
    expect(h.db.txOptions.at(-1)).toEqual({ isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  });

  it('takes the voided cost out of the margin snapshot and the summary', async () => {
    const h = makeDb();
    const entry = await created(h);
    expect(h.db.snapshots[0]!.landedCostAmount.toFixed(2)).toBe('30.00');

    await h.service.deleteEntry(entry.id, actor, 'void-key-0001');

    expect(h.db.snapshots[0]!.landedCostAmount.toFixed(2)).toBe('0.00');
    const summary = await h.service.getLandedCostSummary('purchase_order', 'po-1');
    expect(summary.entries).toEqual([]);
    expect(summary.totalLandedCost).toBe('0.00');
    const listed = await h.service.getEntriesForEntity('purchase_order', 'po-1');
    expect(listed.map((e) => e.status)).toEqual(['voided']);
  });

  it('does nothing more when the entry is already voided', async () => {
    const h = makeDb();
    const entry = await created(h);
    await h.service.deleteEntry(entry.id, actor, 'void-key-0001');
    h.prisma.landedCostEntry.update.mockClear();
    h.audit.recordEventDurably.mockClear();
    h.audit.rememberEvent.mockClear();

    await h.service.deleteEntry(entry.id, actor, 'void-key-0002');

    expect(h.prisma.landedCostEntry.update).not.toHaveBeenCalled();
    expect(h.audit.recordEventDurably).not.toHaveBeenCalled();
    expect(h.audit.rememberEvent).not.toHaveBeenCalled();
    expect(h.db.entries[0]!.revision).toBe(2);
  });

  it('voids without an audit service', async () => {
    const h = makeDb({ audit: false });
    const entry = await created(h);
    await h.service.deleteEntry(entry.id, actor, 'void-key-0001');
    expect(h.db.entries[0]!.status).toBe('voided');
  });

  it('refuses an entry that does not exist or belongs to another tenant', async () => {
    const h = makeDb();
    const entry = await created(h);
    h.db.entries[0]!.tenantId = OTHER_TENANT;
    await expect(h.service.deleteEntry(entry.id, actor, 'void-key-0001')).rejects.toBeInstanceOf(NotFoundException);
    await expect(h.service.deleteEntry('missing', actor, 'void-key-0001')).rejects.toBeInstanceOf(NotFoundException);
    expect(h.prisma.landedCostEntry.update).not.toHaveBeenCalled();
  });

  it('refuses to void a cost on a purchase order that has since become historical', async () => {
    const h = makeDb();
    const entry = await created(h);
    h.db.purchaseOrders[0]!.status = 'historical_executed';
    await expect(h.service.deleteEntry(entry.id, actor, 'void-key-0001')).rejects.toBeInstanceOf(ConflictException);
    expect(h.db.entries[0]!.status).toBe('active');
  });

  it('refuses a missing or short operation key before opening a transaction', async () => {
    const h = makeDb();
    const entry = await created(h);
    h.prisma.$transaction.mockClear();
    await expect(h.service.deleteEntry(entry.id, actor)).rejects.toBeInstanceOf(BadRequestException);
    await expect(h.service.deleteEntry(entry.id, actor, 'short')).rejects.toBeInstanceOf(BadRequestException);
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses an actor from another tenant', async () => {
    const h = makeDb();
    const entry = await created(h);
    await expect(
      h.service.deleteEntry(entry.id, { ...actor, tenantId: OTHER_TENANT }, 'void-key-0001'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refreshes each linked sales order once and none for an entry without sales orders', async () => {
    const h = makeDb();
    const entry = await created(h);
    h.prisma.finMarginSnapshot.upsert.mockClear();
    await h.service.deleteEntry(entry.id, actor, 'void-key-0001');
    expect(h.prisma.finMarginSnapshot.upsert).toHaveBeenCalledTimes(1);

    const plain = makeDb();
    threeLinePo(plain);
    const other = await plain.service.addEntry(request(), actor, KEY);
    await plain.service.deleteEntry(other.id, actor, 'void-key-0001');
    expect(plain.prisma.finMarginSnapshot.upsert).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ */
/* Durable summary                                                    */
/* ------------------------------------------------------------------ */

describe('landed cost, durable summary', () => {
  it('adds the base amounts of the active entries and sums each line over all entries per unit', async () => {
    const h = makeDb();
    h.addPurchaseOrder({
      poNo: 'PO-5000',
      lines: [
        { id: 'l1', quantity: 4, lineTotal: 300 },
        { id: 'l2', quantity: 0, lineTotal: 100 },
      ],
    });
    h.rates.USD = '2';
    await h.service.addEntry(request({ amount: '40.00', distributionMethod: 'by_value' }), actor, 'key-number-1');
    await h.service.addEntry(
      request({ amount: '10.00', currencyCode: 'USD', distributionMethod: 'by_value' }),
      actor,
      'key-number-2',
    );

    const summary = await h.service.getLandedCostSummary('purchase_order', 'po-1');

    expect(summary).toMatchObject({
      linkedEntityType: 'purchase_order',
      linkedEntityId: 'po-1',
      linkedEntityNo: 'PO-5000',
      totalLandedCost: '60.00',
      baseCurrencyCode: 'ILS',
      totalBaseLandedCost: '60.00',
      unavailableEntryCount: 0,
      distributionWarnings: [],
      marginSnapshot: null,
    });
    expect(summary.entries).toHaveLength(2);
    // line 1: 30 + 15 = 45 ILS over 4 units; line 2: zero quantity
    expect(summary.perLineSummary).toEqual([
      { lineNo: 1, productName: 'Product l1', poUnitPrice: 'not-comparable', totalLandedCostPerUnit: '11.2500', landedCostAdded: '11.2500' },
      { lineNo: 2, productName: 'Product l2', poUnitPrice: 'not-comparable', totalLandedCostPerUnit: '0.0000', landedCostAdded: '0.0000' },
    ]);
  });

  it('says the total is unavailable, and why, when an entry has no exchange rate', async () => {
    const h = makeDb();
    threeLinePo(h);
    await h.service.addEntry(request({ amount: '30.00' }), actor, 'key-number-1');
    await h.service.addEntry(request({ amount: '99.00', currencyCode: 'EUR', description: 'Insurance' }), actor, 'key-number-2');

    const summary = await h.service.getLandedCostSummary('purchase_order', 'po-1');

    expect(summary.totalLandedCost).toBe('unavailable');
    expect(summary.totalBaseLandedCost).toBeNull();
    expect(summary.unavailableEntryCount).toBe(1);
    expect(summary.distributionWarnings).toHaveLength(1);
    expect(summary.distributionWarnings[0]).toEqual(expect.stringContaining('EUR/ILS'));
    expect(summary.distributionWarnings[0]).toEqual(expect.stringContaining('Insurance'));
    // the per-line figures still show the part that is known
    expect(summary.perLineSummary.map((line) => line.landedCostAdded)).toEqual(['10.0000', '10.0000', '10.0000']);
  });

  it('lists the fallback warning of each entry', async () => {
    const h = makeDb();
    threeLinePo(h);
    await h.service.addEntry(request({ distributionMethod: 'by_weight' }), actor, 'key-number-1');
    await h.service.addEntry(request(), actor, 'key-number-2');
    const summary = await h.service.getLandedCostSummary('purchase_order', 'po-1');
    expect(summary.distributionWarnings).toEqual([h.db.entries[0]!.distributionWarning]);
    expect(summary.distributionWarnings[0]).toEqual(expect.stringContaining('by_weight'));
  });

  it("counts only this tenant's active entries of this document", async () => {
    const h = makeDb();
    threeLinePo(h);
    await h.service.addEntry(request({ amount: '30.00' }), actor, 'key-number-1');
    h.db.entries.push(
      { ...h.db.entries[0]!, id: 'voided', status: 'voided' },
      { ...h.db.entries[0]!, id: 'foreign', tenantId: OTHER_TENANT },
      { ...h.db.entries[0]!, id: 'other-doc', linkedEntityId: 'po-2' },
      { ...h.db.entries[0]!, id: 'other-type', linkedEntityType: 'shipment' },
    );
    const summary = await h.service.getLandedCostSummary('purchase_order', 'po-1');
    expect(summary.entries.map((e) => e.id)).toEqual([h.db.entries[0]!.id]);
    expect(summary.totalLandedCost).toBe('30.00');
  });

  it('lists the entries oldest first', async () => {
    const h = makeDb();
    threeLinePo(h);
    await h.service.addEntry(request({ description: 'first' }), actor, 'key-number-1');
    await h.service.addEntry(request({ description: 'second' }), actor, 'key-number-2');
    h.db.entries.reverse();
    const summary = await h.service.getLandedCostSummary('purchase_order', 'po-1');
    expect(summary.entries.map((e) => e.description)).toEqual(['first', 'second']);
  });

  it('shows zero for a known document without entries and names it by its id', async () => {
    const h = makeDb();
    threeLinePo(h);
    const summary = await h.service.getLandedCostSummary('purchase_order', 'po-1');
    expect(summary).toMatchObject({
      linkedEntityNo: 'po-1',
      totalLandedCost: '0.00',
      totalBaseLandedCost: '0.00',
      unavailableEntryCount: 0,
      perLineSummary: [],
      distributionWarnings: [],
      marginSnapshot: null,
    });
  });

  it.each([
    ['an unknown purchase order', 'purchase_order', NotFoundException],
    ['an unknown shipment', 'shipment', NotFoundException],
  ] as const)('refuses %s without entries', async (_label, type, error) => {
    const h = makeDb();
    await expect(h.service.getLandedCostSummary(type, 'nope')).rejects.toBeInstanceOf(error);
  });

  it('refuses a historical purchase order without entries', async () => {
    const h = makeDb();
    threeLinePo(h, { origin: 'external_history' });
    await expect(h.service.getLandedCostSummary('purchase_order', 'po-1')).rejects.toBeInstanceOf(ConflictException);
  });

  it('attaches the margin snapshot of the linked sales order', async () => {
    const h = makeDb();
    h.addSalesOrder({ id: 'so-1', totalAmount: 'ILS 1000.00' });
    threeLinePo(h, { salesOrderId: 'so-1' });
    await h.service.addEntry(request({ amount: '30.00' }), actor, KEY);
    h.db.snapshots.push({ ...h.db.snapshots[0]!, tenantId: OTHER_TENANT, salesOrderId: 'so-1', currencyCode: 'XXX' });
    h.db.snapshots.reverse();

    const summary = await h.service.getLandedCostSummary('purchase_order', 'po-1');

    expect(summary.marginSnapshot).toEqual({
      salesOrderId: 'so-1',
      currencyCode: 'ILS',
      revenueAmount: '1000.00',
      plannedCostAmount: null,
      expectedCostAmount: null,
      actualCostAmount: null,
      landedCostAmount: '30.00',
      currencyEffectAmount: null,
      returnCreditAmount: '0.00',
      plannedMarginAmount: null,
      expectedMarginAmount: null,
      actualMarginAmount: null,
      plannedMarginPct: null,
      expectedMarginPct: null,
      actualMarginPct: null,
      calculationState: 'partial',
      unavailableReasons: ['planned_cost_unavailable'],
      calculatedAt: `${TODAY}T12:00:00.000Z`,
    });
  });

  it('maps every amount of a full margin snapshot to two decimals and percentages to four', async () => {
    const h = makeDb();
    h.addSalesOrder({ id: 'so-1' });
    threeLinePo(h, { salesOrderId: 'so-1' });
    await h.service.addEntry(request(), actor, KEY);
    Object.assign(h.db.snapshots[0]!, {
      plannedCostAmount: D('1.5'),
      expectedCostAmount: D('2.25'),
      actualCostAmount: D('3'),
      currencyEffectAmount: D('-0.1'),
      returnCreditAmount: D('4'),
      plannedMarginAmount: D('5'),
      expectedMarginAmount: D('6'),
      actualMarginAmount: D('7'),
      plannedMarginPct: D('12.5'),
      expectedMarginPct: D('13'),
      actualMarginPct: D('14.12345'),
      unavailableReasonsJson: 'not a list',
    });
    const snapshot = (await h.service.getLandedCostSummary('purchase_order', 'po-1')).marginSnapshot!;
    expect(snapshot).toMatchObject({
      plannedCostAmount: '1.50',
      expectedCostAmount: '2.25',
      actualCostAmount: '3.00',
      currencyEffectAmount: '-0.10',
      returnCreditAmount: '4.00',
      plannedMarginAmount: '5.00',
      expectedMarginAmount: '6.00',
      actualMarginAmount: '7.00',
      plannedMarginPct: '12.5000',
      expectedMarginPct: '13.0000',
      actualMarginPct: '14.1235',
      unavailableReasons: [],
    });
  });
});

/* ------------------------------------------------------------------ */
/* Margin snapshot                                                    */
/* ------------------------------------------------------------------ */

describe('landed cost, margin snapshot (database mode)', () => {
  const RICH_ORDER = {
    id: 'so-1',
    orderNo: 'SO-1',
    currencyCode: 'USD',
    totalAmount: 'USD 1,000.00',
    confirmedAt: new Date('2026-01-10T09:00:00.000Z'),
    linesJson: [
      { quantity: 2, unitCostPrice: 'USD 100.00' },
      { qty: 3, costPrice: '50' },
      { quantity: 0, unitCostPrice: '999' },
      { quantity: 1, costBaseline: 10 },
      { quantity: 4 },
    ],
    linkedQuotationJson: { marginPct: 90 },
  };

  /** Revenue 1000 USD at 3.5; planned 360 USD; supplier lines; landed 100; return 50 USD. */
  function richScenario() {
    const h = makeDb();
    h.rates['USD@2026-01-10'] = '3.5';
    h.rates['USD@2026-01-05'] = '3.4';
    h.rates[`USD@${TODAY}`] = '3.6';
    h.addSalesOrder(RICH_ORDER);
    const sourcedPo = (id: string, extra: Row = {}) => ({
      id,
      origin: 'sourced',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      supplierConfirmedAt: null,
      sourceDemandGroup: { sourceSalesOrderId: 'so-1' },
      ...extra,
    });
    h.db.purchaseOrderLines.push(
      {
        tenantId: TENANT,
        purchaseOrderId: 'po-a',
        currencyCode: 'USD',
        quantity: D(10),
        confirmedQty: D(8),
        receivedQty: D(5),
        unitCost: D(20),
        purchaseOrder: sourcedPo('po-a', { supplierConfirmedAt: new Date('2026-01-05T10:00:00.000Z') }),
      },
      {
        tenantId: TENANT,
        purchaseOrderId: 'po-b',
        currencyCode: 'ILS',
        quantity: D(2),
        confirmedQty: D(0),
        receivedQty: D(0),
        unitCost: D(50),
        purchaseOrder: sourcedPo('po-b'),
      },
      // not counted: another tenant, another sales order, an external purchase order
      { tenantId: OTHER_TENANT, purchaseOrderId: 'x', currencyCode: 'ILS', quantity: D(1), confirmedQty: D(1), receivedQty: D(1), unitCost: D(1000), purchaseOrder: sourcedPo('x') },
      { tenantId: TENANT, purchaseOrderId: 'y', currencyCode: 'ILS', quantity: D(1), confirmedQty: D(1), receivedQty: D(1), unitCost: D(1000), purchaseOrder: sourcedPo('y', { sourceDemandGroup: { sourceSalesOrderId: 'so-2' } }) },
      { tenantId: TENANT, purchaseOrderId: 'z', currencyCode: 'ILS', quantity: D(1), confirmedQty: D(1), receivedQty: D(1), unitCost: D(1000), purchaseOrder: sourcedPo('z', { origin: 'external_document' }) },
    );
    h.db.entries.push(
      { id: 'e-active', tenantId: TENANT, status: 'active' },
      { id: 'e-voided', tenantId: TENANT, status: 'voided' },
    );
    h.db.allocations.push(
      { tenantId: TENANT, salesOrderId: 'so-1', landedCostEntryId: 'e-active', baseAmount: D('70.00') },
      { tenantId: TENANT, salesOrderId: 'so-1', landedCostEntryId: 'e-active', baseAmount: D('30.00') },
      { tenantId: TENANT, salesOrderId: 'so-1', landedCostEntryId: 'e-voided', baseAmount: D('500.00') },
      { tenantId: TENANT, salesOrderId: 'so-2', landedCostEntryId: 'e-active', baseAmount: D('500.00') },
      { tenantId: OTHER_TENANT, salesOrderId: 'so-1', landedCostEntryId: 'e-active', baseAmount: D('500.00') },
    );
    h.db.balanceEvents.push(
      { tenantId: TENANT, eventType: 'return_credit', signedAmount: D('-50'), currencyCode: 'USD', balanceEntry: { sourceSalesOrderId: 'so-1' } },
      { tenantId: TENANT, eventType: 'payment', signedAmount: D('-999'), currencyCode: 'USD', balanceEntry: { sourceSalesOrderId: 'so-1' } },
      { tenantId: TENANT, eventType: 'return_credit', signedAmount: D('-999'), currencyCode: 'USD', balanceEntry: { sourceSalesOrderId: 'so-2' } },
      { tenantId: OTHER_TENANT, eventType: 'return_credit', signedAmount: D('-999'), currencyCode: 'USD', balanceEntry: { sourceSalesOrderId: 'so-1' } },
    );
    return h;
  }

  const fixed = (value: Prisma.Decimal | null | undefined, places = 2) =>
    value === null || value === undefined ? value : value.toFixed(places);

  it('computes revenue, planned, expected and actual cost, currency effect, landed cost, returns and margins in ILS', async () => {
    const h = richScenario();

    const result = await h.service.computeActualMargin('so-1');

    const snap = h.db.snapshots[0]!;
    expect(h.db.snapshots).toHaveLength(1);
    expect({
      revenue: fixed(snap.revenueAmount),
      planned: fixed(snap.plannedCostAmount),
      expected: fixed(snap.expectedCostAmount),
      actual: fixed(snap.actualCostAmount),
      landed: fixed(snap.landedCostAmount),
      fxEffect: fixed(snap.currencyEffectAmount),
      returns: fixed(snap.returnCreditAmount),
      plannedMargin: fixed(snap.plannedMarginAmount),
      expectedMargin: fixed(snap.expectedMarginAmount),
      actualMargin: fixed(snap.actualMarginAmount),
      plannedPct: fixed(snap.plannedMarginPct, 4),
      expectedPct: fixed(snap.expectedMarginPct, 4),
      actualPct: fixed(snap.actualMarginPct, 4),
    }).toEqual({
      revenue: '3500.00', // 1000 USD at the confirmation-day rate 3.5
      planned: '1260.00', // (2*100 + 3*50 + 1*10) USD at 3.5; the quotation margin is ignored
      expected: '676.00', // 8 confirmed * 20 USD at today's 3.6 + 2 ordered * 50 ILS
      actual: '360.00', // 5 received * 20 USD at 3.6
      landed: '100.00', // active allocations only
      fxEffect: '32.00', // 160 USD * (3.6 - 3.4 on the supplier confirmation day)
      returns: '180.00', // 50 USD at 3.6
      plannedMargin: '2240.00',
      expectedMargin: '2724.00',
      actualMargin: '2860.00', // (3500 - 180) - 360 - 100
      plannedPct: '64.0000',
      expectedPct: '77.8286',
      actualPct: '86.1446', // over revenue net of returns
    });
    expect(snap).toMatchObject({
      tenantId: TENANT,
      salesOrderId: 'so-1',
      currencyCode: 'ILS',
      calculationState: 'available',
      unavailableReasonsJson: [],
      calculatedAt: new Date(`${TODAY}T12:00:00.000Z`),
    });
    expect(snap.evidenceJson).toMatchObject({ salesOrderId: 'so-1', salesOrderNo: 'SO-1', baseCurrencyCode: 'ILS' });
    expect(snap.evidenceJson.rates).toHaveLength(2);
    expect(snap.evidenceJson.rates[0]).toMatchObject({
      currencyCode: 'USD',
      purchaseOrderId: 'po-a',
      commitment: { rate: '3.4', rateDate: '2026-01-05' },
      current: { rate: '3.6', rateDate: TODAY },
    });

    expect(result).toEqual({
      plannedMarginPct: 64,
      actualMarginPct: 86.1446,
      totalRevenue: 3500,
      totalCost: 360,
      totalLandedCost: 100,
    });
    expect(h.prisma.salesOrder.updateMany).toHaveBeenCalledWith({
      where: { id: 'so-1', tenantId: TENANT },
      data: { plannedMarginPct: 64, actualMarginPct: 86.1446 },
    });
  });

  it('writes the same figures when it updates an existing snapshot', async () => {
    const h = richScenario();
    await h.service.computeActualMargin('so-1');
    const { create, update } = h.prisma.finMarginSnapshot.upsert.mock.calls[0]![0];
    const { tenantId, salesOrderId, ...createRest } = create;
    expect(tenantId).toBe(TENANT);
    expect(salesOrderId).toBe('so-1');
    expect(update).toEqual(createRest);
  });

  it('falls back to the quotation margin for the planned cost when the lines carry no cost', async () => {
    const h = makeDb();
    h.addSalesOrder({ id: 'so-1', totalAmount: 'ILS 1000.00', linesJson: [{ quantity: 2 }], linkedQuotationJson: { marginPct: '25' } });
    await h.service.computeActualMargin('so-1');
    const snap = h.db.snapshots[0]!;
    expect(fixed(snap.plannedCostAmount)).toBe('750.00');
    expect(fixed(snap.plannedMarginAmount)).toBe('250.00');
    expect(fixed(snap.plannedMarginPct, 4)).toBe('25.0000');
    expect(snap.unavailableReasonsJson).not.toContain('planned_cost_unavailable');
  });

  it.each([
    ['no quotation', null],
    ['a quotation without a margin', { note: 'x' }],
    ['a margin that is not a number', { marginPct: 'abc' }],
  ])('has no planned cost with no line costs and %s', async (_label, quotation) => {
    const h = makeDb();
    h.addSalesOrder({ id: 'so-1', totalAmount: 'ILS 1000.00', linkedQuotationJson: quotation });
    await h.service.computeActualMargin('so-1');
    const snap = h.db.snapshots[0]!;
    expect(snap.plannedCostAmount).toBeNull();
    expect(snap.plannedMarginAmount).toBeNull();
    expect(snap.plannedMarginPct).toBeNull();
    expect(snap.unavailableReasonsJson).toContain('planned_cost_unavailable');
  });

  it('does not use the quotation margin when the order has no revenue', async () => {
    const h = makeDb();
    h.addSalesOrder({ id: 'so-1', totalAmount: 'ILS 0', linkedQuotationJson: { marginPct: 25 } });
    await h.service.computeActualMargin('so-1');
    expect(h.db.snapshots[0]!.plannedCostAmount).toBeNull();
  });

  it('marks the snapshot unavailable, with the reason, when the revenue currency has no rate', async () => {
    const h = makeDb();
    h.addSalesOrder({ id: 'so-1', currencyCode: 'EUR', totalAmount: 'EUR 500', linesJson: [{ quantity: 1, unitCostPrice: 100 }] });
    const result = await h.service.computeActualMargin('so-1');
    const snap = h.db.snapshots[0]!;
    expect(snap).toMatchObject({ revenueAmount: null, plannedCostAmount: null, calculationState: 'unavailable' });
    expect(snap.unavailableReasonsJson).toEqual(['revenue_fx_missing:EUR/ILS', 'planned_cost_unavailable']);
    expect(result).toEqual({ plannedMarginPct: null, actualMarginPct: null, totalRevenue: 0, totalCost: 0, totalLandedCost: 0 });
  });

  it('uses the order creation day for the revenue rate when it was never confirmed', async () => {
    const h = makeDb();
    h.rates['USD@2026-01-01'] = '3';
    h.addSalesOrder({ id: 'so-1', currencyCode: 'USD', totalAmount: 'USD 10', confirmedAt: null });
    await h.service.computeActualMargin('so-1');
    expect(fixed(h.db.snapshots[0]!.revenueAmount)).toBe('30.00');
  });

  it('is partial with no expected or actual cost when no purchase order backs the sales order', async () => {
    const h = makeDb();
    h.addSalesOrder({ id: 'so-1', totalAmount: 'ILS 1000', linesJson: [{ quantity: 1, unitCostPrice: 400 }] });
    const result = await h.service.computeActualMargin('so-1');
    const snap = h.db.snapshots[0]!;
    expect(snap).toMatchObject({
      expectedCostAmount: null,
      actualCostAmount: null,
      currencyEffectAmount: null,
      expectedMarginAmount: null,
      actualMarginAmount: null,
      calculationState: 'partial',
      unavailableReasonsJson: [],
    });
    expect(fixed(snap.landedCostAmount)).toBe('0.00');
    // with no actual or expected cost the result falls back to the planned cost
    expect(result.totalCost).toBe(400);
    expect(result.actualMarginPct).toBeNull();
  });

  it('drops the expected and actual cost, with the reason, when a supplier currency has no rate', async () => {
    const h = richScenario();
    h.db.purchaseOrderLines[1]!.currencyCode = 'GBP';
    await h.service.computeActualMargin('so-1');
    const snap = h.db.snapshots[0]!;
    expect(snap.expectedCostAmount).toBeNull();
    expect(snap.actualCostAmount).toBeNull();
    expect(snap.expectedMarginAmount).toBeNull();
    expect(snap.calculationState).toBe('partial');
    expect(snap.unavailableReasonsJson).toEqual(['supplier_fx_missing:GBP/ILS']);
  });

  it('needs the rate of today as well as the commitment-day rate for a supplier line', async () => {
    const h = richScenario();
    delete h.rates[`USD@${TODAY}`];
    h.rates[`USD@2026-01-01`] = '3.3';
    await h.service.computeActualMargin('so-1');
    expect(h.db.snapshots[0]!.unavailableReasonsJson).toContain('supplier_fx_missing:USD/ILS');
  });

  it('uses the ordered quantity when nothing is confirmed yet', async () => {
    const h = makeDb();
    h.addSalesOrder({ id: 'so-1', totalAmount: 'ILS 1000' });
    h.db.purchaseOrderLines.push({
      tenantId: TENANT,
      purchaseOrderId: 'po-a',
      currencyCode: 'ILS',
      quantity: D(3),
      confirmedQty: D(0),
      receivedQty: D(1),
      unitCost: D(10),
      purchaseOrder: { origin: 'sourced', createdAt: new Date('2026-01-01T00:00:00.000Z'), supplierConfirmedAt: null, sourceDemandGroup: { sourceSalesOrderId: 'so-1' } },
    });
    await h.service.computeActualMargin('so-1');
    expect(fixed(h.db.snapshots[0]!.expectedCostAmount)).toBe('30.00');
    expect(fixed(h.db.snapshots[0]!.actualCostAmount)).toBe('10.00');
  });

  it('marks the landed cost unavailable, with the reason, when an allocation has no base amount', async () => {
    const h = richScenario();
    h.db.allocations[1]!.baseAmount = null;
    await h.service.computeActualMargin('so-1');
    const snap = h.db.snapshots[0]!;
    expect(snap.landedCostAmount).toBeNull();
    expect(snap.expectedMarginAmount).toBeNull();
    expect(snap.actualMarginAmount).toBeNull();
    expect(snap.unavailableReasonsJson).toEqual(['landed_cost_fx_unavailable']);
  });

  it('notes a return credit it cannot convert and leaves it out', async () => {
    const h = richScenario();
    h.db.balanceEvents[0]!.currencyCode = 'JPY';
    await h.service.computeActualMargin('so-1');
    const snap = h.db.snapshots[0]!;
    expect(fixed(snap.returnCreditAmount)).toBe('0.00');
    expect(snap.unavailableReasonsJson).toEqual(['return_credit_fx_missing:JPY/ILS']);
    expect(snap.calculationState).toBe('partial');
  });

  it('gives no percentage when the base is zero', async () => {
    const h = makeDb();
    h.addSalesOrder({ id: 'so-1', totalAmount: 'ILS 0' });
    h.db.purchaseOrderLines.push({
      tenantId: TENANT,
      purchaseOrderId: 'po-a',
      currencyCode: 'ILS',
      quantity: D(1),
      confirmedQty: D(1),
      receivedQty: D(1),
      unitCost: D(10),
      purchaseOrder: { origin: 'sourced', createdAt: new Date('2026-01-01T00:00:00.000Z'), supplierConfirmedAt: null, sourceDemandGroup: { sourceSalesOrderId: 'so-1' } },
    });
    await h.service.computeActualMargin('so-1');
    const snap = h.db.snapshots[0]!;
    expect(fixed(snap.actualMarginAmount)).toBe('-10.00');
    expect(snap.actualMarginPct).toBeNull();
    expect(snap.expectedMarginPct).toBeNull();
  });

  it.each([
    ['missing', null],
    ['historical', { origin: 'external_history' }],
    ['in another tenant', { tenantId: OTHER_TENANT }],
  ])('returns no margin and writes no snapshot for a sales order that is %s', async (_label, extra) => {
    const h = makeDb();
    if (extra) h.addSalesOrder({ id: 'so-1', totalAmount: 'ILS 100', ...extra });
    const result = await h.service.computeActualMargin('so-1');
    expect(result).toEqual({ plannedMarginPct: null, actualMarginPct: null, totalRevenue: 0, totalCost: 0, totalLandedCost: 0 });
    expect(h.prisma.finMarginSnapshot.upsert).not.toHaveBeenCalled();
  });

  it('returns no margin rather than failing when the snapshot cannot be written', async () => {
    const h = richScenario();
    h.prisma.finMarginSnapshot.upsert.mockRejectedValue(new Error('db down'));
    await expect(h.service.computeActualMargin('so-1')).resolves.toEqual({
      plannedMarginPct: null,
      actualMarginPct: null,
      totalRevenue: 0,
      totalCost: 0,
      totalLandedCost: 0,
    });
  });

  it('reports the expected cost when there is no actual cost, and the planned cost when neither exists', async () => {
    const h = makeDb();
    h.addSalesOrder({ id: 'so-1', totalAmount: 'ILS 100' });
    h.prisma.finMarginSnapshot.upsert.mockResolvedValue({});
    h.db.snapshots[0] = { tenantId: TENANT, salesOrderId: 'so-1', expectedCostAmount: D(7), plannedCostAmount: D(9) };
    expect((await h.service.computeActualMargin('so-1')).totalCost).toBe(7);
    h.db.snapshots[0] = { tenantId: TENANT, salesOrderId: 'so-1', plannedCostAmount: D(9) };
    expect(await h.service.computeActualMargin('so-1')).toEqual({
      plannedMarginPct: null,
      actualMarginPct: null,
      totalRevenue: 0,
      totalCost: 9,
      totalLandedCost: 0,
    });
  });

  it('returns no margin when the snapshot cannot be read back', async () => {
    const h = makeDb();
    h.addSalesOrder({ id: 'so-1', totalAmount: 'ILS 100' });
    h.prisma.finMarginSnapshot.findFirst.mockResolvedValue(null);
    await expect(h.service.computeActualMargin('so-1')).resolves.toEqual({
      plannedMarginPct: null,
      actualMarginPct: null,
      totalRevenue: 0,
      totalCost: 0,
      totalLandedCost: 0,
    });
  });

  it('reads the snapshot of the active tenant', async () => {
    const h = makeDb();
    h.addSalesOrder({ id: 'so-1', totalAmount: 'ILS 100' });
    await h.service.computeActualMargin('so-1');
    expect(h.prisma.finMarginSnapshot.findFirst).toHaveBeenCalledWith({
      where: { salesOrderId: 'so-1', tenantId: TENANT },
    });
  });

  it('refreshOrderMargins writes the snapshot and leaves the order row update to it', async () => {
    const h = richScenario();
    await h.service.refreshOrderMargins('SO-1');
    expect(h.db.snapshots).toHaveLength(1);
    expect(h.prisma.salesOrder.update).not.toHaveBeenCalled();
    expect(h.prisma.salesOrder.updateMany).toHaveBeenCalledTimes(1);
  });

  it('refreshOrderMargins ignores an order number of another tenant', async () => {
    const h = richScenario();
    h.db.salesOrders[0]!.tenantId = OTHER_TENANT;
    await h.service.refreshOrderMargins('SO-1');
    expect(h.prisma.finMarginSnapshot.upsert).not.toHaveBeenCalled();
  });
});
