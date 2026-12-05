import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { productPosition, type StockIdentity } from './product-position';

/** " in batch LOT-7", or nothing at all when the product is not tracked. */
export function identityLabel(identity: StockIdentity): string {
  const parts = [
    identity.serialNumber ? `serial ${identity.serialNumber}` : null,
    identity.batchNumber ? `batch ${identity.batchNumber}` : null,
  ].filter(Boolean);
  return parts.length > 0 ? ` in ${parts.join(' / ')}` : '';
}

export interface RequireTrackedIdentityOptions {
  /**
   * The quantity of this movement. A tracked-serial product allows exactly
   * one, everywhere this is passed: receiving, dispatching, delivering,
   * allocating, or writing off/adjusting a serial is always a movement of
   * one physical unit.
   */
  quantity?: Prisma.Decimal;
  /**
   * A stock count does not move a fixed quantity — it states what was
   * found. For a tracked-serial product that reading can only be 0 (gone)
   * or 1 (still there), which is a different question from "quantity",
   * checked with its own message under the same code.
   */
  serialCountedQuantity?: Prisma.Decimal;
  /** Overrides the default "must be named" message; the code stays the same. */
  unnamedMessage?: string;
}

/**
 * What a tracked product insists on being told before its stock can move.
 *
 * "Four of product X are damaged" is not an answer when the warehouse holds
 * batch A and batch B: it neither stops the damaged batch from shipping nor
 * leaves the good one alone. The same applies to a reservation — holding
 * four unnamed units is a promise the dispatch cannot keep. A manual
 * write-off, adjustment or stock count carries exactly the same requirement
 * (BUG-228): moving the product balance while the batch position stays wrong
 * is the same defect wearing a different door, so logistics and manual
 * corrections share this one function rather than each keeping a copy of the
 * rule (D4).
 *
 * A product that tracks nothing is asked for nothing, and any identity the
 * caller happened to send is dropped rather than used to narrow the search:
 * scoping an untracked product to a batch it never had would report no stock
 * and refuse a move that is perfectly sound.
 */
export async function requireTrackedIdentity(
  tx: Prisma.TransactionClient,
  tenantId: string,
  productId: string | null | undefined,
  supplied: StockIdentity,
  options: RequireTrackedIdentityOptions = {},
): Promise<StockIdentity> {
  if (!productId) return {};
  const product = await tx.catalogProduct.findFirst({
    where: { id: productId, tenantId },
    select: { tracksSerial: true, tracksBatch: true },
  });
  if (!product) return {};

  const missingWords: string[] = [];
  const missing: Array<'serialNumber' | 'batchNumber'> = [];
  if (product.tracksSerial && !supplied.serialNumber) {
    missingWords.push('serial number');
    missing.push('serialNumber');
  }
  if (product.tracksBatch && !supplied.batchNumber) {
    missingWords.push('batch');
    missing.push('batchNumber');
  }
  if (missing.length > 0) {
    throw new BadRequestException({
      code: 'INVENTORY_IDENTITY_REQUIRED',
      message:
        options.unnamedMessage ??
        `This product is tracked, so the ${missingWords.join(' and ')} must be named`,
      missing,
    });
  }

  // A serial names one unit, everywhere and not only where it is captured.
  // Letting three units move under one serial would make the trail a guess
  // the moment anybody follows it back.
  if (
    product.tracksSerial &&
    options.quantity !== undefined &&
    !options.quantity.equals(1)
  ) {
    throw new BadRequestException({
      code: 'INVENTORY_SERIAL_SINGLE_UNIT',
      message:
        'A serial number identifies one unit, so this movement must be of exactly one',
    });
  }
  if (
    product.tracksSerial &&
    options.serialCountedQuantity !== undefined &&
    !options.serialCountedQuantity.equals(0) &&
    !options.serialCountedQuantity.equals(1)
  ) {
    throw new BadRequestException({
      code: 'INVENTORY_SERIAL_SINGLE_UNIT',
      message:
        'A serial number identifies one unit, so the counted quantity must be 0 or 1',
    });
  }

  return {
    ...(product.tracksSerial ? { serialNumber: supplied.serialNumber } : {}),
    ...(product.tracksBatch ? { batchNumber: supplied.batchNumber } : {}),
  };
}

/**
 * A serial number names one physical unit, so it cannot arrive twice.
 *
 * Nothing stopped receiving SER-1 a second time, and the result is not a
 * duplicate row but an unanswerable question: two units on the shelf under
 * one number, and no way to say afterwards which of them a customer was sent.
 * That is the ambiguity the one-unit-per-serial rule exists to prevent, so it
 * has to be refused where stock arrives rather than noticed later.
 *
 * The lock is on the serial itself, not on the product, because two receipts
 * of the same serial can arrive through different shipments: locking the
 * product would serialize unrelated work and still leave this race open.
 * A serial that was received, shipped and later returned is on hand again by
 * the ledger's own arithmetic, and may legitimately be received once more.
 */
export async function assertSerialNotAlreadyHeld(
  tx: Prisma.TransactionClient,
  tenantId: string,
  productId: string | null | undefined,
  identity: StockIdentity,
): Promise<void> {
  const serialNumber = identity.serialNumber;
  if (!serialNumber || !productId) return;

  await tx.$executeRaw(
    Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`inventory-serial:${tenantId}:${serialNumber}`}))`,
  );
  const position = await productPosition(tx, tenantId, productId, {
    serialNumber,
  });
  if (position.onHand.gt(0) || position.quarantine.gt(0)) {
    throw new ConflictException({
      code: 'INVENTORY_SERIAL_ALREADY_HELD',
      message: `Serial ${serialNumber} is already on hand; a serial number identifies one unit and cannot be received twice`,
      serialNumber,
    });
  }
}
