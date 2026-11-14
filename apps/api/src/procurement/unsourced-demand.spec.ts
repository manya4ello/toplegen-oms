import { ProcurementService } from './procurement.service';

const noop = {
  recordEvent: jest.fn(),
  createAlert: jest.fn(),
  createHandoff: jest.fn(),
};

interface DemandItem {
  id: string;
  sourceId: string | null;
  description: string;
  needQty: number;
  awardedQty: number;
}

interface DemandGroup {
  id: string;
  tenantId: string;
  status: string;
  orderStatus: string;
  orderOrigin: string;
  items: DemandItem[];
}

function item(overrides: Partial<DemandItem> = {}): DemandItem {
  return {
    id: 'item-1',
    sourceId: 'line-1',
    description: 'Widget A',
    needQty: 10,
    awardedQty: 4,
    ...overrides,
  };
}

function group(overrides: Partial<DemandGroup> = {}): DemandGroup {
  return {
    id: 'group-1',
    tenantId: 'tenant-1',
    status: 'open',
    orderStatus: 'confirmed',
    orderOrigin: 'manual',
    items: [item()],
    ...overrides,
  };
}

/**
 * Stands in for PostgreSQL: applies the where-clause the service sends to the
 * fixture groups, so a wrong filter shows up as a wrong result.
 */
function databaseWith(groups: DemandGroup[]) {
  return {
    connectionEnabled: true,
    procSupplierInquiry: { findMany: jest.fn().mockResolvedValue([]) },
    procSupplierOffer: { findMany: jest.fn().mockResolvedValue([]) },
    procPurchaseOrder: { findMany: jest.fn().mockResolvedValue([]) },
    procDemandGroup: {
      findMany: jest.fn(async ({ where }: { where: any }) =>
        groups
          .filter(
            (g) =>
              g.tenantId === where.tenantId &&
              where.status.in.includes(g.status) &&
              g.orderStatus === where.sourceSalesOrder.status &&
              g.orderOrigin !== where.sourceSalesOrder.origin.not,
          )
          .map((g) => ({
            id: g.id,
            sourceSalesOrderId: `order-of-${g.id}`,
            sourceSalesOrderNoSnapshot: `SO-${g.id}`,
            items: g.items.map((i) => ({
              ...i,
              productId: null,
              uom: 'pcs',
              needQty: { toNumber: () => i.needQty },
              awardedQty: { toNumber: () => i.awardedQty },
            })),
          })),
      ),
    },
  };
}

function serviceWith(prisma: unknown, salesOrders: unknown = {}) {
  return new ProcurementService(
    salesOrders as never,
    prisma as never,
    noop as never,
    noop as never,
    { getTenantId: () => 'tenant-1' } as never,
    noop as never,
    {} as never,
  );
}

async function unsourcedDemand(service: ProcurementService) {
  return (await service.getProcurementWorkspace()).unsourcedDemand;
}

