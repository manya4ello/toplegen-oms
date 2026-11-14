/**
 * What number the customer is shown, and what it may be called (FEAT-141).
 *
 * The portal used to print the pre-tax subtotal under the word "Total". For a
 * domestic sale that understates what the customer is accepting by the whole
 * VAT. So the headline is only called a payable total when the tax position is
 * actually established; otherwise the same number is shown, labelled as
 * excluding tax, and no payable total is claimed.
 *
 * A missing position is not zero tax. Printing "VAT 0%" in that case would tell
 * the customer no tax is charged, which is a different — and false — statement.
 *
 * Kept apart from the component so the rule can be tested directly: it decides
 * money, and money should not only be checked by looking at the screen.
 */

export interface PortalQuotationTotalsInput {
  totalAmount: string;
  subtotal?: string;
  vat?: { basis: string; label: string; ratePct: number } | null;
  vatAmount?: string | null;
  grandTotal?: string | null;
}

export type PortalQuotationHeadline =
  | {
      kind: 'payable';
      amount: string;
      subtotal: string;
      vatRatePct: number;
      vatAmount: string;
    }
  | { kind: 'subtotal'; amount: string };

export function portalQuotationHeadline(
  quotation: PortalQuotationTotalsInput,
): PortalQuotationHeadline {
  const { vat, vatAmount, grandTotal } = quotation;

  // All three must be present together. A partial payload means the server
  // could not state the position, and half a statement about tax is worse
  // than none.
  if (vat && vatAmount && grandTotal) {
    return {
      kind: 'payable',
      amount: grandTotal,
      subtotal: quotation.subtotal ?? quotation.totalAmount,
      vatRatePct: vat.ratePct,
      vatAmount,
    };
  }

  return { kind: 'subtotal', amount: quotation.totalAmount };
}
