import type { AuthUser } from '../auth/auth.types';
import { ContractsService } from './contracts.service';
import type { CreateContractRequest } from './contracts.types';

const tenantId = 'tenant-1';
const companyId = '22222222-2222-4222-8222-222222222222';
const otherCompanyId = '33333333-3333-4333-8333-333333333333';

const actor: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  tenantId,
  login: 'operator@example.test',
  displayName: 'Operator',
  roles: ['commercial_director'],
  permissions: ['companies.read', 'companies.write'],
};

// Sees only companies it manages — no full-access role (companies.service.ts
// RESTRICTED_ROLES / FULL_ACCESS_ROLES).
const restrictedActor: AuthUser = {
  id: '44444444-4444-4444-8444-444444444444',
  tenantId,
  login: 'manager@example.test',
  displayName: 'Sales Manager',
  roles: ['sales_manager'],
  permissions: ['companies.read', 'companies.write'],
};

interface FakeCompany {
  id: string;
  displayName: string;
  managerUserId: string | null;
}

function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, expected]) => {
    if (
      expected &&
      typeof expected === 'object' &&
      !(expected instanceof Date)
    ) {
      const op = expected as Record<string, unknown>;
      if ('not' in op) return row[key] !== op.not;
      if ('startsWith' in op) {
        return (
          typeof row[key] === 'string' &&
          (row[key] as string).startsWith(op.startsWith as string)
        );
      }
      if ('in' in op) return (op.in as unknown[]).includes(row[key]);
      return true;
    }
    return row[key] === expected;
  });
}

function sortRows<T extends Record<string, unknown>>(
  rows: T[],
  orderBy?: Record<string, 'asc' | 'desc'> | Record<string, 'asc' | 'desc'>[],
): T[] {
  if (!orderBy) return rows;
  const specs = Array.isArray(orderBy) ? orderBy : [orderBy];
  return [...rows].sort((a, b) => {
    for (const spec of specs) {
      const [field, dir] = Object.entries(spec)[0] as [string, 'asc' | 'desc'];
      const av = a[field] as { getTime?: () => number } | string | number;
      const bv = b[field] as { getTime?: () => number } | string | number;
      if (av === bv) continue;
      const cmp = av > bv ? 1 : -1;
      return dir === 'desc' ? -cmp : cmp;
    }
    return 0;
  });
}

function buildHarness(companies: FakeCompany[]) {
  const companyMap = new Map(companies.map((c) => [c.id, c]));
  const contracts: Array<Record<string, unknown>> = [];

  const crmCompany = {
    findFirst: jest.fn(
      async ({ where }: { where: { id: string } }) =>
        companyMap.get(where.id) ?? null,
    ),
  };
  const crmContract = {
    findFirst: jest.fn(
      async ({
        where,
        orderBy,
      }: {
        where: Record<string, unknown>;
        orderBy?: Record<string, 'asc' | 'desc'> | Record<string, 'asc' | 'desc'>[];
      }) => sortRows(contracts.filter((r) => matches(r, where)), orderBy)[0] ?? null,
    ),
    findMany: jest.fn(
      async ({
        where,
        orderBy,
      }: {
        where: Record<string, unknown>;
        orderBy?: Record<string, 'asc' | 'desc'> | Record<string, 'asc' | 'desc'>[];
      }) => sortRows(contracts.filter((r) => matches(r, where)), orderBy),
    ),
    create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
      const row = { ...data, createdAt: new Date(), updatedAt: new Date() };
      contracts.push(row);
      return { ...row };
    }),
    update: jest.fn(
      async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
      }) => {
        const row = contracts.find((r) => r.id === where.id);
        if (!row) throw new Error('row not found in fake');
        Object.assign(row, data, { updatedAt: new Date() });
        return { ...row };
      },
    ),
  };
  const tx = { $executeRaw: jest.fn(), $queryRaw: jest.fn(), procDirectTradeRecord: { count: jest.fn().mockResolvedValue(0) }, crmCompany, crmContract };
  const prisma = {
    connectionEnabled: true,
    $transaction: jest.fn((cb: (tx: unknown) => unknown) => cb(tx)),
    crmCompany,
    crmContract,
  };
  const audit = {
    recordEventDurably: jest.fn(async (input: unknown) => ({
      id: `audit-${Math.random()}`,
      ...(input as Record<string, unknown>),
    })),
    rememberEvent: jest.fn(),
  };
  const service = new ContractsService(
    prisma as never,
    { getTenantId: () => tenantId } as never,
    audit as never,
  );
  return { service, prisma, tx, contracts, companyMap, audit };
}

