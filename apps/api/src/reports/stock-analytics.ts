import { Prisma } from '@prisma/client';
import {
  inventoryBalanceEffect,
  OUTBOUND_TRANSIT_BUCKET,
} from '../inventory/inventory-balance-rule';
import type { InventoryMovementType } from '../inventory/inventory.types';
const day = 86400000;
const zero = () => new Prisma.Decimal(0);
export interface StockMove {
  productId: string;
  productName: string;
  uom: string;
  movementType: string;
  fromBucket: string | null;
  toBucket: string | null;
  effectiveAt: Date;
  quantity: Prisma.Decimal;
  purchaseOrderLineId: string | null;
}
type Meta = {
  brand: string | null;
  category: string | null;
  lead: number | null;
};
export function stockAnalytics(
  movements: StockMove[],
  asOf: string,
  dormantDays: number,
  days: number,
  products: Map<string, Meta>,
  unitCost: (movement: StockMove) => Prisma.Decimal | null,
  open: Map<string, Prisma.Decimal | null> | null,
) {
  const end = Date.parse(asOf) / day + 1,
    start = end - days;
  const states = new Map<
    string,
    {
      productId: string;
      name: string;
      uom: string;
      onHand: Prisma.Decimal;
      reserved: Prisma.Decimal;
      owned: Prisma.Decimal;
      cost: Prisma.Decimal | null;
      area: Prisma.Decimal;
      shipped: Prisma.Decimal;
      lastSale: number | null;
      first: number;
      lastDay: number;
    }
  >();
  for (const move of movements) {
    const when = Math.floor(+move.effectiveAt / day);
    if (when >= end) continue;
    const key = JSON.stringify([move.productId, move.uom]),
      s = states.get(key) ?? {
        productId: move.productId,
        name: move.productName,
        uom: move.uom,
        onHand: zero(),
        reserved: zero(),
        owned: zero(),
        cost: zero(),
        area: zero(),
        shipped: zero(),
        lastSale: null,
        first: when,
        lastDay: start,
      };
    if (when > start) {
      s.area = s.area.add(s.onHand.times(when - s.lastDay));
      s.lastDay = when;
    }
    const effect = inventoryBalanceEffect(
      move.movementType as InventoryMovementType,
      move,
    );
    const change = move.quantity.times(effect.onHand + effect.quarantine);
    if (change.gt(0)) {
      const price = unitCost(move);
      s.cost = price && s.cost ? s.cost.add(price.mul(change)) : null;
    }
    if (change.lt(0))
      s.cost =
        s.cost && s.owned.gt(0)
          ? s.cost.add(s.cost.div(s.owned).mul(change))
          : null;
    s.owned = s.owned.add(change);
    s.onHand = s.onHand.add(move.quantity.times(effect.onHand));
    s.reserved = s.reserved.add(move.quantity.times(effect.reserved));
    if (s.owned.isZero()) s.cost = zero();
    if (s.owned.lt(0)) s.cost = null;
    if (
      move.movementType === 'customer_dispatch' ||
      (move.movementType === 'customer_delivery' &&
        move.fromBucket !== OUTBOUND_TRANSIT_BUCKET)
    ) {
      s.lastSale = when;
      if (when >= start) s.shipped = s.shipped.add(move.quantity);
    }
    states.set(key, s);
  }
  const rows = [...states]
    .filter(([, s]) => s.owned.gt(0) || s.shipped.gt(0))
    .map(([key, s]) => {
      const m = products.get(s.productId),
        area = s.area.add(s.onHand.times(end - s.lastDay)),
        pending = open ? (open.has(key) ? open.get(key)! : zero()) : null;
      const daily = s.shipped.div(days),
        available = s.onHand.minus(s.reserved),
        lead = m?.lead ?? null;
      const target =
        lead === null || pending === null
          ? null
          : Prisma.Decimal.max(
              0,
              daily.mul(lead).minus(available).minus(pending),
            );
      return {
        id: s.productId,
        name: s.name,
        uom: s.uom,
        warehouse: 'main_warehouse',
        brand: m?.brand ?? null,
        category: m?.category ?? null,
        quantity: s.owned.toFixed(),
        available: available.toFixed(),
        value: s.cost?.toDecimalPlaces(2).toFixed() ?? null,
        lastSale:
          s.lastSale === null
            ? null
            : new Date(s.lastSale * day).toISOString().slice(0, 10),
        dormant:
          s.owned.gt(0) && end - 1 - (s.lastSale ?? s.first) >= dormantDays,
        days: s.shipped.gt(0) ? area.div(s.shipped).toFixed(1) : null,
        pending: pending?.toFixed() ?? null,
        lead,
        target: target?.toDecimalPlaces(3).toFixed() ?? null,
        area,
        shipped: s.shipped,
      };
    });
  function grouped(by: 'warehouse' | 'brand' | 'category') {
    const g = new Map<
      string,
      {
        label: string;
        uom: string;
        value: Prisma.Decimal;
        missing: number;
        area: Prisma.Decimal;
        shipped: Prisma.Decimal;
      }
    >();
    for (const r of rows) {
      const key = JSON.stringify([r[by], r.uom]),
        b = g.get(key) ?? {
          label: r[by] ?? '',
          uom: r.uom,
          value: zero(),
          missing: 0,
          area: zero(),
          shipped: zero(),
        };
      if (r.value === null) b.missing++;
      else b.value = b.value.add(r.value);
      b.area = b.area.add(r.area);
      b.shipped = b.shipped.add(r.shipped);
      g.set(key, b);
    }
    return [...g.values()].map((b) => ({
      label: b.label,
      uom: b.uom,
      value: b.value.toFixed(),
      missing: b.missing,
      days: b.shipped.gt(0) ? b.area.div(b.shipped).toFixed(1) : null,
    }));
  }
  return {
    asOf,
    warehouse: grouped('warehouse'),
    brand: grouped('brand'),
    category: grouped('category'),
    rows: rows.map(({ area, shipped, ...row }) => row),
  };
}
