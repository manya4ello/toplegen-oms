import type { InventoryMovementType } from './inventory.types';

/**
 * How a movement changes the warehouse position — written once.
 *
 * It used to be written twice, and the two copies disagreed. The read side
 * (`InventoryService.getBalances`, which feeds the warehouse screen and the
 * list of products offered for allocation) did not handle `write_off` at all,
 * so writing stock off left it on the shelf in the UI. The write side
 * (`LogisticsMovementService.inventoryPosition`, which guards allocation and
 * damage) did handle it — and did not handle the legacy `customer_delivery`
 * rows that posted their reduction at delivery time, so it read those products
 * as having more on hand than they do. A screen that promises stock and a
 * server that refuses it are the same defect seen from two sides (BUG-212).
 *
 * The effect is returned as multipliers rather than amounts so this module
 * stays free of Decimal arithmetic and both callers keep their own: a caller
 * applies `quantity.mul(effect.onHand)` and so on.
 *
 * The switch is exhaustive over `InventoryMovementType` and the compiler
 * enforces it, so a new movement type cannot be added and silently contribute
 * nothing — which is exactly how `manual_adjustment` and `stock_count` came to
 * exist for months without moving a single number.
 */

/** The bucket a quantity sits in when it is physically in the warehouse. */
export const ON_HAND_BUCKET = 'main_warehouse_on_hand';

/** Where a dispatched quantity waits until the customer confirms delivery. */
export const OUTBOUND_TRANSIT_BUCKET = 'outbound_transit';

export interface InventoryBalanceEffect {
  onHand: -1 | 0 | 1;
  reserved: -1 | 0 | 1;
  inbound: -1 | 0 | 1;
  outbound: -1 | 0 | 1;
  quarantine: -1 | 0 | 1;
}

export interface MovementBuckets {
  fromBucket?: string | null;
  toBucket?: string | null;
}

const NO_EFFECT: InventoryBalanceEffect = {
  onHand: 0,
  reserved: 0,
  inbound: 0,
  outbound: 0,
  quarantine: 0,
};

function effect(partial: Partial<InventoryBalanceEffect>): InventoryBalanceEffect {
  return { ...NO_EFFECT, ...partial };
}

export function inventoryBalanceEffect(
  movementType: InventoryMovementType,
  buckets: MovementBuckets = {},
): InventoryBalanceEffect {
  switch (movementType) {
    case 'purchase_order_receipt_import':
    case 'return_from_customer':
      return buckets.toBucket === 'quarantine' ? effect({ quarantine: 1 }) : effect({ onHand: 1 });
    case 'opening_balance':
    case 'trial_return':
      return effect({ onHand: 1 });

    case 'warehouse_receipt':
      // Arriving stock leaves the in-transit bucket as it lands on the shelf.
      return effect({ onHand: 1, inbound: -1 });

    case 'inbound_in_transit':
      return effect({ inbound: 1 });

    case 'reservation':
    case 'stock_allocation':
      return effect({ reserved: 1 });

    case 'allocation_release':
      return effect({ reserved: -1 });

    case 'customer_dispatch':
      return effect({ onHand: -1, reserved: -1, outbound: 1 });

    case 'customer_delivery':
      // Normalized rows dispatch first and deliver out of transit. Legacy rows
      // posted the whole reduction at delivery, so reading them as a transit
      // movement leaves the stock apparently still on the shelf.
      return buckets.fromBucket === OUTBOUND_TRANSIT_BUCKET
        ? effect({ outbound: -1 })
        : effect({ onHand: -1, reserved: -1 });

    case 'damage_quarantine':
      return effect({ onHand: -1, quarantine: 1 });
    case 'quarantine_release':
      return effect({ onHand: 1, quarantine: -1 });
    case 'quarantine_write_off':
    case 'quarantine_return_to_supplier':
      return effect({ quarantine: -1 });

    case 'purchase_order_receipt_import_reversal':
      return buckets.fromBucket === 'quarantine' ? effect({ quarantine: -1 }) : effect({ onHand: -1 });
    case 'trial_out':
    case 'return_to_supplier':
    case 'write_off':
      return effect({ onHand: -1 });

    case 'manual_adjustment':
    case 'stock_count':
      // A correction has no direction of its own — the buckets carry it, the
      // way every other movement expresses where a quantity came from and went.
      // Rows written before this rule existed carry neither, and stay inert:
      // reinterpreting them would rewrite balance history by guesswork.
      if (buckets.toBucket === ON_HAND_BUCKET) return effect({ onHand: 1 });
      if (buckets.fromBucket === ON_HAND_BUCKET) return effect({ onHand: -1 });
      return NO_EFFECT;

    default: {
      // Compile-time exhaustiveness. At runtime the column is a plain string,
      // so an unrecognised value still has to mean something: it means nothing,
      // rather than an arbitrary guess at somebody's intent.
      const unreachable: never = movementType;
      void unreachable;
      return NO_EFFECT;
    }
  }
}
