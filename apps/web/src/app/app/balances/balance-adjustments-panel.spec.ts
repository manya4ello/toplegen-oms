import { formatAdjustmentTotal } from './balance-adjustments-panel';

const labels = { reducesAr: 'reduces AR', reducesAp: 'reduces AP' };

describe('FEAT-135 correction totals read beside the balance', () => {
  it('shows only the side that actually has a correction', () => {
    expect(
      formatAdjustmentTotal(
        { currencyCode: 'USD', reducesReceivable: '16.66', reducesPayable: '0.00' },
        labels,
      ),
    ).toBe('USD: 16.66 reduces AR');
  });

  it('shows both sides when both were corrected', () => {
    expect(
      formatAdjustmentTotal(
        { currencyCode: 'USD', reducesReceivable: '16.66', reducesPayable: '40.00' },
        labels,
      ),
    ).toBe('USD: 16.66 reduces AR · 40.00 reduces AP');
  });

  it('renders nothing for a currency whose corrections are all voided', () => {
    expect(
      formatAdjustmentTotal(
        { currencyCode: 'EUR', reducesReceivable: '0.00', reducesPayable: '0.00' },
        labels,
      ),
    ).toBe('');
  });
});
