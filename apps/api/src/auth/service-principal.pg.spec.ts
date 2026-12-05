import { randomUUID } from 'node:crypto';
import { EntityResolverService } from '../ai/entity-resolver.service';
import { PrismaService } from '../database/prisma.service';
import { HandoffsService } from '../handoffs/handoffs.service';
import { TasksService } from '../tasks/tasks.service';
import { AuthService } from './auth.service';
import type { AuthUser } from './auth.types';
import { hashPassword } from './auth.seed';
import { OperationalApiController } from '../public-api/operational-api.controller';
import { PricingService } from '../pricing/pricing.service';
import { QuotationsService } from '../quotations/quotations.service';
import { VatService } from '../vat/vat.service';
import { scrubServicePrincipalResponse } from './service-principal-response';
import { ServiceAccountsService } from './service-accounts.service';

if (process.env.SERVICE_PRINCIPAL_PG_TESTS === 'true' && (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || !['localhost', '127.0.0.1'].includes(new URL(process.env.DATABASE_URL).hostname))) throw new Error('Explicit isolated PostgreSQL URLs required');
jest.setTimeout(30_000);
const pg = process.env.SERVICE_PRINCIPAL_PG_TESTS === 'true' && process.env.DATABASE_URL ? describe : describe.skip;

pg('service accounts and phone lookup on PostgreSQL', () => {
  const tenantId = randomUUID(), otherTenant = randomUUID();
  let db: PrismaService;
  let auth: AuthService;
  let accounts: ServiceAccountsService;
  let resolver: EntityResolverService;
  const oldAuto = process.env.DATABASE_AUTO_CONNECT;
  const oldSecret = process.env.AUTH_SESSION_SECRET;
  const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
  const admin = { id: randomUUID(), tenantId, login: 'synthetic-admin', displayName: 'Admin', roles: ['system_admin'], permissions: ['users.manage'], principalType: 'human' } as AuthUser;
  const adminProof = { source: 'session' as const, actorUserId: admin.id, sessionId: 'synthetic-admin-session', authorizationEpoch: 0 };
  const reader = (overrides: Partial<AuthUser> = {}) => ({ ...admin, roles: ['service_agent'], permissions: [], ...overrides }) as AuthUser;

  async function company(name: string, tenant = tenantId, manager: string | null = null) {
    return db.crmCompany.create({ data: { tenantId: tenant, legalName: name, displayName: name, managerUserId: manager } });
  }

  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'true';
    process.env.AUTH_SESSION_SECRET = 'synthetic-service-principal-test-secret-12345';
    db = new PrismaService({ getTenantId: () => tenantId } as never);
    await db.connectIfConfigured();
    for (const id of [tenantId, otherTenant]) {
      await db.tenant.create({ data: { id, name: 'Disposable', slug: id, country: 'IL', trialEndsAt: new Date('2099-01-01') } });
    }
    await db.authUser.create({ data: { id: admin.id, tenantId, login: admin.login, displayName: 'Admin', rolesJson: ['system_admin'], isActive: true } });
    auth = new AuthService(db, audit as never, {} as never, { getTenantId: () => tenantId } as never, {} as never, {} as never, undefined,
      { isSingleCompany: false, assertTenantAllowed: () => undefined } as never);
    accounts = new ServiceAccountsService(db, auth, audit as never);
    resolver = new EntityResolverService(db, {} as never, {} as never);
  });

  afterAll(async () => {
    if (db) {
      const tenants = [tenantId, otherTenant];
      await db.apiToken.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.crmCompany.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.authUser.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.tenant.deleteMany({ where: { id: { in: tenants } } });
      await db.$disconnect();
    }
    if (oldAuto === undefined) delete process.env.DATABASE_AUTO_CONNECT; else process.env.DATABASE_AUTO_CONNECT = oldAuto;
    if (oldSecret === undefined) delete process.env.AUTH_SESSION_SECRET; else process.env.AUTH_SESSION_SECRET = oldSecret;
  });

  it('the database refuses an unknown principal type and a service account with a password', async () => {
    await expect(db.authUser.create({ data: { tenantId, login: `x-${randomUUID()}`, displayName: 'X', principalType: 'robot' } })).rejects.toThrow();
    await expect(db.authUser.create({ data: { tenantId, login: `x-${randomUUID()}`, displayName: 'X', principalType: 'service', passwordHash: hashPassword('Synthetic-strong-password-1!') } })).rejects.toThrow();
  });

  it('an administrator-issued token authenticates, carries the catalog role, and stops when revoked or disabled', async () => {
    const account = await accounts.create(admin, { login: `agent-${randomUUID().slice(0, 8)}`, displayName: 'Synthetic agent' });
    const row = await db.authUser.findUniqueOrThrow({ where: { id: account.id } });
    expect(row.passwordHash).toBeNull();
    expect(row.principalType).toBe('service');

    const issued = await accounts.issueToken(admin, account.id, { name: 'Primary' }, adminProof);
    const seen = await auth.authenticateBearerToken(issued.token);
    expect(seen.user).toMatchObject({ id: account.id, principalType: 'service', roles: ['service_agent'] });
    expect(seen.auth.source).toBe('api_token');
    expect(seen.user.permissions).toContain('sales_order.read');
    expect(seen.user.permissions).not.toContain('sales_order.manage');

    // A widened stored value does not widen the account.
    await db.authUser.update({ where: { id: account.id }, data: { permissionsJson: ['sales_order.manage'] } });
    expect((await auth.authenticateBearerToken(issued.token)).user.permissions).not.toContain('sales_order.manage');

    const rotated = await accounts.rotateToken(admin, account.id, issued.item.id, adminProof);
    await expect(auth.authenticateBearerToken(issued.token)).rejects.toThrow();
    await expect(auth.authenticateBearerToken(rotated.token)).resolves.toBeTruthy();

    await accounts.setActive(admin, account.id, false);
    await expect(auth.authenticateBearerToken(rotated.token)).rejects.toThrow();
    await expect(accounts.issueToken(admin, account.id, { name: 'Refused' }, adminProof)).rejects.toThrow();
    await accounts.setActive(admin, account.id, true);
    await accounts.revokeToken(admin, account.id, rotated.item.id);
    await expect(auth.authenticateBearerToken(rotated.token)).rejects.toThrow();

    expect((await accounts.list(admin)).items.find((item) => item.id === account.id)?.tokens).toHaveLength(2);
  });

  it('a service account cannot sign in, is not listed among people, and an ai principal still cannot use a token', async () => {
    const account = await accounts.create(admin, { login: `agent-${randomUUID().slice(0, 8)}`, displayName: 'Synthetic agent' });
    const lockout = { check: jest.fn().mockResolvedValue({ locked: false }), record: jest.fn().mockResolvedValue(undefined) };
    const loginService = new AuthService(db, audit as never, {} as never, { getTenantId: () => tenantId } as never, lockout as never, {} as never, undefined, { isSingleCompany: false } as never);
    await expect(loginService.login({ login: account.login, password: 'Synthetic-strong-password-1!', tenantId })).rejects.toThrow();
    expect(auth.listUsers(tenantId).some((user) => user.id === account.id)).toBe(false);
    await expect(accounts.setActive(admin, admin.id, false)).rejects.toThrow();

    const robot = await db.authUser.create({ data: { tenantId, login: `ai-${randomUUID()}`, displayName: 'AI', principalType: 'ai' } });
    const issued = await auth.createApiToken({ ...admin, id: robot.id, login: robot.login }, { name: 'Must not work' });
    await expect(auth.authenticateBearerToken(issued.token)).rejects.toThrow();
  });

  it('exact on one company, whatever the spelling; nothing when inactive or in another tenant', async () => {
    const number = '972500000101';
    const owner = await company('Phone owner');
    await db.crmContact.create({ data: { companyId: owner.id, fullName: 'Synthetic contact', mobile: '050-000-0101' } });
    await db.crmContact.create({ data: { companyId: owner.id, fullName: 'Second contact', phone: '+972 (0) 50 000 0101' } });
    const foreign = await company('Other tenant', otherTenant);
    await db.crmContact.create({ data: { companyId: foreign.id, fullName: 'Foreign', phone: '+972500000202' } });
    const hidden = await company('Disabled contact');
    await db.crmContact.create({ data: { companyId: hidden.id, fullName: 'Gone', phone: '+972500000303', isActive: false } });
    const channelOwner = await company('Channel owner');
    await db.crmCompanyChannel.create({ data: { tenantId, companyId: channelOwner.id, platform: 'whatsapp', externalId: '+972500000404', capabilities: [] } });
    const emailOnly = await company('Telegram digits');
    await db.crmCompanyChannel.create({ data: { tenantId, companyId: emailOnly.id, platform: 'telegram', externalId: '972500000505', capabilities: [] } });

    for (const spelling of [`+${number}`, `00${number}`, '050-000-0101', '0500000101', `${number}@s.whatsapp.net`]) {
      const result = await resolver.resolvePhone({ phone: spelling }, reader());
      expect(result).toMatchObject({ status: 'exact', code: 'PHONE_RESOLVED', resolved: { id: owner.id } });
      expect(result.resolved?.matchedVia).toHaveLength(2);
    }
    expect((await resolver.resolvePhone({ phone: '+972500000202' }, reader())).status).toBe('not_found');
    expect((await resolver.resolvePhone({ phone: '+972500000303' }, reader())).status).toBe('not_found');
    expect((await resolver.resolvePhone({ phone: '+972500000404' }, reader())).resolved?.id).toBe(channelOwner.id);
    expect((await resolver.resolvePhone({ phone: '+972500000505' }, reader())).status).toBe('not_found');
    expect(await resolver.resolvePhone({ phone: '12' }, reader())).toMatchObject({ status: 'not_found', code: 'PHONE_INVALID' });
  });

  it('a number on two companies identifies nobody, even for a caller who sees only one of them', async () => {
    const first = await company('Shared first', tenantId, admin.id);
    const second = await company('Shared second', tenantId, randomUUID());
    await db.crmContact.create({ data: { companyId: first.id, fullName: 'A', phone: '+972500000606' } });
    await db.crmContact.create({ data: { companyId: second.id, fullName: 'B', mobile: '050-000-0606' } });

    const all = await resolver.resolvePhone({ phone: '0500000606' }, reader());
    expect(all).toMatchObject({ status: 'ambiguous', code: 'AMBIGUOUS_MATCH', resolved: null });
    expect(all.candidates).toHaveLength(2);

    const restricted = await resolver.resolvePhone({ phone: '0500000606' }, reader({ roles: ['sales_manager'] }));
    expect(restricted.status).toBe('ambiguous');
    expect(restricted.resolved).toBeNull();
    expect(restricted.candidates.map((candidate) => candidate.id)).toEqual([first.id]);

    const third = await company('Not mine', tenantId, randomUUID());
    await db.crmContact.create({ data: { companyId: third.id, fullName: 'C', phone: '+972500000707' } });
    expect((await resolver.resolvePhone({ phone: '+972500000707' }, reader({ roles: ['sales_manager'] }))).status).toBe('not_found');
  });

  it('a service account creates a task for a person, and it is not offered as an assignee', async () => {
    const account = await accounts.create(admin, { login: `agent-${randomUUID().slice(0, 8)}`, displayName: 'Synthetic agent' });
    const context = { getTenantId: () => tenantId };
    const tasks = new TasksService(db, context as never, audit as never, new HandoffsService(db, context as never, audit as never));
    const actor = reader({ id: account.id, login: account.login, displayName: account.displayName, principalType: 'service' });
    const task = await tasks.createTask({ title: 'Synthetic follow-up', assigneeId: admin.id, responsibleRoleCode: 'system_admin', nextAction: 'Call the customer back' }, actor);
    expect(task).toMatchObject({ creatorId: account.id, assigneeId: admin.id, status: 'open' });
    const event = await db.taskEvent.findFirstOrThrow({ where: { taskId: task.id, eventType: 'created' } });
    expect(event).toMatchObject({ actorType: 'system', actorId: account.id });
    expect((await tasks.listAssignees()).items.map((item) => item.id)).not.toContain(account.id);
    await db.handoff.deleteMany({ where: { tenantId } });
    await db.taskEvent.deleteMany({ where: { tenantId } });
    await db.task.deleteMany({ where: { tenantId } });
  });

  it('a draft the engine priced from cost shows no price to a service account; its own draft survives a restart', async () => {
    const context = { getTenantId: () => tenantId };
    const build = () => new QuotationsService(
      { registerQuotation: jest.fn() } as never, db, { getQuotationWorkspace: jest.fn() } as never, audit as never,
      // The real no-rule branch: without a markup rule the selling price is the cost.
      { getMinimumMarginPct: () => 10, getPricingForLine: async (cost: number) => PricingService.prototype.calculatePrice.call({}, cost, null, 10) } as never,
      { createAlert: jest.fn(), resolveByEntity: jest.fn() } as never, context as never,
      { createHandoff: jest.fn(), cancelPendingForEntity: jest.fn() } as never,
      { convertCross: jest.fn().mockResolvedValue(333.33), getRateForDate: jest.fn().mockResolvedValue('1') } as never,
      new VatService(db, context as never),
    );
    const quotations = build();
    const handler = (service: QuotationsService) => new OperationalApiController(
      {} as never, service, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never,
    );
    const person = { ...admin, roles: ['sales_manager'], permissions: ['quotation.read', 'quotation.manage', 'pricing.cost.read'] } as AuthUser;
    const product = await db.catalogProduct.create({ data: { tenantId, defaultName: 'Synthetic product', baseUomCode: 'pcs', costPrice: 333.33, costCurrencyCode: 'USD', lifecycleStatus: 'active', isActive: true } });

    const start = await quotations.createQuotation({ requesterCompanyName: 'Synthetic customer', currencyCode: 'USD', lines: [{ requestedText: 'First', quantity: 1, unitPrice: 50 }] } as never, person);
    const draft = await quotations.updateRevisionRows(start.quotation.id, {
      revisionId: start.currentRevision.revisionId, revisionNo: start.currentRevision.revisionNo, baseSnapshotHash: start.currentRevisionSnapshotHash,
      rows: [{ type: 'product', productId: product.id, requestedText: 'Priced by engine', quantity: 2, uom: 'pcs' }],
    }, person);
    // The premise: the sale price is the purchase price.
    expect(draft.currentRevision.lines[0]).toMatchObject({ pricingBasisSource: 'catalog_product' });
    expect(draft.currentRevision.lines[0]?.unitPrice).toContain('333.33');

    const agent = reader({ id: randomUUID(), login: 'agent-quotes', displayName: 'Agent', roles: ['service_agent'], permissions: ['quotation.read', 'quotation.manage'], principalType: 'service' });
    const seen = scrubServicePrincipalResponse(await handler(quotations).getQuotation(draft.quotation.id, agent));
    const text = JSON.stringify(seen);
    expect(text).not.toContain('333.33');
    expect(text).not.toContain('666.66');
    expect(seen.quotation.totalAmount).toBeNull();
    expect(seen.currentRevision.lines[0]).toMatchObject({ requestedText: 'Priced by engine', quantity: 2, unitPrice: null, lineTotal: null, costPrice: null });
    const listed = await handler(quotations).listQuotations(undefined, undefined, undefined, undefined, undefined, undefined, agent);
    expect(listed.items.find((item) => item.id === draft.quotation.id)?.totalAmount).toBeNull();

    const own = await quotations.createQuotation({ requesterCompanyName: 'Synthetic customer', currencyCode: 'USD', lines: [{ requestedText: 'Own', quantity: 1, unitPrice: 12.34 }] } as never, agent);
    const stored = await db.salesQuotation.findUniqueOrThrow({ where: { id: own.quotation.id } });
    expect(stored.createdByServiceUserId).toBe(agent.id);
    const restarted = build();
    const ownRead = await handler(restarted).getQuotation(own.quotation.id, agent);
    expect(JSON.stringify(ownRead)).toContain('12.34');
    const otherAgent = { ...agent, id: randomUUID() };
    const foreignRead = await handler(restarted).getQuotation(own.quotation.id, otherAgent);
    expect(JSON.stringify(foreignRead)).not.toContain('12.34');

    await db.salesQuotation.deleteMany({ where: { tenantId } });
    await db.catalogProduct.deleteMany({ where: { tenantId } });
  });

  it('the lookup uses the expression indexes', async () => {
    const plan = await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
      return tx.$queryRawUnsafe<Array<{ 'QUERY PLAN': string }>>(
        "EXPLAIN SELECT id FROM crm_contacts WHERE crm_phone_digits(phone) = '972500000101'",
      );
    });
    expect(plan.map((row) => row['QUERY PLAN']).join('\n')).toContain('crm_contacts_phone_digits_idx');
  });
});
