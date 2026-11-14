import { isHistoricalSalesOrder } from '../sales-orders/sales-order-history';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { paginateArray, type PagedResponse } from '../common/pagination';
import { ProductsService } from '../products/products.service';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import type { InventoryAllocationOption, InventoryProductOption } from './inventory.types';

const PRODUCT_SELECT = {
  id: true, defaultName: true, internalCode: true, baseUomCode: true,
  tracksSerial: true, tracksBatch: true,
} as const satisfies Prisma.CatalogProductSelect;
const ELIGIBLE_STATUSES = ['confirmed', 'in_progress', 'partially_fulfilled'];

function compareReference(a: { id: string; orderNo: string }, b: { id: string; orderNo: string }) {
  return a.orderNo.localeCompare(b.orderNo) || a.id.localeCompare(b.id);
}

@Injectable()
export class InventoryWriteOptionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly products: ProductsService,
    private readonly salesOrders: SalesOrdersService,
  ) {}

  async productOptions(limit: number, offset: number): Promise<PagedResponse<InventoryProductOption>> {
    if (!this.prisma.connectionEnabled) {
      const items = (await this.products.listProducts()).map((product) => ({
        id: product.id, defaultName: product.defaultName, internalCode: product.internalCode ?? '',
        baseUom: product.baseUom, tracksSerial: product.tracksSerial ?? false,
        tracksBatch: product.tracksBatch ?? false,
      })).sort((a, b) => a.defaultName.localeCompare(b.defaultName) || a.id.localeCompare(b.id));
      return paginateArray(items, offset, limit);
    }
    const where = { tenantId: this.tenantContext.getTenantId() };
    const [total, rows] = await Promise.all([
      this.prisma.catalogProduct.count({ where }),
      this.prisma.catalogProduct.findMany({ where, select: PRODUCT_SELECT,
        orderBy: [{ defaultName: 'asc' }, { id: 'asc' }], take: limit, skip: offset }),
    ]);
    return { total, limit, offset, items: rows.map((product) => ({
      id: product.id, defaultName: product.defaultName, internalCode: product.internalCode ?? '',
      baseUom: product.baseUomCode, tracksSerial: product.tracksSerial, tracksBatch: product.tracksBatch,
    })) };
  }

  async allocationOptions(productId: string, limit: number, offset: number): Promise<PagedResponse<InventoryAllocationOption>> {
    if (!this.prisma.connectionEnabled) {
      const product = (await this.products.listProducts()).find((item) => item.id === productId);
      if (!product) return paginateArray([], offset, limit);
      const orders = (await this.salesOrders.listSalesOrders()).filter((order) => !isHistoricalSalesOrder(order) && ELIGIBLE_STATUSES.includes(order.status));
      const options: InventoryAllocationOption[] = [];
      for (const order of orders) {
        const workspace = await this.salesOrders.getSalesOrderWorkspace(order.id);
        const lines = this.projectLines(workspace.lines, productId, product.defaultName, new Map(), order.id);
        if (lines.length) options.push({ id: order.id, orderNo: order.orderNo, lines });
      }
      return paginateArray(options.sort(compareReference), offset, limit);
    }
    const tenantId = this.tenantContext.getTenantId();
    const product = await this.prisma.catalogProduct.findFirst({
      where: { id: productId, tenantId }, select: { id: true, defaultName: true },
    });
    if (!product) return paginateArray([], offset, limit);
    const orders = await this.prisma.salesOrder.findMany({
      where: { AND: [{ origin: { not: 'external_history' } }, { status: { not: 'historical_executed' } }], tenantId, status: { in: ELIGIBLE_STATUSES } },
      select: { id: true, orderNo: true, status: true, linesJson: true },
      orderBy: [{ orderNo: 'asc' }, { id: 'asc' }],
    });
    const reserved = orders.length ? await this.prisma.logInventoryAllocation.groupBy({
      by: ['salesOrderId', 'sourceSalesOrderLineId'],
      where: { tenantId, salesOrderId: { in: orders.map((order) => order.id) },
        salesOrder: { tenantId }, status: { not: 'released' } },
      _sum: { quantity: true, releasedQty: true },
    }) : [];
    const held = new Map(reserved.map((row) => [
      `${row.salesOrderId}:${row.sourceSalesOrderLineId}`,
      new Prisma.Decimal(row._sum.quantity ?? 0).sub(row._sum.releasedQty ?? 0),
    ]));
    const items: InventoryAllocationOption[] = [];
    for (const order of orders) {
      const lines = this.projectLines(order.linesJson, product.id, product.defaultName, held, order.id);
      if (lines.length) items.push({ id: order.id, orderNo: order.orderNo, lines });
    }
    return paginateArray(items, offset, limit);
  }

  private projectLines(raw: unknown, productId: string, productName: string,
    held: Map<string, Prisma.Decimal>, orderId: string): InventoryAllocationOption['lines'] {
    if (!Array.isArray(raw)) return [];
    const lines: InventoryAllocationOption['lines'] = [];
    for (const candidate of raw) {
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue;
      const line = candidate as Record<string, unknown>;
      if (typeof line.id !== 'string' || line.productId !== productId || typeof line.uom !== 'string') continue;
      if (typeof line.quantity !== 'number' || !Number.isFinite(line.quantity)) continue;
      const delivered = typeof line.deliveredQty === 'number' && Number.isFinite(line.deliveredQty) ? line.deliveredQty : 0;
      const remaining = new Prisma.Decimal(line.quantity).sub(delivered).sub(held.get(`${orderId}:${line.id}`) ?? 0);
      if (remaining.lte(0)) continue;
      lines.push({ id: line.id, productId, productName, uom: line.uom, remainingQty: remaining.toNumber() });
    }
    return lines.sort((a, b) => a.id.localeCompare(b.id));
  }
}
