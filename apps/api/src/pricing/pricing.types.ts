export type ScopeType = 'global' | 'manufacturer' | 'category' | 'client';
export type RuleType = 'markup_pct' | 'margin_pct';

export interface PricingRuleRecord {
  id: string;
  name: string;
  scopeType: ScopeType;
  scopeValue: string | null;
  ruleType: RuleType;
  ruleValue: string;        // Decimal как строка
  priority: number;
  validFrom: string | null;
  validUntil: string | null;
  isActive: boolean;
  notes: string | null;
  createdBy: string;
  createdAt: string;
}

export interface AppliedPricingRule {
  ruleId: string;
  ruleName: string;
  scopeType: ScopeType;
  ruleType: RuleType;
  ruleValue: string;
  computedMarkupPct: number;    // итоговый markup в % для отображения
}

export interface PricingCalculation {
  sellingPriceDecimal?: string;
  costPrice: number;            // входная цена (из прайса поставщика)
  sellingPrice: number;         // расчётная цена продажи
  markupPct: number;
  marginPct: number;
  appliedRule: AppliedPricingRule | null;  // какое правило применено
  belowMinMargin: boolean;      // ниже допустимого порога (< 10% по умолчанию)
}

export interface CreatePricingRuleRequest {
  name: string;
  scopeType: ScopeType;
  scopeValue?: string;
  ruleType: RuleType;
  ruleValue: string;
  priority?: number;
  validFrom?: string;
  validUntil?: string;
  notes?: string;
}

export interface UpdatePricingRuleRequest {
  name?: string;
  ruleValue?: string;
  priority?: number;
  validFrom?: string;
  validUntil?: string;
  notes?: string;
}

export interface PricingRulesWorkspace {
  rules: PricingRuleRecord[];
  globalRule: PricingRuleRecord | null;
}

export interface CalculatePriceRequest {
  costPrice: number;
  manufacturerName?: string;
  categoryName?: string;
  clientCompanyId?: string;
}
