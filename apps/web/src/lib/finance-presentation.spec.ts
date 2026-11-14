import {
  availableTotal,
  formatIlsEquivalent,
} from './finance-presentation';

describe('BUG-193 unavailable is never zero', () => {
  it('withholds a total the picture reports as unavailable', () => {
    expect(availableTotal('unavailable', '0.00')).toBeNull();
  });

  it('withholds a total the picture reports as only partial', () => {
    expect(availableTotal('partial', '1200.00')).toBeNull();
  });

  it('passes an available total through unchanged', () => {
    expect(availableTotal('available', '1200.00')).toBe('1200.00');
  });

  it('keeps a missing available total missing', () => {
    expect(availableTotal('available', null)).toBeNull();
  });
});

describe('BUG-193 one spelling for the ILS roll-up', () => {
  it('renders the same string the dashboard and Balances both use', () => {
    expect(formatIlsEquivalent(12345.67)).toBe('≈ 12,346 ILS');
  });

  it('keeps the approximation marker on a zero, which is still converted', () => {
    expect(formatIlsEquivalent(0)).toBe('≈ 0 ILS');
  });

  it('never emits the bare shekel sign that made one figure look like two systems', () => {
    expect(formatIlsEquivalent(980)).not.toContain('₪');
  });
});
