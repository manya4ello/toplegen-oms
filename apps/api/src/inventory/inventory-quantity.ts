import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

export const MAX_INVENTORY_QUANTITY = new Prisma.Decimal(
  '999999999999.999999',
);

/** Canonical input contract for the DECIMAL(18,6) inventory ledger. */
export function inventoryQuantity(
  value: unknown,
  field = 'quantity',
): Prisma.Decimal {
  if (
    !(
      typeof value === 'number' ||
      typeof value === 'string' ||
      value instanceof Prisma.Decimal
    )
  ) {
    throw new BadRequestException(`${field} must be a finite number`);
  }
  let quantity: Prisma.Decimal;
  try {
    quantity = new Prisma.Decimal(value as Prisma.Decimal.Value);
  } catch {
    throw new BadRequestException(`${field} must be a finite number`);
  }
  if (!quantity.isFinite()) {
    throw new BadRequestException(`${field} must be a finite number`);
  }
  if (quantity.lte(0)) {
    throw new BadRequestException(`${field} must be greater than zero`);
  }
  if (quantity.decimalPlaces() > 6) {
    throw new BadRequestException(`${field} supports at most 6 decimal places`);
  }
  if (quantity.gt(MAX_INVENTORY_QUANTITY)) {
    throw new BadRequestException(`${field} exceeds the Decimal(18,6) limit`);
  }
  return quantity;
}
