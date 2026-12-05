import { BadRequestException, NotFoundException } from '@nestjs/common';
import { VatService } from './vat.service';
import type { VatRuleDto } from './vat.types';

/**
 * Behaviour tests for VAT rules: which rule is picked for a country,
 * what is persisted, cache invalidation, in-memory fallback and the
 * net/vat/gross arithmetic. Complements vat.service.spec.ts (defaults).
 */

type Row = {
  id: string;
  countryCode: string;
  ruleType: string;
  rate: unknown;
  label: string;
  isDefault: boolean;
  isActive: boolean;
};

function row(over: Partial<Row> & { id: string }): Row {
  return {
    countryCode: 'RU',
    ruleType: 'standard',
    rate: '0.22',
    label: 'L',
    isDefault: false,
    isActive: true,
    ...over,
  };
}

function makePrisma(opts: { enabled?: boolean; rows?: Row[]; country?: string | null } = {}) {
  const { enabled = true, rows = [], country = null } = opts;
  return {
    connectionEnabled: enabled,
    vatRule: {
      findMany: jest.fn(async (_args?: unknown) => rows),
      create: jest.fn(),
      updateMany: jest.fn(),
      findFirst: jest.fn(),
    },
    tenant: {
      findUnique: jest.fn(async (_args?: unknown) => (country ? { country } : null)),
    },
  };
}

const ctx = { getTenantId: () => 't' };

function make(prisma: ReturnType<typeof makePrisma>) {
  return new VatService(prisma as never, ctx as never);
}

describe('VatService defaults: exact built-in rules', () => {
  it('RU tenant gets the exact built-in rule set, country rules first, wildcard last', async () => {
    const rules = await make(makePrisma({ country: 'RU' })).list('t');
    expect(rules).toEqual([
      { id: 'default-ru-22', countryCode: 'RU', ruleType: 'standard', rate: 0.22, label: 'НДС 22%', isDefault: true, isActive: true },
      { id: 'default-ru-10', countryCode: 'RU', ruleType: 'reduced', rate: 0.1, label: 'НДС 10%', isDefault: false, isActive: true },
      { id: 'default-zero', countryCode: '*', ruleType: 'zero', rate: 0, label: 'VAT 0% / Exempt', isDefault: false, isActive: true },
    ]);
  });

  it('IL tenant gets the 18% standard rule marked as default', async () => {
    const rules = await make(makePrisma({ country: 'IL' })).list('t');
    expect(rules[0]).toEqual({
      id: 'default-il', countryCode: 'IL', ruleType: 'standard', rate: 0.18, label: 'VAT 18%', isDefault: true, isActive: true,
    });
    expect(rules).toHaveLength(2);
  });

  it('only the wildcard zero rule is not a default (so it never beats a configured rate)', async () => {
    const rules = await make(makePrisma({ country: null })).list('t');
    expect(rules).toEqual([
      { id: 'default-zero', countryCode: '*', ruleType: 'zero', rate: 0, label: 'VAT 0% / Exempt', isDefault: false, isActive: true },
    ]);
  });

  it('asks the database for the tenant country by tenant id, selecting only the country', async () => {
    const prisma = makePrisma({ country: 'IL' });
    await make(prisma).list('tenant-42');
    expect(prisma.tenant.findUnique).toHaveBeenCalledWith({ where: { id: 'tenant-42' }, select: { country: true } });
  });

  it('without a database connection the tenant country is not looked up and only wildcard is returned', async () => {
    const prisma = makePrisma({ enabled: false, country: 'RU' });
    const rules = await make(prisma).list('t');
    expect(prisma.tenant.findUnique).not.toHaveBeenCalled();
    expect(prisma.vatRule.findMany).not.toHaveBeenCalled();
    expect(rules.map((r) => r.countryCode)).toEqual(['*']);
  });
});

