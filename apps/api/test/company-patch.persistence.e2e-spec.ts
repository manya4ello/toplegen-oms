import 'reflect-metadata';
import { INestApplication, UnauthorizedException } from '@nestjs/common';
import type { Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AuthGuard } from '../src/auth/auth.guard';
import { AuthService } from '../src/auth/auth.service';
import { PermissionsGuard } from '../src/auth/permissions.guard';
import type { AuthUser } from '../src/auth/auth.types';
import { RequestContextService } from '../src/common/request-context.service';
import { TenantContextService } from '../src/common/tenant-context.service';
import { IdempotencyService } from '../src/common/idempotency.service';
import { PrismaService } from '../src/database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../src/database/tenant-guard.proxy';
import { CompaniesController } from '../src/companies/companies.controller';
import { CompaniesService } from '../src/companies/companies.service';
import { PublicApiController } from '../src/public-api/public-api.controller';
import { AuditService } from '../src/users/audit.service';

const persistenceDescribe = process.env.COMPANY_PATCH_DATABASE_E2E === 'true'
  ? describe : describe.skip;
const runId = randomUUID();
const tenantId = randomUUID();
const otherTenantId = randomUUID();
const companyId = randomUUID();
const unassignedId = randomUUID();
const unassignedActorId = randomUUID();
const foreignId = randomUUID();
const hiddenId = randomUUID();
const portalIds = Array.from({ length: 5 }, () => randomUUID());
const actor: AuthUser = { id: randomUUID(), tenantId, login: 'company-patch@example.test',
  displayName: 'Company Patch Fixture', roles: ['director'],
  permissions: ['companies.read', 'companies.write', 'rfq.read', 'quotation.read',
    'sales_order.read', 'purchase_order.read', 'balances.read'] };
const fullInput = { legalName: 'Synthetic Company Ltd', displayName: 'Synthetic Company',
  countryCode: 'IL', taxId: 'SYNTHETIC-233', manager: 'Fixture manager', city: 'Haifa',
  notes: 'Initial note', roles: ['customer', 'supplier'], isActive: true,
  creditLimit: '1250', creditLimitCurrency: 'USD', defaultPaymentTerms: 'Net 30',
  defaultIncoterm: 'EXW' };

