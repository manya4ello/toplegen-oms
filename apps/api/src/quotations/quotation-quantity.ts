import { ConflictException } from '@nestjs/common';
import { noIdempotencyEffect } from '../common/idempotency-retention';
import type { QuotationLine } from './quotations.types';

export const quotationQuantityRequired = {
  code: 'QUOTATION_QUANTITY_REQUIRED',
  message: 'Enter a positive quantity for every product line before issuing the quotation.',
} as const;

export function knownQuotationQuantity(quantity: unknown): quantity is number {
  return typeof quantity === 'number' && Number.isFinite(quantity) && quantity > 0;
}

export function hasUnresolvedQuotationQuantity(lines: ReadonlyArray<Pick<QuotationLine, 'quantity'>>) {
  return lines.some(line => !knownQuotationQuantity(line.quantity));
}

export function assertQuotationQuantities<T extends Pick<QuotationLine, 'id' | 'quantity'>>(lines: T[]): asserts lines is Array<T & { quantity: number }> {
  const lineIds = lines.filter(line => !knownQuotationQuantity(line.quantity)).map(line => line.id);
  if (lineIds.length) throw noIdempotencyEffect(new ConflictException({ ...quotationQuantityRequired, lineIds }));
}

export const quotationPriceRequired = {
  code: 'QUOTATION_PRICE_REQUIRED',
  message: 'Enter an authorized unit price for every unpriced request line before issuing the quotation.',
} as const;

export function hasUnpricedRequestLines(lines: ReadonlyArray<Pick<QuotationLine, 'requiresExplicitPrice'>>) {
  return lines.some(line => line.requiresExplicitPrice);
}

export function assertQuotationReadyForIssue(lines: QuotationLine[]): asserts lines is Array<QuotationLine & { quantity: number }> {
  assertQuotationQuantities(lines);
  const lineIds = lines.filter(line => line.requiresExplicitPrice).map(line => line.id);
  if (lineIds.length) throw noIdempotencyEffect(new ConflictException({ ...quotationPriceRequired, lineIds }));
}
