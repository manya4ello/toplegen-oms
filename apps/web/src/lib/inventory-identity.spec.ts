import {
  decideIdentityRequirement,
  existingBatchNumbers,
  formatIdentityOption,
  identityCode,
  identityKey,
  isLineTracked,
  onHandIdentityOptions,
  receivedIdentityOptions,
} from './inventory-identity';

describe('identityKey / identityCode', () => {
  it('joins serial and batch when a product tracks both', () => {
    const identity = { serialNumber: 'SN-1', batchNumber: 'LOT-A' };
    expect(identityKey(identity)).toBe('SN-1|LOT-A');
    expect(identityCode(identity)).toBe('SN-1 / LOT-A');
  });

  it('drops the missing half for a product that tracks only one', () => {
    expect(identityCode({ serialNumber: null, batchNumber: 'LOT-A' })).toBe('LOT-A');
    expect(identityCode({ serialNumber: 'SN-1', batchNumber: null })).toBe('SN-1');
  });
});

describe('formatIdentityOption', () => {
  it('builds the "LOT-A · годных 3" shape from a template', () => {
    expect(
      formatIdentityOption({ serialNumber: null, batchNumber: 'LOT-A' }, 3, 'годных {n}'),
    ).toBe('LOT-A · годных 3');
  });
});

describe('receivedIdentityOptions', () => {
  const line = [
    { serialNumber: null, batchNumber: 'LOT-A', receivedQty: 5, damagedQty: 2 },
    { serialNumber: null, batchNumber: 'LOT-B', receivedQty: 3, damagedQty: 3 },
    { serialNumber: 'SN-9', batchNumber: null, receivedQty: 1, damagedQty: 0 },
  ];

  it('keeps only identities with a good quantity above zero', () => {
    expect(receivedIdentityOptions(line)).toEqual([
      { serialNumber: null, batchNumber: 'LOT-A', goodQty: 3, key: '|LOT-A' },
      { serialNumber: 'SN-9', batchNumber: null, goodQty: 1, key: 'SN-9|' },
    ]);
  });

  it('treats a missing or malformed field as no identities, never a crash', () => {
    expect(receivedIdentityOptions(undefined)).toEqual([]);
    expect(receivedIdentityOptions(null)).toEqual([]);
    expect(receivedIdentityOptions('not an array')).toEqual([]);
    expect(receivedIdentityOptions([null, 42, { serialNumber: 'x' }])).toEqual([]);
  });
});

describe('isLineTracked', () => {
  it('is true when either flag is set', () => {
    expect(isLineTracked({ tracksSerial: true, tracksBatch: false })).toBe(true);
    expect(isLineTracked({ tracksSerial: false, tracksBatch: true })).toBe(true);
  });

  it('is false for an untracked line and for a line missing the flags entirely', () => {
    expect(isLineTracked({ tracksSerial: false, tracksBatch: false })).toBe(false);
    expect(isLineTracked(undefined)).toBe(false);
    expect(isLineTracked({})).toBe(false);
  });
});

describe('onHandIdentityOptions / existingBatchNumbers', () => {
  const identities = [
    { serialNumber: null, batchNumber: 'LOT-A', onHandQty: 4 },
    { serialNumber: null, batchNumber: 'LOT-B', onHandQty: 0 },
    { serialNumber: 'SN-1', batchNumber: null, onHandQty: 1 },
  ];

  it('offers only what is still on hand', () => {
    expect(onHandIdentityOptions(identities)).toEqual([
      { serialNumber: null, batchNumber: 'LOT-A', onHandQty: 4, key: '|LOT-A' },
      { serialNumber: 'SN-1', batchNumber: null, onHandQty: 1, key: 'SN-1|' },
    ]);
  });

  it('suggests every batch on the ledger regardless of remaining quantity', () => {
    expect(existingBatchNumbers(identities)).toEqual(['LOT-A', 'LOT-B']);
  });

  it('is defensive against a missing balances field', () => {
    expect(onHandIdentityOptions(undefined)).toEqual([]);
    expect(existingBatchNumbers(undefined)).toEqual([]);
  });
});

describe('decideIdentityRequirement', () => {
  const base = { tracksSerial: false, tracksBatch: false, movementType: 'write_off' as const, direction: 'decrease' as const };

  it('leaves an untracked product exactly as it was before BUG-228', () => {
    expect(decideIdentityRequirement(base)).toEqual({ kind: 'none' });
    expect(
      decideIdentityRequirement({ ...base, movementType: 'stock_count', direction: 'increase' }),
    ).toEqual({ kind: 'none' });
  });

  it('write-off of a batch-tracked product picks an existing identity capped by on-hand', () => {
    expect(decideIdentityRequirement({ ...base, tracksBatch: true })).toEqual({
      kind: 'pick_existing',
      quantity: 'up_to_on_hand',
    });
  });

  it('write-off of a serial-tracked product picks an existing identity fixed at one', () => {
    expect(decideIdentityRequirement({ ...base, tracksSerial: true })).toEqual({
      kind: 'pick_existing',
      quantity: 'fixed_one',
    });
  });

  it('adjustment-decrease behaves like a write-off', () => {
    expect(
      decideIdentityRequirement({
        tracksSerial: false,
        tracksBatch: true,
        movementType: 'manual_adjustment',
        direction: 'decrease',
      }),
    ).toEqual({ kind: 'pick_existing', quantity: 'up_to_on_hand' });
  });

  it('adjustment-increase of a batch-tracked product asks for a batch name, free quantity', () => {
    expect(
      decideIdentityRequirement({
        tracksSerial: false,
        tracksBatch: true,
        movementType: 'manual_adjustment',
        direction: 'increase',
      }),
    ).toEqual({ kind: 'enter_new', requireSerial: false, requireBatch: true, fixedQuantityOne: false });
  });

  it('adjustment-increase of a serial-tracked product asks for a new serial, fixed at one', () => {
    expect(
      decideIdentityRequirement({
        tracksSerial: true,
        tracksBatch: false,
        movementType: 'manual_adjustment',
        direction: 'increase',
      }),
    ).toEqual({ kind: 'enter_new', requireSerial: true, requireBatch: false, fixedQuantityOne: true });
  });

  it('a product tracking both asks for both on an increase', () => {
    expect(
      decideIdentityRequirement({
        tracksSerial: true,
        tracksBatch: true,
        movementType: 'manual_adjustment',
        direction: 'increase',
      }),
    ).toEqual({ kind: 'enter_new', requireSerial: true, requireBatch: true, fixedQuantityOne: true });
  });

  it('stock count of a batch-tracked product picks an existing identity, free quantity', () => {
    expect(
      decideIdentityRequirement({ ...base, tracksBatch: true, movementType: 'stock_count' }),
    ).toEqual({ kind: 'pick_existing', quantity: 'free' });
  });

  it('stock count of a serial-tracked product picks an existing identity, zero or one', () => {
    expect(
      decideIdentityRequirement({ ...base, tracksSerial: true, movementType: 'stock_count' }),
    ).toEqual({ kind: 'pick_existing', quantity: 'zero_or_one' });
  });
});
