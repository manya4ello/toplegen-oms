import { Prisma } from '@prisma/client';
import { InventoryWriteOptionsService } from './inventory-write-options.service';

const productId = '11111111-1111-4111-8111-111111111111';
const product = { id: productId, defaultName: 'Catalog cutter', internalCode: null,
  baseUomCode: 'pcs', tracksSerial: true, tracksBatch: false, costPrice: 'PRICE-CANARY' };
function setup(connected = true) {
  const prisma = {
    connectionEnabled: connected,
    catalogProduct: { count: jest.fn().mockResolvedValue(1), findMany: jest.fn().mockResolvedValue([product]),
      findFirst: jest.fn().mockResolvedValue(product) },
    salesOrder: { findMany: jest.fn().mockResolvedValue([]) },
    logInventoryAllocation: { groupBy: jest.fn().mockResolvedValue([]) },
  };
  const products = { listProducts: jest.fn().mockResolvedValue([{ ...product, baseUom: 'pcs' }]) };
  const salesOrders = { listSalesOrders: jest.fn().mockResolvedValue([]), getSalesOrderWorkspace: jest.fn() };
  const service = new InventoryWriteOptionsService(prisma as never,
    { getTenantId: () => 'tenant-A' } as never, products as never, salesOrders as never);
  return { service, prisma, products, salesOrders };
}