persistenceDescribe('BUG-233 actual guarded company HTTP/PostgreSQL contract', () => {
  let app: INestApplication<App>;
  let base: PrismaService;
  let prisma: PrismaService;
  let tenantContext: TenantContextService;
  let requestContext: RequestContextService;
  let companies: CompaniesService;
  const previousEnv = Object.fromEntries(['DATABASE_AUTO_CONNECT', 'DATABASE_BASELINE_SEED',
    'TENANT_GUARD_GLOBAL'].map(key => [key, process.env[key]]));
  const sqlSuffix = runId.replace(/-/g, '');
  const trigger = 'company_patch_fail_' + sqlSuffix;
  const sequence = 'company_patch_seen_' + sqlSuffix;

  async function scoped<T>(fn: () => Promise<T>): Promise<T> {
    return tenantContext.run(tenantId, async () => await fn());
  }
  async function snapshot() {
    return scoped(async () => ({
      company: await prisma.crmCompany.findFirstOrThrow({ where: { id: companyId },
        include: { roles: { orderBy: { roleType: 'asc' } }, contacts: true } }),
      memberships: await prisma.portalUserTenant.findMany({ where: { companyId },
        orderBy: { id: 'asc' } }),
      audit: await prisma.authAuditEvent.findMany({ where: { entityId: companyId },
        orderBy: { id: 'asc' } }),
    }));
  }
  function auth(token: string) { return { Authorization: 'Bearer ' + token }; }
  async function detail(token = 'writer') {
    return (await request(app.getHttpServer()).get('/companies/' + companyId + '/workspace')
      .set(auth(token)).expect(200)).body;
  }
  async function createApp() {
    companies = new CompaniesService(prisma, new AuditService(prisma, tenantContext, requestContext),
      tenantContext);
    const idempotency = new IdempotencyService(prisma);
    const real = new Map<Type<unknown>, unknown>([[PrismaService, prisma],
      [TenantContextService, tenantContext], [RequestContextService, requestContext],
      [CompaniesService, companies], [IdempotencyService, idempotency]]);
    const controllers = [CompaniesController, PublicApiController];
    for (const controller of controllers) {
      const tokens: Type<unknown>[] = Reflect.getMetadata('design:paramtypes', controller) ?? [];
      for (const token of tokens) if (!real.has(token)) real.set(token, {});
    }
    const module = await Test.createTestingModule({ controllers, providers: [
      AuthGuard, PermissionsGuard,
      ...Array.from(real, ([provide, useValue]) => ({ provide, useValue })),
      { provide: AuthService, useValue: {
        authenticateBearerToken: async (token: string) => {
          if (!['writer', 'reader', 'none', 'other', 'assigned', 'unassigned',
            'public', 'public-reduced'].includes(token))
            throw new UnauthorizedException('Invalid synthetic token');
          const user: AuthUser = { ...actor,
            tenantId: token === 'other' ? otherTenantId : tenantId,
            id: token === 'unassigned' ? unassignedActorId : actor.id,
            roles: ['assigned', 'unassigned', 'public-reduced'].includes(token)
              ? ['sales_manager'] : actor.roles,
            permissions: token === 'none' ? [] : token === 'reader' ? ['companies.read']
              : ['assigned', 'unassigned', 'public-reduced'].includes(token)
                ? ['companies.read', 'companies.write'] : actor.permissions };
          return { user, auth: { source: token.startsWith('public') ? 'api_token' : 'session',
            actorUserId: user.id } };
        },
      } },
    ] }).compile();
    const result = module.createNestApplication<App>();
    result.use((req: { headers: { authorization?: string } }, _res: unknown, next: () => void) => {
      const tid = req.headers.authorization === 'Bearer other' ? otherTenantId : tenantId;
      tenantContext.run(tid, () => requestContext.run({ requestId: randomUUID() }, next));
    });
    await scoped(async () => await result.init());
    return result;
  }

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) throw new Error('Dedicated disposable DATABASE_URL required');
    process.env.DATABASE_AUTO_CONNECT = 'true';
    process.env.DATABASE_BASELINE_SEED = 'false';
    process.env.TENANT_GUARD_GLOBAL = 'true';
    tenantContext = new TenantContextService();
    requestContext = new RequestContextService();
    base = new PrismaService(tenantContext);
    prisma = wrapPrismaServiceWithTenantGuard(base);
    await prisma.connectIfConfigured();
    await tenantContext.runUnscoped(async () => {
      await prisma.tenant.createMany({ data: [tenantId, otherTenantId].map(id => ({
        id, name: 'Company Patch Synthetic', slug: 'company-patch-' + id,
        isTestTenant: true, trialEndsAt: new Date(Date.now() + 86400000),
      })) });
      await prisma.authUser.create({ data: { id: actor.id, tenantId, login: actor.login,
        displayName: actor.displayName, rolesJson: actor.roles, permissionsJson: actor.permissions } });
      await prisma.authUser.create({ data: { id: unassignedActorId, tenantId,
        login: 'unassigned-' + runId + '@example.test', displayName: 'Unassigned Fixture',
        rolesJson: ['sales_manager'], permissionsJson: ['companies.read', 'companies.write'] } });
      for (const id of [companyId, unassignedId, foreignId, hiddenId]) {
        await prisma.crmCompany.create({ data: { id,
          tenantId: id === foreignId ? otherTenantId : tenantId,
          legalName: id === hiddenId ? 'E2E Synthetic Company' : fullInput.legalName,
          displayName: id === hiddenId ? 'E2E Synthetic Company' : fullInput.displayName,
          countryCode: fullInput.countryCode, taxId: fullInput.taxId,
          managerName: fullInput.manager, managerUserId: id === companyId ? actor.id : null,
          city: fullInput.city, notes: 'Haldor café fixture alias', creditLimit: '1250',
          creditLimitCurrency: 'USD', defaultPaymentTerms: 'Net 30', defaultIncoterm: 'EXW',
          bankAccountsJson: [{ bankName: 'Fixture bank', accountName: 'Fixture',
            currencyCode: 'USD', iban: 'SYNTHETIC' }],
          addressesJson: [{ addressType: 'billing', line1: 'Fixture road',
            city: 'Haifa', countryCode: 'IL' }],
          salesContextJson: { activeRfqs: 7, openQuotations: 8, openSalesOrders: 9 },
          procurementContextJson: { activePurchaseOrders: 10, supplierOffersPending: 11 },
          balancesJson: { receivables: '1200', payables: '340' },
          roles: { create: [{ roleType: 'customer' }, { roleType: 'supplier' }] },
          contacts: { create: { fullName: 'Fixture buyer', email: 'buyer@example.test',
            phone: '000', positionTitle: 'Buyer', isPrimary: true } },
        } });
      }
      for (const [index, id] of portalIds.entries()) {
        await prisma.portalUser.create({ data: { id, email: id + '@example.test',
          name: 'Synthetic Portal User' } });
        await prisma.portalUserTenant.create({ data: { portalUserId: id,
          tenantId: index === 4 ? otherTenantId : tenantId,
          companyId: index === 3 ? unassignedId : companyId,
          status: index === 0 || index >= 3 ? 'active' : index === 1 ? 'invited' : 'suspended',
        } });
      }
    });
    app = await createApp();
  }, 30000);

  afterAll(async () => {
    if (base) {
      await base.$executeRawUnsafe('DROP TRIGGER IF EXISTS "' + trigger + '" ON "crm_company_roles"');
      await base.$executeRawUnsafe('DROP FUNCTION IF EXISTS "' + trigger + '"()');
      await base.$executeRawUnsafe('DROP SEQUENCE IF EXISTS "' + sequence + '"');
    }
    if (prisma) await tenantContext.runUnscoped(async () => {
      const fixtureTenants = [tenantId, otherTenantId];
      await prisma.apiIdempotencyKey.deleteMany({ where: { tenantId: { in: fixtureTenants } } });
      await prisma.authAuditEvent.deleteMany({ where: { tenantId: { in: fixtureTenants } } });
      await prisma.portalUserTenant.deleteMany({ where: { tenantId: { in: fixtureTenants } } });
      await prisma.portalUser.deleteMany({ where: { id: { in: portalIds } } });
      await prisma.crmCompany.deleteMany({ where: { tenantId: { in: fixtureTenants } } });
      await prisma.authUser.deleteMany({ where: { tenantId: { in: fixtureTenants } } });
      await prisma.tenant.deleteMany({ where: { id: { in: fixtureTenants } } });
      expect(await prisma.crmCompany.count({ where: { tenantId: { in: fixtureTenants } } })).toBe(0);
      expect(await prisma.portalUserTenant.count({ where: { tenantId: { in: fixtureTenants } } })).toBe(0);
      expect(await prisma.authAuditEvent.count({ where: { tenantId: { in: fixtureTenants } } })).toBe(0);
    });
    if (app) await app.close();
    if (base) await base.$disconnect();
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }, 30000);

  it.each(['', '/api/v1'])('persists and atomically replaces company addresses via %s/companies', async prefix => {
    const path = prefix + '/companies';
    const token = auth(prefix ? 'public' : 'writer');
    const address = { addressType: 'billing', line1: '8 Example St', line2: 'Suite 2',
      city: 'Haifa', postalCode: '001204', countryCode: 'IL' };
    const key = randomUUID();
    const post = (addresses: unknown) => request(app.getHttpServer()).post(path).set(token)
      .set('Idempotency-Key', key).send({ ...fullInput, addresses });
    await post([{ ...address, postalCode: 1204 }]).expect(400).expect(({ body }) =>
      expect(body).toMatchObject({ code: 'COMPANY_ADDRESSES_INVALID', field: 'addresses[0].postalCode' }));
    const create = await post([{ ...address, countryCode: 'il' }]).expect(prefix ? 200 : 201);
    if (prefix) await post([]).expect(409);
    const id = create.body.company.id;
    expect(create.body.company.addresses).toEqual([address]);
    const stored = async () => (await scoped(() => prisma.crmCompany.findFirstOrThrow({ where: { id } }))).addressesJson;
    expect(await stored()).toEqual([address]);
    const patch = (body: object) => request(app.getHttpServer()).patch(path + '/' + id)
      .set(token).set('Idempotency-Key', randomUUID()).send(body);
    const second = { addressType: 'delivery', line1: '7 Example St', city: 'Eilat', countryCode: 'IL' };
    const revised = [{ ...address, line1: '12 Example St' }, second];
    await patch({ addresses: revised }).expect(200);
    await patch({ notes: 'Keep address list' }).expect(200);
    expect(await stored()).toEqual(revised);
    for (const addresses of [null, {}, [address, { ...second, line1: '' }], [{ ...address, zipcode: 'lost' }]]) {
      await patch({ addresses, notes: 'Must not save' }).expect(400).expect(({ body }) =>
        expect(body.code).toBe('COMPANY_ADDRESSES_INVALID'));
    }
    await request(app.getHttpServer()).get(path + '/' + id).set(token).expect(200).expect(({ body }) =>
      expect(body.company).toMatchObject({ notes: 'Keep address list', addresses: revised }));
    await patch({ addresses: [] }).expect(200);
    expect(await stored()).toEqual([]);
  });

  it('offers active coworkers and enforces tenant and assignment boundaries on company writes', async () => {
    const other = randomUUID();
    const disabled = randomUUID();
    const ai = randomUUID();
    const service = randomUUID();
    const portal = randomUUID();
    const legacyPortal = randomUUID();
    const excluded = [other, disabled, ai, service, portal, legacyPortal];
    await tenantContext.runUnscoped(async () => {
      await prisma.authUser.createMany({
        data: excluded.map((id) => ({
          id,
          tenantId: id === other ? otherTenantId : tenantId,
          login: id + '@example.test',
          displayName: 'Directory boundary',
          isActive: id !== disabled,
          principalType: id === ai ? 'ai' : id === service ? 'service' : 'human',
          portalRole: id === portal ? 'viewer' : null,
          rolesJson: id === legacyPortal ? ['customer_viewer'] : [],
        })),
      });
    });
    const server = app.getHttpServer();
    await request(server).get('/companies/manager-options').set(auth('reader')).expect(403);
    const hidden = await request(server)
      .get('/companies/manager-options?q=boundary')
      .set(auth('writer'))
      .expect(200);
    expect(hidden.body.items).toEqual([]);
    const own = await request(server).get('/companies/manager-options').set(auth('assigned')).expect(200);
    expect(own.body).toEqual({
      selfOnly: true,
      items: [{ id: actor.id, displayName: actor.displayName, position: null }],
    });
    const options = await request(server)
      .get('/companies/manager-options?q=unassigned')
      .set(auth('writer'))
      .expect(200);
    expect(options.body.items).toEqual([
      { id: unassignedActorId, displayName: 'Unassigned Fixture', position: null },
    ]);

    const created = await request(server)
      .post('/companies')
      .set(auth('assigned'))
      .send({ ...fullInput, managerUserId: null })
      .expect(201);
    const id = created.body.company.id;
    const path = '/companies/' + id;
    expect(created.body.company).toMatchObject({ managerUserId: actor.id, manager: actor.displayName });
    await request(server).get(path).set(auth('assigned')).expect(200);
    await request(server)
      .patch(path)
      .set(auth('unassigned'))
      .send({ managerUserId: unassignedActorId })
      .expect(404);
    await request(server)
      .patch(path)
      .set(auth('reader'))
      .send({ managerUserId: unassignedActorId })
      .expect(403);
    await request(server)
      .patch(path)
      .set(auth('assigned'))
      .send({ managerUserId: unassignedActorId })
      .expect(403);
    await request(server).patch(path).set(auth('assigned')).send({ managerUserId: null }).expect(403);
    for (const managerUserId of excluded) {
      await request(server).patch(path).set(auth('writer')).send({ managerUserId }).expect(400);
    }
    await request(server).get(path).set(auth('assigned')).expect(200);
    await request(server)
      .patch(path)
      .set(auth('writer'))
      .send({ managerUserId: unassignedActorId, manager: 'Untrusted display value' })
      .expect(200);
    const reassigned = await request(server).get(path).set(auth('unassigned')).expect(200);
    expect(reassigned.body.company).toMatchObject({
      managerUserId: unassignedActorId,
      manager: 'Unassigned Fixture',
    });
    await request(server).get(path).set(auth('assigned')).expect(404);
    await request(server).patch(path).set(auth('writer')).send({ managerUserId: null }).expect(200);
    await request(server).get(path).set(auth('unassigned')).expect(404);
    expect(
      await scoped(() =>
        prisma.crmCompany.findFirstOrThrow({
          where: { id },
          select: { managerUserId: true, managerName: true },
        }),
      ),
    ).toEqual({ managerUserId: null, managerName: '' });
  });

  it('preserves omitted fields, role rows and portal memberships through partial HTTP edits and cold reload', async () => {
    const before = await snapshot();
    const original = await detail();
    const notes = await request(app.getHttpServer()).patch('/companies/' + companyId)
      .set(auth('assigned')).send({ notes: ' Alias Haldor café ' }).expect(200);
    expect(notes.body).toEqual({ ...original, company: { ...original.company,
      notes: 'Alias Haldor café' }, salesContext: {}, procurementContext: {}, balances: {} });
    const changed = await snapshot();
    expect(changed.company).toEqual({ ...before.company, notes: 'Alias Haldor café',
      locallyModified: true, updatedAt: changed.company.updatedAt });
    expect(changed.memberships).toEqual(before.memberships);
    const display = await request(app.getHttpServer()).patch('/companies/' + companyId)
      .set(auth('writer')).send({ displayName: ' Synthetic renamed ' }).expect(200);
    expect(display.body.company).toEqual({ ...original.company, notes: 'Alias Haldor café',
      displayName: 'Synthetic renamed' });
    await app.close();
    app = await createApp();
    expect(await detail()).toEqual(display.body);
    expect((await snapshot()).company.roles).toEqual(before.company.roles);
  });

  it('keeps both supplied fields through concurrent guarded HTTP/PostgreSQL partial patches', async () => {
    await Promise.all([
      request(app.getHttpServer()).patch('/companies/' + companyId).set(auth('writer'))
        .send({ notes: 'Haldor café overlap alias' }).expect(200),
      request(app.getHttpServer()).patch('/companies/' + companyId).set(auth('writer'))
        .send({ displayName: 'Synthetic overlap display' }).expect(200),
    ]);
    const stored = await snapshot();
    expect(stored.company).toMatchObject({ notes: 'Haldor café overlap alias',
      displayName: 'Synthetic overlap display' });
    expect((await detail()).company).toMatchObject({ notes: 'Haldor café overlap alias',
      displayName: 'Synthetic overlap display' });
  });
  it('normalizes alias search and preserves tenant, role, assignment and E2E predicates', async () => {
    const search = await request(app.getHttpServer()).get('/companies?q=HALDOR%20CAFE&roles=supplier')
      .set(auth('assigned')).expect(200);
    expect(search.body.items.map((item: { id: string }) => item.id)).toEqual([companyId]);
    const denied = await request(app.getHttpServer()).get('/companies?q=HALDOR%20CAFE&roles=supplier')
      .set(auth('unassigned')).expect(200);
    expect(denied.body.items).toEqual([]);
    const wrongRole = await request(app.getHttpServer()).get('/companies?q=HALDOR%20CAFE&roles=dealer')
      .set(auth('writer')).expect(200);
    expect(wrongRole.body.items).toEqual([]);
    const foreign = await request(app.getHttpServer()).get('/companies?q=HALDOR%20CAFE')
      .set(auth('other')).expect(200);
    expect(foreign.body.items.map((item: { id: string }) => item.id)).toEqual([foreignId]);
  });

  it('rejects invalid and mixed updates without database, cache, membership or audit changes', async () => {
    for (const input of [[], {}, { communicationLanguage: 'only-extra' }, { notes: null },
      { roles: ['customer', 3] }, { roles: [] }, { isActive: 'false' },
      { legalName: ' ', displayName: ' ' }, { creditLimit: 'Infinity' },
      { ...fullInput, notes: 'Must not land', creditLimit: '-1' },
      { notes: 'Must not land', creditLimit: '' },
      { notes: 'Must not land', creditLimit: '  ' }]) {
      const before = await snapshot();
      const cached = await detail();
      await request(app.getHttpServer()).patch('/companies/' + companyId)
        .set(auth('writer')).send(input).expect(400);
      expect(await snapshot()).toEqual(before);
      expect(await detail()).toEqual(cached);
    }
  });

  it('rolls back a real PostgreSQL failure witnessed after the company write, including roles and portal statuses', async () => {
    // Only a synthetic company trips this trigger. nextval survives rollback, proving
    // the role INSERT observed the new company notes before PostgreSQL raised.
    const before = await snapshot();
    const cached = await detail();
    await base.$executeRawUnsafe('CREATE SEQUENCE "' + sequence + '" MINVALUE 0 START 0');
    await base.$executeRawUnsafe('CREATE FUNCTION "' + trigger + '"() RETURNS trigger AS $$ BEGIN ' +
      "IF NEW.\"companyId\" = '" + companyId + "'::uuid THEN " +
      "IF (SELECT notes FROM crm_companies WHERE id = NEW.\"companyId\") = 'Rollback sentinel' THEN " +
      "PERFORM nextval('" + sequence + "'); END IF; " +
      "RAISE EXCEPTION 'Synthetic role persistence failure'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql");
    await base.$executeRawUnsafe('CREATE TRIGGER "' + trigger + '" BEFORE INSERT ON crm_company_roles ' +
      'FOR EACH ROW EXECUTE FUNCTION "' + trigger + '"()');
    try {
      await request(app.getHttpServer()).patch('/companies/' + companyId)
        .set(auth('writer')).send({ ...fullInput, notes: 'Rollback sentinel', roles: ['supplier'] })
        .expect(500);
      const seen = await base.$queryRawUnsafe<Array<{ is_called: boolean }>>(
        'SELECT is_called FROM "' + sequence + '"');
      expect(seen[0].is_called).toBe(true);
      expect(await snapshot()).toEqual(before);
      expect(await detail()).toEqual(cached);
    } finally {
      await base.$executeRawUnsafe('DROP TRIGGER IF EXISTS "' + trigger + '" ON crm_company_roles');
      await base.$executeRawUnsafe('DROP FUNCTION IF EXISTS "' + trigger + '"()');
      await base.$executeRawUnsafe('DROP SEQUENCE IF EXISTS "' + sequence + '"');
    }
  });

  it('keeps real authentication, permissions, restricted assignment and tenant detail/write guards', async () => {
    const before = await snapshot();
    await request(app.getHttpServer()).get('/companies/' + companyId + '/workspace').expect(401);
    for (const token of ['none', 'unassigned', 'other']) {
      const status = token === 'none' ? 403 : 404;
      for (const path of ['/companies/' + companyId, '/companies/' + companyId + '/workspace',
        '/api/v1/companies/' + companyId])
        await request(app.getHttpServer()).get(path).set(auth(token)).expect(status);
      await request(app.getHttpServer()).patch('/companies/' + companyId)
        .set(auth(token)).send(fullInput).expect(status);
      await request(app.getHttpServer()).patch('/api/v1/companies/' + companyId)
        .set(auth(token)).set('Idempotency-Key', 'denied-' + token).send({ notes: 'Denied' })
        .expect(status);
    }
    await request(app.getHttpServer()).patch('/companies/' + companyId)
      .set(auth('reader')).send({ notes: 'Denied' }).expect(403);
    await request(app.getHttpServer()).get('/companies/' + randomUUID()).set(auth('writer')).expect(404);
    const alias = (await request(app.getHttpServer()).get('/companies/' + companyId)
      .set(auth('reader')).expect(200)).body;
    const workspace = await request(app.getHttpServer()).get('/companies/' + companyId + '/workspace')
      .set(auth('reader')).expect(200);
    expect(alias).toEqual(workspace.body);
    expect(alias).toMatchObject({ salesContext: {}, procurementContext: {}, balances: {} });
    expect((await detail()).balances).toEqual({ receivables: '1200', payables: '340' });
    expect(await snapshot()).toEqual(before);
  });

  it('preserves stored public receipts under reduced permissions, ignores current assignment and never refetches or mutates replay', async () => {
    const body = { notes: ' Historical receipt note ' };
    const first = await request(app.getHttpServer()).patch('/api/v1/companies/' + companyId)
      .set(auth('public')).set('Idempotency-Key', 'history-' + runId).send(body).expect(200);
    expect(first.body.balances).toEqual({ receivables: '1200', payables: '340' });
    await request(app.getHttpServer()).patch('/companies/' + companyId)
      .set(auth('writer')).send({ notes: 'Later committed edit' }).expect(200);
    await scoped(async () => await prisma.crmCompany.update({
      where: { id: companyId }, data: { managerUserId: null },
    }));
    await scoped(async () => await companies.reloadFromPrisma());
    const before = await snapshot();
    const read = jest.spyOn(companies, 'getCompanyWorkspace');
    const write = jest.spyOn(companies, 'updateCompany');
    try {
      const replay = await request(app.getHttpServer()).patch('/api/v1/companies/' + companyId)
        .set(auth('public-reduced')).set('Idempotency-Key', 'history-' + runId).send(body).expect(200);
      expect(replay.body).toEqual({ ...first.body, salesContext: {}, procurementContext: {},
        balances: {}, idempotentReplay: true });
      expect(read).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();
      await request(app.getHttpServer()).patch('/api/v1/companies/' + companyId)
        .set(auth('public-reduced')).set('Idempotency-Key', 'history-' + runId)
        .send({ notes: 'Historical receipt note' }).expect(409);
      expect(await snapshot()).toEqual(before);
    } finally { read.mockRestore(); write.mockRestore(); }
  });

  it('retains POST name mirroring, full-form extras, explicit clearing and committed customer suspension', async () => {
    const created = await request(app.getHttpServer()).post('/api/v1/companies')
      .set(auth('public')).set('Idempotency-Key', 'create-' + runId)
      .send({ displayName: ' Synthetic POST fixture ', roles: [' Supplier '] }).expect(200);
    expect(created.body.company).toMatchObject({ legalName: 'Synthetic POST fixture',
      displayName: 'Synthetic POST fixture', roles: ['supplier'], isActive: true });
    const before = await snapshot();
    await request(app.getHttpServer()).patch('/companies/' + companyId)
      .set(auth('writer')).send({ ...fullInput, legalName: ' ', displayName: 'Full form fixture',
        communicationLanguage: 'ignored-extra', notes: ' ', isActive: false, creditLimit: null,
        creditLimitCurrency: null, defaultPaymentTerms: null, defaultIncoterm: null,
        roles: [' Supplier '] }).expect(200);
    const after = await snapshot();
    expect(after.company).toMatchObject({ legalName: 'Full form fixture',
      displayName: 'Full form fixture', notes: '', isActive: false, creditLimit: null,
      creditLimitCurrency: null, defaultPaymentTerms: null, defaultIncoterm: null });
    expect(after.company.roles.map(role => role.roleType)).toEqual(['supplier']);
    expect(after.memberships.map(member => member.status)).toEqual(before.memberships.map(() => 'suspended'));
    const other = await tenantContext.runUnscoped(async () => await prisma.portalUserTenant.findMany({
      where: { portalUserId: { in: portalIds.slice(3) } }, orderBy: { portalUserId: 'asc' },
    }));
    expect(other.map(member => member.status)).toEqual(['active', 'active']);
    await app.close();
    app = await createApp();
    expect((await detail()).company).toMatchObject({ displayName: 'Full form fixture',
      notes: '', isActive: false, roles: ['supplier'], creditLimit: null });
  });
});
