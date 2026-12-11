import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CompaniesService } from './companies.service';
import { DEFAULT_COMPANIES } from './companies.seed';
import type { AuthUser } from '../auth/auth.types';
import type { UpdateCompanyRequest, UpsertCompanyRequest } from './companies.types';

const TENANT = 'default';

function actor(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 'actor-id',
    tenantId: 'test-tenant',
    login: 'admin',
    displayName: 'Admin',
    roles: ['system_admin'],
    permissions: ['admin.write'],
    ...overrides,
  };
}

/** A sales manager sees only the companies assigned to them. */
const salesManager = (id: string, permissions = ['companies.read', 'companies.write']) =>
  actor({ id, roles: ['sales_manager'], permissions });

function companyInput(overrides: Partial<UpsertCompanyRequest> = {}): UpsertCompanyRequest {
  return {
    legalName: 'Test Company Ltd',
    displayName: 'Test Company',
    countryCode: 'IL',
    taxId: '123456789',
    manager: 'John Doe',
    city: 'Tel Aviv',
    notes: '',
    roles: ['customer'],
    isActive: true,
    ...overrides,
  };
}

/** A company row exactly as the database returns it. */
function storedCompany(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    tenantId: TENANT,
    legalName: `Legal ${id}`,
    displayName: `Company ${id}`,
    countryCode: 'IL',
    taxId: '123',
    isActive: true,
    roles: [{ roleType: 'customer' }],
    managerName: '',
    managerUserId: null as string | null,
    city: '',
    notes: '',
    creditLimit: null as string | null,
    creditLimitCurrency: null as string | null,
    defaultPaymentTerms: null as string | null,
    defaultIncoterm: null as string | null,
    communicationLanguage: null,
    bankAccountsJson: [],
    addressesJson: [],
    salesContextJson: null,
    procurementContextJson: null,
    balancesJson: null,
    contacts: [] as Array<Record<string, unknown>>,
    ...overrides,
  };
}
type StoredCompany = ReturnType<typeof storedCompany>;

/** A fully filled company that a restricted manager owns. */
const richCompany = () =>
  storedCompany('rich', {
    legalName: 'Rich Ltd',
    displayName: 'Rich',
    notes: 'Initial note',
    isActive: false,
    roles: [{ roleType: 'customer' }, { roleType: 'supplier' }],
    managerUserId: 'assigned-user',
    creditLimit: '1250',
    creditLimitCurrency: 'USD',
    defaultPaymentTerms: 'Net 30',
    defaultIncoterm: 'EXW',
    bankAccountsJson: [{ bankName: 'Fixture bank', accountName: 'Fixture', currencyCode: 'USD', iban: 'TEST' }],
    addressesJson: [{ addressType: 'billing', line1: 'Fixture road', city: 'Haifa', countryCode: 'IL' }],
    contacts: [{ id: 'c1', companyId: 'rich', fullName: 'Fixture buyer', email: 'buyer@example.test',
      phone: '000', positionTitle: 'Buyer', isPrimary: true }],
  });

type RelatedKind = 'salesRfq' | 'salesOrder' | 'task' | 'claim' | 'crmContract';
/** The column that links each related table to a company. */
const RELATION_COLUMN: Record<RelatedKind, string> = {
  salesRfq: 'requesterCompanyId',
  salesOrder: 'companyId',
  task: 'companyId',
  claim: 'clientCompanyId',
  crmContract: 'companyId',
};

/**
 * A service over a small in-memory database. With `connected: false` the service runs on its
 * own memory (demo mode); with `connected: true` every read and write goes through the rows.
 */
function makeService(options: { connected?: boolean; rows?: StoredCompany[]; related?: Partial<Record<RelatedKind, number>>; relatedCompanyId?: string } = {}) {
  const db = { rows: options.rows ?? [], failReads: false };
  const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };

  const related = (kind: RelatedKind) => ({
    count: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
      where.tenantId === TENANT && where[RELATION_COLUMN[kind]] === options.relatedCompanyId
        ? (options.related?.[kind] ?? 0)
        : 0),
  });
  const tx = {
    crmCompany: {
      updateMany: jest.fn(async ({ where, data }: { where: { id: string; tenantId: string }; data: Record<string, unknown> }) => {
        const row = db.rows.find((item) => item.id === where.id && item.tenantId === where.tenantId);
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }),
    },
    crmCompanyRole: {
      deleteMany: jest.fn(async ({ where }: { where: { companyId: string } }) => {
        db.rows.find((row) => row.id === where.companyId)!.roles = [];
        return { count: 0 };
      }),
      createMany: jest.fn(async ({ data }: { data: Array<{ companyId: string; roleType: string }> }) => {
        db.rows.find((row) => row.id === data[0]!.companyId)!.roles.push(...data.map(({ roleType }) => ({ roleType })));
        return { count: data.length };
      }),
    },
    portalUserTenant: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
  };
  const prisma = {
    connectionEnabled: options.connected ?? false,
    $transaction: jest.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    crmCompany: {
      count: jest.fn(async ({ where }: { where: { tenantId: string } }) =>
        db.rows.filter((row) => row.tenantId === where.tenantId).length),
      findMany: jest.fn(async ({ where, orderBy }: { where: { tenantId?: string; id?: { in: string[] } }; orderBy?: { displayName?: 'asc' } }) => {
        if (db.failReads) throw new Error('Database read unavailable');
        const found = db.rows.filter((row) =>
          (!where.tenantId || row.tenantId === where.tenantId) && (!where.id || where.id.in.includes(row.id)));
        return orderBy?.displayName === 'asc' ? [...found].sort((a, b) => a.displayName.localeCompare(b.displayName)) : found;
      }),
      upsert: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn(async ({ where }: { where: { id: string; tenantId: string } }) => {
        db.rows = db.rows.filter((row) => !(row.id === where.id && row.tenantId === where.tenantId));
        return { count: 1 };
      }),
    },
    crmCompanyRole: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }), createMany: jest.fn().mockResolvedValue({ count: 0 }) },
    salesRfq: related('salesRfq'),
    salesOrder: related('salesOrder'),
    task: related('task'),
    claim: related('claim'),
    crmContract: related('crmContract'),
  };
  const service = new CompaniesService(prisma as never, audit as never, { getTenantId: () => TENANT } as never);
  return { service, prisma, tx, audit, db };
}

const auditedActions = (audit: { recordEvent: jest.Mock }) =>
  audit.recordEvent.mock.calls.map(([event]) => (event as { action: string }).action);

