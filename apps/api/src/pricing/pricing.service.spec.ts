import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { PricingService } from './pricing.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { SystemSettingsService } from '../settings/system-settings.service';
import { TenantContextService } from '../common/tenant-context.service';

const mockTenantContext = { getTenantId: () => 'default' };

const mockPrisma = {
  connectionEnabled: false,
  connectIfConfigured: jest.fn().mockResolvedValue(false),
};
const mockAudit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
const mockSettings = { get: jest.fn().mockReturnValue('10') };

function makeRule(overrides: Record<string, unknown> = {}) {
  return {
    id: 'rule-1', name: 'Test Rule', scopeType: 'global', scopeValue: null,
    ruleType: 'markup_pct', ruleValue: '25', priority: 0,
    validFrom: null, validUntil: null, isActive: true,
    notes: null, createdBy: 'system', createdAt: new Date().toISOString(),
    ...overrides,
  };
}

describe('PricingService start-up on a connected database', () => {
  const start = async (existingRules: number) => {
    const pricingRule = {
      count: jest.fn().mockResolvedValue(existingRules),
      upsert: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([]),
    };
    const service = new PricingService(
      { connectIfConfigured: jest.fn().mockResolvedValue(true), connectionEnabled: true, pricingRule } as never,
      mockAudit as never,
      mockSettings as never,
      mockTenantContext as never,
    );
    await service.onModuleInit();
    return pricingRule;
  };

  it('creates the default rule on an empty database, for the current organisation', async () => {
    const { upsert } = await start(0);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert.mock.calls[0][0].create).toMatchObject({
      tenantId: mockTenantContext.getTenantId(),
      isActive: true,
    });
  });

  it('leaves a database that already has rules alone', async () => {
    const { upsert } = await start(1);
    expect(upsert).not.toHaveBeenCalled();
  });
});

