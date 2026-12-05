import {
  inventoryBalanceEffect,
  ON_HAND_BUCKET,
  OUTBOUND_TRANSIT_BUCKET,
  type InventoryBalanceEffect,
} from './inventory-balance-rule';
import type { InventoryMovementType } from './inventory.types';

const ALL_TYPES: InventoryMovementType[] = [
  'opening_balance',
  'reservation',
  'stock_allocation',
  'allocation_release',
  'inbound_in_transit',
  'warehouse_receipt',
  'purchase_order_receipt_import',
  'purchase_order_receipt_import_reversal',
  'customer_dispatch',
  'customer_delivery',
  'damage_quarantine',
  'quarantine_release',
  'quarantine_write_off',
  'quarantine_return_to_supplier',
  'trial_out',
  'trial_return',
  'return_from_customer',
  'return_to_supplier',
  'manual_adjustment',
  'write_off',
  'stock_count',
];

function nonZero(effect: InventoryBalanceEffect): string[] {
  return Object.entries(effect)
    .filter(([, value]) => value !== 0)
    .map(([key, value]) => `${key}${value > 0 ? '+' : '-'}`)
    .sort();
}

describe('one rule for what a movement does to the warehouse position', () => {
  it.each([
    ['opening_balance', ['onHand+']],
    ['purchase_order_receipt_import', ['onHand+']],
    ['trial_return', ['onHand+']],
    ['return_from_customer', ['onHand+']],
    ['warehouse_receipt', ['inbound-', 'onHand+']],
    ['inbound_in_transit', ['inbound+']],
    ['reservation', ['reserved+']],
    ['stock_allocation', ['reserved+']],
    ['allocation_release', ['reserved-']],
    ['customer_dispatch', ['onHand-', 'outbound+', 'reserved-']],
    ['damage_quarantine', ['onHand-', 'quarantine+']],
    ['trial_out', ['onHand-']],
    ['return_to_supplier', ['onHand-']],
  ] as const)('keeps %s as it always was', (movementType, expected) => {
    expect(nonZero(inventoryBalanceEffect(movementType))).toEqual([...expected]);
  });

  it('reverses only receipt on-hand without changing inbound transit', () => {
    expect(nonZero(inventoryBalanceEffect('purchase_order_receipt_import_reversal' as InventoryMovementType))).toEqual(['onHand-']);
  });

  it('keeps previous returns on hand, and holds new receipts until inspection', () => {
    expect(nonZero(inventoryBalanceEffect('return_from_customer', {toBucket: ON_HAND_BUCKET}))).toEqual(['onHand+']);
    expect(nonZero(inventoryBalanceEffect('return_from_customer', {toBucket: 'quarantine'}))).toEqual(['quarantine+']);
    expect(nonZero(inventoryBalanceEffect('quarantine_release'))).toEqual(['onHand+', 'quarantine-']);
    expect(nonZero(inventoryBalanceEffect('quarantine_write_off'))).toEqual(['quarantine-']);
    expect(nonZero(inventoryBalanceEffect('quarantine_return_to_supplier'))).toEqual(['quarantine-']);
  });

  it('makes a write-off reduce the stock the screen shows', () => {
    // The read side did not handle write_off at all, so written-off stock
    // stayed on the shelf in the UI and was still offered for allocation —
    // which the server, computing it differently, then refused (BUG-212).
    expect(nonZero(inventoryBalanceEffect('write_off'))).toEqual(['onHand-']);
  });

  it('reads a delivery out of transit, and a legacy delivery off the shelf', () => {
    // Normalized rows dispatch first, so delivery only clears transit. Legacy
    // rows posted the whole reduction at delivery; reading them as transit
    // leaves the stock apparently still on hand.
    expect(
      nonZero(
        inventoryBalanceEffect('customer_delivery', {
          fromBucket: OUTBOUND_TRANSIT_BUCKET,
        }),
      ),
    ).toEqual(['outbound-']);
    expect(
      nonZero(inventoryBalanceEffect('customer_delivery', { fromBucket: null })),
    ).toEqual(['onHand-', 'reserved-']);
  });

  describe('corrections take their direction from the buckets', () => {
    it.each(['manual_adjustment', 'stock_count'] as const)(
      '%s adds when it lands on the shelf',
      (movementType) => {
        expect(
          nonZero(inventoryBalanceEffect(movementType, { toBucket: ON_HAND_BUCKET })),
        ).toEqual(['onHand+']);
      },
    );

    it.each(['manual_adjustment', 'stock_count'] as const)(
      '%s subtracts when it leaves the shelf',
      (movementType) => {
        expect(
          nonZero(inventoryBalanceEffect(movementType, { fromBucket: ON_HAND_BUCKET })),
        ).toEqual(['onHand-']);
      },
    );

    it.each(['manual_adjustment', 'stock_count'] as const)(
      'leaves an existing %s row inert, because it states no direction',
      (movementType) => {
        // Every row written before this rule carries null buckets. Guessing a
        // direction for them would rewrite balance history.
        expect(nonZero(inventoryBalanceEffect(movementType))).toEqual([]);
        expect(
          nonZero(inventoryBalanceEffect(movementType, { fromBucket: 'quarantine' })),
        ).toEqual([]);
      },
    );
  });

  it('has an answer for every movement type the system can write', () => {
    // The point of the exhaustive switch: a type added later cannot quietly
    // contribute nothing, which is how manual_adjustment and stock_count
    // existed for months without moving a number.
    for (const movementType of ALL_TYPES) {
      expect(() => inventoryBalanceEffect(movementType)).not.toThrow();
    }
    expect(ALL_TYPES).toHaveLength(21);
  });

  it('means nothing by a value it does not recognise', () => {
    // The column is a plain string in the database.
    const effect = inventoryBalanceEffect(
      'something_new' as InventoryMovementType,
    );
    expect(nonZero(effect)).toEqual([]);
  });

  it('never returns a multiplier other than -1, 0 or 1', () => {
    for (const movementType of ALL_TYPES) {
      for (const buckets of [
        {},
        { fromBucket: ON_HAND_BUCKET },
        { toBucket: ON_HAND_BUCKET },
        { fromBucket: OUTBOUND_TRANSIT_BUCKET },
      ]) {
        for (const value of Object.values(
          inventoryBalanceEffect(movementType, buckets),
        )) {
          expect([-1, 0, 1]).toContain(value);
        }
      }
    }
  });
});