describe('VatService.list persisted rules and cache', () => {
  it('loads only active rules of this tenant, ordered by country then type', async () => {
    const prisma = makePrisma({ rows: [row({ id: 'a' })] });
    await make(prisma).list('tenant-7');
    expect(prisma.vatRule.findMany).toHaveBeenCalledWith({
      where: { tenantId: 'tenant-7', isActive: true },
      orderBy: [{ countryCode: 'asc' }, { ruleType: 'asc' }],
    });
  });

  it('returns persisted rules (not defaults) with every field mapped and rate as a number', async () => {
    const prisma = makePrisma({
      country: 'RU',
      rows: [
        row({ id: 'r1', countryCode: 'DE', ruleType: 'reduced', rate: { toString: () => '0.07', valueOf: () => 0.07 }, label: 'DE 7', isDefault: true, isActive: true }),
        row({ id: 'r2', countryCode: 'DE', ruleType: 'standard', rate: '0.19', label: 'DE 19', isDefault: false }),
      ],
    });
    const rules = await make(prisma).list('t');
    expect(rules).toEqual([
      { id: 'r1', countryCode: 'DE', ruleType: 'reduced', rate: 0.07, label: 'DE 7', isDefault: true, isActive: true },
      { id: 'r2', countryCode: 'DE', ruleType: 'standard', rate: 0.19, label: 'DE 19', isDefault: false, isActive: true },
    ]);
    expect(typeof rules[1]!.rate).toBe('number');
    // no default RU rules leak in next to persisted ones
    expect(prisma.tenant.findUnique).not.toHaveBeenCalled();
  });

  it('caches persisted rules: second read does not hit the database again', async () => {
    const prisma = makePrisma({ rows: [row({ id: 'a' })] });
    const service = make(prisma);
    const first = await service.list('t');
    const second = await service.list('t');
    expect(prisma.vatRule.findMany).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
  });

  it('cache is per tenant: another tenant loads its own rules', async () => {
    const prisma = makePrisma({ rows: [row({ id: 'a' })] });
    const service = make(prisma);
    await service.list('t1');
    await service.list('t2');
    expect(prisma.vatRule.findMany).toHaveBeenCalledTimes(2);
  });

  it('falls back to defaults when the tenant has no persisted rules', async () => {
    const rules = await make(makePrisma({ rows: [], country: 'IL' })).list('t');
    expect(rules.map((r) => r.id)).toEqual(['default-il', 'default-zero']);
  });

  it('in-memory rules (no database) are returned instead of defaults', async () => {
    const service = make(makePrisma({ enabled: false, country: 'RU' }));
    await service.upsert('t', { id: 'x1', countryCode: 'FR', ruleType: 'standard', rate: 0.2, label: 'FR' });
    const rules = await service.list('t');
    expect(rules.map((r) => r.id)).toEqual(['x1']);
  });
});

