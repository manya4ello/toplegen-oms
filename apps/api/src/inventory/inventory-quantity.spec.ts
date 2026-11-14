import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { inventoryQuantity, MAX_INVENTORY_QUANTITY } from './inventory-quantity';

// Every stock write passes through this guard before the DECIMAL(18,6) ledger:
// a quantity that is rounded, negative or too large must be refused, never stored.
describe('inventoryQuantity: the DECIMAL(18,6) stock ledger accepts only exact positive quantities', () => {
  it.each([
    [1, '1'],
    ['0.000001', '0.000001'],
    ['12.5', '12.5'],
    [new Prisma.Decimal('3.25'), '3.25'],
    ['999999999999.999999', '999999999999.999999'],
  ])('keeps %p exactly as %s', (input, expected) => {
    expect(inventoryQuantity(input).toFixed()).toBe(expected);
  });

  it.each([
    [0, 'quantity must be greater than zero'],
    ['-0.5', 'quantity must be greater than zero'],
    ['0.0000001', 'quantity supports at most 6 decimal places'],
    ['1000000000000', 'quantity exceeds the Decimal(18,6) limit'],
    ['999999999999.9999991', 'quantity supports at most 6 decimal places'],
    [Number.POSITIVE_INFINITY, 'quantity must be a finite number'],
    [Number.NaN, 'quantity must be a finite number'],
    ['two', 'quantity must be a finite number'],
    ['', 'quantity must be a finite number'],
    [null, 'quantity must be a finite number'],
    [undefined, 'quantity must be a finite number'],
    [true, 'quantity must be a finite number'],
    [{ value: 1 }, 'quantity must be a finite number'],
  ])('refuses %p with "%s"', (input, message) => {
    expect(() => inventoryQuantity(input)).toThrow(new BadRequestException(message));
  });

  it('names the offending field in the refusal', () => {
    expect(() => inventoryQuantity('-1', 'receivedQuantity')).toThrow(
      new BadRequestException('receivedQuantity must be greater than zero'),
    );
  });

  it('caps at exactly the largest DECIMAL(18,6) value', () => {
    expect(MAX_INVENTORY_QUANTITY.toFixed()).toBe('999999999999.999999');
    expect(inventoryQuantity(MAX_INVENTORY_QUANTITY).eq(MAX_INVENTORY_QUANTITY)).toBe(true);
    expect(() => inventoryQuantity(MAX_INVENTORY_QUANTITY.plus('0.000001'))).toThrow(BadRequestException);
  });
});
