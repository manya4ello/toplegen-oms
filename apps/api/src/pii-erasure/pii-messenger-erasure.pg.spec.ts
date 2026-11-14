import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { AuthService } from '../auth/auth.service';
import type { AuthUser } from '../auth/auth.types';
import { AuditService } from '../users/audit.service';
import { CompaniesService } from '../companies/companies.service';
import { MessengerService } from '../messenger/messenger.service';
import { PiiMessengerErasureService } from './pii-messenger-erasure.service';
import { PiiResidualErasureService } from './pii-residual-erasure.service';
import { MESSENGER_OPERATION_KIND, type MessengerErasureTarget } from './pii-residual-erasure.types';

const suite = process.env.BUG158_MESSENGER_PG_TESTS === 'true' ? describe : describe.skip;
suite('messenger identity and company channel erasure on guarded PostgreSQL', () => {
  const tenantId = randomUUID(), otherTenant = randomUUID(), companyId = randomUUID();
  const context = new TenantContextService(), requests = new RequestContextService();
  let base: PrismaService, db: PrismaService, auth: AuthService, audit: AuditService, service: PiiResidualErasureService, messenger: MessengerService, companies: CompaniesService, actor: AuthUser;
  const provider = { platform: 'telegram', sendMessage: jest.fn().mockResolvedValue(undefined), setWebhook: jest.fn(), processWebhookUpdate: jest.fn() };
  const run = <T>(fn: () => T, who = actor) => context.run(who.tenantId, () => requests.run({ requestId: randomUUID(), auth: { source: 'session', actorUserId: who.id, sessionId: randomUUID(), authorizationEpoch: 0 } }, fn));
  beforeAll(async () => {
    if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true' || process.env.TENANT_GUARD_GLOBAL !== 'true') throw new Error('Isolated guarded PostgreSQL required');
    base = new PrismaService(context); await base.connectIfConfigured(); db = wrapPrismaServiceWithTenantGuard(base);
    for (const id of [tenantId, otherTenant]) await base.tenant.create({ data: { id, slug: `u11-${id}`, name: 'Synthetic U11', isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    await base.crmCompany.create({ data: { id: companyId, tenantId, displayName: 'Synthetic company', legalName: 'Synthetic company' } });
    const operator = await base.authUser.create({ data: { tenantId, login: randomUUID(), displayName: 'Synthetic operator', rolesJson: ['system_admin'] } });
    audit = new AuditService(db, context, requests);
    auth = new AuthService(db, audit, {} as never, context, { check: async () => ({ locked: false, failures: 0 }), record: async () => undefined } as never, {} as never);
    actor = auth.identityActorFromRecord(operator);
    messenger = new MessengerService(db, { createFromMessenger: jest.fn() } as never, context);
    (messenger as unknown as { adapters: Map<string, unknown> }).adapters.set('telegram', provider);
    companies = new CompaniesService(db, audit, context);
    service = new PiiResidualErasureService(db, context, requests, audit, {} as never, {} as never, {} as never, undefined, undefined, new PiiMessengerErasureService(db, context, requests, auth, audit, messenger));
  });
  afterAll(async () => { await base?.$disconnect(); });
  beforeEach(() => { provider.sendMessage.mockClear(); provider.setWebhook.mockClear(); });
  async function subject(linked = true) {
    const user = await base.authUser.create({ data: { tenantId, login: randomUUID(), displayName: 'Synthetic subject', rolesJson: [] } });
    const link = await base.messengerUserLink.create({ data: { tenantId, platform: 'telegram', platformUserId: String(Date.now()) + String(Math.floor(Math.random() * 100000)), displayName: 'Private label', systemUserId: linked ? user.id : null } });
    const job = await base.dataErasureJob.create({ data: { tenantId, targetUserId: linked ? user.id : null, targetEmail: `${randomUUID()}@example.test`, requestedBy: 'synthetic', status: 'completed' } });
    return { user, link, job };
  }
  async function preview(jobId: string, id: string, family: MessengerErasureTarget['family'] = 'messenger_user_links', effect = 'identity-erasure', fields: unknown[] = []) {
    const review = await run(() => service.review(jobId, { kind: MESSENGER_OPERATION_KIND, family, id }, actor)) as { sourceDigest: string; fields?: Array<{ sourceDigest: string }> };
    const selection = { kind: MESSENGER_OPERATION_KIND, idempotencyKey: randomUUID(), targets: [{ family, id, effect, fields, subjectConfirmed: true, sourceDigest: review.sourceDigest }] };
    const p = await run(() => service.preview(jobId, selection, actor));
    expect(await run(() => service.preview(jobId, selection, actor))).toEqual(p);
    return p;
  }
  const confirm = (jobId: string, p: { operationId: string; previewDigest: string }) => run(() => service.confirm(jobId, p.operationId, { previewDigest: p.previewDigest }, actor));
  it.each([true, false])('erases exact linked=%s identity, preserves other tenant, blocks warm-cache send and late bind', async linked => {
    const s = await subject(linked);
    const other = await base.messengerUserLink.create({ data: { tenantId: otherTenant, platform: 'telegram', platformUserId: s.link.platformUserId, displayName: 'Other personal label', systemUserId: randomUUID() } });
    (messenger as unknown as { userLinks: unknown[] }).userLinks = [s.link, other];
    const p = await preview(s.job.id, s.link.id), result = await confirm(s.job.id, p);
    expect(await confirm(s.job.id, p)).toEqual(result);
    expect(await run(() => service.get(s.job.id, p.operationId, actor))).toEqual(result);
    expect(await base.messengerUserLink.findUnique({ where: { id: s.link.id } })).toMatchObject({ isActive: false, platformUserId: `erased:${s.link.id}`, displayName: null, systemUserId: null });
    expect(await base.messengerUserLink.findUnique({ where: { id: other.id } })).toEqual(other);
    await messenger.sendToUser(s.user.id, 'must not route');
    await expect(run(() => messenger.linkUser('telegram', s.link.platformUserId, s.user.id, actor))).rejects.toThrow('erased');
    expect(await (messenger as unknown as { findSenderLink: (p: string, id: string, tenant: string) => Promise<unknown> }).findSenderLink('telegram', s.link.platformUserId, tenantId)).toBeNull();
    expect(await base.piiAnonymizationLog.count({ where: { tenantId, entityId: s.link.id } })).toBe(1);
    expect(await base.authAuditEvent.count({ where: { tenantId, entityId: p.operationId } })).toBe(1);
    expect(provider.sendMessage).not.toHaveBeenCalled(); expect(provider.setWebhook).not.toHaveBeenCalled();
  });
  it('allows ordinary binding and send, without holding routing fence for provider completion', async () => {
    const s = await subject();
    await run(() => messenger.linkUser('telegram', s.link.platformUserId, s.user.id, actor));
    let finish!: () => void;
    provider.sendMessage.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const sending = messenger.sendToUser(s.user.id, 'synthetic stub');
    const deadline = Date.now() + 5000;
    while (!finish && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
    expect(finish).toBeDefined();
    try { const p = await preview(s.job.id, s.link.id); await confirm(s.job.id, p); } finally { finish(); }
    await sending;
    expect(provider.sendMessage).toHaveBeenCalledTimes(1);
  });
  it('rejects stale digests, missing assertion, wrong tenant and revoked native permissions', async () => {
    const s = await subject(), p = await preview(s.job.id, s.link.id);
    await base.messengerUserLink.update({ where: { id: s.link.id }, data: { displayName: 'changed' } });
    await expect(confirm(s.job.id, p)).rejects.toThrow('changed');
    await expect(run(() => service.preview(s.job.id, { kind: MESSENGER_OPERATION_KIND, idempotencyKey: randomUUID(), targets: [{ family: 'messenger_user_links', id: s.link.id, effect: 'identity-erasure', fields: [], sourceDigest: 'a'.repeat(64) }] }, actor))).rejects.toThrow();
    await expect(context.run(otherTenant, () => service.review(s.job.id, { kind: MESSENGER_OPERATION_KIND, family: 'messenger_user_links', id: s.link.id }, actor))).rejects.toThrow();
    const restricted = await base.authUser.create({ data: { tenantId, login: randomUUID(), displayName: 'Restricted', rolesJson: [], permissionsJson: ['compliance.manage'] } });
    const who = auth.identityActorFromRecord(restricted);
    await expect(run(() => service.review(s.job.id, { kind: MESSENGER_OPERATION_KIND, family: 'messenger_user_links', id: s.link.id }, who), who)).rejects.toThrow();
  });
  it('rolls back personal fields and receipt when durable audit fails', async () => {
    const s = await subject(), p = await preview(s.job.id, s.link.id);
    const hook = jest.spyOn(audit, 'recordEventDurably').mockRejectedValueOnce(new Error('audit failure'));
    try { await expect(confirm(s.job.id, p)).rejects.toThrow('audit failure'); } finally { hook.mockRestore(); }
    expect(await base.messengerUserLink.findUnique({ where: { id: s.link.id } })).toEqual(s.link);
    expect(await base.piiResidualOperation.findUnique({ where: { id: p.operationId } })).toMatchObject({ state: 'preview' });
    expect(await base.piiAnonymizationLog.count({ where: { tenantId, entityId: s.link.id } })).toBe(0);
  });
  it('redacts exact Unicode label spans and blocks native stale restoration; unreferenced personal channel becomes inactive tombstone', async () => {
    const s = await subject(false);
    const channel = await base.crmCompanyChannel.create({ data: { tenantId, companyId, platform: 'telegram', externalId: s.link.platformUserId, label: 'Team 😀 Ada', capabilities: ['general'] } });
    const review = await run(() => service.review(s.job.id, { kind: MESSENGER_OPERATION_KIND, family: 'crm_company_channels', id: channel.id }, actor)) as { fields: Array<{ sourceDigest: string }> };
    const p = await preview(s.job.id, channel.id, 'crm_company_channels', 'field-redaction', [{ field: 'label', sourceDigest: review.fields[0]!.sourceDigest, spans: [{ start: 7, end: 10 }] }]);
    await confirm(s.job.id, p);
    expect(await base.crmCompanyChannel.findUnique({ where: { id: channel.id } })).toMatchObject({ label: 'Team 😀 [Erased]', externalId: channel.externalId, isActive: true });
    await expect(run(() => companies.updateChannel(companyId, channel.id, { label: channel.label! }))).rejects.toThrow('restored');
    await confirm(s.job.id, await preview(s.job.id, channel.id, 'crm_company_channels'));
    expect(await base.crmCompanyChannel.findUnique({ where: { id: channel.id } })).toMatchObject({ externalId: `erased:${channel.id}`, isActive: false, label: null });
    await expect(run(() => companies.updateChannel(companyId, channel.id, { externalId: channel.externalId, isActive: true }))).rejects.toThrow('restored');
  });
  it('preserves a quotation delivery channel with protected_reference, including when evidence arrives after preview', async () => {
    const s = await subject(false);
    const channel = await base.crmCompanyChannel.create({ data: { tenantId, companyId, platform: 'email', externalId: 'synthetic@example.test', label: 'Private label', capabilities: [] } });
    const stale = await preview(s.job.id, channel.id, 'crm_company_channels');
    const quote = await base.salesQuotation.create({ data: { tenantId, quotationNo: randomUUID(), status: 'accepted', currentRevisionNo: 1, requesterCompanyName: 'Synthetic', requesterCompanyId: companyId, responsibleUserName: 'Synthetic', currencyCode: 'USD', totalAmount: '10', validUntil: '2030-01-01', revisionsJson: [], timelineJson: [] } });
    const document = await base.docGeneratedDocument.create({ data: { tenantId, entityType: 'quotation', entityId: quote.id, documentType: 'quotation', language: 'en', title: 'Evidence', htmlContent: '<p>Preserved</p>', createdByLogin: 'synthetic' } });
    const delivery = await base.salesQuotationDelivery.create({ data: {
      tenantId, quotationId: quote.id, revisionId: randomUUID(), revisionNo: 1, revisionSnapshotHash: 'a'.repeat(64), revisionSnapshotJson: {},
      documentId: document.id, documentSha256: 'a'.repeat(64), documentSize: 1, documentLanguage: 'en', documentTitle: 'Evidence', documentSnapshotJson: {}, attachmentFileName: 'synthetic.pdf',
      status: 'sent', activeSlot: 'active', provider: 'smtp', senderIdentityId: 'synthetic', senderConnectionId: randomUUID(), senderIdentityVersion: '1', senderIdentityFingerprint: 'a'.repeat(64), senderOwnership: 'organization', senderAuthorizationVersion: '1', senderAuthorizationFingerprint: 'a'.repeat(64), senderFromEmail: 'synthetic@example.test',
      customerCompanyId: companyId, recipientSourceType: 'channel', recipientSourceId: channel.id, recipientChannelId: channel.id, recipientEmail: channel.externalId,
      language: 'en', subjectSnapshot: 'Evidence', bodyTextSnapshot: 'Evidence', preparerLogin: 'synthetic', editorUserId: actor.id, editorLogin: 'synthetic', senderUserId: actor.id, senderLogin: 'synthetic', payloadHash: 'a'.repeat(64), requestHash: 'a'.repeat(64), rfcMessageId: randomUUID(),
    } });
    await expect(confirm(s.job.id, stale)).rejects.toThrow('changed');
    const result = await confirm(s.job.id, await preview(s.job.id, channel.id, 'crm_company_channels'));
    expect(result.results).toEqual([expect.objectContaining({ outcome: 'preserved', reason: 'protected_reference' })]);
    expect(await base.crmCompanyChannel.findUnique({ where: { id: channel.id } })).toEqual(channel);
    expect(await base.salesQuotationDelivery.findUnique({ where: { id: delivery.id } })).toEqual(delivery);
    expect(provider.sendMessage).not.toHaveBeenCalled();
  });
  it('late native bind waits behind confirm and cannot resurrect the old route', async () => {
    const s = await subject(), p = await preview(s.job.id, s.link.id);
    let release!: () => void, reached!: () => void;
    const entered = new Promise<void>(resolve => { reached = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const original = audit.recordEventDurably.bind(audit);
    const hook = jest.spyOn(audit, 'recordEventDurably').mockImplementationOnce(async (...args) => { reached(); await gate; return original(...args); });
    const erasing = confirm(s.job.id, p);
    await entered;
    const binding = run(() => messenger.linkUser('telegram', s.link.platformUserId, s.user.id, actor));
    const rejected = expect(binding).rejects.toThrow('erased');
    try {
      // Wait for actual PostgreSQL lock contention, not a guessed wall-clock delay.
      const deadline = Date.now() + 5000;
      let blocked = false;
      while (Date.now() < deadline) {
        const rows = await base.$queryRaw<Array<{ blocked: boolean }>>`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock') AS blocked`;
        if (rows[0]?.blocked) { blocked = true; break; }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(blocked).toBe(true);
    } finally { release(); hook.mockRestore(); }
    await erasing; await rejected;
    expect(await base.messengerUserLink.findUnique({ where: { id: s.link.id } })).toMatchObject({ isActive: false, systemUserId: null });
  });

});
