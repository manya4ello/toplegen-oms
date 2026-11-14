import { randomUUID } from 'node:crypto';
import type { AuthUser } from '../../auth/auth.types';
import { TenantContextService } from '../../common/tenant-context.service';
import { PrismaService } from '../../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../../database/tenant-guard.proxy';
import { CompanyMatcherService } from './company-matcher.service';

const enabled = process.env.FEAT066_COMPANY_MATCHER_PG_TESTS === 'true';
const describePostgres = enabled ? describe : describe.skip;
jest.setTimeout(30_000);

describePostgres('FEAT-066 company matcher real PostgreSQL contract', () => {
  const tenantIds = [randomUUID(), randomUUID()];
  const tenant = new TenantContextService();
  const actor = {
    id: randomUUID(),
    tenantId: tenantIds[0],
    roles: ['sales_manager'],
    permissions: ['companies.read'],
  } as AuthUser;
  let base: PrismaService;
  let service: CompanyMatcherService;
  const run = (sender = 'buyer@example.com', reader = actor) =>
    tenant.run(reader.tenantId, () => service.matchSender(sender, reader));
  const company = (values: Record<string, unknown> = {}) =>
    base.crmCompany.create({
      data: {
        tenantId: tenantIds[0],
        legalName: 'Synthetic',
        displayName: 'Synthetic',
        managerUserId: actor.id,
        ...values,
      } as never,
    });
  const contact = (companyId: string, values: Record<string, unknown> = {}) =>
    base.crmContact.create({
      data: {
        companyId,
        fullName: 'Synthetic contact',
        email: 'buyer@example.com',
        ...values,
      } as never,
    });
  const channel = (companyId: string, values: Record<string, unknown> = {}) =>
    base.crmCompanyChannel.create({
      data: {
        companyId,
        tenantId: tenantIds[0],
        platform: 'email',
        externalId: 'buyer@example.com',
        capabilities: [],
        ...values,
      } as never,
    });
  beforeAll(async () => {
    if (
      !process.env.DATABASE_URL ||
      process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL ||
      process.env.DATABASE_AUTO_CONNECT !== 'true'
    )
      throw new Error(
        'Explicit disposable DATABASE_URL=TEST_POSTGRES_URL and DATABASE_AUTO_CONNECT=true required',
      );
    base = new PrismaService(tenant);
    if (!(await base.connectIfConfigured()))
      throw new Error('PostgreSQL connection required');
    service = new CompanyMatcherService(
      wrapPrismaServiceWithTenantGuard(base),
      tenant,
    );
    for (const id of tenantIds)
      await base.tenant.create({
        data: {
          id,
          name: 'FEAT066 synthetic company matcher',
          slug: `feat066-company-${id}`,
          defaultCurrency: 'ILS',
          trialEndsAt: new Date('2030-01-01'),
          isTestTenant: true,
        },
      });
  });
  beforeEach(async () => {
    await base.crmCompany.deleteMany({
      where: { tenantId: { in: tenantIds } },
    });
  });
  afterAll(async () => {
    if (!base) return;
    try {
      await base.crmCompany.deleteMany({
        where: { tenantId: { in: tenantIds } },
      });
      await base.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    } finally {
      await base.$disconnect();
    }
  });
  it('retains mixed-case duplicate contacts and exact channel evidence without tenant leakage', async () => {
    const own = await company();
    const first = await contact(own.id, { email: 'Buyer@EXAMPLE.COM' });
    const second = await contact(own.id);
    await channel(own.id, { externalId: 'BUYER@example.COM' });
    const foreign = await company({ tenantId: tenantIds[1] });
    await contact(foreign.id);
    const result = await run();
    expect(result).toMatchObject({
      status: 'ambiguous',
      method: 'exact',
      retrievedRows: 3,
    });
    expect(
      'candidates' in result &&
        result.candidates.map((candidate) => candidate.contactId).sort(),
    ).toEqual([first.id, second.id].sort());
    expect(JSON.stringify(result)).not.toContain(foreign.id);
  });
  it.each([
    ['contact', 'пример.рф', 'пример.рф'],
    ['contact', 'пример.рф', 'xn--e1afmkfd.xn--p1ai'],
    ['contact', 'xn--e1afmkfd.xn--p1ai', 'пример.рф'],
    ['contact', 'xn--e1afmkfd.xn--p1ai', 'xn--e1afmkfd.xn--p1ai'],
    ['channel', 'пример.рф', 'пример.рф'],
    ['channel', 'пример.рф', 'xn--e1afmkfd.xn--p1ai'],
    ['channel', 'xn--e1afmkfd.xn--p1ai', 'пример.рф'],
    ['channel', 'xn--e1afmkfd.xn--p1ai', 'xn--e1afmkfd.xn--p1ai'],
  ])(
    'R2 matches %s stored @%s from sender @%s exactly',
    async (kind, storedDomain, senderDomain) => {
      const own = await company();
      const saved =
        kind === 'contact'
          ? await contact(own.id, { email: `Buyer@${storedDomain}` })
          : await channel(own.id, { externalId: `Buyer@${storedDomain}` });
      expect(await run(`buyer@${senderDomain}`)).toMatchObject({
        status: 'matched',
        method: 'exact',
        retrievedRows: 1,
        truncated: false,
        candidates: [
          {
            companyId: own.id,
            contactId: kind === 'contact' ? saved.id : null,
            matchedBy: [kind === 'contact' ? 'contact_email' : 'company_email'],
          },
        ],
      });
    },
  );
  it('R2 retains IDN exact duplicates/shared domains and excludes unrelated/foreign suffix evidence', async () => {
    const a = await company();
    const b = await company();
    const unrelated = await company();
    const foreign = await company({ tenantId: tenantIds[1] });
    await contact(a.id, { email: 'buyer@пример.рф' });
    await contact(a.id, { email: 'buyer@xn--e1afmkfd.xn--p1ai' });
    await channel(b.id, { externalId: 'other@пример.рф' });
    await channel(unrelated.id, { externalId: 'other@notпример.рф' });
    await contact(unrelated.id, { email: 'other@notxn--e1afmkfd.xn--p1ai' });
    await contact(foreign.id, { email: 'buyer@пример.рф' });
    await channel(foreign.id, {
      tenantId: tenantIds[1],
      externalId: 'other@xn--e1afmkfd.xn--p1ai',
    });
    for (const domain of ['пример.рф', 'xn--e1afmkfd.xn--p1ai']) {
      const exact = await run(`buyer@${domain}`);
      expect(exact).toMatchObject({
        status: 'ambiguous',
        method: 'exact',
        retrievedRows: 2,
      });
      expect(
        'candidates' in exact &&
          exact.candidates.filter((candidate) => candidate.contactId !== null),
      ).toHaveLength(2);
      const shared = await run(`new@${domain}`);
      expect(shared).toMatchObject({
        status: 'ambiguous',
        method: 'domain',
        retrievedRows: 3,
      });
      expect(
        'candidates' in shared &&
          shared.candidates.every(
            (candidate) =>
              candidate.contactId === null && candidate.email === null,
          ),
      ).toBe(true);
      expect(
        'candidates' in shared &&
          shared.candidates.map((candidate) => candidate.companyId).sort(),
      ).toEqual([a.id, b.id].sort());
      expect(JSON.stringify([exact, shared])).not.toContain(unrelated.id);
      expect(JSON.stringify([exact, shared])).not.toContain(foreign.id);
    }
  });
  it('applies parent/contact/channel activity and both channel tenant predicates', async () => {
    const visible = await company();
    await channel(visible.id);
    await contact(visible.id, { isActive: false });
    await channel(visible.id, { isActive: false });
    await channel(visible.id, { platform: 'telegram' });
    await channel(visible.id, { tenantId: tenantIds[1] });
    const inactive = await company({ isActive: false });
    await contact(inactive.id);
    await channel(inactive.id);
    const foreign = await company({ tenantId: tenantIds[1] });
    await contact(foreign.id);
    await channel(foreign.id);
    expect(await run()).toMatchObject({
      status: 'matched',
      method: 'exact',
      retrievedRows: 1,
      candidates: [{ companyId: visible.id, contactId: null }],
    });
  });
  it('does not let 101 hidden rows consume a restricted actor visible limit or count', async () => {
    const hidden = await company({ managerUserId: 'other' });
    await base.crmContact.createMany({
      data: Array.from({ length: 101 }, (_, n) => ({
        id: `00000000-0000-4000-8000-${String(n + 1).padStart(12, '0')}`,
        companyId: hidden.id,
        fullName: 'Hidden',
        email: 'buyer@example.com',
      })),
    });
    await base.crmCompanyChannel.createMany({
      data: Array.from({ length: 101 }, (_, n) => ({
        id: `00000000-0000-4000-8000-${String(n + 1).padStart(12, '0')}`,
        companyId: hidden.id,
        tenantId: tenantIds[0],
        platform: 'email',
        externalId: 'buyer@example.com',
        capabilities: [],
      })),
    });
    const visible = await company();
    const person = await contact(visible.id, {
      id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    });
    await channel(visible.id, {
      id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    });
    const result = await run();
    expect(result).toMatchObject({
      status: 'matched',
      retrievedRows: 2,
      truncated: false,
      candidates: [{ companyId: visible.id, contactId: person.id }],
    });
    expect(JSON.stringify(result)).not.toContain(hidden.id);
    const full = await run('buyer@example.com', {
      ...actor,
      roles: ['sales_manager', 'director'],
    });
    expect(full).toMatchObject({
      status: 'ambiguous',
      retrievedRows: 100,
      truncated: true,
      reason: 'sender_scan_limit',
    });
  });
  it('preserves restricted/full/custom role combinations through actual queries', async () => {
    const unassigned = await company({ managerUserId: null });
    await contact(unassigned.id);
    for (const roles of [
      ['sales_manager'],
      ['technologist'],
      ['sales_manager', 'technologist'],
    ])
      expect(await run('buyer@example.com', { ...actor, roles })).toMatchObject(
        { status: 'not_found', retrievedRows: 0 },
      );
    for (const roles of [
      [],
      ['custom_reader'],
      ['sales_manager', 'system_admin'],
      ['technologist', 'director'],
      ['sales_manager', 'commercial_director'],
    ])
      expect(await run('buyer@example.com', { ...actor, roles })).toMatchObject(
        {
          status: 'matched',
          retrievedRows: 1,
          candidates: [{ companyId: unassigned.id }],
        },
      );
  });
  it('keeps shared strict domains advisory and never strips plus tags or picks domain contacts', async () => {
    const a = await company();
    const b = await company();
    await contact(a.id, { email: 'other@EXAMPLE.COM' });
    await channel(b.id, { externalId: 'different@example.com' });
    const result = await run('buyer+quote@example.com');
    expect(result).toMatchObject({
      status: 'ambiguous',
      method: 'domain',
      retrievedRows: 2,
    });
    expect(
      'candidates' in result &&
        result.candidates.every(
          (candidate) =>
            candidate.contactId === null &&
            candidate.contactName === null &&
            candidate.email === null,
        ),
    ).toBe(true);
    expect(await run('buyer@sub.example.com')).toMatchObject({
      status: 'not_found',
      candidates: [],
    });
    expect(await run('a@example.com,b@example.com')).toMatchObject({
      status: 'unknown',
      reason: 'invalid_sender_mailbox',
    });
    expect(
      await base.crmContact.count({
        where: { company: { tenantId: tenantIds[0] } },
      }),
    ).toBe(1);
  });
  it('omits CRM IDs, names, contacts and hidden counts without permission even for an administrator', async () => {
    const a = await company();
    await contact(a.id);
    expect(
      await run('buyer@example.com', {
        ...actor,
        roles: ['system_admin'],
        permissions: [],
      }),
    ).toEqual({
      schemaVersion: 1,
      senderHash: expect.any(String),
      status: 'not_evaluated',
      reason: 'companies_permission_required',
    });
  });
  it('enforces a real PostgreSQL statement timeout and returns no guessed sender data', async () => {
    const a = await company();
    await contact(a.id);
    let release!: () => void;
    let acquired!: () => void;
    const ready = new Promise<void>((resolve) => {
      acquired = resolve;
    });
    const unlocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const blocker = base.$transaction(
      async (tx) => {
        await tx.$executeRaw`LOCK TABLE crm_contacts IN ACCESS EXCLUSIVE MODE`;
        acquired();
        await unlocked;
      },
      { timeout: 10_000 },
    );
    await ready;
    const started = Date.now();
    try {
      expect(await run()).toMatchObject({
        status: 'unknown',
        reason: 'query_timeout',
        candidates: [],
      });
      expect(Date.now() - started).toBeLessThan(2500);
    } finally {
      release();
      await blocker;
    }
    expect(await run()).toMatchObject({ status: 'matched', retrievedRows: 1 });
    expect(
      await base.crmContact.count({
        where: { company: { tenantId: tenantIds[0] } },
      }),
    ).toBe(1);
  });
});
