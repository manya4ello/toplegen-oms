import { BadRequestException } from '@nestjs/common';

/** Normalize an external source-document date without timezone drift. */
export function normalizeSalesOrderSourceIssuedAt(
  value: unknown,
): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') {
    throw new BadRequestException('sourceIssuedAt must be an ISO date');
  }

  const date = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new BadRequestException('sourceIssuedAt must be an ISO date');
  }

  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new BadRequestException('sourceIssuedAt must be a valid calendar date');
  }

  return date;
}
