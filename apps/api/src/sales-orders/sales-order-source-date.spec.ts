import { BadRequestException } from '@nestjs/common';
import { normalizeSalesOrderSourceIssuedAt } from './sales-order-source-date';

describe('normalizeSalesOrderSourceIssuedAt', () => {
  it('preserves a calendar date exactly without timezone conversion', () => {
    expect(normalizeSalesOrderSourceIssuedAt('2026-09-22')).toBe('2026-09-22');
  });

  it('treats a missing source date as absent', () => {
    expect(normalizeSalesOrderSourceIssuedAt(undefined)).toBeNull();
    expect(normalizeSalesOrderSourceIssuedAt('')).toBeNull();
  });

  it.each(['2026-2-09', '2026-02-30', '2026-09-22T00:00:00Z', 20260922])(
    'rejects invalid source dates (%s)',
    (value) => {
      expect(() => normalizeSalesOrderSourceIssuedAt(value)).toThrow(
        BadRequestException,
      );
    },
  );
});
