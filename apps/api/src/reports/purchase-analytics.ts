import { Prisma } from '@prisma/client';
import { decimal } from './trade-facts';
import type { TradeFact } from './trade-analytics.service';

export function remainingPurchaseLines(raw: unknown) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((l) => l && typeof l === 'object')
    .flatMap((l) => {
      const quantity = decimal(l.quantity),
        received = decimal(l.receivedQty);
      const outstanding =
        quantity && received
          ? Prisma.Decimal.max(0, quantity.minus(received))
          : null;
      if (outstanding?.isZero()) return [];
      const price = decimal(l.unitCost);
      return [
        {
          productId: typeof l.productId === 'string' ? l.productId : null,
          product: String(
            l.description ?? l.productName ?? l.requestedText ?? '',
          ),
          uom: String(l.uom ?? ''),
          quantity: outstanding?.toFixed() ?? null,
          amount:
            outstanding && price ? outstanding.times(price).toFixed() : null,
        },
      ];
    });
}
export function purchasePrices(
  rows: TradeFact[],
  productKey: string | undefined,
) {
  if (productKey === undefined) return [];
  const buckets = new Map<
    string,
    {
      month: string;
      uom: string;
      quantity: Prisma.Decimal;
      amount: Prisma.Decimal;
      unknown: number;
    }
  >();
  for (const row of rows) {
    if ((row.productId ?? row.sku ?? row.product) !== productKey || !row.uom)
      continue;
    const month = row.date.slice(0, 7),
      key = JSON.stringify([month, row.uom]);
    const b = buckets.get(key) ?? {
      month,
      uom: row.uom,
      quantity: new Prisma.Decimal(0),
      amount: new Prisma.Decimal(0),
      unknown: 0,
    };
    if (row.baseAmount === null || row.quantity === null) b.unknown++;
    else {
      b.amount = b.amount.add(row.baseAmount);
      b.quantity = b.quantity.add(row.quantity);
    }
    buckets.set(key, b);
  }
  return [...buckets.values()]
    .sort(
      (a, b) => a.month.localeCompare(b.month) || a.uom.localeCompare(b.uom),
    )
    .map((b) => ({
      month: b.month,
      uom: b.uom,
      unitPrice:
        b.unknown || b.quantity.lte(0)
          ? null
          : b.amount.div(b.quantity).toFixed(4),
    }));
}
