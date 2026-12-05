import {
  quotationVatAmount,
  resolveQuotationVatBasis,
} from './quotation-vat';
import type { VatRuleDto } from '../vat/vat.types';

const rule = (over: Partial<VatRuleDto> = {}): VatRuleDto => ({
  id: 'rule-il',
  countryCode: 'IL',
  ruleType: 'standard',
  rate: 0.18,
  label: 'VAT 18%',
  isDefault: true,
  isActive: true,
  ...over,
});

describe('quotation VAT basis (FEAT-141)', () => {
  it('charges the country rate when seller and buyer are in the same country', () => {
    expect(
      resolveQuotationVatBasis({
        tenantCountry: 'IL',
        customerCountry: 'IL',
        customerCountryRule: rule(),
      }),
    ).toEqual({ basis: 'domestic', rule: rule(), ratePct: 18 });
  });

  it('compares countries case- and whitespace-insensitively', () => {
    expect(
      resolveQuotationVatBasis({
        tenantCountry: 'il',
        customerCountry: ' IL ',
        customerCountryRule: rule(),
      }).basis,
    ).toBe('domestic');
  });

  it("trims the seller's country as well as the buyer's", () => {
    expect(
      resolveQuotationVatBasis({
        tenantCountry: ' il ',
        customerCountry: 'IL',
        customerCountryRule: rule(),
      }).basis,
    ).toBe('domestic');
  });

  it.each([null, '', '   '])('leaves VAT undetermined for missing seller country %p', (tenantCountry) => {
    expect(resolveQuotationVatBasis({
      tenantCountry, customerCountry: 'IL', customerCountryRule: rule(),
    })).toEqual({ basis: 'undetermined', rule: null, ratePct: 0 });
  });

  it('treats a cross-border sale as a zero-rated export, and says so', () => {
    const result = resolveQuotationVatBasis({
      tenantCountry: 'IL',
      customerCountry: 'DE',
      customerCountryRule: rule({ countryCode: 'DE', rate: 0.19 }),
    });

    expect(result.basis).toBe('export');
    expect(result.ratePct).toBe(0);
    expect(result.rule).toBeNull();
  });

  it('refuses to guess when the buyer has no country on record', () => {
    for (const customerCountry of [null, undefined, '', '   ']) {
      const result = resolveQuotationVatBasis({
        tenantCountry: 'IL',
        customerCountry,
        customerCountryRule: rule(),
      });
      // Not "export" and not 0% domestic — we simply do not know.
      expect(result.basis).toBe('undetermined');
      expect(result.rule).toBeNull();
    }
  });

  it('refuses to invent a domestic rate the tenant never configured', () => {
    const result = resolveQuotationVatBasis({
      tenantCountry: 'IL',
      customerCountry: 'IL',
      customerCountryRule: null,
    });

    // Printing 0% here would tell the customer no VAT is due on a domestic
    // sale, which is the opposite of what the seller means.
    expect(result.basis).toBe('undetermined');
    expect(result.ratePct).toBe(0);
  });

  it('lets a rule chosen for this quotation outrank everything inferred', () => {
    const override = rule({ id: 'chosen', rate: 0.1, label: 'VAT 10%' });
    const result = resolveQuotationVatBasis({
      tenantCountry: 'IL',
      customerCountry: 'DE',
      overrideRule: override,
      counterpartyRule: rule({ id: 'counterparty' }),
      customerCountryRule: rule({ id: 'country' }),
    });

    expect(result).toEqual({ basis: 'rule_override', rule: override, ratePct: 10 });
  });

  it("uses the customer's own rule ahead of their country default", () => {
    const counterparty = rule({ id: 'counterparty', rate: 0, label: 'Exempt' });
    const result = resolveQuotationVatBasis({
      tenantCountry: 'IL',
      customerCountry: 'IL',
      counterpartyRule: counterparty,
      customerCountryRule: rule({ id: 'country' }),
    });

    expect(result).toEqual({
      basis: 'counterparty_rule',
      rule: counterparty,
      ratePct: 0,
    });
  });

  it('states an exempt customer explicitly rather than as undetermined', () => {
    // A zero-rated rule someone deliberately assigned is a decision, and reads
    // differently from "we could not work it out".
    const result = resolveQuotationVatBasis({
      tenantCountry: 'IL',
      customerCountry: 'IL',
      counterpartyRule: rule({ ruleType: 'zero', rate: 0, label: 'Exempt' }),
    });
    expect(result.basis).toBe('counterparty_rule');
  });
});

describe('quotation VAT amount (FEAT-141)', () => {
  it('rounds to the minor unit once', () => {
    expect(quotationVatAmount(995, 18)).toBe(179.1);
    expect(quotationVatAmount(100, 17)).toBe(17);
    expect(quotationVatAmount(33.33, 17)).toBe(5.67);
  });

  it('is zero at a zero rate', () => {
    expect(quotationVatAmount(995, 0)).toBe(0);
  });

  it('does not produce NaN from a missing number', () => {
    expect(quotationVatAmount(Number.NaN, 18)).toBe(0);
    expect(quotationVatAmount(995, Number.NaN)).toBe(0);
  });
});
