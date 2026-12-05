import { Prisma } from '@prisma/client';
import { vatOnNet } from '../vat/vat-amount';
import type { VatRuleDto } from '../vat/vat.types';

/**
 * Deciding which VAT applies to a quotation, and saying so out loud (FEAT-141).
 *
 * A quotation showed no VAT at all: subtotal and total were the same number and
 * no tax line existed on the screen or in the PDF, even though the rule table
 * and the calculation engine were both already in the system. When seller and
 * buyer are in the same country the tax must be stated, so silence was not an
 * option — but neither is quietly printing 0%, which reads to a customer as
 * "no VAT is due" rather than "we could not work it out".
 *
 * So every quotation gets a stated position, and the position carries the
 * reason it was reached. Where we cannot determine the buyer's country we say
 * that, rather than defaulting to zero and hoping.
 */

export type QuotationVatBasis =
  /** A rule was chosen for this quotation specifically. */
  | 'rule_override'
  /** The customer record names the rule that applies to them. */
  | 'counterparty_rule'
  /** Seller and buyer are in the same country: that country's rate applies. */
  | 'domestic'
  /** Different countries — treated as a zero-rated export. */
  | 'export'
  /** We do not know where the buyer is, so no rate can be justified. */
  | 'undetermined';

export interface QuotationVatBasisInput {
  /** The seller's own country, from tenant settings. */
  tenantCountry: string | null | undefined;
  /** The buyer's country, from their company record. */
  customerCountry: string | null | undefined;
  /** A rule pinned on this quotation, if an operator chose one. */
  overrideRule?: VatRuleDto | null;
  /** A rule pinned on the customer's company record. */
  counterpartyRule?: VatRuleDto | null;
  /** The default rule for the buyer's country, if the tenant has one. */
  customerCountryRule?: VatRuleDto | null;
}

export interface QuotationVatBasisResult {
  basis: QuotationVatBasis;
  rule: VatRuleDto | null;
  /** Rate as a percentage a person reads — 17, not 0.17. */
  ratePct: number;
}

function sameCountry(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  const a = left?.trim().toUpperCase();
  const b = right?.trim().toUpperCase();
  return Boolean(a && b && a === b);
}

export function vatRatePercent(rate: number): number {
  return new Prisma.Decimal(rate).times(100).toNumber();
}

export function resolveQuotationVatBasis(
  input: QuotationVatBasisInput,
): QuotationVatBasisResult {
  // An explicit choice outranks anything we could infer. Someone decided.
  if (input.overrideRule) {
    return {
      basis: 'rule_override',
      rule: input.overrideRule,
      ratePct: vatRatePercent(input.overrideRule.rate),
    };
  }
  if (input.counterpartyRule) {
    return {
      basis: 'counterparty_rule',
      rule: input.counterpartyRule,
      ratePct: vatRatePercent(input.counterpartyRule.rate),
    };
  }

  // Both countries are required to distinguish a domestic sale from an export.
  if (!input.customerCountry?.trim() || !input.tenantCountry?.trim()) {
    return { basis: 'undetermined', rule: null, ratePct: 0 };
  }

  if (sameCountry(input.tenantCountry, input.customerCountry)) {
    // Domestic sale: the country's rate is owed. If the tenant has not set a
    // rule up for its own country we still cannot invent one — say we could
    // not determine it rather than print a zero the seller does not mean.
    return input.customerCountryRule
      ? {
          basis: 'domestic',
          rule: input.customerCountryRule,
          ratePct: vatRatePercent(input.customerCountryRule.rate),
        }
      : { basis: 'undetermined', rule: null, ratePct: 0 };
  }

  return { basis: 'export', rule: null, ratePct: 0 };
}

/**
 * VAT on a net amount, rounded the way money is: to the minor unit, once.
 * Mirrors `VatService.calculate` so a quotation and an invoice generated from
 * it cannot disagree by a cent.
 */
export function quotationVatAmount(net: number, ratePct: number): number {
  if (!Number.isFinite(net) || !Number.isFinite(ratePct)) return 0;
  const rate = new Prisma.Decimal(ratePct).div(100);
  // Older snapshots multiplied the Decimal(5,4) rule by 100 in binary floating point.
  const storedRate = rate.toDecimalPlaces(4).toNumber();
  const decimalRate = storedRate * 100 === ratePct ? storedRate : rate;
  return vatOnNet(new Prisma.Decimal(net), decimalRate).toNumber();
}

/**
 * What a revision reports before its position has been worked out. Not the same
 * thing as zero-rated: the screen and the document say the position is not
 * determined, which is the truth and is actionable.
 */
export const UNRESOLVED_QUOTATION_VAT = {
  basis: 'undetermined' as const,
  ruleId: null,
  label: '',
  ratePct: 0,
  resolvedAt: '',
};