describe('baseline company seed', () => {
  const previousSeedMode = process.env.DATABASE_BASELINE_SEED;
  beforeEach(() => { delete process.env.DATABASE_BASELINE_SEED; });
  afterAll(() => {
    if (previousSeedMode === undefined) delete process.env.DATABASE_BASELINE_SEED;
    else process.env.DATABASE_BASELINE_SEED = previousSeedMode;
  });

  it('seeds an empty organization even when another organization already has companies', async () => {
    const { service, prisma } = makeService({ connected: true, rows: [storedCompany('foreign-1', { tenantId: 'other-org' })] });

    await service.seedIfNeeded();

    expect(prisma.crmCompany.upsert).toHaveBeenCalledTimes(DEFAULT_COMPANIES.length);
    for (const [args] of prisma.crmCompany.upsert.mock.calls) expect(args.create.tenantId).toBe(TENANT);
  });

  it('does not reseed an organization that already has companies, unless forced', async () => {
    const { service, prisma } = makeService({ connected: true, rows: [storedCompany('mine')] });

    await service.seedIfNeeded();
    expect(prisma.crmCompany.upsert).not.toHaveBeenCalled();

    await service.seedIfNeeded(true);
    expect(prisma.crmCompany.upsert).toHaveBeenCalledTimes(DEFAULT_COMPANIES.length);
  });

  it('seeds over its own earlier seed rows without mistaking them for another organization\'s', async () => {
    const { service, prisma } = makeService({ connected: true, rows: [storedCompany(DEFAULT_COMPANIES[0]!.company.id)] });

    await expect(service.seedIfNeeded(true)).resolves.toBeUndefined();
    expect(prisma.crmCompany.upsert).toHaveBeenCalledTimes(DEFAULT_COMPANIES.length);
  });

  it.each([
    ['force', [storedCompany('mine')], true],
    ['false', [], false],
  ])('obeys the DATABASE_BASELINE_SEED=%s switch', async (mode, rows, seeds) => {
    process.env.DATABASE_BASELINE_SEED = mode;
    const { service, prisma } = makeService({ connected: true, rows });

    await service.seedIfNeeded();

    expect(prisma.crmCompany.upsert).toHaveBeenCalledTimes(seeds ? DEFAULT_COMPANIES.length : 0);
  });

  it('refuses to overwrite a fixed seed id that belongs to another organization', async () => {
    const { service, prisma } = makeService({
      connected: true,
      rows: [storedCompany(DEFAULT_COMPANIES[0]!.company.id, { tenantId: 'foreign-tenant' })],
    });

    await expect(service.seedIfNeeded(true)).rejects.toThrow('foreign-tenant');
    expect(prisma.crmCompany.upsert).not.toHaveBeenCalled();
  });
});

describe('company reads against the database', () => {
  it('always reflect the database, including companies committed by someone else', async () => {
    const { service, db } = makeService({ connected: true });
    expect(await service.listCompanies()).toEqual([]);

    db.rows.push(storedCompany('committed-elsewhere'));

    expect((await service.listCompanies()).map((company) => company.id)).toEqual(['committed-elsewhere']);
  });

  it('surface a database failure instead of serving stale data', async () => {
    const { service, db } = makeService({ connected: true, rows: [storedCompany('known')] });
    await service.listCompanies();

    db.failReads = true;

    await expect(service.listCompanies()).rejects.toThrow('Database read unavailable');
  });

  it('list companies alphabetically by display name', async () => {
    const { service } = makeService({
      connected: true,
      rows: [storedCompany('c', { displayName: 'Charlie' }), storedCompany('a', { displayName: 'Alpha' }), storedCompany('b', { displayName: 'Bravo' })],
    });

    expect((await service.listCompanies()).map((company) => company.displayName)).toEqual(['Alpha', 'Bravo', 'Charlie']);
  });

  it('read a row with empty optional columns as safe defaults, never as undefined', async () => {
    const { service } = makeService({
      connected: true,
      rows: [storedCompany('sparse', {
        countryCode: null, taxId: null, managerName: null, city: null, notes: null, bankAccountsJson: null, addressesJson: null,
        contacts: [{ id: 'k', companyId: 'sparse', fullName: 'Only Name', email: null, phone: null, positionTitle: null, isPrimary: false }],
      })],
    });

    const workspace = await service.getCompanyWorkspace('sparse');

    expect(workspace.company).toMatchObject({
      countryCode: '', taxId: '', manager: '', city: '', notes: '', creditLimit: null, creditLimitCurrency: null, defaultPaymentTerms: null,
      defaultIncoterm: null, communicationLanguage: undefined, bankAccounts: [], addresses: [],
    });
    expect(workspace.contacts).toEqual([{ id: 'k', companyId: 'sparse', fullName: 'Only Name', email: '', phone: '', positionTitle: '', isPrimary: false }]);
    expect(workspace).toMatchObject({
      salesContext: { activeRfqs: 0, openQuotations: 0, openSalesOrders: 0 },
      procurementContext: { supplierOffersPending: 0, activePurchaseOrders: 0 },
      balances: { receivables: '0', payables: '0' },
    });
  });

  it('never include another organization\'s companies', async () => {
    const { service } = makeService({
      connected: true,
      rows: [storedCompany('mine'), storedCompany('theirs', { tenantId: 'other-org' })],
    });

    expect((await service.listCompanies()).map((company) => company.id)).toEqual(['mine']);
    expect(await service.listVisibleCompanyIds(actor())).toEqual(['mine']);
  });
});

