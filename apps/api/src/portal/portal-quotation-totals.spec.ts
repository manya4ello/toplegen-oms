import { portalQuotationTotals } from './portal-quotation-totals';

describe('portal quotation totals (FEAT-141)', () => {
  it('states subtotal, tax and payable total for a domestic sale', () => {
    const totals = portalQuotationTotals('USD 995.00', 'USD', {
      basis: 'domestic',
      label: 'Israel VAT',
      ratePct: 18,
      ruleId: 'rule-1',
      resolvedAt: '2026-09-06T00:00:00.000Z',
    });

    expect(totals.subtotal).toBe('USD 995.00');
    expect(totals.vat).toEqual({
      basis: 'domestic',
      label: 'Israel VAT',
      ratePct: 18,
    });
    expect(totals.vatAmount).toBe('USD 179.10');
    expect(totals.grandTotal).toBe('USD 1174.10');
  });

  it('states a zero-rated export rather than hiding it', () => {
    // 0% is a claim we are willing to make, so it is shown as one.
    const totals = portalQuotationTotals('USD 995.00', 'USD', {
      basis: 'export',
      label: 'Export 0%',
      ratePct: 0,
    });

    expect(totals.vat?.basis).toBe('export');
    expect(totals.vatAmount).toBe('USD 0.00');
    expect(totals.grandTotal).toBe('USD 995.00');
  });

  it('refuses to state a payable total when no position was established', () => {
    // The customer must not be shown a "Total" we cannot stand behind, and
    // must not be shown 0% either — that would read as "no tax is charged".
    for (const snapshot of [
      undefined,
      null,
      {},
      { basis: 'undetermined', label: '', ratePct: 0 },
      { basis: 'something_else', ratePct: 18 },
    ]) {
      const totals = portalQuotationTotals('USD 995.00', 'USD', snapshot);
      expect(totals.subtotal).toBe('USD 995.00');
      expect(totals.vat).toBeNull();
      expect(totals.vatAmount).toBeNull();
      expect(totals.grandTotal).toBeNull();
    }
  });

  it('reads the amount through the shared money parser', () => {
    // Stored money carries a currency prefix and may be grouped (BUG-153).
    const totals = portalQuotationTotals('ILS 1,234.56', 'ILS', {
      basis: 'domestic',
      label: 'Israel VAT',
      ratePct: 18,
    });

    expect(totals.vatAmount).toBe('ILS 222.22');
    expect(totals.grandTotal).toBe('ILS 1456.78');
  });

  it('survives a malformed snapshot without inventing a rate', () => {
    const totals = portalQuotationTotals('USD 100.00', 'USD', {
      basis: 'domestic',
      label: 17,
      ratePct: 'eighteen',
    });

    // The basis is stated, so a total is owed — but an unreadable rate is 0,
    // never a guess.
    expect(totals.vat).toEqual({ basis: 'domestic', label: '', ratePct: 0 });
    expect(totals.grandTotal).toBe('USD 100.00');
  });
});
