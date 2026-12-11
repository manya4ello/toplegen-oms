import { Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { SystemSettingsService } from '../settings/system-settings.service';
import { TenantContextService } from '../common/tenant-context.service';
import type {
  CreatePricingRuleRequest,
  PricingCalculation,
  PricingRuleRecord,
  PricingRulesWorkspace,
  RuleType,
  ScopeType,
  UpdatePricingRuleRequest,
} from './pricing.types';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

const SCOPE_PRIORITY_ORDER: ScopeType[] = [
  'client',
  'manufacturer',
  'category',
  'global',
];

const DEFAULT_SEED_RULE: Omit<PricingRuleRecord, 'createdAt'> = {
  id: '00000000-0000-0000-0000-000000000001',
  name: 'Default markup',
  scopeType: 'global',
  scopeValue: null,
  ruleType: 'markup_pct',
  ruleValue: '25',
  priority: 0,
  validFrom: null,
  validUntil: null,
  isActive: true,
  notes: 'Default global markup rule (25%)',
  createdBy: 'system',
};

@Injectable()
export class PricingService implements OnModuleInit {
  private rules: PricingRuleRecord[] = [];

  constructor(
    private readonly prismaService: PrismaService,
    private readonly auditService: AuditService,
    private readonly systemSettingsService: SystemSettingsService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async onModuleInit(): Promise<void> {
    const isConnected = await this.prismaService.connectIfConfigured();

    if (!isConnected) {
      this.rules = [{ ...DEFAULT_SEED_RULE, createdAt: new Date().toISOString() }];
      return;
    }

    await this.seedIfNeeded();
  }

  private currentRules(): Promise<PricingRuleRecord[]> {
    return this.prismaService.connectionEnabled ? this.loadFromPrisma() : Promise.resolve(this.rules);
  }

  async getRulesWorkspace(): Promise<PricingRulesWorkspace> {
    const activeRules = (await this.currentRules()).filter((r) => r.isActive);
    const globalRule = activeRules.find((r) => r.scopeType === 'global') ?? null;

    return { rules: activeRules, globalRule };
  }

  getMinimumMarginPct(): number {
    return parseFloat(this.systemSettingsService.get('min_margin_pct') ?? '10');
  }

  getMarginForPrice(costPrice: number, sellingPrice: number, minimumMarginPct = this.getMinimumMarginPct()) {
    const marginPct = sellingPrice > 0
      ? ((sellingPrice - costPrice) / sellingPrice) * 100
      : 0;
    return {
      marginPct,
      belowMinMargin: marginPct < minimumMarginPct,
    };
  }

  async getPricingForLine(
    costPrice: number | string,
    manufacturerName?: string,
    categoryName?: string,
    clientCompanyId?: string,
    minimumMarginPct = this.getMinimumMarginPct(),
  ): Promise<PricingCalculation> {
    const rule = this.resolveRule(await this.currentRules(), manufacturerName, categoryName, clientCompanyId);
    if (typeof costPrice === 'string') {
      const cost = new Prisma.Decimal(costPrice);
      if (!rule || cost.lte(0)) return { costPrice: cost.toNumber(), sellingPrice: cost.toNumber(), sellingPriceDecimal: cost.toFixed(),
        markupPct: 0, marginPct: 0, appliedRule: null, belowMinMargin: cost.gt(0) && minimumMarginPct > 0 };
      const cents = cost.times(100).toDecimalPlaces(0);
      const rate = new Prisma.Decimal(rule.ruleValue).div(100);
      const sellingCents = (rule.ruleType === 'markup_pct' ? cents.times(rate.plus(1)) : cents.div(new Prisma.Decimal(1).minus(rate))).toDecimalPlaces(0);
      const sellingPrice = sellingCents.div(100);
      const gain = sellingCents.minus(cents).times(100);
      const markupPct = cents.isZero() ? 0 : gain.div(cents).toDecimalPlaces(2).toNumber();
      const marginPct = sellingCents.isZero() ? 0 : gain.div(sellingCents).toDecimalPlaces(2).toNumber();
      return { costPrice: cost.toDecimalPlaces(2).toNumber(), sellingPrice: sellingPrice.toNumber(), sellingPriceDecimal: sellingPrice.toFixed(),
        markupPct, marginPct, belowMinMargin: marginPct < minimumMarginPct, appliedRule: {
          ruleId: rule.id, ruleName: rule.name, scopeType: rule.scopeType, ruleType: rule.ruleType,
          ruleValue: rule.ruleValue, computedMarkupPct: markupPct,
        } };
    }
    return this.calculatePrice(costPrice, rule, minimumMarginPct);
  }

  calculatePrice(
    costPrice: number,
    rule: PricingRuleRecord | null,
    minimumMarginPct = this.getMinimumMarginPct(),
  ): PricingCalculation {
    if (!rule || costPrice <= 0) {
      return {
        costPrice,
        sellingPrice: costPrice,
        markupPct: 0,
        marginPct: 0,
        appliedRule: null,
        belowMinMargin: costPrice > 0 && 0 < minimumMarginPct,
      };
    }

    const costCents = Math.round(costPrice * 100);

    let sellingCents: number;
    if (rule.ruleType === 'markup_pct') {
      sellingCents = Math.round(costCents * (1 + parseFloat(rule.ruleValue) / 100));
    } else {
      // margin_pct: selling = cost / (1 - margin/100)
      const margin = parseFloat(rule.ruleValue) / 100;
      sellingCents = Math.round(costCents / (1 - margin));
    }

    const sellingPrice = round2(sellingCents / 100);
    const markupPct = round2(((sellingCents - costCents) / costCents) * 100);
    const marginPct = round2(((sellingCents - costCents) / sellingCents) * 100);

    return {
      costPrice: round2(costPrice),
      sellingPrice,
      markupPct,
      marginPct,
      appliedRule: {
        ruleId: rule.id,
        ruleName: rule.name,
        scopeType: rule.scopeType,
        ruleType: rule.ruleType,
        ruleValue: rule.ruleValue,
        computedMarkupPct: markupPct,
      },
      belowMinMargin: marginPct < minimumMarginPct,
    };
  }

  async createRule(input: CreatePricingRuleRequest, actor: string): Promise<PricingRuleRecord> {
    const id = randomUUID();
    const now = new Date().toISOString();

    const rule: PricingRuleRecord = {
      id,
      name: input.name,
      scopeType: input.scopeType,
      scopeValue: input.scopeValue ?? null,
      ruleType: input.ruleType,
      ruleValue: input.ruleValue,
      priority: input.priority ?? 0,
      validFrom: input.validFrom ?? null,
      validUntil: input.validUntil ?? null,
      isActive: true,
      notes: input.notes ?? null,
      createdBy: actor,
      createdAt: now,
    };

    await this.persistRule(rule, 'create');
    await this.writeChangelog(id, 'created', actor, null, rule);
    if (!this.prismaService.connectionEnabled) this.rules.unshift(rule);
    void this.auditService.recordEvent({
      actorLogin: actor,
      action: 'pricing_rule.created',
      entityType: 'pricing_rule',
      entityId: id,
      entityLabel: rule.name,
      detail: { scopeType: rule.scopeType, ruleType: rule.ruleType },
    });

    return rule;
  }

  async updateRule(
    ruleId: string,
    input: UpdatePricingRuleRequest,
    actor: string,
  ): Promise<PricingRuleRecord> {
    const rule = await this.findRuleById(ruleId);
    const before = { ...rule };

    const updated = { ...rule };
    if (input.name !== undefined) updated.name = input.name;
    if (input.ruleValue !== undefined) updated.ruleValue = input.ruleValue;
    if (input.priority !== undefined) updated.priority = input.priority;
    if (input.validFrom !== undefined) updated.validFrom = input.validFrom;
    if (input.validUntil !== undefined) updated.validUntil = input.validUntil;
    if (input.notes !== undefined) updated.notes = input.notes;

    await this.persistRule(updated, 'update');
    await this.writeChangelog(ruleId, 'updated', actor, null, { before, after: updated });
    Object.assign(rule, updated);
    void this.auditService.recordEvent({
      actorLogin: actor,
      action: 'pricing_rule.updated',
      entityType: 'pricing_rule',
      entityId: ruleId,
      entityLabel: rule.name,
    });

    return rule;
  }

  async deactivateRule(ruleId: string, actor: string): Promise<void> {
    const rule = await this.findRuleById(ruleId);
    const deactivated = { ...rule, isActive: false };

    await this.persistRule(deactivated, 'update');
    await this.writeChangelog(ruleId, 'deactivated', actor, null, deactivated);
    rule.isActive = false;
    void this.auditService.recordEvent({
      actorLogin: actor,
      action: 'pricing_rule.deactivated',
      entityType: 'pricing_rule',
      entityId: ruleId,
      entityLabel: rule.name,
    });
  }

  private resolveRule(
    rules: PricingRuleRecord[],
    manufacturerName?: string,
    categoryName?: string,
    clientCompanyId?: string,
  ): PricingRuleRecord | null {
    const now = new Date();

    const isValid = (rule: PricingRuleRecord): boolean => {
      if (!rule.isActive) return false;
      if (rule.validFrom && new Date(rule.validFrom) > now) return false;
      if (rule.validUntil && new Date(rule.validUntil) < now) return false;
      return true;
    };

    const scopeValues: Partial<Record<ScopeType, string | undefined>> = {
      client: clientCompanyId,
      manufacturer: manufacturerName,
      category: categoryName,
      global: 'global',
    };

    for (const scopeType of SCOPE_PRIORITY_ORDER) {
      const scopeValue = scopeValues[scopeType];
      if (!scopeValue) continue;

      const candidates = rules.filter(
        (r) =>
          isValid(r) &&
          r.scopeType === scopeType &&
          (scopeType === 'global' || r.scopeValue === scopeValue),
      );

      if (candidates.length > 0) {
        return candidates.reduce((best, r) => (r.priority > best.priority ? r : best));
      }
    }

    return null;
  }

  private async findRuleById(ruleId: string): Promise<PricingRuleRecord> {
    const rule = (await this.currentRules()).find((r) => r.id === ruleId);
    if (!rule) throw new NotFoundException(`Pricing rule ${ruleId} not found`);
    return rule;
  }

  private async persistRule(rule: PricingRuleRecord, operation: 'create' | 'update'): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;

    const tenantId = this.tenantContext.getTenantId();
    const data = {
      name: rule.name, scopeType: rule.scopeType, scopeValue: rule.scopeValue,
      ruleType: rule.ruleType, ruleValue: rule.ruleValue, priority: rule.priority,
      validFrom: rule.validFrom ? new Date(rule.validFrom) : null,
      validUntil: rule.validUntil ? new Date(rule.validUntil) : null,
      isActive: rule.isActive, notes: rule.notes,
    };
    if (operation === 'create') {
      await this.prismaService.pricingRule.create({
        data: { ...data, id: rule.id, tenantId, createdBy: rule.createdBy },
      });
      return;
    }
    const result = await this.prismaService.pricingRule.updateMany({
      where: { id: rule.id, tenantId }, data,
    });
    if (!result.count) throw new NotFoundException(`Pricing rule ${rule.id} not found`);
  }

  private async writeChangelog(
    ruleId: string,
    action: string,
    changedBy: string,
    changeNote: string | null,
    snapshot: unknown,
  ): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;

    await this.prismaService.pricingRuleChangeLog.create({
      data: {
        tenantId: this.tenantContext.getTenantId(),
        ruleId,
        action,
        changedBy,
        changeNote,
        snapshotJson: snapshot as object,
      },
    });
  }

  private async seedIfNeeded(): Promise<void> {
    const existing = await this.prismaService.pricingRule.count();
    if (existing > 0) return;

    const now = new Date();
    await this.prismaService.pricingRule.upsert({
      where: { id: DEFAULT_SEED_RULE.id },
      update: {},
      create: {
        id: DEFAULT_SEED_RULE.id,
        tenantId: this.tenantContext.getTenantId(),
        name: DEFAULT_SEED_RULE.name,
        scopeType: DEFAULT_SEED_RULE.scopeType,
        scopeValue: null,
        ruleType: DEFAULT_SEED_RULE.ruleType,
        ruleValue: DEFAULT_SEED_RULE.ruleValue,
        priority: DEFAULT_SEED_RULE.priority,
        isActive: true,
        notes: DEFAULT_SEED_RULE.notes,
        createdBy: DEFAULT_SEED_RULE.createdBy,
        createdAt: now,
      },
    });
  }

  private async loadFromPrisma(): Promise<PricingRuleRecord[]> {
    const rows = await this.prismaService.pricingRule.findMany({
      where: { tenantId: this.tenantContext.getTenantId() },
      orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }],
    });

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      scopeType: r.scopeType as ScopeType,
      scopeValue: r.scopeValue,
      ruleType: r.ruleType as RuleType,
      ruleValue: r.ruleValue.toString(),
      priority: r.priority,
      validFrom: r.validFrom ? r.validFrom.toISOString() : null,
      validUntil: r.validUntil ? r.validUntil.toISOString() : null,
      isActive: r.isActive,
      notes: r.notes,
      createdBy: r.createdBy,
      createdAt: r.createdAt.toISOString(),
    }));
  }
}
