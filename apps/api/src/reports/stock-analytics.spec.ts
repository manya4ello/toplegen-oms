import { Prisma } from '@prisma/client';
import { stockAnalytics, type StockMove } from './stock-analytics';
it('replays movements through the selected day and counts dispatch/delivery once', () => {
  const m = (
    type: string,
    qty: number,
    date: string,
    fromBucket: string | null = null,
  ): StockMove => ({
    productId: 'item',
    productName: 'Item',
    uom: 'ea',
    movementType: type,
    quantity: new Prisma.Decimal(qty),
    effectiveAt: new Date(date),
    fromBucket,
    toBucket: null,
    purchaseOrderLineId: null,
  });
  const rows = [
    m('warehouse_receipt', 10, '2026-01-01'),
    m('customer_dispatch', 4, '2026-01-03'),
    m('customer_delivery', 4, '2026-01-04', 'outbound_transit'),
    m('write_off', 6, '2026-01-12'),
  ];
  const report = stockAnalytics(
    rows,
    '2026-01-10',
    5,
    10,
    new Map(),
    () => new Prisma.Decimal(3),
    null,
  );
  expect(report.rows[0]).toMatchObject({
    quantity: '6',
    value: '18',
    days: '17.0',
    dormant: true,
    pending: null,
    target: null,
  });
});
