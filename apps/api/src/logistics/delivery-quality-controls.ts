import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { inventoryQuantity } from '../inventory/inventory-quantity';
import type { CommitmentLine } from '../sales-orders/delivery-performance';
import type { SalesOrderLine } from '../sales-orders/sales-orders.types';
import type { ShipmentWorkspace } from './logistics.types';

export type Tx = Prisma.TransactionClient;
export type QualityLoad = {
  id: string;
  orderLineId: string | null;
  productId: string | null;
  uom: string;
  quantity: Prisma.Decimal;
  moved: Prisma.Decimal;
  loadFactsHash: string;
  onHold: boolean;
  batchNumber: string | null;
  serialNumber: string | null;
};
export type QualityEvent = { id: string; loadId: string; quantity: Prisma.Decimal };
export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function textValue(value: unknown, name: string, max = 1000) {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new BadRequestException('Invalid ' + name);
  return value.trim();
}
export function dateValue(value: unknown) {
  const date =
    typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(value + 'T00:00:00Z') : null;
  if (!date || !Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== value)
    throw new BadRequestException('Invalid calendar date');
  return value as string;
}
export function identity(value: unknown, name: string) {
  if (typeof value !== 'string' || !uuid.test(value)) throw new BadRequestException('Invalid ' + name);
  return value.toLowerCase();
}
export function fingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
export function replay<T extends { requestHash: string }>(row: T, hash: string) {
  if (row.requestHash !== hash) throw new ConflictException('Operation already records different evidence');
  return row;
}

export async function lockQualityOrder(tx: Tx, tenantId: string, orderId: string) {
  await tx.$executeRaw(
    Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${'sales-order-confirm:' + tenantId + ':' + orderId}, 0::bigint))`,
  );
  await tx.$queryRaw(
    Prisma.sql`SELECT id FROM sales_orders WHERE id = ${identity(orderId, 'orderId')}::uuid AND "tenantId" = ${tenantId} FOR UPDATE`,
  );
}
export async function lockQualityShipment(tx: Tx, tenantId: string, shipmentId: string) {
  await tx.$executeRaw(
    Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${'shipment:' + tenantId + ':' + shipmentId}))`,
  );
}
export const byRevision = { revision: 'desc' as const };

export const qualityOrderFields = {
  id: true,
  orderNo: true,
  status: true,
  origin: true,
  linesJson: true,
  companyId: true,
  customerCompanyName: true,
  currencyCode: true,
  paymentTerms: true,
  incoterm: true,
  sourceReference: true,
  sourceDocumentHash: true,
  sourceQuotationRevisionId: true,
  sourceQuotationRevisionNo: true,
} as const;
export function agreedOrderFacts(order: Prisma.SalesOrderGetPayload<{ select: typeof qualityOrderFields }>) {
  return {
    customer: order.customerCompanyName,
    companyId: order.companyId,
    currency: order.currencyCode,
    paymentTerms: order.paymentTerms,
    incoterm: order.incoterm,
    reference: order.sourceReference,
    sourceDocumentHash: order.sourceDocumentHash,
    quotationRevision: order.sourceQuotationRevisionNo,
    quotationRevisionId: order.sourceQuotationRevisionId,
    lines: (order.linesJson as unknown as SalesOrderLine[]).map((line) => ({
      id: line.id,
      productId: line.productId ?? null,
      requestedText: line.requestedText,
      productName: line.productName,
      quantity: inventoryQuantity(line.quantity).toFixed(),
      uom: line.uom,
      unitPrice: line.unitPrice,
      quotationLineId: line.sourceQuotationLineId ?? null,
    })),
  };
}

export async function readPhysicalSource(tx: Tx, tenantId: string, shipmentId: string) {
  const shipment = await tx.logShipment.findFirst({
    where: { id: shipmentId, tenantId },
    select: {
      direction: true,
      status: true,
      origin: true,
      sourceSalesOrderId: true,
      linkedSalesOrderJson: true,
      loadsJson: true,
      receiptsJson: true,
      lines: {
        where: { tenantId },
        select: {
          id: true,
          sourceSalesOrderLineId: true,
          productId: true,
          quantity: true,
          customerDispatchedQty: true,
          uom: true,
          holdReason: true,
          inventoryAllocation: { select: { id: true, serialNumber: true, batchNumber: true } },
        },
      },
      events: {
        where: {
          tenantId,
          eventType: { in: ['customer_delivery', 'hold', 'release', 'damage', 'document_discrepancy'] },
        },
        orderBy: { id: 'asc' },
        select: { id: true, shipmentLineId: true, quantity: true, eventType: true },
      },
    },
  });
  if (!shipment) throw new NotFoundException('Shipment not found');
  if (
    shipment.direction === 'incoming' ||
    shipment.origin === 'external_history' ||
    shipment.status === 'historical_executed'
  )
    throw new ConflictException('Shipment has no customer delivery source');
  const orderId =
    shipment.sourceSalesOrderId ?? (shipment.linkedSalesOrderJson as { id?: string } | null)?.id;
  if (!orderId) throw new ConflictException('Shipment has no linked customer order');
  const legacy = shipment.direction === 'legacy';
  const loads: QualityLoad[] = legacy
    ? (shipment.loadsJson as unknown as ShipmentWorkspace['loads']).map((line) => ({
        id: line.id,
        orderLineId: line.linkedSalesOrderLineId,
        productId: line.productId,
        uom: line.uom,
        quantity: new Prisma.Decimal(line.quantity),
        moved: new Prisma.Decimal(line.deliveredQty ?? 0),
        batchNumber: null,
        serialNumber: null,
        onHold:
          !!line.operatorHoldReason ||
          shipment.status === 'in_customs' ||
          line.operatorBucket === 'exception' ||
          !line.linkedPurchaseOrderLineId,
        loadFactsHash: fingerprint([
          line.id,
          line.productId,
          line.uom,
          line.quantity,
          line.linkedSalesOrderLineId,
          line.linkedPurchaseOrderLineId,
          line.qualityControlEpoch ?? null,
        ]),
      }))
    : shipment.lines.map((line) => ({
        id: line.id,
        orderLineId: line.sourceSalesOrderLineId,
        productId: line.productId,
        uom: line.uom,
        quantity: line.quantity,
        moved: line.customerDispatchedQty,
        batchNumber: line.inventoryAllocation?.batchNumber ?? null,
        serialNumber: line.inventoryAllocation?.serialNumber ?? null,
        onHold: !!line.holdReason,
        loadFactsHash: fingerprint([
          line.id,
          line.sourceSalesOrderLineId,
          line.productId,
          line.quantity.toFixed(),
          line.uom,
          line.inventoryAllocation?.id,
          line.inventoryAllocation?.batchNumber,
          line.inventoryAllocation?.serialNumber,
          shipment.events
            .filter(
              (e) =>
                e.eventType !== 'customer_delivery' && (!e.shipmentLineId || e.shipmentLineId === line.id),
            )
            .map((e) => e.id),
        ]),
      }));
  const events: QualityEvent[] = legacy
    ? (shipment.receiptsJson as unknown as ShipmentWorkspace['receipts'])
        .filter((row) => row.eventType === 'delivery')
        .map((row) => ({ id: row.id, loadId: row.loadId, quantity: new Prisma.Decimal(row.quantity) }))
    : shipment.events.flatMap((row) =>
        row.eventType === 'customer_delivery' && row.shipmentLineId && row.quantity
          ? [{ id: row.id, loadId: row.shipmentLineId, quantity: row.quantity }]
          : [],
      );
  return { orderId, loads, events, legacy };
}

