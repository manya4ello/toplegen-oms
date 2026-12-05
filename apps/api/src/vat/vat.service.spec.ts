import { VatService } from './vat.service';

/**
 * Unit tests for VatService default-rule selection (BUG-108).
 *
 * Covers the country-filtering behaviour: a tenant with no persisted
 * rules should receive only the defaults relevant to its `country`,
 * never another country's standard rate.
 */
function makeFakePrisma(tenantCountry: string | null = null) {
  return {
    connectionEnabled: true,
    vatRule: {
      findMany: jest.fn(async () => [] as unknown[]),
      create: jest.fn(),
      updateMany: jest.fn(),
      findFirst: jest.fn(),
    },
    tenant: {
      findUnique: jest.fn(async () => (tenantCountry ? { country: tenantCountry } : null)),
    },
  };
}

const tenantContext = { getTenantId: () => 't' };

describe('VatService.list defaults', () => {
  it('returns RU defaults (22% standard + 10% reduced + 0% wildcard) for an RU tenant', async () => {
    const prisma = makeFakePrisma('RU');
    const service = new VatService(prisma as never, tenantContext as never);
    const rules = await service.list('t');
    const codes = rules.map((r) => `${r.countryCode}:${r.rate}:${r.ruleType}`).sort();
    expect(codes).toEqual(['*:0:zero', 'RU:0.1:reduced', 'RU:0.22:standard']);
    // No Israeli rule.
    expect(rules.find((r) => r.countryCode === 'IL')).toBeUndefined();
    // RU 22% is the new (post-2026) rate, not the legacy 20%.
    const ruStandard = rules.find((r) => r.countryCode === 'RU' && r.ruleType === 'standard');
    expect(ruStandard?.rate).toBe(0.22);
    expect(ruStandard?.label).toBe('НДС 22%');
    expect(ruStandard?.isDefault).toBe(true);
  });

  it('returns IL defaults (18% standard + 0% wildcard) for an IL tenant', async () => {
    const prisma = makeFakePrisma('IL');
    const service = new VatService(prisma as never, tenantContext as never);
    const rules = await service.list('t');
    const codes = rules.map((r) => `${r.countryCode}:${r.rate}:${r.ruleType}`).sort();
    expect(codes).toEqual(['*:0:zero', 'IL:0.18:standard']);
    // No Russian rules leaking into an Israeli tenant.
    expect(rules.find((r) => r.countryCode === 'RU')).toBeUndefined();
  });

  // The wildcard 0% is export, not "unknown VAT": the owner ruled on 04.11.2026 that a
  // customer is either abroad without VAT or in Israel. A missing country stays
  // undetermined in quotation-vat.ts and never reaches this rule.
  it('returns only the wildcard zero rule for a country we have no preset for', async () => {
    const prisma = makeFakePrisma('FR');
    const service = new VatService(prisma as never, tenantContext as never);
    const rules = await service.list('t');
    expect(rules).toHaveLength(1);
    expect(rules[0]!.countryCode).toBe('*');
    expect(rules[0]!.rate).toBe(0);
  });

  it('lowercases tolerated — country comparison is case-insensitive', async () => {
    const prisma = makeFakePrisma('ru');
    const service = new VatService(prisma as never, tenantContext as never);
    const rules = await service.list('t');
    expect(rules.find((r) => r.countryCode === 'RU' && r.ruleType === 'standard')?.rate).toBe(0.22);
  });

  it('falls back to wildcard-only when tenant row is missing entirely', async () => {
    const prisma = makeFakePrisma(null);
    const service = new VatService(prisma as never, tenantContext as never);
    const rules = await service.list('t');
    expect(rules).toEqual([
      expect.objectContaining({ countryCode: '*', rate: 0, ruleType: 'zero' }),
    ]);
  });
});