describe('company search and role filter', () => {
  async function seeded() {
    const harness = makeService();
    const create = (overrides: Partial<UpsertCompanyRequest>) => harness.service.createCompany(companyInput(overrides), actor());
    const dummel = await create({ displayName: 'Paul Haldor GmbH', legalName: 'Paul Haldor GmbH', taxId: 'TAX-001', roles: ['supplier'] });
    const searchable = await create({ displayName: 'Searchable Corp', legalName: 'Searchable Corp Ltd', taxId: 'TAX-002', manager: 'Dana Levi' });
    const other = await create({ displayName: 'Other Corp', legalName: 'Other Corp Ltd', taxId: 'TAX-003', notes: 'Haldor café alias' });
    const ids = (rows: Array<{ id: string }>) => rows.map((row) => row.id);
    return { ...harness, dummel: dummel.company.id, searchable: searchable.company.id, other: other.company.id, ids };
  }

  it.each([
    ['German transliteration of an umlaut', 'Haldor'],
    ['the umlaut itself', 'Haldor'],
    ['capital letters', 'HALDOR'],
  ])('finds a company by %s', async (_label, query) => {
    const { service, dummel, other, ids } = await seeded();

    // "Other Corp" mentions the name only in its notes, which are searched too.
    expect(ids(await service.listCompanies(query))).toEqual(expect.arrayContaining([dummel, other]));
    expect(ids(await service.listCompanies(query))).toHaveLength(2);
  });

  it.each([
    ['display name', 'searchable'],
    ['tax id', 'tax-002'],
    ['manager', 'dana levi'],
  ])('finds a company by its %s', async (_label, query) => {
    const { service, searchable, ids } = await seeded();

    expect(ids(await service.listCompanies(query))).toEqual([searchable]);
  });

  it.each(['baerenstrasse', 'koeln', 'mueller', 'BÄRENSTRASSE', 'straße'])(
    'folds German characters, so "%s" finds Bärenstraße Köln Müller GmbH',
    async (query) => {
      const { service, ids } = await seeded();
      const created = await service.createCompany(
        companyInput({ displayName: 'Bärenstraße Köln Müller GmbH', legalName: 'Bärenstraße Köln Müller GmbH', taxId: 'DE-1' }), actor());

      expect(ids(await service.listCompanies(query))).toEqual([created.company.id]);
    });

  it('finds a company through the name or the email of one of its contacts', async () => {
    const { service, searchable, ids } = await seeded();
    await service.createContact(searchable, { fullName: 'Yossi Contact', email: 'yossi@buyer.example', phone: '', positionTitle: '', isPrimary: false }, actor());

    expect(ids(await service.listCompanies('yossi contact'))).toEqual([searchable]);
    expect(ids(await service.listCompanies('yossi@buyer'))).toEqual([searchable]);
  });

  it('does not match a query that only appears when two fields are glued together', async () => {
    const { service } = await seeded();

    // "Searchable Corp" + "Searchable Corp Ltd" (display and legal name) must not form "corpsearchable".
    expect(await service.listCompanies('corpsearchable')).toEqual([]);
  });

  it('returns nothing when the query matches nothing, and every company when there is no query', async () => {
    const { service, dummel, searchable, other, ids } = await seeded();

    expect(await service.listCompanies('zzz-no-match-zzz')).toEqual([]);
    expect(ids(await service.listCompanies())).toEqual(expect.arrayContaining([dummel, searchable, other]));
  });

  it('filters by role and keeps only companies holding one of the requested roles', async () => {
    const { service, dummel, searchable, ids } = await seeded();
    const both = await service.createCompany(companyInput({ displayName: 'Both Roles Haldor', legalName: 'Both Roles Haldor', roles: ['customer', 'supplier'] }), actor());

    // "Other Corp" matches the text but is only a customer.
    expect(ids(await service.listCompanies('Haldor', 'dealer'))).toEqual([]);
    expect(ids(await service.listCompanies('Haldor', ' Supplier , dealer ')).sort()).toEqual([dummel, both.company.id].sort());
    expect(ids(await service.listCompanies('searchable', 'customer'))).toEqual([searchable]);
    // A company holding several roles is found by any one of them.
    expect(ids(await service.listCompanies('Both Roles', 'supplier'))).toEqual([both.company.id]);
    // Blank entries in the role list filter nothing.
    expect(ids(await service.listCompanies('searchable', ' , '))).toEqual([searchable]);
  });
});

describe('company visibility for restricted roles', () => {
  const rows = () => [
    storedCompany('unassigned'),
    storedCompany('other-managed', { managerUserId: 'reader-2' }),
    // Five managed companies: a restricted reader must get all of them, not a capped page.
    ...Array.from({ length: 5 }, (_, index) => storedCompany(`managed-${index}`, { managerUserId: 'reader-1' })),
    storedCompany('e2e-display', { managerUserId: 'reader-1', displayName: 'E2E Search Customer' }),
    storedCompany('e2e-legal', { managerUserId: 'reader-1', legalName: 'E2E Legal Customer' }),
    storedCompany('foreign-tenant', { managerUserId: 'reader-1', tenantId: 'other-org' }),
  ];
  const reader = (roles: string[]) => actor({ id: 'reader-1', roles, permissions: ['companies.read'] });
  const ALL_OWN_ORG = ['unassigned', 'other-managed', 'managed-0', 'managed-1', 'managed-2', 'managed-3', 'managed-4', 'e2e-display', 'e2e-legal'];

  it('shows a sales manager only the companies assigned to them', async () => {
    const { service } = makeService({ connected: true, rows: rows() });

    expect((await service.listVisibleCompanyIds(reader(['sales_manager']))).sort())
      .toEqual(['managed-0', 'managed-1', 'managed-2', 'managed-3', 'managed-4', 'e2e-display', 'e2e-legal'].sort());
  });

  it.each([
    ['a restricted role that also holds a full-access role', ['sales_manager', 'director']],
    ['a custom read-only role', ['custom_reader']],
  ])('shows every company of the organization to %s', async (_label, roles) => {
    const { service } = makeService({ connected: true, rows: rows() });

    expect((await service.listVisibleCompanyIds(reader(roles))).sort()).toEqual([...ALL_OWN_ORG].sort());
  });

  it('shows a restricted user with no assigned company nothing', async () => {
    const { service } = makeService({ connected: true, rows: rows() });

    expect(await service.listVisibleCompanyIds({ ...reader(['technologist']), id: 'unassigned-reader' })).toEqual([]);
  });

  it('keeps test companies named "E2E" out of lists unless the search asks for them', async () => {
    const { service } = makeService({ connected: true, rows: rows() });
    const manager = reader(['sales_manager']);

    expect((await service.listCompanies(undefined, undefined, manager)).map((company) => company.id).sort())
      .toEqual(['managed-0', 'managed-1', 'managed-2', 'managed-3', 'managed-4']);
    expect((await service.listCompanies('e2e', undefined, manager)).map((company) => company.id).sort())
      .toEqual(['e2e-display', 'e2e-legal']);
  });

  it('searches notes in the same normalized way and keeps assignment and E2E rules while doing so', async () => {
    const owned = storedCompany('owned', { managerUserId: 'assigned-user', notes: 'Haldor café alias', roles: [{ roleType: 'supplier' }] });
    const { service } = makeService({ connected: true, rows: [owned] });
    const assigned = salesManager('assigned-user');
    const find = (query: string, roles: string, who: AuthUser) =>
      service.listCompanies(query, roles, who).then((list) => list.map((company) => company.id));

    expect(await find('HALDOR CAFE ALIAS', 'supplier', assigned)).toEqual(['owned']);
    expect(await find('HALDOR CAFE', 'dealer', assigned)).toEqual([]);
    expect(await find('HALDOR CAFE', 'supplier', salesManager('someone-else'))).toEqual([]);

    owned.displayName = 'E2E hidden company';
    expect(await find('HALDOR CAFE', 'supplier', assigned)).toEqual([]);
    owned.notes = 'E2E Haldor café alias';
    expect(await find('e2e haldor cafe', 'supplier', assigned)).toEqual(['owned']);
  });
});

