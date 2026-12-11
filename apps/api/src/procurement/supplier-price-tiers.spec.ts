import {
  readSupplierPriceSchedule,
  evaluateSupplierPrice,
  supplierTierBasis,
} from './supplier-price-tiers';

const tiers = [
  { fromQuantity: '1', unitPrice: '12.50' },
  { fromQuantity: '20', unitPrice: '11.00' },
];
describe('supplier quantity pricing', () => {
  it.each([
    ['19', '237.5'],
    ['20', '220'],
    ['21', '231'],
  ])(
    'prices every unit at the reached threshold for %s',
    (quantity, expected) => {
      const result = evaluateSupplierPrice(
        readSupplierPriceSchedule({ mode: 'all_units', tiers }),
        quantity,
      );
      expect(result.lineTotal).toBe(expected);
      expect(result.nextTier?.fromQuantity ?? null).toBe(
        quantity === '19' ? '20' : null,
      );
      expect(result.quantity).toBe(quantity);
    },
  );
  it('charges the twentieth unit at the second rate in a graduated schedule', () => {
    const schedule = readSupplierPriceSchedule({ mode: 'graduated', tiers });
    expect(
      supplierTierBasis(schedule, '20', 'USD', 'EUR', '0.9'),
    ).toMatchObject({
      effectiveUnitPrice: '12.425',
      lineTotal: '248.5',
      baseLineTotal: '223.65',
    });
  });
  it('preserves the exact total even when the weighted unit price repeats', () => {
    expect(
      evaluateSupplierPrice(
        readSupplierPriceSchedule({ mode: 'graduated', tiers }),
        '21',
      ),
    ).toMatchObject({ effectiveUnitPrice: '12.357143', lineTotal: '259.5' });
  });
  it('retains the precision of two full-width decimal operands', () => {
    const schedule = readSupplierPriceSchedule({
      mode: 'all_units',
      tiers: [{ fromQuantity: '1', unitPrice: '999999999999.999999' }],
    });
    expect(
      evaluateSupplierPrice(schedule, '999999999999.999999').lineTotal,
    ).toBe('999999999999999998000000.000000000001');
  });
  it.each([
    {},
    { tiers },
    { mode: 'graduated', tiers: [tiers[0], tiers[0]] },
    { mode: 'all_units', tiers: [{ fromQuantity: '2', unitPrice: 'NaN' }] },
  ])('requires explicit, valid tiers', (value) => {
    expect(() => readSupplierPriceSchedule(value)).toThrow();
  });
});
