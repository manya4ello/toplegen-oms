import { portalQuotationHeadline } from './quotation-totals';

describe('portal quotation headline (FEAT-141)', () => {
  const domestic = {
    totalAmount: 'USD 995.00',
    subtotal: 'USD 995.00',
    vat: { basis: 'domestic', label: 'Israel VAT', ratePct: 18 },
    vatAmount: 'USD 179.10',
    grandTotal: 'USD 1174.10',
  };

  it('shows what the customer actually pays when the tax position is known', () => {
    expect(portalQuotationHeadline(domestic)).toEqual({
      kind: 'payable',
      amount: 'USD 1174.10',
      subtotal: 'USD 995.00',
      vatRatePct: 18,
      vatAmount: 'USD 179.10',
    });
  });

  it('states a zero-rated export as a position, not as an absence', () => {
    expect(
      portalQuotationHeadline({
        totalAmount: 'USD 995.00',
        subtotal: 'USD 995.00',
        vat: { basis: 'export', label: 'Export 0%', ratePct: 0 },
        vatAmount: 'USD 0.00',
        grandTotal: 'USD 995.00',
      }),
    ).toMatchObject({ kind: 'payable', vatRatePct: 0, amount: 'USD 995.00' });
  });

  it('never calls a pre-tax amount a payable total', () => {
    // This is the defect: the same 995.00 used to appear under "Итого".
    for (const quotation of [
      { totalAmount: 'USD 995.00' },
      { totalAmount: 'USD 995.00', vat: null },
      { totalAmount: 'USD 995.00', vat: null, vatAmount: null, grandTotal: null },
    ]) {
      expect(portalQuotationHeadline(quotation)).toEqual({
        kind: 'subtotal',
        amount: 'USD 995.00',
      });
    }
  });

  it('refuses a half-stated position rather than showing part of it', () => {
    // A rate with no amount, or an amount with no total, is not a statement we
    // can put in front of a customer.
    const partials = [
      { ...domestic, vatAmount: null },
      { ...domestic, grandTotal: null },
      { ...domestic, vat: null },
    ];
    for (const quotation of partials) {
      expect(portalQuotationHeadline(quotation).kind).toBe('subtotal');
    }
  });

  it('falls back to the total when the server sends no explicit subtotal', () => {
    const { subtotal: _omitted, ...withoutSubtotal } = domestic;
    expect(portalQuotationHeadline(withoutSubtotal)).toMatchObject({
      kind: 'payable',
      subtotal: 'USD 995.00',
    });
  });
});