describe('unsourced sales-order demand (database mode)', () => {
  it('lists the open quantity of a confirmed order line with what is already procured', async () => {
    const service = serviceWith(databaseWith([group()]));

    await expect(unsourcedDemand(service)).resolves.toEqual([
      {
        demandGroupId: 'group-1',
        demandItemId: 'item-1',
        salesOrderId: 'order-of-group-1',
        salesOrderNo: 'SO-group-1',
        salesOrderLineId: 'line-1',
        productId: null,
        productName: 'Widget A',
        requestedText: 'Widget A',
        openQty: 6,
        procuredQty: 4,
        uom: 'pcs',
      },
    ]);
  });

  it('never rebuilds demand from order JSON when the database is available', async () => {
    const salesOrders = { listSalesOrders: jest.fn() };
    const service = serviceWith(databaseWith([group()]), salesOrders);

    await unsourcedDemand(service);

    expect(salesOrders.listSalesOrders).not.toHaveBeenCalled();
  });

  it.each([
    ['a draft order', group({ orderStatus: 'draft' })],
    [
      'an imported historical order',
      group({ orderOrigin: 'external_history' }),
    ],
    ['a closed demand group', group({ status: 'closed' })],
    ['another tenant', group({ tenantId: 'tenant-2' })],
  ])('does not list demand of %s', async (_name, excluded) => {
    const service = serviceWith(databaseWith([excluded]));

    await expect(unsourcedDemand(service)).resolves.toEqual([]);
  });

  it('drops fully awarded lines and lines that have no order line to point at', async () => {
    const service = serviceWith(
      databaseWith([
        group({
          items: [
            item({ id: 'covered', needQty: 5, awardedQty: 5 }),
            item({ id: 'over-awarded', needQty: 5, awardedQty: 7 }),
            item({ id: 'orphan', sourceId: null }),
            item({ id: 'open', sourceId: 'line-open' }),
          ],
        }),
      ]),
    );

    const demand = await unsourcedDemand(service);

    expect(demand.map((d) => d.demandItemId)).toEqual(['open']);
  });

  it('shows no unsourced demand on a supplier company page', async () => {
    const companies = {
      getCompanyWorkspace: jest
        .fn()
        .mockResolvedValue({ company: { displayName: 'Acme' } }),
    };
    const service = new ProcurementService(
      {} as never,
      databaseWith([group()]) as never,
      noop as never,
      noop as never,
      { getTenantId: () => 'tenant-1' } as never,
      noop as never,
      companies as never,
    );

    await expect(
      service.getProcurementWorkspace('company-1'),
    ).resolves.toMatchObject({ unsourcedDemand: [] });
  });
});

describe('unsourced sales-order demand (no-database development mode)', () => {
  function salesOrdersWith(
    orders: Array<{ id: string; status: string; origin?: string }>,
    lines: Array<{
      openQty: number;
      reservedQty: number;
      procuredQty: number;
    }> = [{ openQty: 2, reservedQty: 0, procuredQty: 0 }],
  ) {
    return {
      listSalesOrders: jest.fn().mockResolvedValue(orders),
      getSalesOrderWorkspace: jest.fn(async (id: string) => ({
        order: { id, orderNo: `SO-${id}` },
        lines: lines.map((line, index) => ({
          id: `${id}-line-${index}`,
          productName: 'Widget',
          requestedText: 'Widget',
          uom: 'pcs',
          ...line,
        })),
      })),
    };
  }

  const noDatabase = { connectionEnabled: false };

  it('lists an order that is still being worked on', async () => {
    const service = serviceWith(
      noDatabase,
      salesOrdersWith([{ id: 'live', status: 'confirmed' }]),
    );

    const demand = await unsourcedDemand(service);

    expect(demand).toHaveLength(1);
    expect(demand[0]).toMatchObject({
      salesOrderId: 'live',
      salesOrderNo: 'SO-live',
      openQty: 2,
    });
  });

  it.each([
    ['draft', { status: 'draft' }],
    ['cancelled', { status: 'cancelled' }],
    ['completed', { status: 'completed' }],
    ['closed', { status: 'closed' }],
    ['historical', { status: 'historical_executed' }],
    [
      'imported from history',
      { status: 'confirmed', origin: 'external_history' },
    ],
  ])('does not list demand of an order that is %s', async (_name, order) => {
    const service = serviceWith(
      noDatabase,
      salesOrdersWith([{ id: 'excluded', ...order }]),
    );

    await expect(unsourcedDemand(service)).resolves.toEqual([]);
  });

  it('lists a line only while quantity is left after reservations and procurement', async () => {
    const service = serviceWith(
      noDatabase,
      salesOrdersWith(
        [{ id: 'live', status: 'confirmed' }],
        [
          { openQty: 5, reservedQty: 2, procuredQty: 1 },
          { openQty: 5, reservedQty: 3, procuredQty: 2 },
          { openQty: 5, reservedQty: 0, procuredQty: 5 },
        ],
      ),
    );

    const demand = await unsourcedDemand(service);

    expect(demand.map((d) => d.salesOrderLineId)).toEqual(['live-line-0']);
  });
});
