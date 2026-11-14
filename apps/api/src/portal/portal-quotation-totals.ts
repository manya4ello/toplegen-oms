import { parseMoney } from '../common/money';
import {
  quotationVatAmount,
  type QuotationVatBasis,
} from '../quotations/quotation-vat';

/**
 * What the customer is told they owe (FEAT-141, portal half).
 *
 * The portal used to hand the buyer one number under the word "Total". That
 * number is the subtotal, before tax. An Israeli buyer accepting a quotation in
 * the portal therefore agreed to a figure 18% below the invoice they would get.
 * Saying "Total" about a pre-tax amount is a false statement about money, so
 * the portal now either states the whole position or says plainly that the
 * number excludes tax.
 *
 * The position is never computed here. It is the snapshot already pinned on the
 * revision by the write paths, the same one the operator screen and the PDF
 * read — three places agreeing because they share one source, not because they
 * each got the arithmetic right.
 */

export interface PortalQuotationVat {
  basis: QuotationVatBasis;
  label: string;
  ratePct: number;
}

export interface PortalQuotationTotals {
  /** Always present: the sum of the lines, before tax. */
  subtotal: string;
  /**
   * The tax position, or null when none was ever established for this
   * revision. Null is not "no tax" — it means we cannot say, and the caller
   * must not present a payable total.
   */
  vat: PortalQuotationVat | null;
  vatAmount: string | null;
  /** Subtotal plus tax. Null exactly when `vat` is null. */
  grandTotal: string | null;
}

/** The pinned snapshot as it is stored on a revision. Older revisions have none. */
interface RevisionVatSnapshot {
  basis?: unknown;
  label?: unknown;
  ratePct?: unknown;
}

const STATED_BASES: ReadonlySet<string> = new Set<QuotationVatBasis>([
  'rule_override',
  'counterparty_rule',
  'domestic',
  'export',
]);

function formatAmount(value: number, currencyCode: string): string {
  return `${currencyCode} ${value.toFixed(2)}`;
}

/**
 * A zero rate is a statement ("export, 0%") and is shown as one. `undetermined`
 * and a missing snapshot are not: they mean nobody established the position,
 * and printing 0% would tell the customer no tax is charged.
 */
export function portalQuotationTotals(
  totalAmount: string,
  currencyCode: string,
  snapshot: unknown,
): PortalQuotationTotals {
  const subtotal = totalAmount;
  const record = (snapshot ?? null) as RevisionVatSnapshot | null;
  const basis = typeof record?.basis === 'string' ? record.basis : null;

  if (!basis || !STATED_BASES.has(basis)) {
    return { subtotal, vat: null, vatAmount: null, grandTotal: null };
  }

  const ratePct = typeof record?.ratePct === 'number' ? record.ratePct : 0;
  const subtotalNumeric = parseMoney(totalAmount);
  const vatNumeric = quotationVatAmount(subtotalNumeric, ratePct);

  return {
    subtotal,
    vat: {
      basis: basis as QuotationVatBasis,
      label: typeof record?.label === 'string' ? record.label : '',
      ratePct,
    },
    vatAmount: formatAmount(vatNumeric, currencyCode),
    grandTotal: formatAmount(subtotalNumeric + vatNumeric, currencyCode),
  };
}