describe('company creation', () => {
  it('creates a listed company with trimmed, upper-cased and role-normalized fields, and audits it', async () => {
    const { service, audit } = makeService();

    const workspace = await service.createCompany(
      companyInput({ countryCode: ' il ', taxId: ' 000123 ', manager: ' Dana ', city: ' Haifa ', roles: [' Supplier ', 'customer', 'supplier'], notes: '  note  ' }), actor());

    expect(workspace.company).toMatchObject({
      legalName: 'Test Company Ltd', displayName: 'Test Company', countryCode: 'IL', taxId: '000123', manager: 'Dana', city: 'Haifa',
      roles: ['supplier', 'customer'], notes: 'note', managerUserId: null, bankAccounts: [], addresses: [],
    });
    expect(workspace).toMatchObject({
      contacts: [],
      salesContext: { activeRfqs: 0, openQuotations: 0, openSalesOrders: 0 },
      procurementContext: { supplierOffersPending: 0, activePurchaseOrders: 0 },
      balances: { receivables: '0', payables: '0' },
    });
    expect((await service.listCompanies('Test Company')).map((company) => company.id)).toEqual([workspace.company.id]);
    expect(audit.recordEvent).toHaveBeenCalledWith(expect.objectContaining({
      action: 'company.created', entityType: 'company', entityId: workspace.company.id, entityLabel: 'Test Company',
      actorUserId: 'actor-id', detail: { roles: ['supplier', 'customer'] },
    }));
  });

  it('keeps the credit terms it was given and leaves the rest empty', async () => {
    const { service } = makeService();

    const withTerms = await service.createCompany(companyInput({
      creditLimit: '1250', creditLimitCurrency: 'USD', defaultPaymentTerms: 'Net 30', defaultIncoterm: 'EXW' }), actor());
    const without = await service.createCompany(companyInput({ displayName: 'Plain' }), actor());

    expect(withTerms.company).toMatchObject({ creditLimit: '1250', creditLimitCurrency: 'USD', defaultPaymentTerms: 'Net 30', defaultIncoterm: 'EXW' });
    expect(without.company).toMatchObject({ creditLimit: null, creditLimitCurrency: null, defaultPaymentTerms: null, defaultIncoterm: null });
  });

  it.each([
    ['display name from the legal name', { legalName: 'Only Legal Ltd', displayName: '  ' }, 'Only Legal Ltd'],
    ['legal name from the display name', { legalName: '', displayName: 'Only Display' }, 'Only Display'],
  ])('fills the missing %s', async (_label, names, expected) => {
    const { service } = makeService();

    const workspace = await service.createCompany(companyInput(names), actor());

    expect(workspace.company).toMatchObject({ legalName: expected, displayName: expected });
  });

  it('accepts a company whose legal name is simply left out', async () => {
    const { service } = makeService();

    const workspace = await service.createCompany({ ...companyInput({ displayName: 'Display Only' }), legalName: undefined as never }, actor());

    expect(workspace.company).toMatchObject({ legalName: 'Display Only', displayName: 'Display Only' });
  });

  it.each([
    ['no name at all', { legalName: ' ', displayName: '' }, 'At least one of legalName or displayName is required'],
    ['no role', { roles: [' '] }, 'At least one company role is required'],
  ])('refuses a company with %s and records nothing', async (_label, invalid, message) => {
    const { service, audit } = makeService();

    await expect(service.createCompany(companyInput(invalid), actor())).rejects.toMatchObject({ message });
    await expect(service.createCompany(companyInput(invalid), actor())).rejects.toBeInstanceOf(BadRequestException);
    expect(audit.recordEvent).not.toHaveBeenCalled();
  });

  it('audits a database-backed creation only after the save succeeded', async () => {
    const { service, prisma, audit } = makeService({ connected: true });
    prisma.crmCompany.upsert.mockRejectedValueOnce(new Error('save failed'));

    await expect(service.createCompany(companyInput(), actor())).rejects.toThrow('save failed');
    expect(audit.recordEvent).not.toHaveBeenCalled();

    const created = await service.createCompany(companyInput({ creditLimit: '1250' }), actor());
    expect(auditedActions(audit)).toEqual(['company.created']);
    expect(prisma.crmCompany.upsert).toHaveBeenLastCalledWith(expect.objectContaining({
      create: expect.objectContaining({ id: created.company.id, tenantId: TENANT, creditLimit: '1250', creditLimitCurrency: null }),
    }));
    // The company's roles are replaced as a whole.
    expect(prisma.crmCompanyRole.deleteMany).toHaveBeenCalledWith({ where: { companyId: created.company.id } });
    expect(prisma.crmCompanyRole.createMany).toHaveBeenCalledWith({ data: [{ companyId: created.company.id, roleType: 'customer' }] });
  });
});

describe('company creation inside a caller-owned transaction', () => {
  it('keeps the new company unlisted and unaudited until the caller publishes it after commit', async () => {
    const { service, audit } = makeService();
    const before = (await service.listCompanies()).length;

    const workspace = await service.createCompanyInTransaction(
      companyInput({ legalName: '', displayName: ' Explicit ', taxId: '000123', roles: [' Supplier ', 'customer', 'supplier'] }),
      {} as never);

    expect(workspace.company).toMatchObject({ legalName: 'Explicit', displayName: 'Explicit', taxId: '000123', roles: ['supplier', 'customer'] });
    expect(await service.listCompanies()).toHaveLength(before);

    service.publishCommittedCompany(workspace);
    service.publishCommittedCompany(workspace);

    const listed = await service.listCompanies();
    expect(listed).toHaveLength(before + 1);
    expect(listed.filter((company) => company.id === workspace.company.id)).toHaveLength(1);
    expect(audit.recordEvent).not.toHaveBeenCalled();
  });

  it('writes the company and its roles on the caller transaction, not on the shared connection', async () => {
    const { service, prisma, audit } = makeService({ connected: true });
    const callerTx = {
      crmCompany: { upsert: jest.fn().mockResolvedValue({}) },
      crmCompanyRole: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }), createMany: jest.fn().mockResolvedValue({ count: 2 }) },
    };

    const workspace = await service.createCompanyInTransaction(
      companyInput({ roles: ['supplier', 'customer'] }), callerTx as never);

    expect(prisma.crmCompany.upsert).not.toHaveBeenCalled();
    expect(callerTx.crmCompany.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ create: expect.objectContaining({ id: workspace.company.id, tenantId: TENANT }) }));
    expect(callerTx.crmCompanyRole.createMany).toHaveBeenCalledWith({
      data: [{ companyId: workspace.company.id, roleType: 'supplier' }, { companyId: workspace.company.id, roleType: 'customer' }],
    });
    expect(audit.recordEvent).not.toHaveBeenCalled();
  });

  it('propagates a failed role write so the caller can roll back', async () => {
    const { service } = makeService({ connected: true });
    const callerTx = {
      crmCompany: { upsert: jest.fn().mockResolvedValue({}) },
      crmCompanyRole: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }), createMany: jest.fn().mockRejectedValue(new Error('roles failed')) },
    };

    await expect(service.createCompanyInTransaction(companyInput(), callerTx as never)).rejects.toThrow('roles failed');
  });
});

