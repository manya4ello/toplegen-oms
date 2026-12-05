import { purchasePrices, remainingPurchaseLines } from './purchase-analytics';
import type { TradeFact } from './trade-analytics.service';
it('values only unreceived units, preserving missing receipt evidence', () => {
  expect(
    remainingPurchaseLines([
      { quantity: 10, receivedQty: 4, unitCost: 'USD 2.50' },
      { quantity: 2, receivedQty: 2 },
      { quantity: 5 },
    ]).map((l) => [l.quantity, l.amount]),
  ).toEqual([
    ['6', '15'],
    [null, null],
  ]);
});
it('weights prices by quantity and keeps distinct units separate', () => {
  const row = {
    date: '2026-09-01',
    productId: 'p',
    uom: 'pcs',
    quantity: '2',
    baseAmount: '8',
  } as TradeFact;
  expect(
    purchasePrices(
      [
        row,
        { ...row, quantity: '8', baseAmount: '72' },
        { ...row, uom: 'box', baseAmount: null },
      ],
      'p',
    ),
  ).toEqual([
    { month: '2026-09', uom: 'box', unitPrice: null },
    { month: '2026-09', uom: 'pcs', unitPrice: '8.0000' },
  ]);
});
