import { Prisma } from '@prisma/client';
import {
  heldQuantities,
  identityWhere,
  positionFromMovements,
  type LedgerMovementRow,
} from './product-position';

function movement(
  movementType: string,
  quantity: number,
  buckets: Partial<Pick<LedgerMovementRow, 'fromBucket' | 'toBucket'>> = {},
): LedgerMovementRow {
  return {
    movementType,
    quantity: new Prisma.Decimal(quantity),
    fromBucket: buckets.fromBucket ?? null,
    toBucket: buckets.toBucket ?? null,
  };
}

describe('what the ledger says a product is holding', () => {
  it('is empty for a product that never moved', () => {
    const position = positionFromMovements([]);

    expect(heldQuantities(position)).toEqual([]);
  });

  it('adds a receipt and takes away a dispatch', () => {
    const position = positionFromMovements([
      movement('opening_balance', 10),
      movement('customer_dispatch', 4),
    ]);

    expect(position.onHand.toString()).toBe('6');
    expect(position.outbound.toString()).toBe('4');
    expect(position.reserved.toString()).toBe('-4');
  });

  it('counts a write-off, which the warehouse screen used not to', () => {
    const position = positionFromMovements([
      movement('opening_balance', 10),
      movement('write_off', 10),
    ]);

    expect(position.onHand.isZero()).toBe(true);
    expect(heldQuantities(position)).toEqual([]);
  });

  it('keeps decimal quantities exact', () => {
    // The ledger is Decimal(18,6); floating point would make 0.1 + 0.2 a
    // balance nobody can reconcile.
    const position = positionFromMovements([
      movement('opening_balance', 0.1),
      movement('opening_balance', 0.2),
    ]);

    expect(position.onHand.toString()).toBe('0.3');
  });

  describe('naming what is in the way', () => {
    it('reports quarantined stock, which is still stock', () => {
      const position = positionFromMovements([
        movement('opening_balance', 5),
        movement('damage_quarantine', 5),
      ]);

      expect(position.onHand.isZero()).toBe(true);
      expect(heldQuantities(position)).toEqual([
        { bucket: 'quarantine', quantity: '5' },
      ]);
    });

    it('reports stock that has left the shelf but not the company', () => {
      const position = positionFromMovements([movement('inbound_in_transit', 8)]);

      expect(heldQuantities(position)).toEqual([
        { bucket: 'inbound', quantity: '8' },
      ]);
    });

    it('names every non-zero part at once', () => {
      const position = positionFromMovements([
        movement('opening_balance', 10),
        movement('reservation', 3),
        movement('damage_quarantine', 2),
      ]);

      expect(heldQuantities(position)).toEqual([
        { bucket: 'onHand', quantity: '8' },
        { bucket: 'reserved', quantity: '3' },
        { bucket: 'quarantine', quantity: '2' },
      ]);
    });
  });
});

describe('asking about particular units', () => {
  it('narrows the ledger to the batch that was asked about', () => {
    // positionFromMovements is given whatever the query returned; identityWhere
    // is what narrows it. Both halves are pinned: the filter here, the query in
    // the PostgreSQL contract.
    const batchA = positionFromMovements([
      movement('opening_balance', 6),
      movement('damage_quarantine', 6),
    ]);
    const batchB = positionFromMovements([movement('opening_balance', 4)]);

    expect(batchA.onHand.isZero()).toBe(true);
    expect(batchA.quarantine.toString()).toBe('6');
    expect(batchB.onHand.toString()).toBe('4');
  });

  it('asks about the whole product when no units are named', () => {
    expect(identityWhere()).toEqual({});
    expect(identityWhere({})).toEqual({});
    expect(identityWhere({ serialNumber: null, batchNumber: null })).toEqual({});
  });

  it('filters by whichever part was given', () => {
    expect(identityWhere({ batchNumber: 'LOT-7' })).toEqual({ batchNumber: 'LOT-7' });
    expect(identityWhere({ serialNumber: 'SER-1' })).toEqual({ serialNumber: 'SER-1' });
    expect(identityWhere({ serialNumber: 'SER-1', batchNumber: 'LOT-7' })).toEqual({
      serialNumber: 'SER-1',
      batchNumber: 'LOT-7',
    });
  });

  it('does not turn an empty string into a filter', () => {
    // An unfilled spreadsheet cell must not silently become "the batch named
    // empty string", which would match nothing and refuse a sound move.
    expect(identityWhere({ batchNumber: '' })).toEqual({});
  });
});