describe('company workspace', () => {
  async function workspaceWithMetrics() {
    const { service } = makeService();
    const created = await service.createCompany(companyInput(), actor());
    // Business metrics are filled in by other modules; the cached workspace is shared between requests.
    created.salesContext = { activeRfqs: 7, openQuotations: 8, openSalesOrders: 9 };
    created.procurementContext = { activePurchaseOrders: 10, supplierOffersPending: 11 };
    created.balances = { receivables: '1200.50', payables: '340.75' };
    return { service, created };
  }

  it('returns the workspace of a known company and refuses an unknown one', async () => {
    const { service } = makeService();
    const created = await service.createCompany(companyInput(), actor());

    expect((await service.getCompanyWorkspace(created.company.id)).company.id).toBe(created.company.id);
    await expect(service.getCompanyWorkspace('nonexistent-id')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('hides business metrics from a reader without the matching permissions, without affecting later readers', async () => {
    const { service, created } = await workspaceWithMetrics();

    const restricted = await service.getCompanyWorkspace(created.company.id,
      actor({ roles: ['director'], permissions: ['companies.read'] }));
    expect(restricted).toMatchObject({ salesContext: {}, procurementContext: {}, balances: {} });
    // Internal callers, which pass no user, keep the complete workspace.
    expect(await service.getCompanyWorkspace(created.company.id)).toMatchObject({
      salesContext: created.salesContext, procurementContext: created.procurementContext, balances: created.balances,
    });

    const fullReader = await service.getCompanyWorkspace(created.company.id, actor({
      permissions: ['companies.read', 'rfq.read', 'quotation.read', 'sales_order.read', 'purchase_order.read', 'balances.read'],
    }));
    expect(fullReader).toMatchObject({
      salesContext: created.salesContext, procurementContext: created.procurementContext, balances: created.balances,
    });
  });

  it('returns only the metrics covered by each permission', async () => {
    const { service, created } = await workspaceWithMetrics();
    const read = (...permissions: string[]) =>
      service.getCompanyWorkspace(created.company.id, actor({ permissions: ['companies.read', ...permissions] }));

    expect(await read('rfq.read', 'purchase_order.read')).toMatchObject({
      salesContext: { activeRfqs: 7 },
      procurementContext: { activePurchaseOrders: 10, supplierOffersPending: 11 },
      balances: {},
    });
    expect(await read('quotation.read')).toMatchObject({ salesContext: { openQuotations: 8 }, procurementContext: {}, balances: {} });
    expect(await read('sales_order.read', 'balances.read')).toMatchObject({
      salesContext: { openSalesOrders: 9 }, procurementContext: {}, balances: { receivables: '1200.50', payables: '340.75' },
    });
  });

  it('shows a company to its assigned manager only; to anyone else it does not exist', async () => {
    const { service } = makeService({ connected: true, rows: [richCompany()] });

    await expect(service.getCompanyWorkspace('rich', salesManager('unassigned-user'))).rejects.toBeInstanceOf(NotFoundException);
    expect((await service.getCompanyWorkspace('rich', salesManager('assigned-user'))).company.id).toBe('rich');
  });
});

describe('partial company update', () => {
  const patch = (value: unknown) => value as UpdateCompanyRequest;

  function setup(row = richCompany()) {
    return makeService({ connected: true, rows: [row] });
  }

  it('updates the supplied fields, trimmed, and audits the change', async () => {
    const { service, audit, db } = setup();

    const updated = await service.updateCompany('rich', patch({
      displayName: ' Updated Name ', manager: 'Jane Doe', countryCode: ' il ', isActive: true, defaultIncoterm: ' FCA ', creditLimitCurrency: 'EUR',
    }), actor());

    expect(updated.company).toMatchObject({
      displayName: 'Updated Name', manager: 'Jane Doe', countryCode: 'IL', isActive: true, defaultIncoterm: 'FCA', creditLimitCurrency: 'EUR',
    });
    // Saved as a manual edit, so a later baseline refresh must not overwrite it.
    expect(db.rows[0]).toMatchObject({ displayName: 'Updated Name', managerName: 'Jane Doe', isActive: true, locallyModified: true });
    expect(audit.recordEvent).toHaveBeenCalledWith(expect.objectContaining({
      action: 'company.updated', entityType: 'company', entityId: 'rich', entityLabel: 'Updated Name',
      detail: { roles: ['customer', 'supplier'], isActive: true, portalAccessRevoked: false },
    }));
  });

  it('changes only the company it was asked for', async () => {
    const { service, db } = makeService({ connected: true, rows: [richCompany(), storedCompany('other', { displayName: 'Other', legalName: 'Other Ltd' })] });

    await service.updateCompany('other', patch({ notes: 'Only here' }), actor());

    expect(db.rows.find((row) => row.id === 'other')).toMatchObject({ notes: 'Only here', displayName: 'Other', legalName: 'Other Ltd' });
    expect(db.rows.find((row) => row.id === 'rich')).toMatchObject({ notes: 'Initial note', displayName: 'Rich' });
  });

  it('leaves a workspace that a caller already holds untouched when a mixed patch is refused', async () => {
    // Only observable without a database: with one, every read is fresh and a held object is just a copy.
    const { service, audit } = makeService();
    const held = await service.createCompany(companyInput({ notes: 'Initial note' }), actor());
    const before = JSON.parse(JSON.stringify(held));

    await expect(service.updateCompany(held.company.id,
      patch({ notes: 'Must not land', displayName: 'Must not land', creditLimit: '-2' }), actor())).rejects.toBeInstanceOf(BadRequestException);

    expect(held).toEqual(before);
    expect(await service.listCompanies('Must not land')).toEqual([]);
    expect(auditedActions(audit)).toEqual(['company.created']);
  });

  it('shows an update straight away when the service runs without a database', async () => {
    const { service, prisma, audit } = makeService();
    const created = await service.createCompany(companyInput(), actor());
    const other = await service.createCompany(companyInput({ displayName: 'Bystander', legalName: 'Bystander Ltd' }), actor());

    await service.updateCompany(created.company.id, patch({ notes: 'Edited in memory' }), actor());

    expect((await service.getCompanyWorkspace(created.company.id)).company.notes).toBe('Edited in memory');
    expect((await service.getCompanyWorkspace(other.company.id)).company).toMatchObject({ notes: '', displayName: 'Bystander' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(auditedActions(audit)).toEqual(['company.created', 'company.created', 'company.updated']);
  });

  it('does not find an unknown company, and records nothing', async () => {
    const { service, audit } = setup();

    await expect(service.updateCompany('bad-id', patch({ notes: 'x' }), actor())).rejects.toBeInstanceOf(NotFoundException);
    expect(audit.recordEvent).not.toHaveBeenCalled();
  });

  it('keeps every omitted field and collection when only notes or only the display name change', async () => {
    const { service } = setup();
    const before = await service.getCompanyWorkspace('rich');

    const notesOnly = await service.updateCompany('rich', patch({ notes: '  Alias Haldor café  ' }), actor());
    expect(notesOnly).toEqual({ ...before, company: { ...before.company, notes: 'Alias Haldor café' } });

    const renamed = await service.updateCompany('rich', patch({ displayName: ' New display ' }), actor());
    expect(renamed).toEqual({ ...before, company: { ...before.company, notes: 'Alias Haldor café', displayName: 'New display' } });
    expect(await service.getCompanyWorkspace('rich')).toEqual(renamed);
  });

  it('keeps false, clears explicit blanks and nullable fields, and ignores fields a full-form edit sends along', async () => {
    const { service } = setup();

    const cleared = await service.updateCompany('rich', patch({
      notes: ' ', isActive: false, creditLimit: null, creditLimitCurrency: null, defaultPaymentTerms: null, defaultIncoterm: null,
    }), actor());
    expect(cleared.company).toMatchObject({
      notes: '', isActive: false, creditLimit: null, creditLimitCurrency: null, defaultPaymentTerms: null, defaultIncoterm: null,
    });

    const fullForm = await service.updateCompany('rich', patch({
      ...companyInput(), legalName: ' ', displayName: 'Full form', communicationLanguage: 'ignored-extra',
    }), actor());
    // A blank legal name mirrors the display name; name-only callers retain the stored assignment.
    expect(fullForm.company).toMatchObject({ legalName: 'Full form', displayName: 'Full form', managerUserId: 'assigned-user' });
    await expect(service.updateCompany('rich', patch({ managerUserId: 'do-not-assign' }), actor()))
      .rejects.toBeInstanceOf(BadRequestException);
    expect((await service.getCompanyWorkspace('rich')).company.managerUserId).toBe('assigned-user');
  });

  it.each([
    ['not an object', null], ['an array', []], ['text', 'text'],
    ['an empty patch', {}], ['only unsupported fields', { communicationLanguage: 'only unsupported' }],
    ['null notes', { notes: null }], ['numeric notes', { notes: 12 }], ['a boolean name', { displayName: false }],
    ['a textual flag', { isActive: 'true' }],
    ['null roles', { roles: null }], ['no roles', { roles: [] }], ['a non-text role', { roles: ['customer', 3] }],
    ['both names blank', { legalName: ' ', displayName: ' ' }],
    ['a negative credit limit', { creditLimit: '-1' }], ['an infinite credit limit', { creditLimit: 'Infinity' }],
    ['a non-numeric credit limit', { creditLimit: 'NaN' }], ['an empty credit limit', { creditLimit: '' }],
    ['a blank credit limit', { creditLimit: '  ' }],
    ['a boolean credit limit', { creditLimit: true }],
    ['a boolean currency', { creditLimitCurrency: false }], ['array payment terms', { defaultPaymentTerms: [] }],
    ['valid fields mixed with a bad credit limit', { notes: 'Must not land', displayName: 'Must not land', creditLimit: '-2' }],
  ])('refuses %s and changes nothing', async (_label, input) => {
    const { service, tx, audit } = setup();
    const before = await service.getCompanyWorkspace('rich');

    await expect(service.updateCompany('rich', patch(input), actor())).rejects.toBeInstanceOf(BadRequestException);

    expect(await service.getCompanyWorkspace('rich')).toEqual(before);
    expect(tx.crmCompany.updateMany).not.toHaveBeenCalled();
    expect(audit.recordEvent).not.toHaveBeenCalled();
  });

  it.each([
    ['a patch that is not an object', [], 'Company patch must be an object'],
    ['a patch with nothing supported in it', { communicationLanguage: 'x' }, { code: 'COMPANY_UPDATE_EMPTY' }],
    ['a text field holding a number', { notes: 12 }, 'notes must be a string'],
    ['a flag holding text', { isActive: 'true' }, 'isActive must be a boolean'],
    ['roles that are not a list', { roles: null }, 'roles must be an array of strings'],
    ['an empty role list', { roles: [] }, 'At least one company role is required'],
    ['nullable text holding a list', { defaultPaymentTerms: [] }, 'defaultPaymentTerms must be a string or null'],
    ['a negative credit limit', { creditLimit: '-1' }, 'Credit limit must be a finite non-negative number'],
    ['both names blank', { legalName: ' ', displayName: ' ' }, 'At least one of legalName or displayName is required'],
  ])('says why it refused %s', async (_label, input, reason) => {
    const { service } = setup();

    await expect(service.updateCompany('rich', patch(input), actor())).rejects.toMatchObject(
      typeof reason === 'string' ? { message: reason } : { response: reason });
  });

  it.each([[5, 5], [0, 0], ['0', '0'], [' 0.00 ', '0.00']])(
    'accepts a finite non-negative credit limit of %j',
    async (creditLimit, expected) => {
      const { service } = setup();

      const updated = await service.updateCompany('rich', patch({ creditLimit }), actor());

      expect(updated.company.creditLimit).toBe(expected);
      expect(updated.company.notes).toBe('Initial note');
    });

  it('does not let a rejected patch block the next patch to the same company', async () => {
    const { service } = setup();

    await expect(service.updateCompany('rich', patch({ notes: 'Rejected', creditLimit: '-1' }), actor()))
      .rejects.toBeInstanceOf(BadRequestException);

    expect((await service.updateCompany('rich', patch({ notes: 'Accepted after rejection' }), actor())).company.notes)
      .toBe('Accepted after rejection');
  });

  it('keeps both changes when two partial patches to the same company overlap', async () => {
    const { service, tx, db } = setup();
    const applyWrite = tx.crmCompany.updateMany.getMockImplementation()!;
    let firstWrite!: () => void;
    let releaseFirst!: () => void;
    const entered = new Promise<void>((resolve) => { firstWrite = resolve; });
    const released = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let writes = 0;
    tx.crmCompany.updateMany.mockImplementation(async (args) => {
      if (++writes === 1) { firstWrite(); await released; }
      return applyWrite(args);
    });

    const notes = service.updateCompany('rich', patch({ notes: 'Committed overlapping note' }), actor());
    await entered;
    const display = service.updateCompany('rich', patch({ displayName: 'Committed overlapping display' }), actor());
    await new Promise<void>((resolve) => setImmediate(resolve));
    releaseFirst();
    await Promise.all([notes, display]);

    expect(db.rows[0]).toMatchObject({ notes: 'Committed overlapping note', displayName: 'Committed overlapping display' });
  });

  it('refuses an assigned-manager-only edit by anyone else, as if the company did not exist', async () => {
    const { service, tx } = setup();

    await expect(service.updateCompany('rich', patch({ notes: 'Denied' }), salesManager('unassigned-user')))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(tx.crmCompany.updateMany).not.toHaveBeenCalled();
    expect((await service.updateCompany('rich', patch({ notes: 'Allowed' }), salesManager('assigned-user'))).company.notes)
      .toBe('Allowed');
  });

  it('replaces the stored roles when they change, and leaves them alone otherwise', async () => {
    const { service, tx, db } = setup();

    await service.updateCompany('rich', patch({ notes: 'no role change' }), actor());
    expect(tx.crmCompanyRole.createMany).not.toHaveBeenCalled();

    await service.updateCompany('rich', patch({ roles: [' Supplier ', 'dealer'] }), actor());
    expect(db.rows[0]!.roles.map((role) => role.roleType)).toEqual(['supplier', 'dealer']);

    // Dropping a role without adding one is a change too.
    await service.updateCompany('rich', patch({ roles: ['dealer'] }), actor());
    expect(db.rows[0]!.roles.map((role) => role.roleType)).toEqual(['dealer']);
  });

  it('suspends the portal users of a company that is no longer a customer', async () => {
    const { service, tx, audit } = setup();

    await service.updateCompany('rich', patch({ roles: ['supplier'] }), actor());

    expect(tx.portalUserTenant.updateMany).toHaveBeenCalledWith({
      where: { companyId: 'rich', tenantId: TENANT, status: { in: ['active', 'invited'] } },
      data: { status: 'suspended' },
    });
    expect(audit.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({ detail: expect.objectContaining({ portalAccessRevoked: true }) }));
  });

  it('keeps portal access when the company stays a customer', async () => {
    const { service, tx, audit } = setup();

    await service.updateCompany('rich', patch({ roles: ['customer', 'dealer'] }), actor());

    expect(tx.portalUserTenant.updateMany).not.toHaveBeenCalled();
    expect(audit.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({ detail: expect.objectContaining({ portalAccessRevoked: false }) }));
  });

  it('reports a company that vanished during the write as not found and records nothing', async () => {
    const { service, tx, audit } = setup();
    tx.crmCompany.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.updateCompany('rich', patch({ notes: 'x' }), actor())).rejects.toBeInstanceOf(NotFoundException);
    expect(audit.recordEvent).not.toHaveBeenCalled();
  });
});

describe('company contacts', () => {
  const contact = (overrides = {}) => ({
    fullName: ' Jane Smith ', email: ' jane@example.com ', phone: '+972501234567', positionTitle: 'CEO', isPrimary: true, ...overrides,
  });

  it('adds a trimmed contact to the company, lists it and audits it', async () => {
    const { service, audit } = makeService();
    const company = await service.createCompany(companyInput(), actor());

    const { contact: created } = await service.createContact(company.company.id, contact(), actor());

    expect(created).toMatchObject({ fullName: 'Jane Smith', email: 'jane@example.com', companyId: company.company.id, isPrimary: true });
    expect((await service.listContacts(company.company.id)).map((entry) => entry.id)).toEqual([created.id]);
    expect(audit.recordEvent).toHaveBeenCalledWith(expect.objectContaining({
      action: 'company_contact.created', entityType: 'company_contact', entityId: created.id, entityLabel: 'Jane Smith',
      detail: { companyId: company.company.id, companyName: 'Test Company' },
    }));
  });

  it('keeps one primary contact: a new primary demotes the old one, and the newest contact is listed first', async () => {
    const { service } = makeService();
    const company = await service.createCompany(companyInput(), actor());
    const first = await service.createContact(company.company.id, contact({ fullName: 'First', isPrimary: true }), actor());
    const second = await service.createContact(company.company.id, contact({ fullName: 'Second', isPrimary: false }), actor());
    const third = await service.createContact(company.company.id, contact({ fullName: 'Third', isPrimary: true }), actor());

    const listed = await service.listContacts(company.company.id);

    expect(listed.map((entry) => entry.id)).toEqual([third.contact.id, second.contact.id, first.contact.id]);
    expect(listed.filter((entry) => entry.isPrimary).map((entry) => entry.id)).toEqual([third.contact.id]);

    await service.updateContact(company.company.id, second.contact.id, contact({ fullName: 'Second', isPrimary: true }), actor());
    expect((await service.listContacts(company.company.id)).filter((entry) => entry.isPrimary).map((entry) => entry.id)).toEqual([second.contact.id]);
  });

  it('stores a contact\'s optional details trimmed, and empty when omitted', async () => {
    const { service } = makeService();
    const company = await service.createCompany(companyInput(), actor());

    const { contact: padded } = await service.createContact(company.company.id, contact({ phone: ' 050 ', positionTitle: ' Buyer ' }), actor());
    const { contact: bare } = await service.createContact(
      company.company.id, { fullName: 'Bare Name' } as Parameters<typeof service.createContact>[1], actor());

    expect(padded).toMatchObject({ phone: '050', positionTitle: 'Buyer' });
    expect(bare).toMatchObject({ email: '', phone: '', positionTitle: '', isPrimary: false });
  });

  it('edits a contact of the company and refuses an unknown one', async () => {
    const { service, audit } = makeService();
    const company = await service.createCompany(companyInput(), actor());
    const { contact: created } = await service.createContact(company.company.id, contact(), actor());

    const { contact: updated } = await service.updateContact(company.company.id, created.id, contact({ fullName: 'Jane Cohen', isPrimary: false }), actor());

    expect(updated).toMatchObject({ id: created.id, fullName: 'Jane Cohen', isPrimary: false });
    expect((await service.listContacts(company.company.id))[0]).toMatchObject({ fullName: 'Jane Cohen' });
    expect(audit.recordEvent).toHaveBeenLastCalledWith(expect.objectContaining({
      action: 'company_contact.updated', entityType: 'company_contact', entityId: created.id, entityLabel: 'Jane Cohen',
      detail: { companyId: company.company.id, companyName: 'Test Company' },
    }));
    await expect(service.updateContact(company.company.id, 'unknown-contact', contact(), actor()))
      .rejects.toMatchObject({ message: 'Contact not found' });
  });

  it('requires a contact name and an existing company', async () => {
    const { service } = makeService();
    const company = await service.createCompany(companyInput(), actor());

    await expect(service.createContact(company.company.id, contact({ fullName: '  ' }), actor())).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.createContact('bad-company-id', contact(), actor())).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('company deletion', () => {
  const COMPANY = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const setup = (related: Partial<Record<RelatedKind, number>> = {}) =>
    makeService({ connected: true, rows: [storedCompany(COMPANY, { displayName: 'Has Records' })], related, relatedCompanyId: COMPANY });

  it.each([
    ['an RFQ', 'salesRfq'], ['a sales order', 'salesOrder'], ['a task', 'task'], ['a claim', 'claim'], ['a contract', 'crmContract'],
  ] as const)('is refused while the company still has %s', async (_label, kind) => {
    const { service, prisma, db, audit } = setup({ [kind]: 1 });

    await expect(service.deleteCompany(COMPANY, actor())).rejects.toThrow(/есть 1 связанных записей.*Деактивируйте/);

    expect(prisma.crmCompany.deleteMany).not.toHaveBeenCalled();
    expect(db.rows).toHaveLength(1);
    expect(audit.recordEvent).not.toHaveBeenCalled();
  });

  it('counts every kind of related record in the refusal', async () => {
    const { service } = setup({ salesRfq: 2, salesOrder: 1, task: 3, claim: 1, crmContract: 1 });

    await expect(service.deleteCompany(COMPANY, actor())).rejects.toThrow('есть 8 связанных записей');
  });

  it('forgets a deleted company when the service runs without a database', async () => {
    const { service, prisma } = makeService();
    const doomed = await service.createCompany(companyInput({ displayName: 'Doomed' }), actor());
    const survivor = await service.createCompany(companyInput({ displayName: 'Survivor' }), actor());

    await expect(service.deleteCompany(doomed.company.id, actor())).resolves.toEqual({ ok: true });

    await expect(service.getCompanyWorkspace(doomed.company.id)).rejects.toBeInstanceOf(NotFoundException);
    expect((await service.getCompanyWorkspace(survivor.company.id)).company.displayName).toBe('Survivor');
    expect(prisma.crmCompany.deleteMany).not.toHaveBeenCalled();
  });

  it('removes a company without related records from this organization only, and audits it', async () => {
    const { service, db, audit } = setup();
    db.rows.push(storedCompany(COMPANY, { tenantId: 'other-org' }));

    await expect(service.deleteCompany(COMPANY, actor())).resolves.toEqual({ ok: true });

    expect(db.rows.map((row) => row.tenantId)).toEqual(['other-org']);
    expect(audit.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'company.deleted', entityId: COMPANY, entityLabel: 'Has Records' }));
  });

  it('does not find a company that does not exist', async () => {
    const { service, prisma } = setup();

    await expect(service.deleteCompany('missing', actor())).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.crmCompany.deleteMany).not.toHaveBeenCalled();
  });
});

describe('company contacts, documents and activities follow company visibility (#40)', () => {
  function visibilitySetup() {
    const env = makeService({
      connected: true,
      rows: [
        storedCompany('assigned-co', { managerUserId: 'assigned-user' }),
        storedCompany('foreign-co', { managerUserId: 'someone-else' }),
      ],
    });
    const fiscalDocument = { findMany: jest.fn().mockResolvedValue([]) };
    const crmActivity = {
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({ id: 'activity-1' }),
    };
    Object.assign(env.prisma, { fiscalDocument, crmActivity });
    return { ...env, fiscalDocument, crmActivity };
  }
  const assigned = salesManager('assigned-user');
  const contact = { fullName: 'Jane Smith', email: 'jane@example.com' } as Parameters<CompaniesService['createContact']>[1];

  it('answers 404 to a sales manager for contacts, documents and activities of a company assigned to someone else, without reading them', async () => {
    const h = visibilitySetup();

    await expect(h.service.listContacts('foreign-co', assigned)).rejects.toBeInstanceOf(NotFoundException);
    await expect(h.service.listDocuments('foreign-co', assigned)).rejects.toBeInstanceOf(NotFoundException);
    await expect(h.service.listActivities('foreign-co', assigned)).rejects.toBeInstanceOf(NotFoundException);
    expect(h.fiscalDocument.findMany).not.toHaveBeenCalled();
    expect(h.crmActivity.findMany).not.toHaveBeenCalled();
  });

  it('refuses to add or edit contacts or log activities on a company assigned to someone else', async () => {
    const h = visibilitySetup();

    await expect(h.service.createContact('foreign-co', contact, assigned)).rejects.toBeInstanceOf(NotFoundException);
    await expect(h.service.updateContact('foreign-co', 'contact-1', contact, assigned)).rejects.toBeInstanceOf(NotFoundException);
    await expect(h.service.createActivity('foreign-co', { date: '2026-11-05', type: 'note', title: 'x' }, assigned))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(h.audit.recordEvent).not.toHaveBeenCalled();
    expect(h.crmActivity.create).not.toHaveBeenCalled();
  });

  it('keeps every read open to the assigned manager, to a full-access role, and to internal callers without an actor', async () => {
    const h = visibilitySetup();

    await expect(h.service.listContacts('assigned-co', assigned)).resolves.toEqual([]);
    await expect(h.service.listDocuments('assigned-co', assigned)).resolves.toEqual({ items: [] });
    await expect(h.service.listActivities('assigned-co', assigned)).resolves.toEqual({ items: [] });
    await expect(h.service.listContacts('foreign-co', actor())).resolves.toEqual([]);
    await expect(h.service.listDocuments('foreign-co', actor())).resolves.toEqual({ items: [] });
    await expect(h.service.listContacts('foreign-co')).resolves.toEqual([]);
  });
});
