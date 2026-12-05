import { BadRequestException } from '@nestjs/common';

/** Validate user-entered amounts before removing grouping, preserving every cent. */
export function normalizeMoneyInput(value: unknown, field: string): string {
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new BadRequestException(`${field} must be a number`);
  }
  const text = String(value).trim();
  // A comma followed by exactly three digits can group thousands (1,234).
  if (/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(text)) {
    return text.replace(/,/g, '');
  }
  if (/^(?:\d+|\d{1,3}(?:\.\d{3})+),\d{1,2}$/.test(text)) {
    return text.replace(/\./g, '').replace(',', '.');
  }
  throw new BadRequestException(`${field} must be a non-negative amount with at most 2 decimal places`);
}

/** Parse a persisted currency-labelled total before a financial write. */
export function parseFinancialAmount(value: string | number): number {
  let text = String(value).trim();
  const negative = text.startsWith('-');
  if (negative) text = text.slice(1).trim();
  // Older rows include ISO currency codes or a local currency symbol.
  text = text.replace(/^(?:[A-Z]{3}|\p{Sc})\s*/iu, '').replace(/\s*(?:[A-Z]{3}|\p{Sc})$/iu, '').trim();
  const innerNegative = text.startsWith('-');
  if (innerNegative && !negative) text = text.slice(1).trim();
  if (/^\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?:[.,]\d{1,2})?$/.test(text)) text = text.replace(/\s/g, '');
  // Existing display amounts also use dots for whole-thousand groupings.
  if (/^\d{1,3}(?:\.\d{3})+$/.test(text)) text = text.replace(/\./g, '');
  const amount = Number(normalizeMoneyInput(text, 'amount'));
  if (!Number.isFinite(amount)) throw new BadRequestException('Invalid financial amount');
  return negative || innerNegative ? -amount : amount;
}
