import { Prisma } from '@prisma/client';
import { readSupplierPriceSchedule, type SupplierPriceSchedule, type SupplierPriceTier } from '../procurement/supplier-price-tiers';
import type { ColumnMapping, ParseResult, ParsedPriceRow } from './price-lists.types';

// Excel dates at midnight and text calendar dates carry a day, not an instant.
// Use the same inclusive end of day as the manual supplier-link form.
export function readTierValidity(raw: unknown, text: string, until: boolean): Date | undefined {
  if (raw == null || (typeof raw === 'string' && !raw.trim())) return undefined;
  const invalid = () => { throw new Error('Supplier price validity requires a valid calendar date or ISO timestamp'); };
  if (raw instanceof Date) {
    if (!Number.isFinite(raw.getTime())) return invalid();
    if (!until || raw.toISOString().slice(11) !== '00:00:00.000Z') return raw;
    return new Date(raw.getTime() + 86_399_999);
  }
  const input = text.trim();
  const iso = /^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/.exec(input);
  const slash = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(input);
  let date = iso?.[1];
  if (slash) {
    // Retain month-first slash dates. A leading value above 12 is unambiguously a day.
    const [month, day] = Number(slash[1]) > 12 ? [slash[2]!, slash[1]!] : [slash[1]!, slash[2]!];
    date = slash[3] + '-' + month.padStart(2, '0') + '-' + day.padStart(2, '0');
  }
  if (!date) return invalid();
  const dayStart = new Date(date + 'T00:00:00.000Z');
  if (!Number.isFinite(dayStart.getTime()) || dayStart.toISOString().slice(0, 10) !== date) return invalid();
  if (iso && input.length > 10) {
    const instant = new Date(input);
    if (!Number.isFinite(instant.getTime())) return invalid();
    return instant;
  }
  return until ? new Date(dayStart.getTime() + 86_399_999) : dayStart;
}

export function readTierCells(mapping: NonNullable<ColumnMapping['priceTiers']>, cell: (col: string) => string): SupplierPriceSchedule {
  const tiers: SupplierPriceTier[] = [];
  for (const cols of mapping.columns) {
    const quantity = cell(cols.quantity).trim(), price = cell(cols.price).trim();
    if (!quantity && !price) continue;
    // Numeric spreadsheet cells use a decimal point. Preserve the decimal digits of text cells as well.
    tiers.push({ fromQuantity: quantity.replace(',', '.'), unitPrice: price.replace(',', '.') });
  }
  return readSupplierPriceSchedule({ mode: mapping.mode, tiers });
}

export function groupTierRows(result: ParseResult, rejectedCodes: Set<string>): ParseResult {
  const groups = new Map<string, ParsedPriceRow[]>();
  for (const row of result.validRows) {
    const rows = groups.get(row.supplierCode) ?? [];
    rows.push(row);
    groups.set(row.supplierCode, rows);
  }
  const validRows: ParsedPriceRow[] = [];
  const errorRows = [...result.errorRows];
  for (const [code, rows] of groups) {
    const first = rows[0]!;
    try {
      if (rejectedCodes.has(code)) throw new Error('Another row for this supplier code is invalid');
      if (rows.length > 100) throw new Error('A supplier price schedule supports at most 100 tiers');
      const names = new Set(rows.map(row => row.productName).filter(Boolean));
      if (names.size !== 1) throw new Error('Rows for one supplier code require one product name');
      if (rows.some(row => row.currencyCode !== first.currencyCode ||
          row.effectiveFrom?.toISOString() !== first.effectiveFrom?.toISOString() ||
          row.effectiveUntil?.toISOString() !== first.effectiveUntil?.toISOString() || row.moq !== first.moq || row.leadTimeDays !== first.leadTimeDays)) {
        throw new Error('Rows for one supplier code must agree on product, currency, validity and order conditions');
      }
      const tiers = rows.flatMap(row => row.priceSchedule!.tiers).sort((a, b) => new Prisma.Decimal(a.fromQuantity).cmp(b.fromQuantity));
      const priceSchedule = readSupplierPriceSchedule({ mode: first.priceSchedule!.mode, tiers });
      validRows.push({ ...first, productName: [...names][0]!, unitPrice: Number(priceSchedule.tiers[0]!.unitPrice), priceSchedule });
    } catch (error) {
      errorRows.push({ rowNumber: first.rowNumber, errors: [error instanceof Error ? error.message : 'Invalid price tiers'] });
    }
  }
  return { totalRows: validRows.length + errorRows.length, validRows, errorRows };
}
