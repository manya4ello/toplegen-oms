import { DirectTradeDraftService } from './direct-trade-draft.service';
import { DirectTradeSourceMailService } from './direct-trade-source-mail';
import { EmailConnectorAccessService } from '../email/email-connector-access.service';
import { createHash, randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import http from 'supertest';
import { AuthGuard } from '../auth/auth.guard';
import { AuthService } from '../auth/auth.service';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequestContextService } from '../common/request-context.service';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { TenantContextService } from '../common/tenant-context.service';
import { OperationalApiController } from '../public-api/operational-api.controller';
import { ProcurementController } from './procurement.controller';
import { EmailConnectorProvider } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { IdempotencyService } from '../common/idempotency.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { DirectTradeRecordService } from './direct-trade-record.service';
import { normalizeDirectTradeDetails } from './direct-trade-details';
import type { DirectTradeSourceMail } from './direct-trade-source-mail';

const database = process.env.TEST_POSTGRES_URL;
const describePg = database ? describe : describe.skip;

function employee(tenantId: string): AuthUser {
  const id = randomUUID();
  return { id, tenantId, login: `trd-mail-${id}@example.test`, displayName: 'Synthetic trade mail staff', roles: ['purchaser'],
    permissions: ['inbox.read', 'purchase_order.read', 'purchase_order.write'] };
}

