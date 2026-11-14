import { formatPortalAmount } from './portal-money';

describe('formatPortalAmount', () => {
  it.each([
    ['EUR 1890.00', '1,890.00'],
    ['1,890.00', '1,890.00'],
    ['300', '300.00'],
    ['-42.5', '-42.50'],
  ])('formats %s without repeating a stored currency prefix', (value, expected) => {
    expect(formatPortalAmount(value)).toBe(expected);
  });

  it('preserves explicit unavailable values', () => {
    expect(formatPortalAmount('unavailable')).toBe('unavailable');
  });
});
