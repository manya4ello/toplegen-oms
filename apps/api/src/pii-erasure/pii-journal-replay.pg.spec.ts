import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { PiiErasureJournalService } from './pii-erasure-journal.service';
import { PiiErasureService } from './pii-erasure.service';
import { JournalTransport, JournalRecord, JournalEvent, JOURNAL_ZERO } from './pii-journal-transport';
import { replayErasureJournal } from './pii-journal-replay';
import { reconcileJournalExports } from './pii-journal-administration';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { AuthService } from '../auth/auth.service';
import { hashPassword } from '../auth/auth.seed';
import { signToken } from '../auth/auth.token';
import { mcpResourceUrl, MCP_SCOPE } from '../auth/mcp-oauth.constants';
import type { AuthUser } from '../auth/auth.types';
import type { TenantsService } from '../tenants/tenants.service';
import type { LoginLockoutService } from '../auth/login-lockout.service';
import type { ClaimCodeService } from '../auth/claim-code.service';
import { CompaniesService } from '../companies/companies.service';
import { AuditService } from '../users/audit.service';
import { PiiIdentityErasureService } from './pii-identity-erasure.service';
import { PiiResidualErasureService } from './pii-residual-erasure.service';
import { EmailConnectorAccessService } from '../email/email-connector-access.service';
import type { RfqsService } from '../rfqs/rfqs.service';
import type { InboxService } from '../inbox/inbox.service';
import { IDENTITY_OPERATION_KIND, residualDigest } from './pii-residual-erasure.types';