export async function qualityLine(
  tx: Tx,
  tenantId: string,
  orderId: string,
  orderLineId: string | null,
  productId: string | null,
  uom: string,
) {
  await lockQualityOrder(tx, tenantId, orderId);
  const current = await tx.salesDeliveryCommitment.findFirst({
    where: { tenantId, orderId },
    orderBy: byRevision,
  });
  if (!current) return null;
  const commitmentLines = current.linesJson as unknown as CommitmentLine[];
  const target = commitmentLines.find((row) => row.id === orderLineId);
  if (!target && commitmentLines.some((row) => row.releaseCriteria))
    throw new ConflictException('Verify the changed order line against the agreed revision');
  if (!target?.releaseCriteria) return null;
  const order = await tx.salesOrder.findFirst({
    where: { id: orderId, tenantId },
    select: qualityOrderFields,
  });
  if (!order || current.factsHash !== fingerprint(agreedOrderFacts(order)))
    throw new ConflictException('Review the changed order requirements before release');
  const actual = (order?.linesJson as unknown as SalesOrderLine[] | undefined)?.find(
    (line) => line.id === orderLineId,
  );
  if (
    !actual ||
    productId !== target.productId ||
    actual.productId !== target.productId ||
    uom !== target.uom ||
    actual.uom !== target.uom ||
    !new Prisma.Decimal(actual.quantity).equals(target.quantity)
  )
    throw new ConflictException('Order line has changed since agreement');
  return { current, target };
}

/** Called under the normal shipment lock in the same transaction as the physical issue. */
export async function consumeQualityRelease(
  tx: Tx,
  tenantId: string,
  shipmentId: string,
  load: Pick<QualityLoad, 'id' | 'orderLineId' | 'productId' | 'uom'>,
  orderId: string,
  quantity: Prisma.Decimal,
) {
  const line = await qualityLine(tx, tenantId, orderId, load.orderLineId, load.productId, load.uom);
  if (!line) return [];
  const actual = (await readPhysicalSource(tx, tenantId, shipmentId)).loads.find((row) => row.id === load.id);
  if (!actual || actual.onHold) throw new ConflictException('Controlled shipment line is on hold');
  const permits = await tx.shipmentQualityRelease.findMany({
    where: {
      tenantId,
      shipmentId,
      loadId: load.id,
      orderLineId: line.target.id,
      commitmentId: line.current.id,
      loadFactsHash: actual.loadFactsHash,
    },
    orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
  });
  let remaining = quantity;
  const used = [];
  for (const permit of permits) {
    const amount = Prisma.Decimal.min(permit.quantity.sub(permit.consumed), remaining);
    if (!amount.gt(0)) continue;
    await tx.shipmentQualityRelease.update({
      where: { id: permit.id, tenantId },
      data: { consumed: { increment: amount } },
    });
    used.push({ releaseId: permit.id, quantity: amount.toFixed() });
    remaining = remaining.sub(amount);
    if (remaining.isZero()) break;
  }
  if (remaining.gt(0))
    throw new ConflictException({
      code: 'SHIPMENT_RELEASE_REQUIRED',
      message: 'An inspection release for this quantity and order revision is required',
    });
  return used;
}

export async function requireLegacyIssueIdentity(tx: Tx, tenantId: string, productId: string | null) {
  const product =
    productId &&
    (await tx.catalogProduct.findFirst({
      where: { id: productId, tenantId },
      select: { tracksSerial: true, tracksBatch: true },
    }));
  if (!product || product.tracksBatch || product.tracksSerial)
    throw new ConflictException({
      code: 'CONTROLLED_LEGACY_IDENTITY_REQUIRED',
      message: 'Issue this controlled item through an outbound shipment from a batch or serial allocation',
    });
}
