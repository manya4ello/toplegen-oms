/**
 * BUG-153: money values are stored/displayed as strings with a currency prefix
 * (e.g. "USD 1,234.56") and sometimes locale grouping. Naive parsing produced
 * NaN/0/wrong numbers before arithmetic (invoice VAT showed "NaN", landed-cost
 * margin was always null, price-list import mangled grouped numbers).
 *
 * `parseMoney` strips any non-numeric prefix/suffix and resolves the decimal
 * separator locale-aware:
 *  - both '.' and ',' present → the RIGHTMOST is the decimal point, the other is
 *    grouping ("1,234.56" → 1234.56 ; "1.234,56" → 1234.56);
 *  - only one kind present → it's the decimal point ONLY when it appears once
 *    with 1–2 trailing digits ("1234,56" → 1234.56 ; "1,5" → 1.5), otherwise it
 *    is treated as grouping ("1,234" → 1234 ; "1.234.567" → 1234567).
 *
 * Always returns a finite number; unparseable input yields 0.
 */
export function parseMoney(value: string | number | null | undefined): number {
  if (value == null) return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;

  const normalized = normalizeDisplayedMoney(value);
  const n = normalized === null ? NaN : parseFloat(normalized);
  return Number.isFinite(n) ? n : 0;
}

/** Decimal callers use the normalized text directly without a binary float round trip. */
export function normalizeDisplayedMoney(value: string): string | null {
  // Keep digits, separators and a leading sign; drop currency letters/symbols/spaces.
  const s = String(value).trim().replace(/[^0-9.,-]/g, '');
  if (!s || s === '-') return null;

  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  let decimalSep: ',' | '.' | null = null;

  if (lastComma > -1 && lastDot > -1) {
    decimalSep = lastComma > lastDot ? ',' : '.';
  } else if (lastComma > -1) {
    const commaCount = (s.match(/,/g) ?? []).length;
    const trailing = s.length - lastComma - 1;
    decimalSep = commaCount === 1 && trailing >= 1 && trailing <= 2 ? ',' : null;
  } else if (lastDot > -1) {
    const dotCount = (s.match(/\./g) ?? []).length;
    const trailing = s.length - lastDot - 1;
    decimalSep = dotCount === 1 && trailing >= 1 && trailing <= 2 ? '.' : null;
  }

  let normalized: string;
  if (decimalSep) {
    const grouping = decimalSep === ',' ? '.' : ',';
    normalized = s.split(grouping).join('').replace(decimalSep, '.');
  } else {
    normalized = s.replace(/[.,]/g, '');
  }

  return normalized;
}