describe('VatService.getDefaultForCountry: which rule wins', () => {
  const rule = (over: Partial<Row> & { id: string }) => row(over);
  async function pick(rows: Row[], country: string): Promise<VatRuleDto | null> {
    return make(makePrisma({ rows })).getDefaultForCountry('t', country);
  }

  it('an explicit default for the country beats a non-default standard rule listed before it', async () => {
    const got = await pick(
      [
        rule({ id: 'std', countryCode: 'DE', ruleType: 'standard', isDefault: false }),
        rule({ id: 'red', countryCode: 'DE', ruleType: 'reduced', rate: '0.07', isDefault: true }),
      ],
      'DE',
    );
    expect(got?.id).toBe('red');
    expect(got?.rate).toBe(0.07);
  });

  it('another country\'s default is never used for this country', async () => {
    const got = await pick(
      [
        rule({ id: 'fr-default', countryCode: 'FR', isDefault: true }),
        rule({ id: 'de-std', countryCode: 'DE', ruleType: 'standard', isDefault: false }),
      ],
      'DE',
    );
    expect(got?.id).toBe('de-std');
  });

  it('without a default, the standard rule of that country wins over other types listed first', async () => {
    const got = await pick(
      [
        rule({ id: 'zero', countryCode: 'DE', ruleType: 'zero', rate: '0' }),
        rule({ id: 'red', countryCode: 'DE', ruleType: 'reduced', rate: '0.07' }),
        rule({ id: 'std', countryCode: 'DE', ruleType: 'standard', rate: '0.19' }),
      ],
      'DE',
    );
    expect(got?.id).toBe('std');
    expect(got?.rate).toBe(0.19);
  });

  it('without default or standard, the first rule of that country is returned', async () => {
    const got = await pick(
      [
        rule({ id: 'other', countryCode: 'FR', ruleType: 'standard' }),
        rule({ id: 'red', countryCode: 'DE', ruleType: 'reduced', rate: '0.07' }),
        rule({ id: 'zero', countryCode: 'DE', ruleType: 'zero', rate: '0' }),
      ],
      'DE',
    );
    expect(got?.id).toBe('red');
  });

  it('inactive rules are ignored at every step', async () => {
    const got = await pick(
      [
        rule({ id: 'dead-default', countryCode: 'DE', isDefault: true, isActive: false }),
        rule({ id: 'dead-std', countryCode: 'DE', ruleType: 'standard', isActive: false }),
        rule({ id: 'dead-red', countryCode: 'DE', ruleType: 'reduced', isActive: false }),
        rule({ id: 'dead-wild', countryCode: '*', ruleType: 'zero', rate: '0', isDefault: true, isActive: false }),
        rule({ id: 'live-wild', countryCode: '*', ruleType: 'zero', rate: '0', isActive: true }),
      ],
      'DE',
    );
    expect(got?.id).toBe('live-wild');
  });

  it('a country with only inactive rules and no active wildcard gives no rule', async () => {
    const got = await pick([rule({ id: 'dead', countryCode: 'DE', isActive: false })], 'DE');
    expect(got).toBeNull();
  });

  it('falls back to the default wildcard, preferring it over a non-default wildcard listed first', async () => {
    const got = await pick(
      [
        rule({ id: 'w-plain', countryCode: '*', ruleType: 'zero', rate: '0', isDefault: false }),
        rule({ id: 'w-default', countryCode: '*', ruleType: 'zero', rate: '0', isDefault: true }),
        rule({ id: 'fr', countryCode: 'FR' }),
      ],
      'DE',
    );
    expect(got?.id).toBe('w-default');
  });

  it('falls back to any wildcard when none is marked default', async () => {
    const got = await pick(
      [rule({ id: 'fr', countryCode: 'FR' }), rule({ id: 'w', countryCode: '*', ruleType: 'zero', rate: '0' })],
      'DE',
    );
    expect(got?.id).toBe('w');
  });

  it('a default wildcard is only used as a wildcard, never as a country-specific exact default', async () => {
    // wildcard default must lose to the real country rule
    const got = await pick(
      [
        rule({ id: 'w-default', countryCode: '*', ruleType: 'zero', rate: '0', isDefault: true }),
        rule({ id: 'de-red', countryCode: 'DE', ruleType: 'reduced', rate: '0.07' }),
      ],
      'DE',
    );
    expect(got?.id).toBe('de-red');
  });

  it('returns null when nothing matches: no rule for the country and no wildcard', async () => {
    const got = await pick([rule({ id: 'fr', countryCode: 'FR' })], 'DE');
    expect(got).toBeNull();
  });

  it('with no rules and no country preset only the 0% wildcard default is offered (documented export fallback)', async () => {
    const got = await make(makePrisma({ rows: [], country: 'FR' })).getDefaultForCountry('t', 'DE');
    expect(got).toEqual(expect.objectContaining({ id: 'default-zero', countryCode: '*', rate: 0 }));
  });

  it('the built-in RU defaults resolve to 22% for RU and 18% for IL tenants', async () => {
    const ru = await make(makePrisma({ country: 'RU' })).getDefaultForCountry('t', 'RU');
    expect(ru?.rate).toBe(0.22);
    const il = await make(makePrisma({ country: 'IL' })).getDefaultForCountry('t', 'IL');
    expect(il?.rate).toBe(0.18);
  });

  it('finds the configured country rate for a lowercase imported code', async () => {
    const got = await make(makePrisma({ country: 'RU' })).getDefaultForCountry('t', 'ru');
    expect(got?.rate).toBe(0.22);
  });

  it('matches a stored mixed-case rule before the wildcard', async () => {
    const got = await pick([
      rule({ id: 'fallback', countryCode: '*', isDefault: true, rate: 0 }),
      rule({ id: 'local', countryCode: 'Ru' }),
    ], ' RU ');
    expect(got?.id).toBe('local');
  });
});

