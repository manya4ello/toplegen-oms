import { Prisma } from '@prisma/client';
import { inventoryBalanceEffect } from './inventory-balance-rule';
import type { InventoryMovementType } from './inventory.types';

/**
 * What the ledger says a product is holding, read from the database.
 *
 * There was no trustworthy way to ask this outside the logistics service. The
 * read side summed an in-process cache that the normalized write path bypasses,
 * and the write side's answer lived in a private method that needs a
 * transaction. Now that the rule itself is shared (`inventory-balance-rule.ts`),
 * the question can be asked from anywhere without a second copy of the
 * arithmetic and without dragging one service into another's module graph.
 */

export interface ProductPosition {
  onHand: Prisma.Decimal;
  reserved: Prisma.Decimal;
  inbound: Prisma.Decimal;
  outbound: Prisma.Decimal;
  quarantine: Prisma.Decimal;
}

export interface LedgerMovementRow {
  movementType: string;
  quantity: Prisma.Decimal | number | string;
  fromBucket: string | null;
  toBucket: string | null;
}

const ZERO = () => new Prisma.Decimal(0);

export function positionFromMovements(
  movements: readonly LedgerMovementRow[],
): ProductPosition {
  const position: ProductPosition = {
    onHand: ZERO(),
    reserved: ZERO(),
    inbound: ZERO(),
    outbound: ZERO(),
    quarantine: ZERO(),
  };

  for (const movement of movements) {
    const quantity = new Prisma.Decimal(movement.quantity);
    const effect = inventoryBalanceEffect(
      movement.movementType as InventoryMovementType,
      movement,
    );
    position.onHand = position.onHand.add(quantity.mul(effect.onHand));
    position.reserved = position.reserved.add(quantity.mul(effect.reserved));
    position.inbound = position.inbound.add(quantity.mul(effect.inbound));
    position.outbound = position.outbound.add(quantity.mul(effect.outbound));
    position.quarantine = position.quarantine.add(
      quantity.mul(effect.quarantine),
    );
  }

  return position;
}

/**
 * Every part of the position that is not zero, named.
 *
 * A guard that refuses an action because stock is in the way has to say which
 * stock, or the person reading the refusal has nowhere to go. Quarantined and
 * in-transit quantities count: they are untracked stock too, and letting them
 * through would be a hole in whatever the caller is protecting.
 */
export function heldQuantities(
  position: ProductPosition,
): { bucket: keyof ProductPosition; quantity: string }[] {
  return (Object.keys(position) as (keyof ProductPosition)[])
    .filter((bucket) => !position[bucket].isZero())
    .map((bucket) => ({ bucket, quantity: position[bucket].toString() }));
}

/**
 * Which units a question is about.
 *
 * Omitted, the question is about the product as a whole — the only thing that
 * could be asked before FEAT-041. Given a batch or a serial, the answer is
 * about those units alone, which is what makes "batch A is damaged" different
 * from "four of this product are damaged". Treating the two as the same is why
 * quarantining a batch neither stopped it shipping nor left the other batch
 * alone: both halves were wrong, in opposite directions.
 */
export interface StockIdentity {
  serialNumber?: string | null;
  batchNumber?: string | null;
}

export function identityWhere(
  identity?: StockIdentity,
): { serialNumber?: string; batchNumber?: string } {
  if (!identity) return {};
  return {
    ...(identity.serialNumber ? { serialNumber: identity.serialNumber } : {}),
    ...(identity.batchNumber ? { batchNumber: identity.batchNumber } : {}),
  };
}

export async function productPosition(
  client: Prisma.TransactionClient,
  tenantId: string,
  productId: string,
  identity?: StockIdentity,
): Promise<ProductPosition> {
  const movements = await client.logInventoryMovement.findMany({
    where: { tenantId, productId, ...identityWhere(identity) },
    select: {
      movementType: true,
      quantity: true,
      fromBucket: true,
      toBucket: true,
    },
  });
  return positionFromMovements(movements);
}
