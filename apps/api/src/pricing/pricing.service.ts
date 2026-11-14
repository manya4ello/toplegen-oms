import { Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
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
  private cachedTenantId: string | null = null;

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
    this.rules = await this.loadFromPrisma();
  }

  private async ensureCache(): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;
    const tid = this.tenantContext.getTenantId();
    if (tid !== this.cachedTenantId) {
      this.rules = await this.loadFromPrisma();
      this.cachedTenantId = tid;
    }
  }

  async getRulesWorkspace(): Promise<PricingRulesWorkspace> {
    await this.ensureCache();
    const activeRules = this.rules.filter((r) => r.isActive);
    const globalRule = activeRules.find((r) => r.scopeType === 'global') ?? null;

    return { rules: activeRules, globalRule };
  }

  getMarginForPrice(costPrice: number, sellingPrice: number, minimumMarginPct?: number) {
    const marginPct = sellingPrice > 0
      ? ((sellingPrice - costPrice) / sellingPrice) * 100
      : 0;
    return {
      marginPct,
      belowMinMargin: marginPct < (minimumMarginPct ?? parseFloat(this.systemSettingsService.get('min_margin_pct') ?? '10')),
    };
  }

  async getPricingForLine(
    costPrice: number,
    manufacturerName?: string,
    categoryName?: string,
    clientCompanyId?: string,
  ): Promise<PricingCalculation> {
    await this.ensureCache();
    const rule = this.resolveRule(manufacturerName, categoryName, clientCompanyId);
    return this.calculatePrice(costPrice, rule);
  }

  calculatePrice(
    costPrice: number,
    rule: PricingRuleRecord | null,
  ): PricingCalculation {
    if (!rule || costPrice <= 0) {
      return {
        costPrice,
        sellingPrice: costPrice,
        markupPct: 0,
        marginPct: 0,
        appliedRule: null,
        belowMinMargin: costPrice > 0,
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
      belowMinMargin: marginPct < parseFloat(this.systemSettingsService.get('min_margin_pct') ?? '10'),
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

    await this.persistRule(rule);
    await this.writeChangelog(id, 'created', actor, null, rule);
    this.rules.unshift(rule);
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
    const rule = this.findRuleById(ruleId);
    const before = { ...rule };

    const updated = { ...rule };
    if (input.name !== undefined) updated.name = input.name;
    if (input.ruleValue !== undefined) updated.ruleValue = input.ruleValue;
    if (input.priority !== undefined) updated.priority = input.priority;
    if (input.validFrom !== undefined) updated.validFrom = input.validFrom;
    if (input.validUntil !== undefined) updated.validUntil = input.validUntil;
    if (input.notes !== undefined) updated.notes = input.notes;

    await this.persistRule(updated);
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
    const rule = this.findRuleById(ruleId);
    const deactivated = { ...rule, isActive: false };

    await this.persistRule(deactivated);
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

      const candidates = this.rules.filter(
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

  private findRuleById(ruleId: string): PricingRuleRecord {
    const rule = this.rules.find((r) => r.id === ruleId);
    if (!rule) throw new NotFoundException(`Pricing rule ${ruleId} not found`);
    return rule;
  }

  private async persistRule(rule: PricingRuleRecord): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;

    await this.prismaService.pricingRule.upsert({
      where: { id: rule.id },
      update: {
        name: rule.name,
        scopeType: rule.scopeType,
        scopeValue: rule.scopeValue,
        ruleType: rule.ruleType,
        ruleValue: rule.ruleValue,
        priority: rule.priority,
        validFrom: rule.validFrom ? new Date(rule.validFrom) : null,
        validUntil: rule.validUntil ? new Date(rule.validUntil) : null,
        isActive: rule.isActive,
        notes: rule.notes,
      },
      create: {
        id: rule.id,
        tenantId: this.tenantContext.getTenantId(),
        name: rule.name,
        scopeType: rule.scopeType,
        scopeValue: rule.scopeValue,
        ruleType: rule.ruleType,
        ruleValue: rule.ruleValue,
        priority: rule.priority,
        validFrom: rule.validFrom ? new Date(rule.validFrom) : null,
        validUntil: rule.validUntil ? new Date(rule.validUntil) : null,
        isActive: rule.isActive,
        notes: rule.notes,
        createdBy: rule.createdBy,
      },
    });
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