describe('VatService.upsert with a database', () => {
  const stored = (over: Partial<Row> = {}): Row => row({ id: 'rule-1', countryCode: 'DE', ruleType: 'standard', rate: '0.19', label: 'DE', isDefault: true, ...over });

  it('updates an existing rule scoped to the tenant and returns the stored values', async () => {
    const prisma = makePrisma();
    prisma.vatRule.updateMany.mockResolvedValue({ count: 1 });
    prisma.vatRule.findFirst.mockResolvedValue(stored({ rate: '0.19' }));
    const before = Date.now();
    const out = await make(prisma).upsert('tenant-9', {
      id: 'rule-1', countryCode: 'DE', ruleType: 'standard', rate: 0.19, label: 'DE', isDefault: true,
    });
    const arg = prisma.vatRule.updateMany.mock.calls[0]![0] as { where: unknown; data: Record<string, unknown> };
    expect(arg.where).toEqual({ id: 'rule-1', tenantId: 'tenant-9' });
    expect(arg.data).toMatchObject({ countryCode: 'DE', ruleType: 'standard', rate: 0.19, label: 'DE', isDefault: true });
    expect(Object.keys(arg.data).sort()).toEqual(['countryCode', 'isDefault', 'label', 'rate', 'ruleType', 'updatedAt']);
    expect((arg.data.updatedAt as Date).getTime()).toBeGreaterThanOrEqual(before);
    expect(prisma.vatRule.findFirst).toHaveBeenCalledWith({ where: { id: 'rule-1', tenantId: 'tenant-9' } });
    expect(prisma.vatRule.create).not.toHaveBeenCalled();
    expect(out).toEqual({ id: 'rule-1', countryCode: 'DE', ruleType: 'standard', rate: 0.19, label: 'DE', isDefault: true, isActive: true });
    expect(typeof out.rate).toBe('number');
  });

  it('isDefault is stored as false when the caller does not say', async () => {
    const prisma = makePrisma();
    prisma.vatRule.updateMany.mockResolvedValue({ count: 1 });
    prisma.vatRule.findFirst.mockResolvedValue(stored({ isDefault: false }));
    await make(prisma).upsert('t', { id: 'rule-1', countryCode: 'DE', ruleType: 'standard', rate: 0.19, label: 'DE' });
    const arg = prisma.vatRule.updateMany.mock.calls[0]![0] as { data: { isDefault: boolean } };
    expect(arg.data.isDefault).toBe(false);
  });

  it('updating a rule of another tenant (nothing matched) is NotFound and keeps the cache', async () => {
    const prisma = makePrisma({ rows: [row({ id: 'a' })] });
    const service = make(prisma);
    await service.list('t');
    prisma.vatRule.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.upsert('t', { id: 'rule-1', countryCode: 'DE', ruleType: 'standard', rate: 0.19, label: 'DE' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.vatRule.findFirst).not.toHaveBeenCalled();
    await service.list('t');
    expect(prisma.vatRule.findMany).toHaveBeenCalledTimes(1);
  });

  it('a successful update drops the tenant cache so the next list reloads', async () => {
    const prisma = makePrisma({ rows: [row({ id: 'a' })] });
    const service = make(prisma);
    await service.list('t');
    prisma.vatRule.updateMany.mockResolvedValue({ count: 1 });
    prisma.vatRule.findFirst.mockResolvedValue(stored());
    await service.upsert('t', { id: 'rule-1', countryCode: 'DE', ruleType: 'standard', rate: 0.19, label: 'DE' });
    await service.list('t');
    expect(prisma.vatRule.findMany).toHaveBeenCalledTimes(2);
  });

  it('creates a new rule: active, tenant-scoped, all fields stored; returns the created row', async () => {
    const prisma = makePrisma();
    prisma.vatRule.create.mockResolvedValue(stored({ id: 'new-1', isDefault: true, rate: '0.07', ruleType: 'reduced' }));
    const before = Date.now();
    const out = await make(prisma).upsert('tenant-9', {
      countryCode: 'DE', ruleType: 'reduced', rate: 0.07, label: 'DE', isDefault: true,
    });
    const arg = prisma.vatRule.create.mock.calls[0]![0] as { data: Record<string, unknown> };
    expect(arg.data).toMatchObject({
      tenantId: 'tenant-9', countryCode: 'DE', ruleType: 'reduced', rate: 0.07, label: 'DE', isDefault: true, isActive: true,
    });
    expect(Object.keys(arg.data).sort()).toEqual(['countryCode', 'isActive', 'isDefault', 'label', 'rate', 'ruleType', 'tenantId', 'updatedAt']);
    expect((arg.data.updatedAt as Date).getTime()).toBeGreaterThanOrEqual(before);
    expect(prisma.vatRule.updateMany).not.toHaveBeenCalled();
    expect(out).toEqual({ id: 'new-1', countryCode: 'DE', ruleType: 'reduced', rate: 0.07, label: 'DE', isDefault: true, isActive: true });
    expect(typeof out.rate).toBe('number');
  });

  it('isDefault defaults to false on create', async () => {
    const prisma = makePrisma();
    prisma.vatRule.create.mockResolvedValue(stored({ isDefault: false }));
    await make(prisma).upsert('t', { countryCode: 'DE', ruleType: 'standard', rate: 0.19, label: 'DE' });
    const arg = prisma.vatRule.create.mock.calls[0]![0] as { data: { isDefault: boolean } };
    expect(arg.data.isDefault).toBe(false);
  });

  it('create drops the tenant cache', async () => {
    const prisma = makePrisma({ rows: [row({ id: 'a' })] });
    const service = make(prisma);
    await service.list('t');
    prisma.vatRule.create.mockResolvedValue(stored());
    await service.upsert('t', { countryCode: 'DE', ruleType: 'standard', rate: 0.19, label: 'DE' });
    await service.list('t');
    expect(prisma.vatRule.findMany).toHaveBeenCalledTimes(2);
  });

  it('a built-in "default-*" id is never updated in the database: it is created as a new tenant rule', async () => {
    const prisma = makePrisma();
    prisma.vatRule.create.mockResolvedValue(stored({ id: 'real-id' }));
    const out = await make(prisma).upsert('t', {
      id: 'default-ru-22', countryCode: 'RU', ruleType: 'standard', rate: 0.22, label: 'x',
    });
    expect(prisma.vatRule.updateMany).not.toHaveBeenCalled();
    expect(prisma.vatRule.create).toHaveBeenCalledTimes(1);
    const arg = prisma.vatRule.create.mock.calls[0]![0] as { data: Record<string, unknown> };
    expect(arg.data).not.toHaveProperty('id');
    expect(out.id).toBe('real-id');
  });

  it('an id that merely contains "default-" later in the string is a normal id and is updated', async () => {
    const prisma = makePrisma();
    prisma.vatRule.updateMany.mockResolvedValue({ count: 1 });
    prisma.vatRule.findFirst.mockResolvedValue(stored({ id: 'my-default-1' }));
    await make(prisma).upsert('t', { id: 'my-default-1', countryCode: 'DE', ruleType: 'standard', rate: 0.19, label: 'DE' });
    expect(prisma.vatRule.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.vatRule.create).not.toHaveBeenCalled();
  });

  it('an empty id string is treated as no id (create)', async () => {
    const prisma = makePrisma();
    prisma.vatRule.create.mockResolvedValue(stored());
    await make(prisma).upsert('t', { id: '', countryCode: 'DE', ruleType: 'standard', rate: 0.19, label: 'DE' });
    expect(prisma.vatRule.create).toHaveBeenCalledTimes(1);
    expect(prisma.vatRule.updateMany).not.toHaveBeenCalled();
  });
});

describe('VatService.upsert in-memory fallback (no database)', () => {
  const dto = { countryCode: 'FR', ruleType: 'standard' as const, rate: 0.2, label: 'FR 20' };

  afterEach(() => jest.restoreAllMocks());

  it('keeps the given id and builds an active rule with all fields; touches no database table', async () => {
    const prisma = makePrisma({ enabled: false });
    const out = await make(prisma).upsert('t', { ...dto, id: 'abc', isDefault: true });
    expect(out).toEqual({ id: 'abc', countryCode: 'FR', ruleType: 'standard', rate: 0.2, label: 'FR 20', isDefault: true, isActive: true });
    expect(prisma.vatRule.create).not.toHaveBeenCalled();
    expect(prisma.vatRule.updateMany).not.toHaveBeenCalled();
  });

  it('generates a "mem-<timestamp>" id when none is given and defaults isDefault to false', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1234567);
    const out = await make(makePrisma({ enabled: false })).upsert('t', dto);
    expect(out.id).toBe('mem-1234567');
    expect(out.isDefault).toBe(false);
    expect(out.isActive).toBe(true);
  });

  it('replaces a rule with the same id in place and appends a new id', async () => {
    const service = make(makePrisma({ enabled: false }));
    await service.upsert('t', { ...dto, id: 'a', rate: 0.1 });
    await service.upsert('t', { ...dto, id: 'b', rate: 0.2 });
    await service.upsert('t', { ...dto, id: 'a', rate: 0.3 });
    await service.upsert('t', { ...dto, id: 'c', rate: 0.4 });
    const rules = await service.list('t');
    expect(rules.map((r) => [r.id, r.rate])).toEqual([['a', 0.3], ['b', 0.2], ['c', 0.4]]);
  });

  it('in-memory rules are kept per tenant', async () => {
    const service = make(makePrisma({ enabled: false }));
    await service.upsert('t1', { ...dto, id: 'a' });
    const other = await service.list('t2');
    expect(other.map((r) => r.id)).toEqual(['default-zero']);
  });
});

