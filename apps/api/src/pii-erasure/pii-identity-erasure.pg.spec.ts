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

const suite = process.env.BUG158_IDENTITY_PG_TESTS === 'true' ? describe : describe.skip;
suite('employee and contact identity erasure on PostgreSQL through native auth and contact paths', () => {
  const tenantId = randomUUID(), otherTenant = randomUUID(), companyId = randomUUID();
  const context = new TenantContextService(), requests = new RequestContextService();
  const secret = 'synthetic-bug158-identity-session-secret-only';
  const oldSecret = process.env.AUTH_SESSION_SECRET;
  let base: PrismaService, db: PrismaService, auth: AuthService, audit: AuditService, service: PiiResidualErasureService, companies: CompaniesService;
  let actor: AuthUser;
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
    const identities = new PiiIdentityErasureService(db, context, requests, auth, audit);
    service = new PiiResidualErasureService(db, context, requests, audit, new EmailConnectorAccessService(db),
      { withRfqWriteLock: (_id: string, fn: () => Promise<unknown>) => fn(), reloadFromDb: async () => undefined } as unknown as RfqsService,
      { invalidateCommittedThreadCache: () => undefined } as unknown as InboxService, identities, undefined, undefined, undefined, auth);
    companies = new CompaniesService(db, audit, context);
    await base.crmCompany.create({ data: { id: companyId, tenantId, displayName: 'Synthetic', legalName: 'Synthetic' } });
  });
  afterAll(async () => { process.env.AUTH_SESSION_SECRET = oldSecret; await base?.$disconnect(); });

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

  it('searches only the job subject and visible matching contacts without previewing erasure', async () => {
    const email = `${randomUUID()}@example.test`;
    const user = await base.authUser.create({ data: { tenantId, login: email, email, displayName: 'Subject Alpha' } });
    const job = await base.dataErasureJob.create({ data: { tenantId, targetUserId: user.id, targetEmail: email, requestedBy: 'synthetic', status: 'completed' } });
    const contact = await base.crmContact.create({ data: { companyId, fullName: 'Subject Alpha', email } });
    await base.crmContact.create({ data: { companyId, fullName: 'Subject Alpha', email: `other-${email}` } });
    expect((await run(() => service.subjectOptions(job.id, 'auth_users', 'alpha', undefined, actor))).items.map(r => r.value)).toEqual([user.id]);
    expect((await run(() => service.subjectOptions(job.id, 'crm_contacts', 'bject', undefined, actor))).items.map(r => r.value)).toEqual([contact.id]);
    expect((await run(() => service.subjectOptions(job.id, 'crm_contacts', '', randomUUID(), actor))).items).toEqual([]);
    expect(await base.piiResidualOperation.count({ where: { tenantId, jobId: job.id } })).toBe(0);
  });
  it('position-only preserves login, access, all credential rows and replay caches; native profile cannot restore position', async () => {
    const s = await subject(), p = await preview(s, 'field-redaction');
    const credentialsBefore = { token: s.token, grant: s.grant, code: s.code, reset: s.reset, cache: s.cache };
    await confirm(s.job.id, p);
    const saved = await base.authUser.findUniqueOrThrow({ where: { id: s.user.id } });
    expect(saved).toMatchObject({ login: s.user.login, passwordHash: s.user.passwordHash, isActive: true, authorizationEpoch: 0, identityVersion: 0, position: null });
    expect(await base.apiToken.findUnique({ where: { id: s.token.id } })).toEqual(credentialsBefore.token);
    expect(await base.mcpOAuthGrant.findUnique({ where: { id: s.grant.id } })).toEqual(credentialsBefore.grant);
    expect(await base.mcpOAuthAuthorizationCode.findUnique({ where: { id: s.code.id } })).toEqual(credentialsBefore.code);
    expect(await base.passwordResetToken.findUnique({ where: { id: s.reset.id } })).toEqual(credentialsBefore.reset);
    expect(await base.apiIdempotencyKey.findUnique({ where: { id: s.cache.id } })).toEqual(credentialsBefore.cache);
    await expect(run(() => auth.getCurrentUser(s.session))).resolves.toMatchObject({ id: s.user.id });
    await expect(run(() => auth.authenticateBearerToken(s.pat))).resolves.toMatchObject({ user: { id: s.user.id } });
    await expect(run(() => auth.authenticateBearerToken(s.access))).resolves.toMatchObject({ user: { id: s.user.id } });
    await run(() => auth.updateMyProfile(s.user.id, { outOfOffice: true }));
    expect((await base.authUser.findUniqueOrThrow({ where: { id: s.user.id } })).position).toBeNull();
    await expect(run(() => auth.updateMyProfile(s.user.id, { position: s.user.position }))).rejects.toThrow('cannot be restored');
  });

  it('identity effect revokes typed access and registry, removes only selected private cache, and replays exact receipt once', async () => {
    const s = await subject(), unrelated = await subject(), p = await preview(s, 'identity-erasure');
    expect(JSON.stringify(p.results)).toContain('revokeAuthUserResets');
    const first = await confirm(s.job.id, p), again = await confirm(s.job.id, p);
    expect(again).toEqual(first);
    expect(await run(() => service.get(s.job.id, p.operationId, actor))).toEqual(first);
    const saved = await base.authUser.findUniqueOrThrow({ where: { id: s.user.id } });
    expect(saved).toMatchObject({ login: `erased-${s.user.id}`, email: null, isActive: false, passwordHash: null, authorizationEpoch: 1, inviteToken: null });
    expect(await base.authUserIdentifier.count({ where: { tenantId, normalizedIdentifier: s.user.email! } })).toBe(0);
    expect(await base.authUserIdentifier.count({ where: { tenantId, userId: s.user.id, normalizedIdentifier: saved.login } })).toBe(1);
    expect((await base.apiToken.findUniqueOrThrow({ where: { id: s.token.id } })).revokedAt).not.toBeNull();
    expect((await base.mcpOAuthGrant.findUniqueOrThrow({ where: { id: s.grant.id } })).revokedAt).not.toBeNull();
    expect(await base.mcpOAuthAuthorizationCode.findUnique({ where: { id: s.code.id } })).toBeNull();
    expect(await base.passwordResetToken.findUnique({ where: { id: s.reset.id } })).toBeNull();
    expect(await base.passwordResetToken.findUnique({ where: { id: s.portalReset.id } })).toEqual(s.portalReset);
    expect(await base.apiIdempotencyKey.findUnique({ where: { id: s.cache.id } })).toMatchObject({ responseJson: { retention: 'private-replay-redacted/v1' } });
    expect(await base.apiIdempotencyKey.findUnique({ where: { id: s.protectedCache.id } })).toEqual(s.protectedCache);
    expect(await base.authUser.findUnique({ where: { id: unrelated.user.id } })).toEqual(unrelated.user);
    for (const token of [s.session, s.pat, s.access]) await expect(run(() => auth.authenticateBearerToken(token))).rejects.toThrow();
    await expect(run(() => auth.login({ login: s.user.login, password: s.password, tenantId }))).rejects.toThrow();
    await expect(run(() => auth.resetPassword(s.reset.token, s.password))).rejects.toThrow('reset link');
    await expect(run(() => auth.createApiToken(auth.identityActorFromRecord(s.user), { name: 'late' }))).rejects.toThrow();
    await expect(run(() => auth.acceptInvite(s.user.inviteToken!, { login: 'restore', password: s.password }))).rejects.toThrow();
    await expect(run(() => auth.resendInvite(s.user.id, actor))).rejects.toThrow('cannot be reinvited');
    await expect(run(() => auth.setUserActive(s.user.id, { isActive: true }, actor))).rejects.toThrow('cannot be reactivated');
    expect((await run(() => auth.getUserWorkspace(s.user.id))).user).toMatchObject({ login: saved.login, isActive: false });
    expect(await base.piiAnonymizationLog.count({ where: { tenantId, entityId: s.user.id } })).toBe(1);
    expect(await base.authAuditEvent.count({ where: { tenantId, entityId: p.operationId } })).toBe(1);
  });

  it('explicit contact without email preserves IDs and neighbouring Unicode text; native stale position is rejected', async () => {
    const s = await subject(), notes = 'א 😀 Олег | Jane';
    const c = await base.crmContact.create({ data: { companyId, fullName: 'Synthetic', positionTitle: 'Private role', notes } });
    const p = await run(() => service.preview(s.job.id, { kind: IDENTITY_OPERATION_KIND, idempotencyKey: randomUUID(), targets: [{ family: 'crm_contacts', id: c.id,
      subjectConfirmed: true, notEvidence: true, effect: 'field-redaction', fields: [{ field: 'notes', sourceDigest: residualDigest(notes), spans: [{ start: 4, end: 8 }] },
        { field: 'positionTitle', sourceDigest: residualDigest(c.positionTitle), wholeField: true }] }] }, actor));
    await confirm(s.job.id, p);
    expect(await base.crmContact.findUnique({ where: { id: c.id } })).toMatchObject({ companyId, fullName: c.fullName, email: null, positionTitle: null, notes: 'א 😀 [Erased] | Jane' });
    await expect(run(() => companies.updateContact(companyId, c.id, { fullName: c.fullName, email: '', phone: '', positionTitle: 'Private role', isPrimary: false }, actor))).rejects.toThrow('cannot be restored');
  });

  it('rejects effect tampering, stale sources, foreign IDs, AI principals, and permissions lost after preview', async () => {
    const s = await subject(), p = await preview(s, 'field-redaction');
    await expect(run(() => service.confirm(s.job.id, p.operationId, { previewDigest: p.previewDigest, effect: 'identity-erasure' }, actor))).rejects.toThrow();
    await base.authUser.update({ where: { id: s.user.id }, data: { position: 'changed' } });
    await expect(confirm(s.job.id, p)).rejects.toThrow('changed');
    const foreign = await base.authUser.create({ data: { tenantId: otherTenant, login: randomUUID(), displayName: 'Foreign' } });
    await expect(review(s.job.id, 'auth_users', foreign.id)).rejects.toThrow();
    await expect(run(() => service.review(s.job.id, { kind: IDENTITY_OPERATION_KIND, family: 'auth_users', id: s.user.id }, { ...actor, principalType: 'ai' }))).rejects.toThrow();
    const fresh = await subject(), next = await preview(fresh, 'identity-erasure');
    await base.authUser.update({ where: { id: actor.id }, data: { rolesJson: [] } });
    try {
      await expect(confirm(fresh.job.id, next)).rejects.toThrow('permission');
      await expect(run(() => service.get(fresh.job.id, next.operationId, actor))).rejects.toThrow('permission');
    } finally { await base.authUser.update({ where: { id: actor.id }, data: { rolesJson: ['system_admin'] } }); }
    expect(await base.authUser.findUnique({ where: { id: fresh.user.id } })).toEqual(fresh.user);
  });

  it('audit failure rolls back identity, credentials, cache, logs and durable receipt together', async () => {
    const s = await subject(), p = await preview(s, 'identity-erasure');
    const failure = jest.spyOn(audit, 'recordEventDurably').mockRejectedValueOnce(new Error('synthetic audit failed'));
    try { await expect(confirm(s.job.id, p)).rejects.toThrow('synthetic audit'); } finally { failure.mockRestore(); }
    expect(await base.authUser.findUnique({ where: { id: s.user.id } })).toEqual(s.user);
    expect(await base.apiToken.findUnique({ where: { id: s.token.id } })).toEqual(s.token);
    expect(await base.apiIdempotencyKey.findUnique({ where: { id: s.cache.id } })).toEqual(s.cache);
    expect(await base.piiAnonymizationLog.count({ where: { tenantId, entityId: s.user.id } })).toBe(0);
    expect((await base.piiResidualOperation.findUniqueOrThrow({ where: { id: p.operationId } })).state).toBe('preview');
  });

  it('serializes a native profile edit behind identity commit and prevents post-commit resurrection', async () => {
    const s = await subject(), p = await preview(s, 'identity-erasure');
    let entered!: () => void, release!: () => void;
    const ready = new Promise<void>(resolve => { entered = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
    const original = audit.recordEventDurably.bind(audit);
    const barrier = jest.spyOn(audit, 'recordEventDurably').mockImplementationOnce(async (...args) => { entered(); await gate; return original(...args); });
    const erasing = confirm(s.job.id, p);
    try {
      await ready;
      const editing = run(() => auth.updateMyProfile(s.user.id, { displayName: 'late stale identity', position: s.user.position }));
      const rejected = expect(editing).rejects.toThrow('inactive');
      release(); await erasing; await rejected;
    } finally { release(); barrier.mockRestore(); }
    expect((await base.authUser.findUniqueOrThrow({ where: { id: s.user.id } })).displayName).toBe('[Erased]');
  });

  it('retains substitute display name after native profile writes and never returns a foreign or erased substitute name', async () => {
    const owner = await subject(), substitute = await subject();
    await run(() => auth.updateMyProfile(owner.user.id, { substituteUserId: substitute.user.id }));
    expect((await run(() => auth.getUserWorkspace(owner.user.id))).user.substituteUserName).toBe(substitute.user.displayName);
    const p = await preview(substitute, 'identity-erasure'); await confirm(substitute.job.id, p);
    expect((await run(() => auth.getUserWorkspace(owner.user.id))).user.substituteUserName).toBeNull();
    const foreign = await base.authUser.create({ data: { tenantId: otherTenant, login: randomUUID(), displayName: 'Foreign private name' } });
    await base.authUser.update({ where: { id: owner.user.id }, data: { substituteUserId: foreign.id } });
    expect((await run(() => auth.getUserWorkspace(owner.user.id))).user.substituteUserName).toBeNull();
  });
});
