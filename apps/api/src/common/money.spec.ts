import { parseFinancialAmount } from './money-input';
import { parseMoney } from './money';

describe('parseMoney (BUG-153)', () => {
  it('parses a currency-prefixed amount that Number() would turn into NaN', () => {
    expect(parseMoney('USD 720.00')).toBe(720);
    expect(parseMoney('USD 1,234.56')).toBeCloseTo(1234.56, 2);
    expect(parseMoney('₪ 99.90')).toBeCloseTo(99.9, 2);
  });

  it('resolves the decimal separator when both separators are present', () => {
    expect(parseMoney('1,234.56')).toBeCloseTo(1234.56, 2);
    expect(parseMoney('1.234,56')).toBeCloseTo(1234.56, 2);
    expect(parseMoney('1,234,567.89')).toBeCloseTo(1234567.89, 2);
    expect(parseMoney('1.234.567,89')).toBeCloseTo(1234567.89, 2);
  });

  it('treats a lone separator as decimal only with 1-2 trailing digits', () => {
    expect(parseMoney('1234,56')).toBeCloseTo(1234.56, 2);
    expect(parseMoney('1,5')).toBeCloseTo(1.5, 2);
    expect(parseMoney('1,234')).toBe(1234); // grouping, not 1.234
    expect(parseMoney('1.234.567')).toBe(1234567); // grouping
  });

  it('reads a lone dot the same way: decimal with 1-2 digits, grouping otherwise', () => {
    expect(parseMoney('12.5')).toBeCloseTo(12.5, 2);
    expect(parseMoney('12.34')).toBeCloseTo(12.34, 2);
    expect(parseMoney('1.234')).toBe(1234);
    expect(parseMoney('1.234.56')).toBe(123456);
  });

  it('handles numbers, negatives, blanks and junk', () => {
    expect(parseMoney(42)).toBe(42);
    expect(parseMoney('-USD 50.00')).toBe(-50);
    expect(parseMoney('')).toBe(0);
    expect(parseMoney(null)).toBe(0);
    expect(parseMoney(undefined)).toBe(0);
    expect(parseMoney('n/a')).toBe(0);
    expect(parseMoney(NaN)).toBe(0);
  });
});

describe('amounts used for financial writes', () => {
  it.each([['EUR 1,234.50', 1234.5], ['-USD 35.50', -35.5], ['10,50 ₪', 10.5],
    ['1 200,50', 1200.5], ['ILS 0.00', 0]])('reads %s', (text, amount) => {
    expect(parseFinancialAmount(text)).toBe(amount);
  });
  it.each(['', 'n/a', '12-5', '--12', '1.2.3.4'])('rejects %p', (text) => {
    expect(() => parseFinancialAmount(text)).toThrow();
  });
});