describe('VatService.delete', () => {
  it('built-in default rules cannot be deleted, with or without a database, and nothing is written', async () => {
    for (const enabled of [true, false]) {
      const prisma = makePrisma({ enabled });
      await expect(make(prisma).delete('t', 'default-il')).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.vatRule.updateMany).not.toHaveBeenCalled();
    }
  });

  it('only the "default-" prefix is protected, not ids containing it', async () => {
    const prisma = makePrisma();
    prisma.vatRule.updateMany.mockResolvedValue({ count: 1 });
    await expect(make(prisma).delete('t', 'x-default-1')).resolves.toBeUndefined();
  });

  it('soft-deletes: marks the tenant\'s rule inactive instead of removing the row', async () => {
    const prisma = makePrisma();
    prisma.vatRule.updateMany.mockResolvedValue({ count: 1 });
    const result = await make(prisma).delete('tenant-3', 'rule-5');
    expect(result).toBeUndefined();
    const arg = prisma.vatRule.updateMany.mock.calls[0]![0] as { where: unknown; data: Record<string, unknown> };
    expect(arg.where).toEqual({ id: 'rule-5', tenantId: 'tenant-3' });
    expect(arg.data.isActive).toBe(false);
    expect(arg.data.updatedAt).toBeInstanceOf(Date);
    expect(Object.keys(arg.data).sort()).toEqual(['isActive', 'updatedAt']);
  });

  it('deleting an unknown / foreign rule is NotFound and keeps the cache', async () => {
    const prisma = makePrisma({ rows: [row({ id: 'a' })] });
    const service = make(prisma);
    await service.list('t');
    prisma.vatRule.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.delete('t', 'nope')).rejects.toBeInstanceOf(NotFoundException);
    await service.list('t');
    expect(prisma.vatRule.findMany).toHaveBeenCalledTimes(1);
  });

  it('a successful delete drops the tenant cache', async () => {
    const prisma = makePrisma({ rows: [row({ id: 'a' })] });
    const service = make(prisma);
    await service.list('t');
    prisma.vatRule.updateMany.mockResolvedValue({ count: 1 });
    await service.delete('t', 'a');
    await service.list('t');
    expect(prisma.vatRule.findMany).toHaveBeenCalledTimes(2);
  });

  it('in-memory: removes exactly the named rule and leaves the others', async () => {
    const service = make(makePrisma({ enabled: false }));
    const base = { countryCode: 'FR', ruleType: 'standard' as const, rate: 0.2, label: 'x' };
    await service.upsert('t', { ...base, id: 'a' });
    await service.upsert('t', { ...base, id: 'b' });
    await service.upsert('t', { ...base, id: 'c' });
    await service.delete('t', 'b');
    expect((await service.list('t')).map((r) => r.id)).toEqual(['a', 'c']);
    await service.delete('t', 'a');
    expect((await service.list('t')).map((r) => r.id)).toEqual(['c']);
  });

  it('in-memory: deleting an id that does not exist is a silent no-op and removes nothing', async () => {
    const service = make(makePrisma({ enabled: false }));
    await service.upsert('t', { countryCode: 'FR', ruleType: 'standard', rate: 0.2, label: 'x', id: 'a' });
    await expect(service.delete('t', 'zzz')).resolves.toBeUndefined();
    expect((await service.list('t')).map((r) => r.id)).toEqual(['a']);
    // deleting for a tenant with no rules does not create rules
    await expect(service.delete('other', 'zzz')).resolves.toBeUndefined();
  });
});

