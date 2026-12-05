import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { parseMoney } from '../common/money';
import type { QuotationLine } from './quotations.types';

type MarginLine = Pick<QuotationLine, 'id' | 'costPrice' | 'unitPrice' | 'marginPct' | 'floorBreached'> & {
  pricingBasisSnapshot?: { plannedMarginPct?: number; awards: { supplierCompanyId: string }[] } | null;
};
type FloorReader = Pick<Prisma.TransactionClient, 'systemSettings' | 'supplierMarginFloor'>;

// Only awarded suppliers identify the actual source. Catalog links are merely candidates.
export async function quotationMarginBreaches(
  db: FloorReader | null,
  tenantId: string,
  lines: MarginLine[],
  minimumMarginPct?: number,
): Promise<Map<string, number>> {
  const suppliers = lines.map((line) =>
    line.pricingBasisSnapshot?.awards.map((award) => award.supplierCompanyId) ?? [],
  );
  const ids = [...new Set(suppliers.flat())];
  const [setting, rows] = await Promise.all([
    db && minimumMarginPct === undefined
      ? db.systemSettings.findUnique({
          where: { tenantId_key: { tenantId, key: 'min_margin_pct' } },
          select: { value: true },
        })
      : null,
    db && ids.length ? db.supplierMarginFloor.findMany({
      where: { tenantId, supplierCompanyId: { in: ids } },
      select: { supplierCompanyId: true, minMarginPct: true },
    }) : [],
  ]);
  const general = minimumMarginPct ?? Number(setting?.value ?? 10);
  if (!Number.isFinite(general)) {
    throw new ConflictException('The minimum quotation margin is invalid');
  }
  const bySupplier = new Map(rows.map((r) => [r.supplierCompanyId, Number(r.minMarginPct)]));
  const breached = new Map<string, number>();
  lines.forEach((line, i) => {
    const sources = suppliers[i]!;
    const floor = sources.length ? Math.max(...sources.map((id) => bySupplier.get(id) ?? general)) : general;
    const price = parseMoney(line.unitPrice);
    const cost = parseMoney(line.costPrice);
    const margin = line.marginPct ?? line.pricingBasisSnapshot?.plannedMarginPct
      ?? (price > 0 ? (price - cost) / price * 100 : null);
    if (margin === null ? line.floorBreached : margin < floor) breached.set(line.id, floor);
  });
  return breached;
}

export function markQuotationMarginBreaches(lines: QuotationLine[], breaches: Map<string, number>): void {
  for (const line of lines) {
    const breached = breaches.has(line.id);
    // Preserve the shape of historical revisions whose optional flag was never set.
    if (breached || line.floorBreached !== undefined) line.floorBreached = breached;
  }
}
