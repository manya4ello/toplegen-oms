import type { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import {
  positionFromMovements,
  type LedgerMovementRow,
} from '../inventory/product-position';
import {
  outstandingPurchaseStatuses,
  purchaseOwnerWhere,
} from '../procurement/open-purchase-orders';
import { remainingPurchaseLines } from '../reports/purchase-analytics';

export function unavailableStock() {
  return {
    onHand: null,
    reserved: null,
    available: null,
    quarantine: null,
    identities: null,
  };
}
function quantities(rows: LedgerMovementRow[]) {
  const value = positionFromMovements(rows);
  return {
    onHand: value.onHand.toNumber(),
    reserved: value.reserved.toNumber(),
    available: value.onHand.sub(value.reserved).toNumber(),
    quarantine: value.quarantine.toNumber(),
  };
}

async function stock(
  db: Prisma.TransactionClient,
  tenantId: string,
  productId: string,
) {
  const rows = await db.logInventoryMovement.groupBy({
    where: { tenantId, productId },
    by: [
      'serialNumber',
      'batchNumber',
      'movementType',
      'toBucket',
      'fromBucket',
    ],
    _sum: { quantity: true },
    orderBy: [{ batchNumber: 'asc' }, { serialNumber: 'asc' }],
  });
  const movements = rows.map((row) => ({
    ...row,
    quantity: row._sum.quantity ?? 0,
  }));
  const groups = new Map<string, typeof movements>();
  for (const row of movements) {
    if (!row.serialNumber && !row.batchNumber) continue;
    const key = JSON.stringify([row.serialNumber, row.batchNumber]);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const identities = Array.from(groups.values(), (group) => ({
    serialNumber: group[0]!.serialNumber,
    batchNumber: group[0]!.batchNumber,
    ...quantities(group),
  }));
  return { ...quantities(movements), identities };
}

async function orders(
  db: Prisma.TransactionClient,
  tenantId: string,
  productId: string,
  actor: AuthUser,
) {
  const rows = await db.procPurchaseOrder.findMany({
    where: {
      tenantId,
      status: { in: outstandingPurchaseStatuses },
      ...(await purchaseOwnerWhere(db, tenantId, actor)),
      OR: [
        { lines: { some: { tenantId, productId } } },
        { lines: { none: {} }, linesJson: { array_contains: [{ productId }] } },
      ],
    },
    select: {
      linesJson: true,
      lines: {
        where: { tenantId, productId },
        select: { productId: true, quantity: true, receivedQty: true },
      },
    },
  });
  let count = 0;
  for (const order of rows) {
    const lines = remainingPurchaseLines(
      order.lines.length ? order.lines : order.linesJson,
    ).filter((l) => l.productId === productId);
    if (lines.some((line) => line.quantity !== null)) count++;
    else if (lines.length) return null;
  }
  return count;
}

export async function productStockProjection(
  db: Prisma.TransactionClient,
  tenantId: string,
  productId: string,
  actor?: AuthUser,
) {
  const permitted = actor?.tenantId === tenantId ? actor : undefined;
  const [availability, openPurchaseOrders] = await Promise.all([
    permitted?.permissions.includes('inventory.read')
      ? stock(db, tenantId, productId)
      : unavailableStock(),
    permitted?.permissions.includes('purchase_order.read')
      ? orders(db, tenantId, productId, permitted)
      : null,
  ]);
  return { availability, openPurchaseOrders };
}