describe('VatService.calculate', () => {
  const service = make(makePrisma());

  it('standard case: net, vat and gross in exact cents', () => {
    expect(service.calculate(100, 0.18)).toEqual({ net: 100, vat: 18, gross: 118 });
    expect(service.calculate(250, 0.22)).toEqual({ net: 250, vat: 55, gross: 305 });
  });

  it('zero rate: vat is 0 and gross equals net', () => {
    expect(service.calculate(99.99, 0)).toEqual({ net: 99.99, vat: 0, gross: 99.99 });
  });

  it('net is rounded to cents first (down and up)', () => {
    expect(service.calculate(10.124, 0)).toEqual({ net: 10.12, vat: 0, gross: 10.12 });
    expect(service.calculate(10.126, 0)).toEqual({ net: 10.13, vat: 0, gross: 10.13 });
  });

  it('vat is computed on the rounded net, not on the raw amount', () => {
    // raw 1.0049 * 3 = 3.0147 -> 3.01 ; rounded net 1.00 * 3 = 3.00
    expect(service.calculate(1.0049, 3)).toEqual({ net: 1, vat: 3, gross: 4 });
  });

  it('vat is rounded to cents and gross is net + vat without float dust', () => {
    expect(service.calculate(33.33, 0.18)).toEqual({ net: 33.33, vat: 6, gross: 39.33 });
    expect(service.calculate(0.1, 2)).toEqual({ net: 0.1, vat: 0.2, gross: 0.3 });
    expect(service.calculate(19.99, 0.22)).toEqual({ net: 19.99, vat: 4.4, gross: 24.39 });
  });

  it('vat rounds up past half a cent and down below it', () => {
    // 10.05 * 0.10 = 1.005 -> 1.01 (confirmed correct in PRODUCT_FINDINGS #1)
    expect(service.calculate(10.05, 0.1).vat).toBe(1.01);
    expect(service.calculate(10.04, 0.1).vat).toBe(1);
    expect(service.calculate(10.06, 0.1).vat).toBe(1.01);
  });

  it('credit amounts (negative) mirror the positive result', () => {
    expect(service.calculate(-100, 0.18)).toEqual({ net: -100, vat: -18, gross: -118 });
  });

  it('zero amount gives zeros', () => {
    expect(service.calculate(0, 0.22)).toEqual({ net: 0, vat: 0, gross: 0 });
  });

  it.each([
    [1.25, 0.18, 0.23, 1.48],
    [0.35, 0.1, 0.04, 0.39],
    [-1.25, 0.18, -0.23, -1.48],
  ])('rounds VAT on %s at rate %s to %s', (net, rate, vat, gross) => {
    expect(service.calculate(net, rate)).toEqual({ net, vat, gross });
  });
});