describe('inventory writer allowlisted projections', () => {
  it('selects only catalog identity/UOM/tracking without depending on stock rows', async () => {
    const { service, prisma } = setup();
    const result = await service.productOptions(200, 5);
    expect(result.items).toEqual([{ id: productId, defaultName: 'Catalog cutter', internalCode: '',
      baseUom: 'pcs', tracksSerial: true, tracksBatch: false }]);
    expect(prisma.catalogProduct.findMany).toHaveBeenCalledWith({ where: { tenantId: 'tenant-A' },
      select: { id: true, defaultName: true, internalCode: true, baseUomCode: true, tracksSerial: true, tracksBatch: true },
      orderBy: [{ defaultName: 'asc' }, { id: 'asc' }], take: 200, skip: 5 });
    expect(prisma.catalogProduct.count).toHaveBeenCalledWith({ where: { tenantId: 'tenant-A' } });
    expect(JSON.stringify(result)).not.toContain('CANARY');
  });

  it('subtracts outstanding reserves after partial releases and never serializes customer line fields', async () => {
    const { service, prisma } = setup();
    prisma.salesOrder.findMany.mockResolvedValue([{ id: 'order-a', orderNo: 'SO-1', status: 'confirmed',
      customerCompanyName: 'CUSTOMER-CANARY', sourceReference: 'EXTERNAL-CANARY',
      linesJson: [
        { id: 'line-a', productId, quantity: 10, deliveredQty: 2, uom: 'pcs',
          productName: 'CUSTOMER-FREE-TEXT', requestedText: 'REQUESTED-CANARY', unitPrice: 999 },
        { id: 'zero-line', productId, quantity: 3, deliveredQty: 3, uom: 'pcs' },
        { id: 'other-product', productId: 'foreign-product', quantity: 20, deliveredQty: 0, uom: 'pcs' },
      ] } ] as never);
    prisma.logInventoryAllocation.groupBy.mockResolvedValue([{ salesOrderId: 'order-a', sourceSalesOrderLineId: 'line-a',
      _sum: { quantity: new Prisma.Decimal(5), releasedQty: new Prisma.Decimal(2) } }] as never);
    const result = await service.allocationOptions(productId, 200, 0);
    expect(result.items).toEqual([{ id: 'order-a', orderNo: 'SO-1', lines: [{ id: 'line-a', productId,
      productName: 'Catalog cutter', uom: 'pcs', remainingQty: 5 }] }]);
    expect(Object.keys(result.items[0]).sort()).toEqual(['id', 'lines', 'orderNo']);
    expect(Object.keys(result.items[0].lines[0]).sort()).toEqual(['id', 'productId', 'productName', 'remainingQty', 'uom']);
    expect(JSON.stringify(result)).not.toMatch(/CANARY|FREE-TEXT/);
    expect(prisma.salesOrder.findMany).toHaveBeenCalledWith({
      where: { tenantId: 'tenant-A', status: { in: ['confirmed', 'in_progress', 'partially_fulfilled'] }, AND: [{ origin: { not: 'external_history' } }, { status: { not: 'historical_executed' } }] },
      select: { id: true, orderNo: true, status: true, linesJson: true }, orderBy: [{ orderNo: 'asc' }, { id: 'asc' }],
    });
    expect(prisma.logInventoryAllocation.groupBy).toHaveBeenCalledWith({
      by: ['salesOrderId', 'sourceSalesOrderLineId'],
      where: { tenantId: 'tenant-A', salesOrderId: { in: ['order-a'] }, salesOrder: { tenantId: 'tenant-A' }, status: { not: 'released' } },
      _sum: { quantity: true, releasedQty: true },
    });
  });

  it('returns no order fields or allocation aggregates for a product outside the current tenant', async () => {
    const { service, prisma } = setup();
    prisma.catalogProduct.findFirst.mockResolvedValue(null as never);
    expect(await service.allocationOptions(productId, 200, 0)).toEqual({ items: [], total: 0, limit: 200, offset: 0 });
    expect(prisma.catalogProduct.findFirst).toHaveBeenCalledWith({ where: { id: productId, tenantId: 'tenant-A' }, select: { id: true, defaultName: true } });
    expect(prisma.salesOrder.findMany).not.toHaveBeenCalled();
    expect(prisma.logInventoryAllocation.groupBy).not.toHaveBeenCalled();
  });

  it('excludes fully reserved and malformed lines and keeps exact decimal arithmetic', async () => {
    const { service, prisma } = setup();
    prisma.salesOrder.findMany.mockResolvedValue([{ id: 'order-a', orderNo: 'SO-1', linesJson: [
      { id: 'full', productId, quantity: 2, deliveredQty: 0, uom: 'pcs' },
      { id: 'fraction', productId, quantity: 0.3, deliveredQty: 0.1, uom: 'pcs' },
      { id: 'bad', productId, quantity: 'not-a-number', uom: 'pcs' }, null,
    ] }] as never);
    prisma.logInventoryAllocation.groupBy.mockResolvedValue([
      { salesOrderId: 'order-a', sourceSalesOrderLineId: 'full', _sum: { quantity: new Prisma.Decimal(2), releasedQty: null } },
      { salesOrderId: 'order-a', sourceSalesOrderLineId: 'fraction', _sum: { quantity: new Prisma.Decimal(0.1), releasedQty: null } },
    ] as never);
    expect((await service.allocationOptions(productId, 1, 0)).items[0].lines).toEqual([
      { id: 'fraction', productId, productName: 'Catalog cutter', uom: 'pcs', remainingQty: 0.1 },
    ]);
  });

  it('uses existing memory seeds with the same allowlist and stable ID tie-breaker', async () => {
    const { service, prisma, products, salesOrders } = setup(false);
    products.listProducts.mockResolvedValue([{ ...product, id: 'z', baseUom: 'pcs' }, { ...product, id: productId, baseUom: 'pcs' }] as never);
    salesOrders.listSalesOrders.mockResolvedValue([
      { id: 'z-order', orderNo: 'SO-1', status: 'confirmed' },
      { id: 'a-order', orderNo: 'SO-1', status: 'in_progress' },
      { id: 'closed-order', orderNo: 'SO-1', status: 'closed' },
    ] as never);
    salesOrders.getSalesOrderWorkspace.mockResolvedValue({ lines: [{ id: 'line', productId,
      quantity: 2, deliveredQty: 1, uom: 'pcs', requestedText: 'PRIVATE-CANARY' }] });
    expect((await service.productOptions(1, 0)).items[0].id).toBe(productId);
    const page = await service.allocationOptions(productId, 1, 1);
    expect(page.total).toBe(2);
    expect(page.items[0].id).toBe('z-order');
    expect(JSON.stringify(page)).not.toContain('CANARY');
    expect(prisma.salesOrder.findMany).not.toHaveBeenCalled();
  });
});
