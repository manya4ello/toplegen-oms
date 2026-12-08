import type { Prisma } from '@prisma/client';
import { assertSalesOrderCustomerResolved } from './sales-order-history';

export const shipmentBuyerFields = {
  sourceSalesOrderId: true,
  linkedSalesOrderJson: true,
  linkedSalesOrderNo: true,
} as const;

/** Check the current SO behind both normalized shipments and legacy snapshots. */
export async function assertShipmentDocumentBuyer(
  db: Prisma.TransactionClient,
  tenantId: string,
  shipment: Prisma.LogShipmentGetPayload<{
    select: typeof shipmentBuyerFields;
  }>,
): Promise<void> {
  const legacy = shipment.linkedSalesOrderJson as {
    id?: string;
    orderNo?: string;
  } | null;
  const ids = [shipment.sourceSalesOrderId, legacy?.id].filter(
    (value): value is string =>
      typeof value === 'string' &&
      /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value),
  );
  const numbers = [shipment.linkedSalesOrderNo, legacy?.orderNo].filter(
    (value): value is string => typeof value === 'string' && !!value,
  );
  if (!ids.length && !numbers.length) return;
  const unresolved = await db.salesOrder.findFirst({
    where: {
      tenantId,
      companyId: null,
      poBuyerKey: { not: null },
      OR: [{ id: { in: ids } }, { orderNo: { in: numbers } }],
    },
    select: { companyId: true, poBuyerKey: true },
  });
  if (unresolved) assertSalesOrderCustomerResolved(unresolved);
}