const suite = process.env.BUG160_JOURNAL_PG_TESTS === 'true' ? describe : describe.skip;
suite('BUG-160 U6 native journal and offline replay', () => {
  const tenantId = randomUUID(), otherTenant = randomUUID(), companyId = randomUUID();
  const context = new TenantContextService(), requests = new RequestContextService();
  const secret = 'synthetic-bug158-identity-session-secret-only';
  const oldSecret = process.env.AUTH_SESSION_SECRET;
  let base: PrismaService, db: PrismaService, auth: AuthService, audit: AuditService, service: PiiResidualErasureService, companies: CompaniesService;
  let actor: AuthUser;
  let journal: PiiErasureJournalService;
  const records: JournalRecord[] = [];
  let failCommit = false;
  const head = () => records.length ? { cursor: records.length, hash: records[records.length - 1]!.hash } : { cursor: 0, hash: JOURNAL_ZERO };
  // Transport integrity is independently covered by the real helper suite. This
  // fixture isolates PG/native transaction and offline replay behavior.
  const transport = {
    config: { installation: 'synthetic-u6', tenant: tenantId },
    fingerprint: (value: unknown) => hash(JSON.stringify(value)),
    read: async () => ({ head: head(), records: [...records] }),
    append: async (event: JournalEvent) => {
      if (failCommit && event.phase === 'commit') throw new Error('synthetic publish outage');
      const old = records.find(r => r.event.id === event.id);
      if (old) { if (JSON.stringify(old.event) !== JSON.stringify(event)) throw new Error('synthetic conflict'); return old; }
      const record = { cursor: records.length + 1, previous: head().hash, installation: 'synthetic-u6', tenant: tenantId, event, hash: hash(JSON.stringify(event) + head().hash) };
      records.push(record); return record;
    },
  } as unknown as JournalTransport;
  const run = <T>(fn: () => T, user = actor) => context.run(user.tenantId, () => requests.run({ requestId: randomUUID(),
    auth: { source: 'session', actorUserId: user.id, sessionId: randomUUID(), authorizationEpoch: 0 } }, fn));
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');

  beforeAll(async () => {
    if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true'
      || process.env.TENANT_GUARD_GLOBAL !== 'true') throw new Error('Isolated guarded PostgreSQL required');
    process.env.AUTH_SESSION_SECRET = secret;
    base = new PrismaService(context); await base.connectIfConfigured(); db = wrapPrismaServiceWithTenantGuard(base);
    for (const id of [tenantId, otherTenant]) await base.tenant.create({ data: { id, slug: `u9-${id}`, name: 'Synthetic U9', isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    const operator = await base.authUser.create({ data: { tenantId, login: randomUUID(), displayName: 'Synthetic operator', rolesJson: ['system_admin'] } });
    audit = new AuditService(db, context, requests);
    auth = new AuthService(db, audit, {} as TenantsService, context,
      { check: async () => ({ locked: false, failures: 0 }), record: async () => undefined } as unknown as LoginLockoutService, {} as ClaimCodeService);
    actor = auth.identityActorFromRecord(operator);
    journal = new PiiErasureJournalService(base);
    jest.spyOn(journal, 'transport').mockReturnValue(transport);
    await base.piiJournalState.create({ data: { tenantId, installation: 'synthetic-u6', cursor: 0, headHash: JOURNAL_ZERO, historyReady: true } });
    const identities = new PiiIdentityErasureService(db, context, requests, auth, audit, journal);
    service = new PiiResidualErasureService(db, context, requests, audit, new EmailConnectorAccessService(db),
      { withRfqWriteLock: (_id: string, fn: () => Promise<unknown>) => fn(), reloadFromDb: async () => undefined } as unknown as RfqsService,
      { invalidateCommittedThreadCache: () => undefined } as unknown as InboxService, identities, undefined, undefined, undefined, auth, journal);
    companies = new CompaniesService(db, audit, context);
    await base.crmCompany.create({ data: { id: companyId, tenantId, displayName: 'Synthetic', legalName: 'Synthetic' } });
  });
  afterAll(async () => { process.env.AUTH_SESSION_SECRET = oldSecret; await base?.$disconnect(); });

  it('legacy completed outcome survives publication outage and same-ID reconciliation', async () => {
    const job = await base.dataErasureJob.create({ data: { tenantId, targetEmail: `${randomUUID()}@example.test`, requestedBy: 'synthetic', status: 'pending', erasureScope: ['crm_contacts'] } });
    const native = new PiiErasureService(db, audit, auth, journal);
    const events = jest.spyOn(audit, 'recordEvent');
    failCommit = true;
    try { await expect(run(() => native.executeJob(tenantId, job.id, actor))).rejects.toThrow('synthetic publish outage'); }
    finally { failCommit = false; }
    expect(await base.dataErasureJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'completed', completedAt: expect.any(Date), replayJournalAckAt: null, errorJson: null });
    expect(await base.piiJournalOutbox.findUniqueOrThrow({ where: { id: `${job.id}:legacy-complete` } })).toMatchObject({ committedAt: expect.any(Date), exportedAt: null });
    expect(events).toHaveBeenCalledWith(expect.objectContaining({ action: 'pii_erasure.job_publication_pending', entityId: job.id }));
    events.mockRestore();
    const intents = records.filter(r => r.event.operation === job.id && r.event.phase === 'intent').map(r => r.event.id);
    await reconcileJournalExports(base as unknown as PrismaClient, transport);
    await reconcileJournalExports(base as unknown as PrismaClient, transport);
    expect(await base.dataErasureJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'completed', replayJournalAckAt: expect.any(Date) });
    expect(records.filter(r => r.event.operation === job.id && r.event.phase === 'intent').map(r => r.event.id)).toEqual(intents);
    await expect(run(() => native.executeJob(tenantId, job.id, actor))).rejects.toThrow("current status is 'completed'");
  });

  it('legacy precompletion failure still records failed and preserves the original error', async () => {
    const job = await base.dataErasureJob.create({ data: { tenantId, targetEmail: `${randomUUID()}@example.test`, requestedBy: 'synthetic', status: 'pending', erasureScope: ['unsupported'] } });
    const native = new PiiErasureService(db, audit, auth, journal);
    const events = jest.spyOn(audit, 'recordEvent');
    await expect(run(() => native.executeJob(tenantId, job.id, actor))).rejects.toThrow('Unsupported erasure scope');
    expect(await base.dataErasureJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'failed', completedAt: null, errorJson: { message: 'Unsupported erasure scope' } });
    expect(events).toHaveBeenCalledWith(expect.objectContaining({ action: 'pii_erasure.job_failed', entityId: job.id }));
    events.mockRestore();
  });

  async function subject() {
    const email = `${randomUUID()}@example.test`, password = 'Synthetic-Only-Password-789!';
    const user = await base.authUser.create({ data: { tenantId, login: email, email, displayName: 'Synthetic private name', position: 'Private position',
      passwordHash: hashPassword(password), rolesJson: ['system_admin'], inviteToken: randomUUID(), inviteExpiresAt: new Date(Date.now() + 60_000) } });
    const job = await base.dataErasureJob.create({ data: { tenantId, targetUserId: user.id, targetEmail: email, requestedBy: 'synthetic', status: 'completed' } });
    const pat = `tpl_pat_${randomUUID()}`, access = `tpl_mcp_at_${randomUUID()}`;
    const token = await base.apiToken.create({ data: { tenantId, userId: user.id, name: 'Private token name', tokenHash: hash(pat), prefix: pat.slice(0, 24), expiresAt: new Date('2030-01-01') } });
    const client = await base.mcpOAuthClient.create({ data: { clientId: randomUUID(), clientName: 'Synthetic U9', redirectUris: ['https://example.test/cb'] } });
    const grant = await base.mcpOAuthGrant.create({ data: { tenantId, userId: user.id, clientId: client.clientId, accessTokenHash: hash(access), refreshTokenHash: hash(randomUUID()), tokenPrefix: 'synthetic',
      resource: mcpResourceUrl(), scope: MCP_SCOPE, accessExpiresAt: new Date('2030-01-01'), refreshExpiresAt: new Date('2030-01-01') } });
    const code = await base.mcpOAuthAuthorizationCode.create({ data: { tenantId, userId: user.id, clientId: client.clientId, codeHash: hash(randomUUID()), redirectUri: 'https://example.test/cb',
      codeChallenge: 'synthetic', resource: mcpResourceUrl(), scope: MCP_SCOPE, expiresAt: new Date('2030-01-01') } });
    const reset = await base.passwordResetToken.create({ data: { userId: user.id, userType: 'auth_user', token: randomUUID(), expiresAt: new Date('2030-01-01'), recoveryTenantId: tenantId } });
    const portalReset = await base.passwordResetToken.create({ data: { userId: user.id, userType: 'portal_user', token: randomUUID(), expiresAt: new Date('2030-01-01') } });
    const cache = await base.apiIdempotencyKey.create({ data: { tenantId, userId: user.id, keyHash: randomUUID(), method: 'PATCH', path: `/api/v1/companies/${companyId}`,
      requestHash: randomUUID(), statusCode: 200, responseJson: { company: { id: companyId }, privateValue: 'Synthetic personal cached value' }, expiresAt: new Date('2030-01-01') } });
    const protectedCache = await base.apiIdempotencyKey.create({ data: { tenantId, userId: user.id, keyHash: randomUUID(), method: 'POST', path: '/api/v1/sales-orders',
      requestHash: randomUUID(), statusCode: 200, responseJson: { receipt: 'Business evidence' }, expiresAt: new Date('2030-01-01') } });
    await run(() => auth.refreshIdentityCache(tenantId, user.id));
    return { user, job, pat, access, token, grant, code, reset, portalReset, cache, protectedCache, password, session: signToken(auth.identityActorFromRecord(user), secret, 0) };
  }
  const review = (job: string, family: string, id: string) => run(() => service.review(job, { kind: IDENTITY_OPERATION_KIND, family, id }, actor));
  async function preview(s: Awaited<ReturnType<typeof subject>>, effect: 'field-redaction' | 'identity-erasure') {
    const r = await review(s.job.id, 'auth_users', s.user.id) as { sourceDigest: string; privateCaches: Array<{ id: string; sourceDigest: string }> };
    const target = { family: 'auth_users', id: s.user.id, effect, subjectConfirmed: true, notEvidence: true,
      ...(effect === 'field-redaction' ? { fields: [{ field: 'position', sourceDigest: residualDigest(s.user.position), wholeField: true }] }
        : { fields: [], sourceDigest: r.sourceDigest, privateCaches: r.privateCaches.map(({ id, sourceDigest }) => ({ id, sourceDigest, notEvidence: true })) }) };
    return run(() => service.preview(s.job.id, { kind: IDENTITY_OPERATION_KIND, idempotencyKey: randomUUID(), targets: [target] }, actor));
  }
  const confirm = (job: string, p: { operationId: string; previewDigest: string }) => run(() => service.confirm(job, p.operationId, { previewDigest: p.previewDigest }, actor));


  it('native position confirmation journals exact effect; older scalar snapshot replays idempotently', async () => {
    const s = await subject(), floor = head(), p = await preview(s, 'field-redaction');
    await confirm(s.job.id, p);
    expect(await base.piiJournalOutbox.findFirst({ where: { operationId: p.operationId } })).toMatchObject({ committedAt: expect.any(Date), exportedAt: expect.any(Date) });
    expect(await base.piiResidualOperation.findUnique({ where: { id: p.operationId } })).toMatchObject({ replayJournalAckAt: expect.any(Date) });
    // Restore an old snapshot in the offline database, bypassing native writer fences.
    await base.$executeRawUnsafe('ALTER TABLE auth_users DISABLE TRIGGER USER');
    try { await base.authUser.update({ where: { id: s.user.id }, data: { position: s.user.position } }); }
    finally { await base.$executeRawUnsafe('ALTER TABLE auth_users ENABLE TRIGGER USER'); }
    await replayErasureJournal(base as unknown as PrismaClient, transport, floor, '/tmp/synthetic-u6-uploads');
    expect((await base.authUser.findUniqueOrThrow({ where: { id: s.user.id } })).position).toBeNull();
    await replayErasureJournal(base as unknown as PrismaClient, transport, floor, '/tmp/synthetic-u6-uploads');
    expect((await base.authUser.findUniqueOrThrow({ where: { id: s.user.id } })).position).toBeNull();
  });

  it('committed DB effect refreshes native identity cache despite publication failure, then reconciles same ID', async () => {
    const s = await subject(), p = await preview(s, 'field-redaction');
    const refresh = jest.spyOn(auth, 'refreshIdentityCache');
    failCommit = true;
    try { await expect(confirm(s.job.id, p)).rejects.toThrow('synthetic publish outage'); }
    finally { failCommit = false; }
    expect(refresh).toHaveBeenCalledWith(tenantId, s.user.id);
    refresh.mockRestore();
    const intentIds = records.filter(r => r.event.phase === 'intent').map(r => r.event.id);
    await reconcileJournalExports(base as unknown as PrismaClient, transport);
    await reconcileJournalExports(base as unknown as PrismaClient, transport);
    expect(records.filter(r => r.event.phase === 'intent').map(r => r.event.id)).toEqual(intentIds);
    expect(await base.piiResidualOperation.findUnique({ where: { id: p.operationId } })).toMatchObject({ replayJournalAckAt: expect.any(Date) });
  });



  it('native staff identity effect replay revokes restored credentials and preserves portal reset contour', async () => {
    const s = await subject(), floor = head(), p = await preview(s, 'identity-erasure');
    await confirm(s.job.id, p);
    await base.$executeRawUnsafe('ALTER TABLE auth_users DISABLE TRIGGER USER');
    try { await base.authUser.update({ where: { id: s.user.id }, data: { login: s.user.login, email: s.user.email, passwordHash: s.user.passwordHash, isActive: true } }); }
    finally { await base.$executeRawUnsafe('ALTER TABLE auth_users ENABLE TRIGGER USER'); }
    await base.apiToken.update({ where: { id: s.token.id }, data: { revokedAt: null } });
    await base.mcpOAuthGrant.update({ where: { id: s.grant.id }, data: { revokedAt: null } });
    await replayErasureJournal(base as unknown as PrismaClient, transport, floor, '/tmp/synthetic-u6-uploads');
    expect(await base.authUser.findUnique({ where: { id: s.user.id } })).toMatchObject({ isActive: false, passwordHash: null, email: null });
    expect((await base.apiToken.findUniqueOrThrow({ where: { id: s.token.id } })).revokedAt).not.toBeNull();
    expect((await base.mcpOAuthGrant.findUniqueOrThrow({ where: { id: s.grant.id } })).revokedAt).not.toBeNull();
    expect(await base.passwordResetToken.findUnique({ where: { id: s.portalReset.id } })).toEqual(s.portalReset);
  });

  it('committed local-file intent removes restored bytes and metadata, preserving unrelated bytes on repeat', async () => {
    const floor = head(), root = mkdtempSync(join(tmpdir(), 'u6-replay-'));
    const previousRoot = process.env.UPLOADS_DIR; process.env.UPLOADS_DIR = root;
    try {
      const content = 'synthetic-private-file', file = join(root, 'selected.txt'), keep = join(root, 'keep.txt');
      writeFileSync(file, content); writeFileSync(keep, 'preserved');
      const parent = await base.crmActivity.create({ data: { tenantId, companyId, title: 'Synthetic', type: 'note', date: new Date(), createdBy: 'Synthetic' } });
      const attachment = await base.crmActivityAttachment.create({ data: { activityId: parent.id, fileName: 'selected.txt', fileSize: Buffer.byteLength(content), mimeType: 'text/plain', storagePath: file, uploadedBy: 'Synthetic' } });
      const job = await base.dataErasureJob.create({ data: { tenantId, targetEmail: 'file@example.test', requestedBy: 'synthetic', status: 'completed' } });
      const operation = randomUUID();
      const intent = await transport.append({ id: operation + ':intent', operation, phase: 'intent', payload: { version: 'pii-replay/v1', jobId: job.id, subject: { version: 'pii-subject/v1', userId: null, contacts: [] }, instructions: [{ kind: 'file', table: 'crm_activity_attachments', id: attachment.id, key: 'selected.txt', hash: hash(content), bytes: Buffer.byteLength(content), parentId: parent.id, parentType: 'activity', metadataOnly: false }] } });
      await transport.append({ id: operation + ':commit', operation, phase: 'commit', payload: { intentHash: intent.hash } });
      await replayErasureJournal(base as unknown as PrismaClient, transport, floor, root);
      expect(existsSync(file)).toBe(false); expect(existsSync(keep)).toBe(true);
      expect(await base.crmActivityAttachment.findUnique({ where: { id: attachment.id } })).toBeNull();
      await replayErasureJournal(base as unknown as PrismaClient, transport, floor, root);
      expect(existsSync(keep)).toBe(true);
    } finally { if (previousRoot === undefined) delete process.env.UPLOADS_DIR; else process.env.UPLOADS_DIR = previousRoot; }
  });

  it('minimized contact-only subject accepts exact association and rejects unrelated blank email', async () => {
    const contact = await base.crmContact.create({ data: { companyId, fullName: 'Selected', email: '' } });
    const unrelated = await base.crmContact.create({ data: { companyId, fullName: 'Unrelated', email: '' } });
    const job = await base.dataErasureJob.create({ data: { tenantId, targetEmail: '[erased]', requestedBy: '[erased]', status: 'completed', completedAt: new Date(), payloadClearedAt: new Date(), replayJournalAckAt: new Date(), subjectReceiptJson: { version: 'pii-subject/v1', userId: null, contacts: [{ id: contact.id, companyId }] } } });
    await run(async () => {
      const stable = await (service as any).subject(db, tenantId, job.id);
      await expect((service as any).contact(db, actor, stable, contact.id)).resolves.toMatchObject({ id: contact.id });
      await expect((service as any).contact(db, actor, stable, unrelated.id)).rejects.toThrow('Contact is not linked');
    });
  });

  it('Unicode spans replay in order and a conservative floor recognizes the latest exact post-state', async () => {
    const floor = head();
    const contact = await base.crmContact.create({ data: { companyId, fullName: 'Synthetic', notes: 'A😀BC' } });
    const job = await base.dataErasureJob.create({ data: { tenantId, targetEmail: 'unicode@example.test', requestedBy: 'synthetic', status: 'completed' } });
    const subject = { version: 'pii-subject/v1', userId: null, contacts: [{ id: contact.id, companyId }] };
    for (const [before, after, start, end] of [['A😀BC', 'A[Erased]BC', 1, 2], ['A[Erased]BC', 'A[Erased][Erased]C', 9, 10]] as const) {
      const operation = randomUUID();
      const intent = await transport.append({ id: operation + ':intent', operation, phase: 'intent', payload: { version: 'pii-replay/v1', jobId: job.id, subject, instructions: [{ kind: 'field', table: 'crm_contacts', id: contact.id, field: 'notes', value: '[Erased]', spans: [{ start, end }], pre: transport.fingerprint(before), post: transport.fingerprint(after) }] } });
      await transport.append({ id: operation + ':commit', operation, phase: 'commit', payload: { intentHash: intent.hash } });
    }
    await replayErasureJournal(base as unknown as PrismaClient, transport, floor, '/tmp/synthetic-u6-uploads');
    expect((await base.crmContact.findUniqueOrThrow({ where: { id: contact.id } })).notes).toBe('A[Erased][Erased]C');
    await replayErasureJournal(base as unknown as PrismaClient, transport, floor, '/tmp/synthetic-u6-uploads');
    expect((await base.crmContact.findUniqueOrThrow({ where: { id: contact.id } })).notes).toBe('A[Erased][Erased]C');
  });


  it('native email-less contact selection captures stable receipt before minimization', async () => {
    const job = await base.dataErasureJob.create({ data: { tenantId, targetEmail: 'no-user@example.test', requestedBy: 'synthetic', status: 'completed' } });
    const contact = await base.crmContact.create({ data: { companyId, fullName: 'Selected', notes: 'Private notes' } });
    const p = await run(() => service.preview(job.id, { kind: IDENTITY_OPERATION_KIND, idempotencyKey: randomUUID(), targets: [{ family: 'crm_contacts', id: contact.id, subjectConfirmed: true, notEvidence: true, effect: 'field-redaction', fields: [{ field: 'notes', sourceDigest: residualDigest(contact.notes), wholeField: true }] }] }, actor));
    await confirm(job.id, p);
    expect((await base.dataErasureJob.findUniqueOrThrow({ where: { id: job.id } })).subjectReceiptJson).toEqual({ version: 'pii-subject/v1', userId: null, contacts: [{ id: contact.id, companyId }] });
    const intent = records.find(r => r.event.operation === p.operationId + ':effect');
    expect((intent!.event.payload as any).subject.contacts).toEqual([{ id: contact.id, companyId }]);
  });

  it('portal typed replay preserves a shared global identity and the foreign membership', async () => {
    const floor = head(), user = await base.portalUser.create({ data: { email: randomUUID() + '@example.test', name: 'Shared name', passwordHash: 'synthetic-hash' } });
    const member = await base.portalUserTenant.create({ data: { portalUserId: user.id, tenantId, companyId, companyName: 'Synthetic', status: 'active', telegramChatId: 'private' } });
    const foreign = await base.portalUserTenant.create({ data: { portalUserId: user.id, tenantId: otherTenant, companyName: 'Other', status: 'active' } });
    const job = await base.dataErasureJob.create({ data: { tenantId, targetEmail: user.email, requestedBy: 'synthetic', status: 'completed' } });
    const operation = randomUUID();
    const intent = await transport.append({ id: operation + ':intent', operation, phase: 'intent', payload: { version: 'pii-replay/v1', jobId: job.id, subject: { version: 'pii-subject/v1', userId: null, contacts: [] }, instructions: [{ kind: 'portal', id: user.id, membership: member.id, global: false }] } });
    await transport.append({ id: operation + ':commit', operation, phase: 'commit', payload: { intentHash: intent.hash } });
    await replayErasureJournal(base as unknown as PrismaClient, transport, floor, '/tmp/synthetic-u6-uploads');
    expect(await base.portalUserTenant.findUnique({ where: { id: member.id } })).toMatchObject({ status: 'suspended', telegramChatId: null });
    expect(await base.portalUserTenant.findUnique({ where: { id: foreign.id } })).toEqual(foreign);
    expect(await base.portalUser.findUnique({ where: { id: user.id } })).toEqual(user);
  });

  it('messenger typed replay tombstones exact routes while preserving the foreign tenant', async () => {
    const floor = head(), externalId = randomUUID();
    const link = await base.messengerUserLink.create({ data: { tenantId, platform: 'telegram', platformUserId: externalId, displayName: 'Private' } });
    const foreign = await base.messengerUserLink.create({ data: { tenantId: otherTenant, platform: 'telegram', platformUserId: externalId, displayName: 'Preserved' } });
    const channel = await base.crmCompanyChannel.create({ data: { tenantId, companyId, platform: 'telegram', externalId, label: 'Private', capabilities: [] } });
    const job = await base.dataErasureJob.create({ data: { tenantId, targetEmail: 'messenger@example.test', requestedBy: 'synthetic', status: 'completed' } });
    const operation = randomUUID();
    const intent = await transport.append({ id: operation + ':intent', operation, phase: 'intent', payload: { version: 'pii-replay/v1', jobId: job.id, subject: { version: 'pii-subject/v1', userId: null, contacts: [] }, instructions: [{ kind: 'messenger', table: 'messenger_user_links', id: link.id }, { kind: 'messenger', table: 'crm_company_channels', id: channel.id }] } });
    await transport.append({ id: operation + ':commit', operation, phase: 'commit', payload: { intentHash: intent.hash } });
    await replayErasureJournal(base as unknown as PrismaClient, transport, floor, '/tmp/synthetic-u6-uploads');
    expect(await base.messengerUserLink.findUnique({ where: { id: link.id } })).toMatchObject({ isActive: false, platformUserId: 'erased:' + link.id, displayName: null });
    expect(await base.crmCompanyChannel.findUnique({ where: { id: channel.id } })).toMatchObject({ isActive: false, externalId: 'erased:' + channel.id, label: null });
    expect(await base.messengerUserLink.findUnique({ where: { id: foreign.id } })).toEqual(foreign);
    expect(await base.piiAnonymizationLog.count({ where: { tenantId, entityId: link.id, fieldsErased: { has: 'platformUserId' } } })).toBe(1);
  });

  it('invalid floor and an unknown remote intent block offline admission without guessing abort', async () => {
    await expect(replayErasureJournal(base as unknown as PrismaClient, transport, { cursor: 0, hash: 'f'.repeat(64) }, '/tmp/synthetic-u6-uploads')).rejects.toThrow('PII_REPLAY_FLOOR_INVALID');
    const id = randomUUID();
    await transport.append({ id: id + ':intent', operation: id, phase: 'intent', payload: { version: 'pii-replay/v1', jobId: randomUUID(), subject: { version: 'pii-subject/v1', userId: null, contacts: [] }, instructions: [] } });
    await expect(reconcileJournalExports(base as unknown as PrismaClient, transport)).rejects.toThrow('PII_JOURNAL_UNKNOWN_OUTCOME');
    await expect(replayErasureJournal(base as unknown as PrismaClient, transport, head(), '/tmp/synthetic-u6-uploads')).rejects.toThrow('PII_REPLAY_UNKNOWN_OUTCOME');
    expect(records.some(r => r.event.operation === id && r.event.phase === 'abort')).toBe(false);
  });
});