const baseRequest: CreateContractRequest = {
  companyId,
  number: '220526-DEL',
  kind: 'sales',
  ceilingAmount: 10_000_000,
  currencyCode: 'eur',
};

describe('ContractsService.create — numbering and duplicate guard (D1/D2)', () => {
  function harness() {
    return buildHarness([
      { id: companyId, displayName: 'Belmont LLC', managerUserId: null },
      { id: otherCompanyId, displayName: 'Other Co', managerUserId: null },
    ]);
  }

  it('issues a system CTR-YYYY-NNNN number and normalizes the paper number', async () => {
    const { service } = harness();
    const result = await service.create(baseRequest, actor);

    expect(result.contractNo).toMatch(/^CTR-\d{4}-0001$/);
    expect(result).toMatchObject({
      companyId,
      companyName: 'Belmont LLC',
      number: '220526-DEL',
      kind: 'sales',
      status: 'active',
      ceilingAmount: '10000000',
      currencyCode: 'EUR',
    });
  });

  it('records who created the contract and writes one crm.contract_created audit event', async () => {
    const { service, audit } = harness();
    const created = await service.create(baseRequest, actor);

    expect(created).toMatchObject({
      createdByUserId: actor.id,
      createdByName: actor.displayName,
    });
    const events = audit.recordEventDurably.mock.calls
      .map(([event]) => event as Record<string, unknown>)
      .filter((event) => event.action === 'crm.contract_created');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorUserId: actor.id,
      entityType: 'contract',
      entityId: created.id,
      entityLabel: created.contractNo,
    });
  });

  it('refuses a duplicate number for the same company and names the existing contract', async () => {
    const { service } = harness();
    const first = await service.create(baseRequest, actor);

    await expect(service.create(baseRequest, actor)).rejects.toMatchObject({
      response: {
        code: 'CONTRACT_NUMBER_DUPLICATE',
        existingContractId: first.id,
        existingContractNo: first.contractNo,
        message: expect.stringContaining(first.contractNo),
      },
    });
  });

  it('ignores spacing and case when comparing numbers', async () => {
    const { service } = harness();
    await service.create(baseRequest, actor);

    await expect(
      service.create({ ...baseRequest, number: '  220526-del  ' }, actor),
    ).rejects.toMatchObject({ response: { code: 'CONTRACT_NUMBER_DUPLICATE' } });
  });

  it('treats a hyphenated number and a bare one as different documents', async () => {
    const { service } = harness();
    await service.create({ ...baseRequest, number: '96-043-195' }, actor);

    await expect(
      service.create({ ...baseRequest, number: '96043195' }, actor),
    ).resolves.toMatchObject({ number: '96043195' });
  });

  it('allows the same number for a different company', async () => {
    const { service } = harness();
    await service.create(baseRequest, actor);

    await expect(
      service.create({ ...baseRequest, companyId: otherCompanyId }, actor),
    ).resolves.toMatchObject({
      companyId: otherCompanyId,
      number: baseRequest.number,
    });
  });

  it('does not let a voided twin block the number', async () => {
    const { service } = harness();
    const first = await service.create(baseRequest, actor);
    await service.void(first.id, { reason: 'Entered by mistake' }, actor);

    await expect(service.create(baseRequest, actor)).resolves.toMatchObject({
      number: baseRequest.number,
      status: 'active',
    });
  });

  it('keeps issuing consecutive numbers past a voided row', async () => {
    const { service } = harness();
    const first = await service.create(baseRequest, actor);
    await service.void(first.id, { reason: 'Entered by mistake' }, actor);
    const second = await service.create(
      { ...baseRequest, number: 'SECOND-1' },
      actor,
    );

    const firstSeq = Number(first.contractNo.split('-')[2]);
    const secondSeq = Number(second.contractNo.split('-')[2]);
    expect(secondSeq).toBe(firstSeq + 1);
  });

  it('defaults a new contract to active and accepts an explicit draft', async () => {
    const { service } = harness();
    const active = await service.create(baseRequest, actor);
    expect(active.status).toBe('active');

    const draft = await service.create(
      { ...baseRequest, number: 'DRAFT-1', status: 'draft' },
      actor,
    );
    expect(draft.status).toBe('draft');
  });

  it('rejects a starting status other than draft or active', async () => {
    const { service } = harness();
    await expect(
      service.create({ ...baseRequest, status: 'closed' as never }, actor),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('answers 404 for a company the actor cannot see, same as a missing one', async () => {
    const { service, companyMap } = harness();
    companyMap.set(companyId, {
      id: companyId,
      displayName: 'Belmont LLC',
      managerUserId: 'someone-else',
    });

    await expect(
      service.create(baseRequest, restrictedActor),
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe('ContractsService.update — same validation, per-company duplicate guard', () => {
  function harness() {
    return buildHarness([
      { id: companyId, displayName: 'Belmont LLC', managerUserId: null },
    ]);
  }
  const editRequest = { companyId, number: 'A-1', kind: 'sales' as const };

  it('edits number, kind, dates, ceiling and notes', async () => {
    const { service } = harness();
    const created = await service.create(editRequest, actor);

    const updated = await service.update(
      created.id,
      {
        number: 'A-2',
        kind: 'purchase',
        signedOn: '2026-01-10',
        validFrom: '2026-01-10',
        validUntil: '2027-01-10',
        ceilingAmount: 500.5,
        currencyCode: 'usd',
        notes: 'Renewed terms',
      },
      actor,
    );

    expect(updated).toMatchObject({
      number: 'A-2',
      kind: 'purchase',
      signedOn: '2026-01-10',
      validFrom: '2026-01-10',
      validUntil: '2027-01-10',
      ceilingAmount: '500.5',
      currencyCode: 'USD',
      notes: 'Renewed terms',
    });
  });

  it('keeping one\'s own number is allowed', async () => {
    const { service } = harness();
    const created = await service.create(editRequest, actor);

    await expect(
      service.update(created.id, { ...editRequest }, actor),
    ).resolves.toMatchObject({ number: editRequest.number });
  });

  it('refuses renaming onto another contract\'s number', async () => {
    const { service } = harness();
    await service.create(editRequest, actor);
    const second = await service.create(
      { ...editRequest, number: 'A-2' },
      actor,
    );

    await expect(
      service.update(second.id, { ...editRequest, number: editRequest.number }, actor),
    ).rejects.toMatchObject({ response: { code: 'CONTRACT_NUMBER_DUPLICATE' } });
  });

  it('refuses editing a voided contract', async () => {
    const { service } = harness();
    const created = await service.create(editRequest, actor);
    await service.void(created.id, { reason: 'Entered by mistake' }, actor);

    await expect(
      service.update(created.id, { ...editRequest, notes: 'later edit' }, actor),
    ).rejects.toMatchObject({ response: { code: 'CONTRACT_VOIDED' } });
  });

  it('answers 404 for a contract belonging to an invisible company', async () => {
    const { service, companyMap } = harness();
    const created = await service.create(editRequest, actor);
    companyMap.set(companyId, {
      id: companyId,
      displayName: 'Belmont LLC',
      managerUserId: 'someone-else',
    });

    await expect(
      service.update(created.id, editRequest, restrictedActor),
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe('ContractsService.changeStatus — draft -> active -> closed only (D3)', () => {
  function harness() {
    return buildHarness([
      { id: companyId, displayName: 'Belmont LLC', managerUserId: null },
    ]);
  }

  it('allows draft -> active', async () => {
    const { service } = harness();
    const created = await service.create(
      { companyId, number: 'A-1', kind: 'sales', status: 'draft' },
      actor,
    );

    await expect(
      service.changeStatus(created.id, { status: 'active' }, actor),
    ).resolves.toMatchObject({ status: 'active' });
  });

  it('allows active -> closed', async () => {
    const { service } = harness();
    const created = await service.create(
      { companyId, number: 'A-1', kind: 'sales', status: 'active' },
      actor,
    );

    await expect(
      service.changeStatus(created.id, { status: 'closed' }, actor),
    ).resolves.toMatchObject({ status: 'closed' });
  });

  it('refuses draft -> closed', async () => {
    const { service } = harness();
    const created = await service.create(
      { companyId, number: 'A-1', kind: 'sales', status: 'draft' },
      actor,
    );

    await expect(
      service.changeStatus(created.id, { status: 'closed' }, actor),
    ).rejects.toMatchObject({
      response: { code: 'CONTRACT_STATUS_TRANSITION_INVALID' },
    });
  });

  it('refuses active -> draft', async () => {
    const { service } = harness();
    const created = await service.create(
      { companyId, number: 'A-1', kind: 'sales', status: 'active' },
      actor,
    );

    await expect(
      service.changeStatus(created.id, { status: 'draft' }, actor),
    ).rejects.toMatchObject({
      response: { code: 'CONTRACT_STATUS_TRANSITION_INVALID' },
    });
  });

  it('refuses changing status on a voided contract', async () => {
    const { service } = harness();
    const created = await service.create(
      { companyId, number: 'A-1', kind: 'sales', status: 'draft' },
      actor,
    );
    await service.void(created.id, { reason: 'Entered by mistake' }, actor);

    await expect(
      service.changeStatus(created.id, { status: 'active' }, actor),
    ).rejects.toMatchObject({ response: { code: 'CONTRACT_VOIDED' } });
  });

  it('rejects an unknown status value', async () => {
    const { service } = harness();
    const created = await service.create(
      { companyId, number: 'A-1', kind: 'sales', status: 'draft' },
      actor,
    );

    await expect(
      service.changeStatus(created.id, { status: 'archived' as never }, actor),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe('ContractsService.void — reason required, final, idempotent (D3/D4)', () => {
  function harness() {
    return buildHarness([
      { id: companyId, displayName: 'Belmont LLC', managerUserId: null },
    ]);
  }
  const request = { companyId, number: 'A-1', kind: 'sales' as const };

  it('requires a reason of at least five characters', async () => {
    const { service } = harness();
    const created = await service.create(request, actor);

    await expect(
      service.void(created.id, { reason: 'no' }, actor),
    ).rejects.toMatchObject({ status: 400 });
  });

  it.each(['   ', '  a  ', '  no  '])(
    'counts the reason after trimming, so %j is refused',
    async (reason) => {
      const { service, tx } = harness();
      const created = await service.create(request, actor);

      await expect(
        service.void(created.id, { reason }, actor),
      ).rejects.toMatchObject({ status: 400 });
      expect(tx.crmContract.update).not.toHaveBeenCalled();
    },
  );

  it('stores the trimmed reason and the voiding actor', async () => {
    const { service } = harness();
    const created = await service.create(request, actor);

    const voided = await service.void(
      created.id,
      { reason: '  Entered by mistake  ' },
      actor,
    );

    expect(voided).toMatchObject({
      voidReason: 'Entered by mistake',
      voidedByUserId: actor.id,
      voidedByName: actor.displayName,
    });
    expect(voided.voidedAt).toEqual(expect.any(String));
  });

  it('voids the contract and preserves evidence in a durable audit event', async () => {
    const { service, audit } = harness();
    const created = await service.create(request, actor);

    const voided = await service.void(
      created.id,
      { reason: 'Entered by mistake' },
      actor,
    );

    expect(voided).toMatchObject({
      status: 'voided',
      voidReason: 'Entered by mistake',
      voidedByUserId: actor.id,
    });
    expect(audit.recordEventDurably).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'crm.contract_voided',
        detail: expect.objectContaining({ evidencePreserved: true }),
      }),
      expect.any(String),
      expect.anything(),
    );
  });

  it('returns the contract unchanged when the same reason is sent again', async () => {
    const { service, tx } = harness();
    const created = await service.create(request, actor);
    const first = await service.void(
      created.id,
      { reason: 'Entered by mistake' },
      actor,
    );

    const replay = await service.void(
      created.id,
      { reason: 'Entered by mistake' },
      actor,
    );

    expect(replay).toMatchObject({
      status: 'voided',
      voidedAt: first.voidedAt,
    });
    expect(tx.crmContract.update).toHaveBeenCalledTimes(1);
  });

  it('is final: a different reason on an already-voided contract is refused', async () => {
    const { service } = harness();
    const created = await service.create(request, actor);
    await service.void(created.id, { reason: 'Entered by mistake' }, actor);

    await expect(
      service.void(
        created.id,
        { reason: 'A completely different reason' },
        actor,
      ),
    ).rejects.toThrow('already voided with a different reason');
  });
});

describe('ContractsService — validation rules', () => {
  function harness() {
    return buildHarness([
      { id: companyId, displayName: 'Belmont LLC', managerUserId: null },
    ]);
  }
  const base = { companyId, number: 'A-1', kind: 'sales' as const };

  it('requires a non-empty number', async () => {
    const { service } = harness();
    await expect(
      service.create({ ...base, number: '   ' }, actor),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('rejects a number over 120 characters', async () => {
    const { service } = harness();
    await expect(
      service.create({ ...base, number: 'x'.repeat(121) }, actor),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('rejects an unknown kind', async () => {
    const { service } = harness();
    await expect(
      service.create({ ...base, kind: 'lease' as never }, actor),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('rejects a date that is not YYYY-MM-DD', async () => {
    const { service } = harness();
    await expect(
      service.create({ ...base, signedOn: '10/01/2026' }, actor),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('rejects a calendar date that does not exist, instead of rolling it over', async () => {
    const { service } = harness();
    await expect(
      service.create({ ...base, signedOn: '2026-02-30' }, actor),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('rejects validUntil before validFrom', async () => {
    const { service } = harness();
    await expect(
      service.create(
        { ...base, validFrom: '2026-06-01', validUntil: '2026-01-01' },
        actor,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('rejects a non-positive ceilingAmount', async () => {
    const { service } = harness();
    await expect(
      service.create({ ...base, ceilingAmount: 0, currencyCode: 'EUR' }, actor),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('rejects a ceilingAmount with more than two fraction digits', async () => {
    const { service } = harness();
    await expect(
      service.create(
        { ...base, ceilingAmount: 10.123, currencyCode: 'EUR' },
        actor,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('rejects a malformed currency code', async () => {
    const { service } = harness();
    await expect(
      service.create({ ...base, ceilingAmount: 10, currencyCode: 'EU' }, actor),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('requires ceilingAmount and currencyCode together', async () => {
    const { service } = harness();
    await expect(
      service.create({ ...base, ceilingAmount: 10 }, actor),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.create({ ...base, currencyCode: 'EUR' }, actor),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('rejects notes over 4000 characters', async () => {
    const { service } = harness();
    await expect(
      service.create({ ...base, notes: 'x'.repeat(4001) }, actor),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('requires a valid company id to list', async () => {
    const { service } = harness();
    await expect(
      service.list('not-a-uuid', actor),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe('ContractsService — isExpired (D3)', () => {
  function harness() {
    return buildHarness([
      { id: companyId, displayName: 'Belmont LLC', managerUserId: null },
    ]);
  }

  it('flags an active contract whose validUntil is before today', async () => {
    const { service } = harness();
    const created = await service.create(
      {
        companyId,
        number: 'A-1',
        kind: 'sales',
        status: 'active',
        validUntil: '2000-01-01',
      },
      actor,
    );

    expect(created.isExpired).toBe(true);
  });

  it('does not flag a draft contract even with a past validUntil', async () => {
    const { service } = harness();
    const created = await service.create(
      {
        companyId,
        number: 'A-1',
        kind: 'sales',
        status: 'draft',
        validUntil: '2000-01-01',
      },
      actor,
    );

    expect(created.isExpired).toBe(false);
  });

  describe('end day is inclusive and only an active contract can expire (UTC)', () => {
    const NOW = new Date('2026-09-15T23:59:59.000Z');
    const realClockOnlyDate = [
      'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame',
      'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'setImmediate',
      'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout',
    ] as const;
    beforeEach(() => jest.useFakeTimers({ now: NOW, doNotFake: [...realClockOnlyDate] }));
    afterEach(() => jest.useRealTimers());

    it.each([
      ['yesterday', '2026-09-14', true],
      ['today, even at the last second of the day', '2026-09-15', false],
      ['tomorrow', '2026-09-16', false],
    ])('active contract ending %s (%s): isExpired=%s', async (_label, validUntil, expired) => {
      const { service } = harness();
      const created = await service.create(
        { companyId, number: 'A-1', kind: 'sales', status: 'active', validUntil },
        actor,
      );

      expect(created.isExpired).toBe(expired);
      expect((await service.get(created.id, actor)).isExpired).toBe(expired);
    });

    it.each(['closed', 'voided'] as const)(
      'a %s contract past its end date is not flagged expired',
      async (status) => {
        const { service } = harness();
        const created = await service.create(
          { companyId, number: 'A-1', kind: 'sales', status: 'active', validUntil: '2026-09-14' },
          actor,
        );
        expect(created.isExpired).toBe(true);

        const ended =
          status === 'closed'
            ? await service.changeStatus(created.id, { status: 'closed' }, actor)
            : await service.void(created.id, { reason: 'Entered by mistake' }, actor);

        expect(ended.status).toBe(status);
        expect(ended.isExpired).toBe(false);
        expect((await service.get(created.id, actor)).isExpired).toBe(false);
      },
    );
  });

  it('does not flag an active contract with no validUntil', async () => {
    const { service } = harness();
    const created = await service.create(
      { companyId, number: 'A-1', kind: 'sales', status: 'active' },
      actor,
    );

    expect(created.isExpired).toBe(false);
  });
});

describe('ContractsService — visibility follows the company (D5)', () => {
  it('list answers 404 for a company the actor cannot see', async () => {
    const { service } = buildHarness([
      { id: companyId, displayName: 'X', managerUserId: 'someone-else' },
    ]);

    await expect(
      service.list(companyId, restrictedActor),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('get answers 404 for a contract whose company the actor cannot see', async () => {
    const { service } = buildHarness([
      { id: companyId, displayName: 'X', managerUserId: null },
    ]);
    const created = await service.create(
      { companyId, number: 'A-1', kind: 'sales' },
      actor,
    );

    await expect(
      service.get(created.id, restrictedActor),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('an invisible-company contract, a missing contract and another tenant\'s contract are all 404 for read and every write, and nothing changes', async () => {
    const { service, contracts, tx, audit } = buildHarness([
      { id: companyId, displayName: 'X', managerUserId: 'someone-else' },
      { id: otherCompanyId, displayName: 'Y', managerUserId: null },
    ]);
    const hidden = await service.create({ companyId, number: 'A-1', kind: 'sales' }, actor);
    const visible = await service.create({ companyId: otherCompanyId, number: 'B-1', kind: 'sales' }, actor);
    // Same ids in another tenant: the row exists, but not for this tenant.
    contracts.push({ ...contracts.find((row) => row.id === visible.id), id: '55555555-5555-4555-8555-555555555555', tenantId: 'tenant-2' });
    const foreignId = '55555555-5555-4555-8555-555555555555';
    const missingId = '66666666-6666-4666-8666-666666666666';
    const before = JSON.stringify(contracts);
    tx.crmContract.update.mockClear();
    audit.recordEventDurably.mockClear();

    for (const id of [hidden.id, foreignId, missingId]) {
      const reader = id === hidden.id ? restrictedActor : actor;
      await expect(service.get(id, reader)).rejects.toMatchObject({ status: 404 });
      await expect(service.update(id, { number: 'Z-9', kind: 'sales' }, reader)).rejects.toMatchObject({ status: 404 });
      await expect(service.changeStatus(id, { status: 'closed' }, reader)).rejects.toMatchObject({ status: 404 });
      await expect(service.void(id, { reason: 'Opaque parent must not mutate' }, reader)).rejects.toMatchObject({ status: 404 });
    }

    expect(JSON.stringify(contracts)).toBe(before);
    expect(tx.crmContract.update).not.toHaveBeenCalled();
    expect(audit.recordEventDurably).not.toHaveBeenCalled();
  });

  it('a full-access role sees a company regardless of manager assignment', async () => {
    const { service } = buildHarness([
      { id: companyId, displayName: 'X', managerUserId: 'someone-else' },
    ]);

    await expect(
      service.create({ companyId, number: 'A-1', kind: 'sales' }, actor),
    ).resolves.toMatchObject({ companyId });
  });

  it('a restricted actor sees the contracts of a company they manage', async () => {
    const { service } = buildHarness([
      { id: companyId, displayName: 'X', managerUserId: restrictedActor.id },
    ]);
    const created = await service.create(
      { companyId, number: 'A-1', kind: 'sales' },
      restrictedActor,
    );

    await expect(
      service.get(created.id, restrictedActor),
    ).resolves.toMatchObject({ id: created.id });
  });
});
