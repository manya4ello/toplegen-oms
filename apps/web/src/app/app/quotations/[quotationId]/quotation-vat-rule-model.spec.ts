import { selectableQuotationVatRules, vatRuleOptionLabel } from './quotation-vat-rule-model';
import type { VatRuleDto } from '@/lib/domain';

const makeRule = (id: string, isActive = true, countryCode = 'IL'): VatRuleDto => ({
  id, isActive, countryCode, label: 'Standard', ruleType: 'standard', rate: 0.18, isDefault: false,
});

describe('quotation VAT rule choices', () => {
  it('offers only persisted active tenant rules, not synthetic defaults', () => {
    const rules = [
      makeRule('default-IL'),
      makeRule('e3b92fa0-2d92-4222-9bbf-6d8e49d35b91', false),
      makeRule('not-a-uuid'),
      makeRule('2a0d48a6-75ab-4d3b-a4be-1e6e30d0414b'),
    ];
    expect(selectableQuotationVatRules(rules).map((rule) => rule.id))
      .toEqual(['2a0d48a6-75ab-4d3b-a4be-1e6e30d0414b']);
  });

  it('states country, label and percentage without changing the rate representation', () => {
    expect(vatRuleOptionLabel(makeRule('2a0d48a6-75ab-4d3b-a4be-1e6e30d0414b'), '18'))
      .toBe('IL · Standard · 18%');
  });
});
