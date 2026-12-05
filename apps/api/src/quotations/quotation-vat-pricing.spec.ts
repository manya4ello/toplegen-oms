import { quotationVatAmount } from './quotation-vat';
import { VatService } from '../vat/vat.service';

/**
 * The arithmetic a quotation's totals block and its PDF both rely on. Kept in
 * one place because the two used to be computed by different code — the screen
 * not at all, the PDF only for invoices — and a quotation whose paper disagrees
 * with its screen is worse than one that shows nothing.
 */
describe('quotation VAT totals (FEAT-141)', () => {
  const subtotal = 995;

  it('produces the figures QT-2026-0006 should have shown at 18%', () => {
    const vat = quotationVatAmount(subtotal, 18);
    expect(vat).toBe(179.1);
    expect(subtotal + vat).toBeCloseTo(1174.1, 2);
  });

  it('agrees with the invoice engine to the cent', () => {
    // The real VatService.calculate (it is pure), not a copy of its formula: the copy kept
    // passing whatever the engine did. Quotation subtotals reach here as whole cents.
    const engine = (amount: number, ratePct: number) => VatService.prototype.calculate.call(null, amount, ratePct / 100).vat;
    const disagreements: string[] = [];
    for (let cents = 1; cents <= 500_000; cents += 7) {
      for (const ratePct of [0, 5.5, 10, 17, 18, 22]) {
        const amount = cents / 100;
        if (quotationVatAmount(amount, ratePct) !== engine(amount, ratePct)) disagreements.push(`${amount}@${ratePct}`);
      }
    }
    expect(disagreements).toEqual([]);
  });

  it('leaves the total untouched at a zero rate', () => {
    expect(quotationVatAmount(subtotal, 0)).toBe(0);
  });

  it('rounds an ordinary result to the cent', () => {
    // 33.33 × 17% = 5.6661: not a half cent, despite what this case was once called.
    expect(quotationVatAmount(33.33, 17)).toBe(5.67);
    expect(quotationVatAmount(0.01, 18)).toBe(0);
  });

  it.each([
    [1.25, 18, 0.23],
    [0.35, 10, 0.04],
    [-1.25, 18, -0.23],
    [2.50, 0.29 * 100, 0.73], // percentage stored in an older revision
  ])('rounds VAT on %s at %s%% to %s', (net, ratePct, expected) => {
    expect(quotationVatAmount(net, ratePct)).toBe(expected);
  });
});