jest.setTimeout(60_000);
describePg('direct trade source mail PostgreSQL contract', () => {
  const tenantId = randomUUID();
  const foreignTenantId = randomUUID();
  const owner = employee(tenantId);
  const coworker = employee(tenantId);
  const outsider = employee(foreignTenantId);
  const supplierId = randomUUID();
  const context = { getTenantId: () => tenantId } as never;
  let db: PrismaService;
  let service: DirectTradeRecordService;
  const previousUrl = process.env.DATABASE_URL;
  const previousConnect = process.env.DATABASE_AUTO_CONNECT;

  beforeAll(async () => {
    process.env.DATABASE_URL = database;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    db = new PrismaService(context);
    await db.connectIfConfigured();
    // This second context is used only to seed a foreign tenant in the disposable database.
    const foreignContext = { getTenantId: () => foreignTenantId } as never;
    const foreign = new PrismaService(foreignContext);
    await foreign.connectIfConfigured();
    try {
      for (const [client, organization, users] of [[db, tenantId, [owner, coworker]], [foreign, foreignTenantId, [outsider]]] as const) {
        await client.tenant.create({ data: { id: organization, name: 'Synthetic source-mail organization',
          slug: `trd-mail-${organization}`, defaultCurrency: 'USD', trialEndsAt: new Date('2030-01-01'), isTestTenant: true } });
        for (const user of users) await client.authUser.create({ data: {
          id: user.id, tenantId: organization, login: user.login, displayName: user.displayName,
          rolesJson: user.roles, permissionsJson: user.permissions,
        } });
      }
    } finally { await foreign.$disconnect(); }
    await db.crmCompany.create({ data: { id: supplierId, tenantId, legalName: 'Synthetic Source Goods', displayName: 'Synthetic Source Goods', roles: { create: { roleType: 'supplier' } } } });
    const audit = new AuditService(db, context, { get: () => null } as never);
    service = new DirectTradeRecordService(db, context, audit, new IdempotencyService(db));
  });

  afterAll(async () => {
    if (db) await db.$disconnect();
    if (previousUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = previousUrl;
    if (previousConnect === undefined) delete process.env.DATABASE_AUTO_CONNECT; else process.env.DATABASE_AUTO_CONNECT = previousConnect;
  });

  const body = () => ({ mode: 'direct_active' as const, supplierCompanyId: supplierId, purchaseReference: `SYN-${randomUUID()}`,
    purchaseCurrencyCode: 'USD', notes: 'Unchanged operator notes', lines: [{ description: 'Synthetic item', quantity: 1, uom: 'pcs' }] });

  async function mailbox(provider: EmailConnectorProvider, address: string, actor: AuthUser = owner) {
    return db.emailConnector.create({ data: { tenantId, provider, providerMailboxId: randomUUID(), canonicalEmail: address,
      ownership: 'PERSONAL', personalOwnerUserId: actor.id, lifecycle: 'ACTIVE' } });
  }

  async function arrived(connectorId: string, externalMessageId: string, actor: AuthUser = owner, client = db) {
    const thread = await client.salesIntakeThread.create({ data: {
      tenantId: actor.tenantId, sourceType: 'email', status: 'new', ownerUserId: actor.id,
      externalThreadRef: externalMessageId, subject: 'Synthetic source email',
    } });
    const message = await client.salesIntakeMessage.create({ data: {
      threadId: thread.id, channel: 'email', connectorId, externalMessageId,
      externalUpdateId: externalMessageId, direction: 'inbound', bodyText: 'Synthetic source', receivedAt: new Date(),
    } });
    return { thread, message };
  }

  it('preserves legacy internal UUIDs, link audit and idempotent lookup with current access', async () => {
    const connector = await mailbox('GOOGLE', 'owner-legacy@example.test');
    const { thread, message } = await arrived(connector.id, '19bfcffc066ea211');
    const input = { ...body(), sourceMessageId: message.id };
    const key = randomUUID();
    const created = await service.create(input, owner, key);
    const visual = { kind: 'inbox', threadId: thread.id, messageId: message.id, inboxHref: `/app/inbox/${thread.id}` };
    expect(created).toMatchObject({ sourceThreadId: thread.id, sourceMessageId: message.id, sourceMail: visual, notes: input.notes });
    expect(await service.findCreateOutcome(input, owner, key)).toMatchObject({ id: created.id, sourceMail: visual });
    expect(await service.get(created.id, coworker)).toMatchObject({ sourceThreadId: null, sourceMessageId: null, sourceMail: null });
    expect(await service.get(created.id, { ...owner, principalType: 'service' })).toMatchObject({ sourceMail: null });
    const page = await service.listPage(created.recordNo, undefined, false, undefined, 25, 0, undefined, coworker);
    expect(page.items[0]).toMatchObject({ sourceThreadId: null, sourceMessageId: null });
    expect(await db.communicationMessageLink.count({ where: { tenantId, entityId: created.id, threadId: thread.id, messageId: message.id, role: 'source' } })).toBe(1);
    await expect(service.create({ ...body(), sourceMail: { kind: 'inbox', messageId: message.id } }, coworker, randomUUID())).rejects.toMatchObject({ response: { code: 'DIRECT_TRADE_SOURCE_MAIL_NOT_FOUND' } });
  });

  it('keeps qualified opaque Gmail evidence and resolves a late import only in the exact authorized mailbox', async () => {
    const externalId = '18ba9dd789aa120d';
    const sourceMail = { kind: 'provider', provider: 'gmail', mailbox: 'mail-late@example.test', externalId } as const;
    const record = await service.create({ ...body(), sourceMail }, owner, randomUUID());
    expect(record.sourceMail).toEqual(sourceMail);
    expect((await service.get(record.id, coworker)).sourceMail).toBeNull();
    const wrong = await mailbox('GOOGLE', 'wrong-mailbox@example.test');
    await arrived(wrong.id, externalId);
    expect((await service.get(record.id, owner)).sourceMail).toEqual(sourceMail);
    const right = await mailbox('GOOGLE', sourceMail.mailbox);
    const { thread, message } = await arrived(right.id, externalId);
    expect((await service.get(record.id, owner)).sourceMail).toEqual({ ...sourceMail, threadId: thread.id, messageId: message.id, inboxHref: `/app/inbox/${thread.id}` });
    expect((await service.get(record.id, { ...owner, permissions: ['purchase_order.read'] })).sourceMail).toEqual(sourceMail);
    expect((await service.get(record.id, coworker)).sourceMail).toBeNull();
  });

  it('pages identical subjects and senders across the fiftieth authorized item', async () => {
    const sameSubject = `Paging ${randomUUID()}`;
    const ids = Array.from({ length: 51 }, () => randomUUID()).sort();
    const messageIds = Array.from({ length: 51 }, () => randomUUID()).sort();
    const box = await mailbox('GOOGLE', `pages-${randomUUID()}@example.test`);
    await db.salesIntakeThread.createMany({ data: ids.map(id => ({ id, tenantId, sourceType: 'email', status: 'new',
      ownerUserId: owner.id, subject: sameSubject, senderText: 'Same sender' })) });
    await db.salesIntakeMessage.createMany({ data: messageIds.map(id => ({ id, threadId: ids[0]!, channel: 'email',
      connectorId: box.id, direction: 'incoming', senderText: 'Same sender', bodyText: 'Same source', receivedAt: new Date() })) });
    for (const [kind, expected] of [['thread', ids], ['message', messageIds]] as const) {
      const first = await service.sourceMailOptions(owner, kind, sameSubject);
      expect(first.items.map(r => r.value)).toEqual(expected.slice(0, 50));
      const last = await service.sourceMailOptions(owner, kind, sameSubject, undefined, first.nextCursor!);
      expect(last.items.map(r => r.value)).toEqual([expected[50]]);
      expect(last.nextCursor).toBeNull();
    }
  });

  it('does not disclose an existing protected mailbox and rejects cross-tenant or mismatched internal IDs', async () => {
    const externalId = '18ac0a0987654321';
    const protectedMailbox = await mailbox('GOOGLE', 'protected@example.test');
    const protectedMessage = await arrived(protectedMailbox.id, externalId);
    const foreign = new PrismaService({ getTenantId: () => foreignTenantId } as never);
    await foreign.connectIfConfigured();
    try {
      const foreignEntry = await arrived(randomUUID(), externalId, outsider, foreign);
      for (const [kind, id] of [['thread', protectedMessage.thread.id], ['message', protectedMessage.message.id]] as const) {
        const found = await service.sourceMailOptions(owner, kind, 'thetic sour');
        expect(found.items.map(item => item.value)).toContain(id);
        expect(found.items.map(item => item.value)).not.toContain(kind === 'thread' ? foreignEntry.thread.id : foreignEntry.message.id);
        expect((await service.sourceMailOptions(coworker, kind, 'thetic sour')).items.map(item => item.value)).not.toContain(id);
      }
      const scoped = await service.sourceMailOptions(owner, 'message', '', protectedMessage.thread.id);
      expect(scoped.items.map(item => item.value)).toEqual([protectedMessage.message.id]);
      const typed = { kind: 'provider', provider: 'gmail', mailbox: 'protected@example.test', externalId } as const;
      const opaque = await service.create({ ...body(), sourceMail: typed }, coworker, randomUUID());
      expect(opaque.sourceMail).toEqual(typed);
      for (const sourceMail of [
        { kind: 'inbox', messageId: foreignEntry.message.id },
        { kind: 'inbox', messageId: protectedMessage.message.id, threadId: foreignEntry.thread.id },
      ] satisfies DirectTradeSourceMail[]) {
        const input = body();
        await expect(service.create({ ...input, sourceMail }, owner, randomUUID())).rejects.toMatchObject({ response: { code: 'DIRECT_TRADE_SOURCE_MAIL_NOT_FOUND' } });
        expect(await db.procDirectTradeRecord.count({ where: { tenantId, purchaseReference: input.purchaseReference } })).toBe(0);
      }
    } finally { await foreign.$disconnect(); }
  });

  it('opens Microsoft Graph and full/short IMAP provider identities with exact case and mailbox scope', async () => {
    const microsoft = await mailbox('MICROSOFT', 'shared-graph@example.test');
    const graphId = 'AAMkAGI2T__i2_90mAzZYkRklFZujQ1c+Vh5M0-I7jMfsZl4NDL0eA==';
    const ms = await arrived(microsoft.id, graphId);
    const record = await service.create({ ...body(), sourceMail: { kind: 'provider', provider: 'microsoft', mailbox: microsoft.canonicalEmail, externalId: graphId } }, owner, randomUUID());
    expect(record.sourceMail).toMatchObject({ inboxHref: `/app/inbox/${ms.thread.id}`, externalId: graphId });
    const imap = await mailbox('SMTP_IMAP', 'imap-entry@example.test');
    const short = 'INBOX:4294967295:76';
    const full = `imap:${imap.id}:${short}`;
    const imapArrival = await arrived(imap.id, full);
    for (const externalId of [short, full]) {
      const saved = await service.create({ ...body(), sourceMail: { kind: 'provider', provider: 'imap', mailbox: imap.canonicalEmail, externalId } }, owner, randomUUID());
      expect(saved.sourceMail).toMatchObject({ inboxHref: `/app/inbox/${imapArrival.thread.id}`, externalId });
    }
  });

  it('binds provider evidence atomically on add, replaying after refresh while protecting notes and requiring a fresh version', async () => {
    const connector = await mailbox('GOOGLE', 'bound-source@example.test');
    const externalId = '180091bbab931213';
    const { thread } = await arrived(connector.id, externalId);
    const record = await service.create(body(), owner, randomUUID());
    const command = { sourceMail: { kind: 'provider', provider: 'gmail', mailbox: connector.canonicalEmail, externalId } as const, expectedUpdatedAt: record.updatedAt };
    const key = randomUUID();
    const [first, replayed] = await Promise.all([service.addSourceMail(record.id, command, owner, key), service.addSourceMail(record.id, command, owner, key)]);
    expect(first.sourceMail).toMatchObject({ inboxHref: `/app/inbox/${thread.id}` });
    expect(first.notes).toBe(record.notes);
    expect(replayed).toEqual(first);
    await expect(service.addSourceMail(record.id, { ...command, sourceMail: { ...command.sourceMail, externalId: '180091bbab931214' } }, owner, key)).rejects.toMatchObject({ response: { code: 'DIRECT_TRADE_OPERATION_CONFLICT' } });
    await expect(service.addSourceMail(record.id, { ...command, expectedUpdatedAt: '2026-12-02T12:00:00.000Z' }, owner, randomUUID())).rejects.toMatchObject({ response: { code: 'DIRECT_TRADE_CHANGED' } });
    const saved = await db.authAuditEvent.findMany({ where: { tenantId, entityId: record.id, action: 'procurement.direct_trade_source_mail_added' } });
    expect(saved).toHaveLength(1);
    expect(JSON.stringify(saved[0]!.detailJson)).not.toContain(externalId);
    expect(JSON.stringify(saved[0]!.detailJson)).not.toContain(connector.canonicalEmail);
    expect((await service.get(record.id, { ...owner, permissions: ['purchase_order.read'] })).sourceMail).toBeNull();
    expect((await service.get(record.id, coworker)).sourceMail).toBeNull();
  });

  it('replays completed pre-change details, void and restore receipts with current mailbox access', async () => {
    const connector = await db.emailConnector.create({ data: { tenantId, provider: 'GOOGLE', providerMailboxId: randomUUID(),
      canonicalEmail: 'legacy-receipts@example.test', ownership: 'ORGANIZATION', lifecycle: 'ACTIVE' } });
    const grant = await db.emailConnectorGrant.create({ data: { tenantId, connectorId: connector.id, userId: owner.id, canRead: true } });
    const { thread, message } = await arrived(connector.id, '1cbe000012312312');
    const record = await service.create({ ...body(), sourceMessageId: message.id }, owner, randomUUID());
    const { sourceMail: _mail, ...legacy } = record;
    const request = { expectedUpdatedAt: record.updatedAt, reason: 'Synthetic details correction', details: { notes: 'Original corrected notes' } };
    const reason = 'Synthetic archived status change';
    const details = { ...legacy, notes: request.details.notes, updatedAt: '2025-12-02T09:00:00.000Z' };
    const voided = { ...legacy, status: 'voided', voidReason: reason, voidedAt: '2025-12-02T09:10:00.000Z', updatedAt: '2025-12-02T09:10:00.000Z' };
    const restored = { ...legacy, updatedAt: '2025-12-02T09:20:00.000Z' };
    const store = new IdempotencyService(db);
    const specs = [
      { path: `/direct-trade-records/${record.id}/details`, command: normalizeDirectTradeDetails(request), snapshot: details,
        replay: (who: AuthUser, key: string) => service.updateDetails(record.id, request, who, key) },
      { path: '/direct-trade-records/void', command: { recordId: record.id, reason }, snapshot: voided,
        replay: (who: AuthUser, key: string) => service.void(record.id, { reason }, who, key) },
      { path: '/direct-trade-records/restore', command: { recordId: record.id, reason }, snapshot: restored,
        replay: (who: AuthUser, key: string) => service.restore(record.id, { reason }, who, key) },
    ].map(spec => ({ ...spec, key: randomUUID() }));
    for (const spec of specs) {
      // Reproduce the predecessor wire shape using the real completed idempotency ledger.
      await store.run({ tenantId, userId: owner.id, key: spec.key, method: 'PATCH', path: spec.path, requestBody: spec.command }, async () => spec.snapshot);
      expect(await spec.replay(owner, spec.key)).toEqual(spec.snapshot);
      expect(await spec.replay({ ...owner, permissions: ['purchase_order.write'] }, spec.key))
        .toEqual({ ...spec.snapshot, sourceThreadId: null, sourceMessageId: null });
    }
    await db.emailConnectorGrant.update({ where: { id: grant.id }, data: { isActive: false } });
    for (const spec of specs) expect(await spec.replay(owner, spec.key)).toEqual({ ...spec.snapshot, sourceThreadId: null, sourceMessageId: null });
    expect(await service.get(record.id, owner)).toMatchObject({ sourceMail: null, notes: record.notes, updatedAt: record.updatedAt });
    const persisted = await db.apiIdempotencyKey.findMany({ where: { tenantId, userId: owner.id, keyHash: { in: specs.map(spec => createHash('sha256').update(spec.key, 'utf8').digest('hex')) } } });
    expect(persisted).toHaveLength(3);
    for (const entry of persisted) expect(entry.responseJson).toMatchObject({ sourceThreadId: thread.id, sourceMessageId: message.id });
    expect(await db.authAuditEvent.count({ where: { tenantId, entityId: record.id } })).toBe(1);
  });

  it('retains opaque shared-mailbox literals for the recorder until there is a unique readable match', async () => {
    const externalId = '1AEE000012312312';
    const address = 'orders&returns+archive@example.test';
    const connector = await db.emailConnector.create({ data: { tenantId, provider: 'GOOGLE', providerMailboxId: randomUUID(), canonicalEmail: address,
      ownership: 'ORGANIZATION', lifecycle: 'ACTIVE' } });
    const [grant] = await Promise.all([owner, coworker].map(actor => db.emailConnectorGrant.create({
      data: { tenantId, connectorId: connector.id, userId: actor.id, canRead: true },
    })));
    const original = { kind: 'provider', provider: 'gmail', mailbox: ` ${address.toUpperCase()} `, externalId } as const;
    const stored = { ...original, mailbox: address, externalId: externalId.toLowerCase() };
    const record = await service.create({ ...body(), sourceMail: original }, owner, randomUUID());
    expect(record.sourceMail).toEqual(stored);
    expect((await service.get(record.id, coworker)).sourceMail).toBeNull();
    const { thread } = await arrived(connector.id, stored.externalId);
    expect((await service.get(record.id, coworker)).sourceMail).toMatchObject({ ...stored, inboxHref: `/app/inbox/${thread.id}` });
    await arrived(connector.id, stored.externalId);
    expect((await service.get(record.id, owner)).sourceMail).toEqual(stored);
    expect((await service.get(record.id, coworker)).sourceMail).toBeNull();
    await db.emailConnectorGrant.update({ where: { id: grant!.id }, data: { isActive: false } });
    expect((await service.get(record.id, owner)).sourceMail).toBeNull();
  });

  it('preserves detail and list privacy across shared mailbox grant revocation and unrelated messages in the thread', async () => {
    const address = 'organization-grant@example.test';
    const connector = await db.emailConnector.create({ data: { tenantId, provider: 'GOOGLE', providerMailboxId: randomUUID(), canonicalEmail: address,
      ownership: 'ORGANIZATION', lifecycle: 'ACTIVE' } });
    const grant = await db.emailConnectorGrant.create({ data: { tenantId, connectorId: connector.id, userId: owner.id, canRead: true } });
    const { thread, message } = await arrived(connector.id, '1bbe000012312312');
    const protectedConnector = await mailbox('GOOGLE', 'other-message@example.test', coworker);
    const protectedMessage = await db.salesIntakeMessage.create({ data: { threadId: thread.id, channel: 'email', connectorId: protectedConnector.id,
      externalMessageId: '1bbe000012312313', direction: 'inbound', bodyText: 'Synthetic unrelated message', receivedAt: new Date(Date.now() + 30_000) } });
    await expect(service.create({ ...body(), sourceMessageId: protectedMessage.id }, owner, randomUUID())).rejects.toMatchObject({ response: { code: 'DIRECT_TRADE_SOURCE_MAIL_NOT_FOUND' } });
    const record = await service.create({ ...body(), sourceMessageId: message.id }, owner, randomUUID());
    const threadOnly = await service.create({ ...body(), sourceThreadId: thread.id }, owner, randomUUID());
    const list = async (recordNo: string) => (await service.listPage(recordNo, undefined, false, undefined, 10, 0, undefined, owner)).items[0];
    expect(await list(record.recordNo)).toMatchObject({ sourceThreadId: thread.id, sourceMessageId: message.id });
    // A legacy direct-trade reference could point at a different connector within a readable thread.
    await db.procDirectTradeRecord.update({ where: { id: record.id }, data: { sourceMessageId: protectedMessage.id } });
    expect(await list(record.recordNo)).toMatchObject({ sourceThreadId: null, sourceMessageId: null });
    expect(await service.get(record.id, owner)).toMatchObject({ sourceThreadId: null, sourceMessageId: null, sourceMail: null });
    expect(await list(threadOnly.recordNo)).toMatchObject({ sourceThreadId: thread.id, sourceMessageId: null });
    expect(await service.get(threadOnly.id, owner)).toMatchObject({ sourceMail: { threadId: thread.id } });
    await db.emailConnectorGrant.update({ where: { id: grant.id }, data: { isActive: false } });
    expect(await list(threadOnly.recordNo)).toMatchObject({ sourceThreadId: null, sourceMessageId: null });
    expect(await service.get(threadOnly.id, owner)).toMatchObject({ sourceMail: null });
  });

  it('serves the source through authenticated native and public HTTP while denying service principals', async () => {
    const connector = await mailbox('GOOGLE', 'http-source@example.test');
    const externalId = '1990901234a91213';
    const { thread, message } = await arrived(connector.id, externalId);
    const requestContext = new RequestContextService();
    const authTenant = new TenantContextService();
    const audit = new AuditService(db, context, requestContext);
    const profile = new DeploymentProfileService({ NODE_ENV: 'test', DEPLOYMENT_PROFILE: 'legacy_saas' });
    const auth = new AuthService(db, audit, {} as never, authTenant, {} as never, {} as never, undefined, profile);
    async function token(user: AuthUser, principalType: 'human' | 'service') {
      if (principalType === 'service') await db.authUser.create({ data: {
        tenantId, id: user.id, login: user.login, displayName: user.displayName,
        rolesJson: ['service_agent'], permissionsJson: user.permissions, principalType,
      } });
      const pat = 'tpl_pat_' + randomUUID().replaceAll('-', '');
      await db.apiToken.create({ data: { tenantId, userId: user.id, name: 'Synthetic source mail HTTP',
        tokenHash: createHash('sha256').update(pat).digest('hex'), prefix: pat.slice(0, 16), expiresAt: new Date(Date.now() + 60_000) } });
      return pat;
    }
    const staff = await token(owner, 'human');
    const unrelated = await token(coworker, 'human');
    const agent = await token(employee(tenantId), 'service');
    const controllers = [ProcurementController, OperationalApiController];
    const dependencies = new Set(controllers.flatMap(controller => Reflect.getMetadata('design:paramtypes', controller) as Function[]));
    dependencies.delete(DirectTradeRecordService);
    const test = await Test.createTestingModule({ controllers, providers: [
      ...[...dependencies].map(provide => ({ provide, useValue: {} })),
      { provide: DirectTradeDraftService, useValue: new DirectTradeDraftService(db, context, service,
        new DirectTradeSourceMailService(db, new EmailConnectorAccessService(db)), audit, new IdempotencyService(db)) },
      { provide: DirectTradeRecordService, useValue: service }, AuthGuard, PermissionsGuard,
      { provide: RequestContextService, useValue: requestContext },
      { provide: AuthService, useValue: { authenticateBearerToken: (value: string) => authTenant.run(tenantId, () => auth.authenticateBearerToken(value)) } },
    ] }).compile();
    const app = test.createNestApplication();
    app.use((_request: unknown, _response: unknown, next: () => void) => requestContext.run({ requestId: randomUUID() }, next));
    await app.init();
    try {
      const api = http(app.getHttpServer());
      const rawDraft = { mode: 'direct_active', customerCompanyName: 'Draft customer', lines: body().lines,
        sourceMail: { kind: 'inbox', threadId: thread.id, messageId: message.id } };
      const draft = (await api.post('/api/v1/direct-trade-drafts').auth(staff, { type: 'bearer' })
        .set('Idempotency-Key', randomUUID()).send(rawDraft).expect(201)).body;
      expect(draft).toMatchObject({ status: 'draft', sourceMail: rawDraft.sourceMail });
      for (const prefix of ['', '/api/v1']) {
        await api.get(prefix + '/direct-trade-drafts/' + draft.id).auth(unrelated, { type: 'bearer' }).expect(200)
          .expect(({ body }) => expect(body).toMatchObject({ sourceMail: null, sourceThreadId: null, sourceMessageId: null }));
        await api.get(prefix + '/direct-trade-drafts').query({ q: message.id }).auth(unrelated, { type: 'bearer' }).expect(200)
          .expect(({ body }) => expect(body.total).toBe(0));
        await api.get(prefix + '/direct-trade-drafts/' + draft.id).auth(agent, { type: 'bearer' }).expect(403);
      }
      const saved = (await api.patch('/direct-trade-drafts/' + draft.id).auth(unrelated, { type: 'bearer' })
        .set('Idempotency-Key', randomUUID()).send({ expectedUpdatedAt: draft.updatedAt, supplierCompanyId: supplierId, purchaseCurrencyCode: 'USD' }).expect(200)).body;
      expect(saved.sourceMail).toBeNull();
      await api.post('/api/v1/direct-trade-drafts/' + draft.id + '/confirm').auth(staff, { type: 'bearer' })
        .set('Idempotency-Key', randomUUID()).send({ expectedUpdatedAt: saved.updatedAt }).expect(201)
        .expect(({ body }) => expect(body).toMatchObject({ id: draft.id, sourceMail: rawDraft.sourceMail }));
      const record = (await api.post('/direct-trade-records').auth(staff, { type: 'bearer' }).set('Idempotency-Key', randomUUID()).send(body()).expect(201)).body;
      const path = `/api/v1/direct-trade-records/${record.id}/source-mail`;
      const command = { sourceMail: { kind: 'inbox', threadId: thread.id, messageId: message.id }, expectedUpdatedAt: record.updatedAt };
      await api.patch(path).send(command).expect(401);
      await api.patch(path).auth(agent, { type: 'bearer' }).set('Idempotency-Key', randomUUID()).send(command).expect(403);
      await api.patch(path).auth(unrelated, { type: 'bearer' }).set('Idempotency-Key', randomUUID()).send(command).expect(404);
      await api.patch(path).auth(staff, { type: 'bearer' }).set('Idempotency-Key', randomUUID()).send(command).expect(200)
        .expect(({ body }) => expect(body.sourceMail).toMatchObject({ threadId: thread.id, messageId: message.id }));
      await api.get(`/direct-trade-records/${record.id}`).auth(staff, { type: 'bearer' }).expect(200)
        .expect(({ body }) => expect(body.sourceMail.inboxHref).toBe(`/app/inbox/${thread.id}`));
      await api.get(`/api/v1/direct-trade-records/${record.id}`).auth(agent, { type: 'bearer' }).expect(200)
        .expect(({ body }) => expect(body).not.toHaveProperty('sourceMail'));
    } finally { await app.close(); }
  });

  it('rejects unqualified, malformed and mixed IDs and exact-match ambiguity without creating a record', async () => {
    const externalId = '18ba9dd789aa120a';
    const connector = await mailbox('GOOGLE', 'duplicate-mail@example.test');
    const first = await arrived(connector.id, externalId);
    await arrived(connector.id, externalId);
    const fixtures = [
      [{ sourceThreadId: externalId }, 'INVALID_DIRECT_TRADE_SOURCE_MAIL'],
      [{ sourceMail: { kind: 'provider', provider: 'gmail', externalId } }, 'INVALID_DIRECT_TRADE_SOURCE_MAIL'],
      [{ sourceMail: { kind: 'provider', provider: 'gmail', mailbox: 'orders..archive@example.test', externalId } }, 'INVALID_DIRECT_TRADE_SOURCE_MAIL'],
      [{ sourceMail: { kind: 'provider', provider: 'imap', mailbox: 'imap@example.test', externalId: '99' } }, 'INVALID_DIRECT_TRADE_SOURCE_MAIL'],
      [{ sourceMail: { kind: 'inbox', threadId: first.thread.id }, sourceThreadId: first.thread.id }, 'INVALID_DIRECT_TRADE_SOURCE_MAIL'],
      [{ sourceMail: { kind: 'provider', provider: 'gmail', mailbox: connector.canonicalEmail, externalId } }, 'DIRECT_TRADE_SOURCE_MAIL_AMBIGUOUS'],
    ] as const;
    for (const [partial, code] of fixtures) {
      const input = { ...body(), ...partial };
      await expect(service.create(input as never, owner, randomUUID())).rejects.toMatchObject({ response: { code } });
      expect(await db.procDirectTradeRecord.count({ where: { tenantId, purchaseReference: input.purchaseReference } })).toBe(0);
    }
  });
});
