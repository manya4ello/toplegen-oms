import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { AuthService } from '../auth/auth.service';
import { hashPassword } from '../auth/auth.seed';
import type { AuthUser } from '../auth/auth.types';
import { AuditService } from '../users/audit.service';
import { PortalAuthService, type PortalPrincipal } from '../portal/portal-auth.service';
import { PortalService } from '../portal/portal.service';
import { PortalTelegramLinkService } from '../portal/portal-telegram-link.service';
import { PortalIdempotencyService } from '../portal/portal-idempotency.service';
import { lockPortalUserFence } from '../portal/portal-user-fence';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { PiiPortalErasureService } from './pii-portal-erasure.service';
import { PiiResidualErasureService } from './pii-residual-erasure.service';
import { PORTAL_OPERATION_KIND } from './pii-residual-erasure.types';

const suite = process.env.BUG158_PORTAL_PG_TESTS === 'true' ? describe : describe.skip;
suite('portal identity erasure: access revocation and concurrent native writers', () => {
  const tenantId = randomUUID(), otherTenant = randomUUID(), companyId = randomUUID();
  const context = new TenantContextService(), requests = new RequestContextService();
  let base: PrismaService, db: PrismaService, auth: AuthService, audit: AuditService, service: PiiResidualErasureService;
  let portal: PortalAuthService, settings: PortalService, links: PortalTelegramLinkService, cache: PortalIdempotencyService, actor: AuthUser;
  const oldSecret = process.env.AUTH_SESSION_SECRET;
  const inTenant = <T>(t: string, fn: () => T) => context.run(t, fn);
  const run = <T>(fn: () => T, who = actor) => context.run(who.tenantId, () => requests.run({ requestId: randomUUID(),
    auth: { source: 'session', actorUserId: who.id, sessionId: randomUUID(), authorizationEpoch: 0 } }, fn));
  let binding: { id: string; tenantId: string; generation: number; botUsername: string; active: boolean };
  const provider = jest.fn(() => { throw new Error('Real provider call forbidden'); });
  beforeAll(async () => {
    if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true'
      || process.env.TENANT_GUARD_GLOBAL !== 'true') throw new Error('Isolated guarded PostgreSQL required');
    process.env.AUTH_SESSION_SECRET = 'synthetic-only-bug158-portal-session-secret';
    base = new PrismaService(context); await base.connectIfConfigured(); db = wrapPrismaServiceWithTenantGuard(base);
    for (const id of [tenantId, otherTenant]) await base.tenant.create({ data: { id, slug: `u10-${id}`, name: 'Synthetic U10', isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    await base.crmCompany.create({ data: { id: companyId, tenantId, displayName: 'Synthetic company', legalName: 'Synthetic company' } });
    const operator = await base.authUser.create({ data: { tenantId, login: randomUUID(), displayName: 'Synthetic operator', rolesJson: ['system_admin'] } });
    audit = new AuditService(db, context, requests);
    auth = new AuthService(db, audit, {} as never, context, { check: async () => ({ locked: false, failures: 0 }), record: async () => undefined } as never, {} as never);
    actor = auth.identityActorFromRecord(operator);
    const adapter = new PiiPortalErasureService(db, context, requests, auth, audit);
    service = new PiiResidualErasureService(db, context, requests, audit, {} as never, {} as never, {} as never, undefined, adapter);
    portal = new PortalAuthService(db, { check: async () => ({ locked: false, failures: 0 }), record: async () => undefined } as never,
      { isSingleCompany: false, assertTenantAllowed: () => undefined } as DeploymentProfileService);
    // Every outbound email is a synthetic stub. No real provider credentials.
    jest.spyOn(portal as unknown as { sendTransactionalEmail: () => Promise<boolean> }, 'sendTransactionalEmail').mockResolvedValue(true);
    settings = new PortalService(db, portal, {} as never, {} as never, context, {} as never);
    binding = { id: randomUUID(), tenantId, generation: 1, botUsername: 'synthetic_bot', active: true };
    links = new PortalTelegramLinkService(db, context, { current: async () => ({ binding }), activate: async () => ({ binding }), authenticate: async () => ({ binding }), send: provider } as never);
    cache = new PortalIdempotencyService(db);
  });
  afterAll(async () => { process.env.AUTH_SESSION_SECRET = oldSecret; await base?.$disconnect(); });

  async function subject(shared = false) {
    const password = 'Synthetic-Portal-Password-987!', email = `${randomUUID()}@example.test`;
    const user = await base.portalUser.create({ data: { email, name: 'Synthetic private name', passwordHash: hashPassword(password) } });
    const member = await base.portalUserTenant.create({ data: { portalUserId: user.id, tenantId, companyId, companyName: 'Preserved company', status: 'active', inviteToken: randomUUID(), telegramChatId: 'synthetic-private-chat' } });
    const other = shared ? await base.portalUserTenant.create({ data: { portalUserId: user.id, tenantId: otherTenant, companyName: 'Other private company', status: 'active' } }) : null;
    const job = await base.dataErasureJob.create({ data: { tenantId, targetEmail: email, requestedBy: 'synthetic', status: 'completed' } });
    const cookie = portal.signToken(user, member, [tenantId, ...(other ? [otherTenant] : [])]);
    const principal = portal.verifyToken(cookie);
    const token = await inTenant(tenantId, () => portal.createApiToken(principal, { name: 'Synthetic private token' }));
    const otherCookie = other ? portal.signToken(user, other, [tenantId, otherTenant]) : null;
    const otherToken = otherCookie ? await inTenant(otherTenant, () => portal.createApiToken(portal.verifyToken(otherCookie), { name: 'Other private token' })) : null;
    const reset = await base.passwordResetToken.create({ data: { userId: user.id, userType: 'portal_user', recoveryTenantId: tenantId, token: randomUUID(), expiresAt: new Date('2030-01-01') } });
    const legacyReset = await base.passwordResetToken.create({ data: { userId: user.id, userType: 'portal_user', token: randomUUID(), expiresAt: new Date('2030-01-01') } });
    const wrongType = await base.passwordResetToken.create({ data: { userId: user.id, userType: 'auth_user', token: randomUUID(), expiresAt: new Date('2030-01-01') } });
    const otherReset = other ? await base.passwordResetToken.create({ data: { userId: user.id, userType: 'portal_user', recoveryTenantId: otherTenant, token: randomUUID(), expiresAt: new Date('2030-01-01') } }) : null;
    const challenge = await base.portalTelegramChallenge.create({ data: { tenantId, portalUserId: user.id, membershipId: member.id, bindingId: binding.id, generation: 1, nonceHash: randomUUID(), state: 'candidate', candidateVersion: 1,
      chatId: '1234567', userId: '1234567', displayName: 'Synthetic private name', username: 'synthetic_private', expiresAt: new Date('2030-01-01') } });
    const cached = await base.portalApiIdempotencyKey.create({ data: { tenantId, portalUserId: user.id, keyHash: randomUUID(), method: 'POST', path: '/portal/api/v1/rfqs', requestHash: randomUUID(), statusCode: 200, responseJson: { name: user.name }, expiresAt: new Date('2030-01-01') } });
    return { user, member, other, job, password, cookie, principal, token, otherCookie, otherToken, reset, legacyReset, wrongType, otherReset, challenge, cached };
  }
  const review = (s: Awaited<ReturnType<typeof subject>>) => run(() => service.review(s.job.id, { kind: PORTAL_OPERATION_KIND, portalUserId: s.user.id, membershipId: s.member.id }, actor)) as Promise<{ sourceDigest: string }>;
  async function preview(s: Awaited<ReturnType<typeof subject>>) {
    const r = await review(s);
    return run(() => service.preview(s.job.id, { kind: PORTAL_OPERATION_KIND, idempotencyKey: randomUUID(), targets: [{ portalUserId: s.user.id, membershipId: s.member.id, subjectConfirmed: true, sourceDigest: r.sourceDigest }] }, actor));
  }
  const confirm = (s: Awaited<ReturnType<typeof subject>>, p: { operationId: string; previewDigest: string }) => run(() => service.confirm(s.job.id, p.operationId, { previewDigest: p.previewDigest }, actor));

  it('selects only the subject membership in the current organization for review', async () => {
    const { user, member, other, job } = await subject(true);
    const matches = await run(() => service.subjectOptions(job.id, 'portal_users', 'private', undefined, actor));
    expect(matches.items).toHaveLength(1);
    expect(matches.items[0]).toMatchObject({ value: user.id, key: member.id });
    expect(JSON.stringify(matches)).not.toContain(other!.id);
    expect((await run(() => service.subjectOptions(job.id, 'portal_users', 'different name', undefined, actor))).items).toEqual([]);
    expect(await base.piiResidualOperation.count({ where: { tenantId, jobId: job.id } })).toBe(0);
  });
  it('exclusive identity revokes native password/cookie/token/invite/reset/challenge and replays exact receipt once', async () => {
    const s = await subject(), p = await preview(s);
    const quote = await base.salesQuotation.create({ data: { tenantId, quotationNo: randomUUID(), status: 'accepted', currentRevisionNo: 1, requesterCompanyName: 'Preserved company', requesterCompanyId: companyId,
      responsibleUserName: 'Synthetic', currencyCode: 'USD', totalAmount: '10', validUntil: '2030-01-01', revisionsJson: [], timelineJson: [], documentStatusLegal: 'accepted', documentAcceptedBy: s.user.email } });
    const order = await base.salesOrder.create({ data: { tenantId, orderNo: randomUUID(), status: 'confirmed', companyId, customerCompanyName: 'Preserved company', responsibleUserName: 'Synthetic', currencyCode: 'USD', totalAmount: '10', promisedDate: '2030-01-01',
      linkedQuotationNo: quote.quotationNo, linkedQuotationId: quote.id, linkedRfqNo: '', paymentTerms: '', incoterm: '', balanceSummary: '', nextAction: '', linesJson: [], fulfillmentJson: {}, linkedQuotationJson: {}, linkedShipmentsJson: [], timelineJson: [] } });
    const first = await confirm(s, p);
    expect(await confirm(s, p)).toEqual(first);
    expect(await run(() => service.get(s.job.id, p.operationId, actor))).toEqual(first);
    expect(await base.portalUser.findUnique({ where: { id: s.user.id } })).toMatchObject({ email: `erased-${s.user.id}@invalid.example`, name: '[Erased]', passwordHash: null, authorizationEpoch: 1 });
    expect(await base.portalUserTenant.findUnique({ where: { id: s.member.id } })).toMatchObject({ companyId, companyName: s.member.companyName, status: 'suspended', inviteToken: null, telegramChatId: null });
    for (const value of [s.cookie, s.token.token]) await expect(inTenant(tenantId, () => portal.authenticateBearerToken(value))).rejects.toThrow();
    // The token row itself is revoked and unnamed, not just unusable because the membership is suspended.
    const revoked = await base.portalApiToken.findUniqueOrThrow({ where: { id: s.token.item.id } });
    expect(revoked.revokedAt).not.toBeNull(); expect(revoked.name).toBe('[Erased]');
    await expect(inTenant(tenantId, () => portal.login(s.user.email, s.password))).rejects.toThrow();
    await expect(inTenant(tenantId, () => portal.resetPassword(s.reset.token, s.password))).rejects.toThrow();
    await expect(inTenant(tenantId, () => portal.acceptInvite(s.member.inviteToken!, s.password))).rejects.toThrow();
    expect(await base.passwordResetToken.findUnique({ where: { id: s.legacyReset.id } })).toBeNull();
    expect(await base.passwordResetToken.findUnique({ where: { id: s.wrongType.id } })).toEqual(s.wrongType);
    expect(await base.portalApiIdempotencyKey.findUnique({ where: { id: s.cached.id } })).toMatchObject({ responseJson: { retention: 'private-replay-redacted/v1' } });
    expect(await base.portalTelegramChallenge.findUnique({ where: { id: s.challenge.id } })).toMatchObject({ state: 'revoked', chatId: null, userId: null, displayName: null, username: null });
    await expect(links.confirm(s.principal, s.challenge.id, 1)).rejects.toThrow();
    expect(await base.piiAnonymizationLog.count({ where: { tenantId, entityId: s.member.id } })).toBe(1);
    expect(await base.authAuditEvent.count({ where: { tenantId, entityId: p.operationId } })).toBe(1);
    expect(await base.salesQuotation.findUnique({ where: { id: quote.id } })).toEqual(quote);
    expect(await base.salesOrder.findUnique({ where: { id: order.id } })).toEqual(order);
    expect(provider).not.toHaveBeenCalled();
  });

  it('shared identity preserves other valid cookie/token/password, global fields and other membership with no foreign detail in receipt', async () => {
    const s = await subject(true);
    const otherChallenge = await base.portalTelegramChallenge.create({ data: { ...s.challenge, id: randomUUID(), tenantId: otherTenant, membershipId: s.other!.id, nonceHash: randomUUID() } });
    const otherCache = await base.portalApiIdempotencyKey.create({ data: { ...s.cached, id: randomUUID(), tenantId: otherTenant, keyHash: randomUUID(), responseJson: { name: 'Other private response' } } });
    const p = await preview(s), result = await confirm(s, p);
    expect(await base.portalUser.findUnique({ where: { id: s.user.id } })).toEqual(s.user);
    expect(await base.portalUserTenant.findUnique({ where: { id: s.other!.id } })).toEqual(s.other);
    expect(await base.portalTelegramChallenge.findUnique({ where: { id: otherChallenge.id } })).toEqual(otherChallenge);
    expect(await base.portalApiIdempotencyKey.findUnique({ where: { id: otherCache.id } })).toEqual(otherCache);
    for (const value of [s.cookie, s.token.token]) await expect(inTenant(tenantId, () => portal.authenticateBearerToken(value))).rejects.toThrow();
    for (const value of [s.otherCookie!, s.otherToken!.token]) await expect(inTenant(otherTenant, () => portal.authenticateBearerToken(value))).resolves.toBeDefined();
    expect(await base.portalApiToken.findUnique({ where: { id: s.otherToken!.item.id } })).toMatchObject({ revokedAt: null, name: 'Other private token' });
    await expect(inTenant(otherTenant, () => portal.login(s.user.email, s.password))).resolves.toBeDefined();
    // login's lastLoginAt is its own normal effect; password/epoch are untouched.
    await expect(inTenant(tenantId, () => settings.changePassword(s.principal, s.password, 'Another-Synthetic-Password-654!'))).rejects.toThrow();
    const saved = await base.portalUser.findUniqueOrThrow({ where: { id: s.user.id } });
    expect(saved).toMatchObject({ passwordHash: s.user.passwordHash, authorizationEpoch: 0, email: s.user.email, name: s.user.name });
    expect(await base.passwordResetToken.findUnique({ where: { id: s.otherReset!.id } })).toEqual(s.otherReset);
    expect(await base.passwordResetToken.findUnique({ where: { id: s.legacyReset.id } })).toEqual(s.legacyReset);
    await expect(inTenant(tenantId, () => portal.resetPassword(s.reset.token, s.password))).rejects.toThrow();
    await expect(inTenant(tenantId, () => portal.createInvite(tenantId, companyId, 'Company', s.user.email, 'Stale name', true, 'https://example.test'))).rejects.toThrow('cannot be reinvited');
    const serialized = JSON.stringify(result);
    for (const privateValue of [s.other!.id, otherTenant, s.other!.companyName, s.user.email, s.user.name, s.otherToken!.item.id]) expect(serialized).not.toContain(privateValue);
    expect(serialized).toContain('shared_global_identity_preserved');
  });

  it('rejects changed sources, lost native permissions, wrong membership, AI and audit failure atomically', async () => {
    const s = await subject(), p = await preview(s);
    await base.portalUserTenant.update({ where: { id: s.member.id }, data: { lang: 'he' } });
    await expect(confirm(s, p)).rejects.toThrow('changed');
    await expect(run(() => service.review(s.job.id, { kind: PORTAL_OPERATION_KIND, portalUserId: s.user.id, membershipId: randomUUID() }, actor))).rejects.toThrow();
    await expect(run(() => service.review(s.job.id, { kind: PORTAL_OPERATION_KIND, portalUserId: s.user.id, membershipId: s.member.id }, { ...actor, principalType: 'ai' }))).rejects.toThrow();
    const next = await preview(s);
    await base.authUser.update({ where: { id: actor.id }, data: { rolesJson: [] } });
    try { await expect(confirm(s, next)).rejects.toThrow('permissions'); } finally { await base.authUser.update({ where: { id: actor.id }, data: { rolesJson: ['system_admin'] } }); }
    const failure = jest.spyOn(audit, 'recordEventDurably').mockRejectedValueOnce(new Error('Synthetic audit failure'));
    try { await expect(confirm(s, next)).rejects.toThrow('Synthetic audit failure'); } finally { failure.mockRestore(); }
    expect(await base.portalUser.findUnique({ where: { id: s.user.id } })).toEqual(s.user);
    expect((await base.portalUserTenant.findUniqueOrThrow({ where: { id: s.member.id } })).status).toBe('active');
    expect(await base.portalApiIdempotencyKey.findUnique({ where: { id: s.cached.id } })).toEqual(s.cached);
    expect(await base.piiAnonymizationLog.count({ where: { tenantId, entityId: s.member.id } })).toBe(0);
    expect((await base.piiResidualOperation.findUniqueOrThrow({ where: { id: next.operationId } })).state).toBe('preview');
  });

  it('late in-flight native cache result cannot republish or return personal response after suspension', async () => {
    const s = await subject(true);
    let release!: () => void, entered!: () => void;
    const started = new Promise<void>(r => { entered = r; }), pause = new Promise<void>(r => { release = r; });
    const work = inTenant(tenantId, () => cache.run({ tenantId, portalUserId: s.user.id, key: randomUUID(), method: 'POST', path: '/portal/api/v1/rfqs', requestBody: {} }, async () => { entered(); await pause; return { name: s.user.name }; }));
    const rejected = expect(work).rejects.toThrow('Portal access revoked');
    await started;
    const p = await preview(s); await confirm(s, p); release(); await rejected;
    const retained = await base.portalApiIdempotencyKey.findMany({ where: { tenantId, portalUserId: s.user.id } });
    expect(retained).toHaveLength(2);
    for (const row of retained) expect(row.responseJson).toEqual({ retention: 'private-replay-redacted/v1' });
    expect(JSON.stringify(retained.map(row => row.responseJson))).not.toContain(s.user.name);
  });

  async function waitForBlockedFence(minimum = 1) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const rows = await base.$queryRaw<Array<{ count: bigint }>>`SELECT count(*) FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND wait_event_type = 'Lock' AND query LIKE '%portal_users%'`;
      if (Number(rows[0]?.count) >= minimum) return;
      await new Promise(r => setTimeout(r, 10));
    }
    throw new Error('Native writer did not wait on global portal fence');
  }
  it.each(['token', 'invite', 'exclusive-invite', 'accept', 'reset', 'challenge', 'start', 'password'] as const)('concurrent %s writer waits for erasure then cannot restore selected access', async kind => {
    const s = await subject(kind !== 'exclusive-invite');
    if (kind === 'accept') await base.portalUserTenant.update({ where: { id: s.member.id }, data: { status: 'invited' } });
    const p = await preview(s);
    let reached!: () => void, release!: () => void;
    const entered = new Promise<void>(r => { reached = r; }), pause = new Promise<void>(r => { release = r; });
    const original = audit.recordEventDurably.bind(audit);
    const hook = jest.spyOn(audit, 'recordEventDurably').mockImplementationOnce(async (...args) => { reached(); await pause; return original(...args); });
    const erasure = confirm(s, p); await entered;
    const writer = kind === 'token' ? inTenant(tenantId, () => portal.createApiToken(s.principal, { name: 'late' }))
      : kind === 'invite' || kind === 'exclusive-invite' ? inTenant(tenantId, () => portal.createInvite(tenantId, companyId, 'Company', s.user.email, 'Stale name', true, 'https://example.test'))
      : kind === 'accept' ? inTenant(tenantId, () => portal.acceptInvite(s.member.inviteToken!, s.password))
      : kind === 'reset' ? inTenant(tenantId, () => portal.resetPassword(s.reset.token, 'Synthetic-Reset-Password-123!'))
      : kind === 'challenge' ? links.confirm(s.principal, s.challenge.id, 1)
      : kind === 'start' ? links.start(s.principal)
      : inTenant(tenantId, () => settings.changePassword(s.principal, s.password, 'Synthetic-Next-Password-123!'));
    const rejected = expect(writer).rejects.toThrow();
    try { await waitForBlockedFence(); } finally { release(); hook.mockRestore(); }
    await erasure; await rejected;
    if (kind === 'exclusive-invite') expect(await base.portalUser.findUnique({ where: { id: s.user.id } })).toMatchObject({ email: `erased-${s.user.id}@invalid.example`, name: '[Erased]', passwordHash: null, authorizationEpoch: 1 });
    else expect(await base.portalUser.findUnique({ where: { id: s.user.id } })).toEqual(s.user);
    expect((await base.portalUserTenant.findUniqueOrThrow({ where: { id: s.member.id } })).status).toBe('suspended');
  });

  it('new membership committed under the native invite fence invalidates an exclusive preview', async () => {
    const s = await subject(), p = await preview(s);
    let reached!: () => void, release!: () => void;
    const entered = new Promise<void>(r => { reached = r; }), pause = new Promise<void>(r => { release = r; });
    const holder = base.$transaction(async tx => {
      await lockPortalUserFence(tx, s.user.id);
      reached(); await pause;
    }, { timeout: 15_000 });
    await entered;
    const writer = inTenant(otherTenant, () => portal.createInvite(otherTenant, randomUUID(), 'Other private company', s.user.email, 'Stale name', true, 'https://example.test'));
    await waitForBlockedFence();
    const erase = confirm(s, p); const rejected = expect(erase).rejects.toThrow('changed');
    try { await waitForBlockedFence(2); } finally { release(); }
    await holder;
    await writer; await rejected;
    expect(await base.portalUser.findUnique({ where: { id: s.user.id } })).toEqual(s.user);
    const next = await preview(s); expect(JSON.stringify(next)).toContain('selected-membership');
  });
});
