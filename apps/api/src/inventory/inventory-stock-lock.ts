import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { positionFromMovements, type StockIdentity } from './product-position';

type Tx = Prisma.TransactionClient;
export interface StockLockIdentity extends StockIdentity { productId: string }

/** Owning PO/shipment locks must precede this fence; numbering locks follow it. */
export async function lockInventoryStock(tx: Tx, tenantId: string, rows: readonly StockLockIdentity[]): Promise<void> {
  for (const productId of [...new Set(rows.map((row) => row.productId))].sort()) {
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`inventory-product:${tenantId}:${productId}`}))`);
  }
  const identities = new Set<string>();
  for (const row of rows) {
    if (row.serialNumber) identities.add(`inventory-serial:${tenantId}:${row.serialNumber}`);
    if (row.batchNumber) identities.add(`inventory-batch:${tenantId}:${row.productId}:${row.batchNumber}`);
  }
  for (const key of [...identities].sort()) {
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
  }
}

/** Read only under the product fence: ledger and durable allocations are joint evidence. */
export async function assertFreeInventory(tx: Tx, tenantId: string, productId: string, quantity: Prisma.Decimal, identity?: StockIdentity): Promise<void> {
  const [movements, allocations] = await Promise.all([
    tx.logInventoryMovement.findMany({ where: { tenantId, productId } }),
    tx.logInventoryAllocation.findMany({ where: { tenantId, productId } }),
  ]);
  const aggregate = positionFromMovements(movements);
  const active = allocations.reduce((sum, allocation) => sum.add(Prisma.Decimal.max(0, allocation.quantity.sub(allocation.releasedQty).sub(allocation.dispatchedQty))), new Prisma.Decimal(0));
  const reserved = Prisma.Decimal.max(aggregate.reserved, active, 0);
  const fail = () => { throw new ConflictException({ code: 'PO_RECEIPT_STOCK_UNAVAILABLE', message: 'Receipt stock is unavailable or allocated. Reconcile the warehouse position and downstream movements before retrying.' }); };
  if (aggregate.onHand.sub(reserved).lt(quantity)) fail();
  if (!identity) return;
  const exact = movements.filter((row) => row.serialNumber === (identity.serialNumber ?? null) && row.batchNumber === (identity.batchNumber ?? null));
  const position = positionFromMovements(exact);
  // An unnamed allocation may claim these units. Never borrow another identity.
  const claimed = allocations.reduce((sum, allocation) => {
    const overlaps = (!allocation.serialNumber || allocation.serialNumber === (identity.serialNumber ?? null)) && (!allocation.batchNumber || allocation.batchNumber === (identity.batchNumber ?? null));
    return overlaps ? sum.add(Prisma.Decimal.max(0, allocation.quantity.sub(allocation.releasedQty).sub(allocation.dispatchedQty))) : sum;
  }, new Prisma.Decimal(0));
  if (position.onHand.sub(Prisma.Decimal.max(position.reserved, claimed, 0)).lt(quantity)) fail();
}
