import { normalizeDisplayedMoney } from '../common/money';
import { Prisma } from '@prisma/client';

export type TradeSide = 'sales' | 'purchases';
export interface TradeLine {
  productId: string | null;
  product: string | null;
  sku: string | null;
  quantity: string | null;
  uom: string | null;
  amount: string | null;
}
export interface TradeDocument {
  side: TradeSide;
  source: 'SO' | 'PO' | 'TRD';
  id: string;
  number: string;
  date: string;
  dateSource?: 'record_created_at';
  companyId: string | null;
  company: string;
  manager: string | null;
  currency: string;
  total: string | null;
  reference: string | null;
  lines: TradeLine[];
}
export const decimal = (value: unknown): Prisma.Decimal | null => {
  if (
    typeof value !== 'number' &&
    typeof value !== 'string' &&
    !Prisma.Decimal.isDecimal(value)
  )
    return null;
  const raw = String(value).trim();
  const numeric = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;
  if (numeric.test(raw)) return new Prisma.Decimal(raw);
  if (!/^-?(?:[A-Z]{3}|[₪$€£])?\s*[\d.,\s]+(?:\s*(?:[A-Z]{3}|[₪$€£]))?$/.test(raw)) return null;
  const normalized = normalizeDisplayedMoney(raw);
  return normalized && numeric.test(normalized) ? new Prisma.Decimal(normalized) : null;
};
const text = (v: unknown) =>
  typeof v === 'string' && v.trim() ? v.trim() : null;
export function tradeLines(
  raw: unknown,
  side: TradeSide,
  source: TradeDocument['source'],
): TradeLine[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((line) => line && typeof line === 'object')
    .map((line) => {
      const quantity = decimal(line.quantity ?? line.qty);
      const unitPrice = decimal(
        source === 'TRD'
          ? side === 'sales'
            ? line.saleUnitPrice
            : line.purchaseUnitPrice
          : (line.unitCost ?? line.unitPrice),
      );
      const amount =
        decimal(line.lineTotal) ??
        (quantity && unitPrice ? quantity.times(unitPrice) : null);
      return {
        productId: text(line.productId),
        product:
          text(line.productName) ??
          text(line.description) ??
          text(line.requestedText),
        sku:
          text(side === 'sales' ? line.customerSku : line.supplierSku) ??
          text(line.sku),
        quantity: quantity?.toFixed() ?? null,
        uom: text(line.uom),
        amount: amount?.toFixed() ?? null,
      };
    });
}

const emptyLine: TradeLine = {
  productId: null,
  product: null,
  sku: null,
  quantity: null,
  uom: null,
  amount: null,
};
/** Keep header-only sums and freight/rounding differences out of product revenue. */
export function reconcileTradeLines(doc: TradeDocument): TradeLine[] {
  const total = decimal(doc.total);
  const lines = [...doc.lines];
  if (!lines.length)
    return [{ ...emptyLine, amount: total?.toFixed() ?? null }];
  if (total) {
    const itemTotal = lines.reduce(
      (sum, l) => sum.add(decimal(l.amount) ?? 0),
      new Prisma.Decimal(0),
    );
    const remaining = total.minus(itemTotal);
    const explicitZeroSaleWithUnpricedLines =
      doc.source === 'TRD' && doc.side === 'sales' &&
      total.isZero() && lines.every(line => line.amount === null);
    if (!remaining.isZero() || explicitZeroSaleWithUnpricedLines)
      lines.push({ ...emptyLine, amount: remaining.toFixed() });
  }
  return lines;
}

const normalized = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
function matchKey(doc: TradeDocument) {
  const total = decimal(doc.total);
  if (!doc.companyId || !total || !doc.currency) return null;
  return JSON.stringify([
    doc.side,
    doc.companyId,
    doc.currency,
    total.toFixed(),
  ]);
}

/** Only a unique shared source reference supports automatic reconciliation.
 * Distinct business documents can legitimately have the same amount. */
export function reconcileTradeDocuments(documents: TradeDocument[]) {
  const groups = new Map<string, TradeDocument[]>();
  for (const doc of documents) {
    const key = matchKey(doc);
    if (!key) continue;
    const group = groups.get(key) ?? [];
    group.push(doc);
    groups.set(key, group);
  }
  const excluded = new Set<TradeDocument>();
  const review = new Set<TradeDocument>();
  for (const group of groups.values()) {
    const trades = group.filter((d) => d.source === 'TRD');
    const orders = group.filter((d) => d.source !== 'TRD');
    if (!orders.length || !trades.length) continue;
    const ref = (d: TradeDocument) => d.reference && normalized(d.reference);
    for (const trade of trades) {
      const reference = ref(trade);
      const matched = reference
        ? orders.filter((o) => ref(o) === reference)
        : [];
      if (
        matched.length === 1 &&
        trades.filter((t) => ref(t) === reference).length === 1
      )
        excluded.add(trade);
      else review.add(trade);
    }
  }
  return {
    documents: documents.filter((d) => !excluded.has(d)),
    review,
    excluded,
  };
}