describe('PricingService', () => {
  let service: PricingService;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockSettings.get.mockReturnValue('10');
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PricingService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: AuditService, useValue: mockAudit },
        { provide: SystemSettingsService, useValue: mockSettings },
        { provide: TenantContextService, useValue: mockTenantContext },
      ],
    }).compile();
    service = module.get<PricingService>(PricingService);
    await service.onModuleInit();
  });

  // ── markup_pct ──────────────────────────────────────────────────────────────

  describe('calculatePrice — markup_pct', () => {
    it('uses an explicit current transaction margin floor without changing the ordinary cached default', () => {
      mockSettings.get.mockReturnValue('10');
      expect(service.getMarginForPrice(80, 100, 25)).toEqual({ marginPct: 20, belowMinMargin: true });
      expect(service.getMarginForPrice(80, 100)).toEqual({ marginPct: 20, belowMinMargin: false });
      expect(service.getMarginForPrice(80, 100, 0).belowMinMargin).toBe(false);
    });
    it('checks an entered selling price against the configured margin floor', () => {
      mockSettings.get.mockReturnValue('25');
      expect(service.getMarginForPrice(80, 100)).toEqual({ marginPct: 20, belowMinMargin: true });
      mockSettings.get.mockReturnValue('10');
      expect(service.getMarginForPrice(80, 100)).toEqual({ marginPct: 20, belowMinMargin: false });
      expect(service.getMarginForPrice(80, 70).belowMinMargin).toBe(true);
    });
    it('cost=100 markup=25% => selling=125 markup=25% margin=20%', () => {
      const r = service.calculatePrice(100, makeRule() as any);
      expect(r.sellingPrice).toBe(125);
      expect(r.markupPct).toBe(25);
      expect(r.marginPct).toBe(20);
    });

    it('result rounds to 2 decimal places', () => {
      const r = service.calculatePrice(10, makeRule({ ruleValue: '33.333' }) as any);
      expect(r.sellingPrice).toBe(Math.round(r.sellingPrice * 100) / 100);
    });

    it('cost=0 => sellingPrice=0 regardless of rule', () => {
      const r = service.calculatePrice(0, makeRule() as any);
      expect(r.sellingPrice).toBe(0);
    });

    it('null rule => passthrough, appliedRule=null, markupPct=0', () => {
      const r = service.calculatePrice(50, null);
      expect(r.sellingPrice).toBe(50);
      expect(r.markupPct).toBe(0);
      expect(r.appliedRule).toBeNull();
    });

    it('flags a positive cost with no rule as below margin, but not a zero cost', () => {
      expect(service.calculatePrice(50, null).belowMinMargin).toBe(true);
      expect(service.calculatePrice(0, null).belowMinMargin).toBe(false);
    });

    it('populates appliedRule metadata', () => {
      const r = service.calculatePrice(100, makeRule({ id: 'r-99', ruleValue: '20' }) as any);
      expect(r.appliedRule?.ruleId).toBe('r-99');
      expect(r.appliedRule?.ruleType).toBe('markup_pct');
    });
  });

  // ── margin_pct ──────────────────────────────────────────────────────────────

  describe('calculatePrice — margin_pct', () => {
    it('cost=80 margin=20% => selling=100', () => {
      const r = service.calculatePrice(80, makeRule({ ruleType: 'margin_pct', ruleValue: '20' }) as any);
      expect(r.sellingPrice).toBe(100);
      expect(r.marginPct).toBe(20);
    });
  });

  // ── belowMinMargin ──────────────────────────────────────────────────────────

  describe('calculatePrice — belowMinMargin', () => {
    it('flags true when margin < min_margin_pct setting', () => {
      mockSettings.get.mockReturnValue('30');
      const r = service.calculatePrice(100, makeRule({ ruleValue: '10' }) as any);
      expect(r.belowMinMargin).toBe(true);
    });

    it('flags false when margin >= min_margin_pct setting', () => {
      const r = service.calculatePrice(100, makeRule({ ruleValue: '25' }) as any);
      expect(r.belowMinMargin).toBe(false);
    });

    it('does not flag a margin exactly at the minimum', () => {
      // 25% markup on 100 sells at 125: margin 25/125 = exactly 20%. Only strictly below flags.
      mockSettings.get.mockReturnValue('20');
      const r = service.calculatePrice(100, makeRule({ ruleValue: '25' }) as any);
      expect(r.marginPct).toBe(20);
      expect(r.belowMinMargin).toBe(false);
    });
  });

  // ── scope resolution priority ───────────────────────────────────────────────

  describe('getPricingForLine — scope priority', () => {
    beforeEach(() => {
      (service as any)['rules'] = [
        makeRule({ id: 'global', scopeType: 'global', scopeValue: null, priority: 0 }),
        makeRule({ id: 'category', scopeType: 'category', scopeValue: 'Tools', priority: 0, ruleValue: '30' }),
        makeRule({ id: 'manufacturer', scopeType: 'manufacturer', scopeValue: 'Bosch', priority: 0, ruleValue: '35' }),
        makeRule({ id: 'client', scopeType: 'client', scopeValue: 'co-abc', priority: 0, ruleValue: '40' }),
      ];
    });

    it('client wins over all', async () => {
      expect((await service.getPricingForLine(100, 'Bosch', 'Tools', 'co-abc')).appliedRule?.ruleId).toBe('client');
    });

    it('manufacturer wins over category and global', async () => {
      expect((await service.getPricingForLine(100, 'Bosch', 'Tools')).appliedRule?.ruleId).toBe('manufacturer');
    });

    it('category wins over global', async () => {
      expect((await service.getPricingForLine(100, undefined, 'Tools')).appliedRule?.ruleId).toBe('category');
    });

    it('falls back to global when nothing else matches', async () => {
      expect((await service.getPricingForLine(100)).appliedRule?.ruleId).toBe('global');
    });

    it('skips inactive rules', async () => {
      (service as any)['rules'] = [
        makeRule({ id: 'inactive', scopeType: 'client', scopeValue: 'co-abc', isActive: false }),
        makeRule({ id: 'global', scopeType: 'global' }),
      ];
      expect((await service.getPricingForLine(100, undefined, undefined, 'co-abc')).appliedRule?.ruleId).toBe('global');
    });

    it('skips rules with future validFrom', async () => {
      const future = new Date(Date.now() + 86400000).toISOString();
      (service as any)['rules'] = [
        makeRule({ id: 'future', scopeType: 'global', validFrom: future, priority: 10 }),
        makeRule({ id: 'active', scopeType: 'global', priority: 0 }),
      ];
      expect((await service.getPricingForLine(100)).appliedRule?.ruleId).toBe('active');
    });

    it('skips expired rules (validUntil in past)', async () => {
      const past = new Date(Date.now() - 86400000).toISOString();
      (service as any)['rules'] = [
        makeRule({ id: 'expired', scopeType: 'global', validUntil: past, priority: 10 }),
        makeRule({ id: 'active', scopeType: 'global', priority: 0 }),
      ];
      expect((await service.getPricingForLine(100)).appliedRule?.ruleId).toBe('active');
    });

    it('picks highest priority when multiple rules in same scope', async () => {
      (service as any)['rules'] = [
        makeRule({ id: 'low', scopeType: 'global', priority: 0 }),
        makeRule({ id: 'high', scopeType: 'global', priority: 10, ruleValue: '30' }),
      ];
      expect((await service.getPricingForLine(100)).appliedRule?.ruleId).toBe('high');
    });
  });

  // ── getRulesWorkspace ───────────────────────────────────────────────────────

  describe('getRulesWorkspace', () => {
    it('returns only active rules', async () => {
      (service as any)['rules'] = [
        makeRule({ id: 'a', isActive: true }),
        makeRule({ id: 'b', isActive: false }),
      ];
      const ws = await service.getRulesWorkspace();
      expect(ws.rules).toHaveLength(1);
      expect(ws.rules[0]?.id).toBe('a');
    });

    it('sets globalRule to the active global rule', async () => {
      (service as any)['rules'] = [makeRule({ id: 'g', scopeType: 'global' })];
      expect((await service.getRulesWorkspace()).globalRule?.id).toBe('g');
    });

    it('returns null globalRule when no active global rule exists', async () => {
      (service as any)['rules'] = [];
      expect((await service.getRulesWorkspace()).globalRule).toBeNull();
    });
  });

  // ── deactivateRule ──────────────────────────────────────────────────────────

  describe('deactivateRule', () => {
    it('sets isActive=false on the target rule', async () => {
      (service as any)['rules'] = [makeRule({ id: 'r1' })];
      await service.deactivateRule('r1', 'admin');
      const rules = (service as any)['rules'] as Array<{ isActive: boolean }>;
      expect(rules[0]?.isActive).toBe(false);
    });

    it('throws NotFoundException for unknown rule id', async () => {
      (service as any)['rules'] = [];
      await expect(service.deactivateRule('nope', 'admin')).rejects.toThrow(NotFoundException);
    });
  });
});
