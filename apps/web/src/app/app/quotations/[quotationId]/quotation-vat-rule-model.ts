import type { VatRuleDto } from '@/lib/domain';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Built-in default-* suggestions have no persisted UUID and cannot be pinned. */
export function selectableQuotationVatRules(rules: VatRuleDto[]): VatRuleDto[] {
  return rules
    .filter((rule) => rule.isActive && UUID.test(rule.id))
    .sort((a, b) => a.countryCode.localeCompare(b.countryCode)
      || a.label.localeCompare(b.label)
      || a.rate - b.rate);
}

export function vatRuleOptionLabel(rule: VatRuleDto, percentage: string): string {
  return `${rule.countryCode} · ${rule.label} · ${percentage}%`;
}
