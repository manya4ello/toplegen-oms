import { createHash, randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { lockPortalUserFence } from '../portal/portal-user-fence';
import { RetentionCredentialsService, CredentialSource } from './retention-credentials.service';
import { RETENTION_POLICY_VERSION } from './retention-category-policy';

const describePg = process.env.RETENTION_CREDENTIALS_PG_TESTS === 'true' ? describe : describe.skip;
jest.setTimeout(30000);
describePg('U2 credential retention actual PostgreSQL, synthetic only', () => {
  const context = new TenantContextService();
  const tenantId = randomUUID(), otherTenant = randomUUID(), userId = randomUUID(), portalId = randomUUID();
  const old = new Date('2020-01-01'), now = new Date('2026-10-22T12:00:00Z');
  let db: PrismaService, adapter: RetentionCredentialsService, membershipId: string;
  const run = <T>(work: () => T) => context.run(tenantId, work);
  const candidate = async (source: CredentialSource, id: string) => {
    const found = (await run(() => adapter.preview(tenantId, source, null, 100, now))).items.find(item => item.id === id);
    if (!found) throw new Error(`Missing synthetic ${source} candidate`);
    return found;
  };
  beforeAll(async () => {
    if (!process.env.TEST_POSTGRES_URL || process.env.TEST_POSTGRES_URL !== process.env.DATABASE_URL || process.env.DATABASE_AUTO_CONNECT !== 'true' || process.env.TENANT_GUARD_GLOBAL !== 'true') throw new Error('Requires isolated PostgreSQL and enabled tenant guard');
    const base = new PrismaService(context); await base.connectIfConfigured(); db = wrapPrismaServiceWithTenantGuard(base); adapter = new RetentionCredentialsService(db);
    await db.authUser.create({ data: { id: userId, tenantId, login: `retention-${userId}`, displayName: 'Synthetic' } });
    await db.portalUser.create({ data: { id: portalId, email: `${portalId}@example.test`, name: 'Synthetic' } });
    membershipId = (await db.portalUserTenant.create({ data: { portalUserId: portalId, tenantId, status: 'active' } })).id;
    // Fixture-only activation. Public activation remains blocked until U7 + owner-reviewed preview.
    await db.retentionExecutionState.create({ data: { tenantId, policyVersion: RETENTION_POLICY_VERSION, revision: 1, mode: 'active', approvedRunId: randomUUID(), activatedBy: userId, activatedAt: old } });
  });
  afterAll(async () => {
    if (!db) return;
    await db.portalTelegramChallenge.deleteMany({ where: { tenantId } });
    await db.passwordResetToken.deleteMany({ where: { userId: { in: [userId, portalId] } } });
    await db.mcpOAuthGrant.deleteMany({ where: { tenantId } });
    await db.mcpOAuthAuthorizationCode.deleteMany({ where: { tenantId } });
    await db.mcpOAuthClient.deleteMany({ where: { clientId: `synthetic-${tenantId}` } });
    await db.emailOAuthAuthorization.deleteMany({ where: { tenantId } });
    await db.portalUserTenant.deleteMany({ where: { portalUserId: portalId } });
    await db.portalUser.delete({ where: { id: portalId } });
    await db.authUser.delete({ where: { id: userId } });
    await db.retentionHold.deleteMany({ where: { tenantId } });
    await db.retentionExecutionState.delete({ where: { tenantId } });
    await db.$disconnect();
  });
  it('minimizes terminal reset once, leaves live recovery and shared identities untouched', async () => {
    const row = await db.passwordResetToken.create({ data: { userId, token: randomUUID(), expiresAt: old, usedAt: old } });
    const c = await candidate('reset', row.id);
    expect(c.eligible).toBe(true);
    expect(await run(() => adapter.cleanup(tenantId, c, 1, now))).toMatchObject({ status: 'cleaned' });
    expect((await db.passwordResetToken.findUniqueOrThrow({ where: { id: row.id } })).token).toBe(`retired:${row.id}`);
    expect(await run(() => adapter.cleanup(tenantId, c, 1, now))).toMatchObject({ status: 'source_changed' });
    const live = await db.passwordResetToken.create({ data: { userId, token: randomUUID(), expiresAt: old, usedAt: old, recoveryGrantHash: randomUUID(), recoveryExpiresAt: new Date('2030-01-01') } });
    expect((await candidate('reset', live.id)).reason).toBe('recovery_window');
    const shared = await db.passwordResetToken.create({ data: { userId: portalId, userType: 'portal_user', token: randomUUID(), expiresAt: old } });
    await db.portalUserTenant.create({ data: { portalUserId: portalId, tenantId: otherTenant } });
    expect((await candidate('reset', shared.id)).reason).toBe('shared_identity');
    await db.portalUserTenant.delete({ where: { portalUserId_tenantId: { portalUserId: portalId, tenantId: otherTenant } } });
  });
  it('preserves the pending-invite contract and rejects stale policy and foreign tenant', async () => {
    await db.authUser.update({ where: { id: userId }, data: { inviteToken: randomUUID(), inviteExpiresAt: old } });
    const c = await candidate('auth_invite', userId);
    await expect(run(() => adapter.cleanup(tenantId, c, 0, now))).rejects.toThrow('not activated');
    expect((await adapter.preview(otherTenant, 'auth_invite', null, 100, now)).items).toHaveLength(0);
    expect(await run(() => adapter.cleanup(tenantId, c, 1, now))).toMatchObject({ status: 'cleaned' });
    expect((await db.authUser.findUniqueOrThrow({ where: { id: userId } })).inviteToken).toBe(`retired:${userId}`);
  });
  it('holds remain effective after their review date', async () => {
    const token = await db.apiToken.create({ data: { tenantId, userId, name: 'Private device', prefix: 'secret', tokenHash: randomUUID(), expiresAt: old } });
    const c = await candidate('api_token', token.id);
    const hold = await db.retentionHold.create({ data: { tenantId, categoryId: c.categoryId, subjectType: c.source, subjectId: c.id, ownerUserId: userId, reason: 'Synthetic hold', assignedAt: new Date('2019-12-01'), reviewAt: old } });
    expect(await run(() => adapter.cleanup(tenantId, c, 1, now))).toMatchObject({ status: 'hold' });
    await db.retentionHold.delete({ where: { id: hold.id } });
    expect(await run(() => adapter.cleanup(tenantId, c, 1, now))).toMatchObject({ status: 'cleaned' });
    expect(await db.apiToken.findUniqueOrThrow({ where: { id: token.id } })).toMatchObject({ name: '', prefix: '', tokenHash: `retired:${token.id}` });
  });
  it('waits for the native Telegram fence and refuses a newer candidate generation', async () => {
    const row = await db.portalTelegramChallenge.create({ data: { tenantId, membershipId, portalUserId: portalId, bindingId: randomUUID(), generation: 1, nonceHash: randomUUID(), state: 'candidate', candidateVersion: 1, expiresAt: old, chatId: 'private-chat' } });
    const c = await candidate('telegram', row.id);
    let release!: () => void, locked!: () => void;
    const ready = new Promise<void>(resolve => { locked = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const writer = db.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`portal-telegram:${tenantId}`}, 0))`;
      await lockPortalUserFence(tx, portalId); locked(); await gate;
      await tx.portalTelegramChallenge.update({ where: { id: row.id }, data: { candidateVersion: 2, chatId: 'newer-chat' } });
    });
    await ready;
    const cleanup = run(() => adapter.cleanup(tenantId, c, 1, now));
    release(); await writer;
    expect(await cleanup).toMatchObject({ status: 'source_changed' });
    expect((await db.portalTelegramChallenge.findUniqueOrThrow({ where: { id: row.id } })).chatId).toBe('newer-chat');
    expect(await run(async () => adapter.cleanup(tenantId, await candidate('telegram', row.id), 1, now))).toMatchObject({ status: 'cleaned' });
    expect(await db.portalTelegramChallenge.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ chatId: null, payloadClearedAt: now, nonceHash: `retired:${row.id}` });
  });
  it('keeps spent hashes until the entire grant family ends, then minimizes the receipt', async () => {
    const clientId = `synthetic-${tenantId}`;
    await db.mcpOAuthClient.create({ data: { clientId, clientName: 'Synthetic', redirectUris: ['https://example.test/cb'] } });
    const grant = await db.mcpOAuthGrant.create({ data: { clientId, tenantId, userId, accessTokenHash: randomUUID(), refreshTokenHash: randomUUID(), tokenPrefix: 'private', resource: 'https://example.test', scope: 'mcp', accessExpiresAt: old, refreshExpiresAt: old } });
    const hash = randomUUID();
    await db.mcpOAuthTokenHistory.create({ data: { grantId: grant.id, tokenHash: hash, kind: 'refresh', spentAt: old, expiresAt: new Date('2030-01-01') } });
    expect((await candidate('oauth_grant', grant.id)).eligible).toBe(false);
    expect(await db.mcpOAuthTokenHistory.findUnique({ where: { tokenHash: hash } })).not.toBeNull();
    await db.mcpOAuthTokenHistory.update({ where: { tokenHash: hash }, data: { expiresAt: old } });
    const c = await candidate('oauth_grant', grant.id);
    expect(await run(() => adapter.cleanup(tenantId, c, 1, now))).toMatchObject({ status: 'cleaned' });
    expect(await db.mcpOAuthTokenHistory.count({ where: { grantId: grant.id } })).toBe(0);
    expect(await db.mcpOAuthGrant.findUniqueOrThrow({ where: { id: grant.id } })).toMatchObject({ refreshTokenHash: `retired:${grant.id}`, resource: '', scope: '' });
  });
  it('minimizes portal invite/PAT, authorization code and completed email OAuth without touching live credentials', async () => {
    await db.portalUserTenant.update({ where: { id: membershipId }, data: { inviteToken: randomUUID(), inviteExpiresAt: old } });
    const portalToken = await db.portalApiToken.create({ data: { tenantId, portalUserId: portalId, name: 'Private device', prefix: 'secret', tokenHash: randomUUID(), expiresAt: old } });
    const liveToken = await db.portalApiToken.create({ data: { tenantId, portalUserId: portalId, name: 'Live device', prefix: 'live', tokenHash: randomUUID(), expiresAt: new Date('2030-01-01') } });
    const clientId = `synthetic-${tenantId}`;
    await db.mcpOAuthClient.upsert({ where: { clientId }, update: {}, create: { clientId, clientName: 'Synthetic', redirectUris: ['https://example.test/cb'] } });
    const code = await db.mcpOAuthAuthorizationCode.create({ data: { clientId, tenantId, userId, codeHash: randomUUID(), redirectUri: 'https://example.test/private-cb', codeChallenge: 'private-challenge', resource: 'https://example.test', scope: 'mcp', expiresAt: old, consumedAt: old } });
    const email = await db.emailOAuthAuthorization.create({ data: { tenantId, actorUserId: userId, sessionIdHash: 'a'.repeat(64), authorizationEpoch: 0, provider: 'GOOGLE', ownership: 'PERSONAL', requestedMailboxAddress: 'private@example.test', stateHash: createHash('sha256').update(randomUUID()).digest('hex'), callbackUrl: 'https://example.test/cb', returnContext: 'PERSONAL_SETTINGS', issuer: 'https://accounts.google.com', clientId: 'synthetic-client', authorizationEndpoint: 'https://example.test/authorize', tokenEndpoint: 'https://example.test/token', status: 'COMPLETED', providerSubject: 'private-subject', providerMailboxId: 'private-mailbox', expiresAt: old, completedAt: old } });
    for (const [source, id] of [['portal_invite', membershipId], ['portal_token', portalToken.id], ['oauth_code', code.id], ['email_oauth', email.id]] as const) {
      const c = await candidate(source, id);
      expect(c.eligible).toBe(true);
      expect(await run(() => adapter.cleanup(tenantId, c, 1, now))).toMatchObject({ status: 'cleaned' });
      expect((await candidate(source, id)).reason).toBe('already_minimized');
    }
    expect(await db.portalUserTenant.findUniqueOrThrow({ where: { id: membershipId } })).toMatchObject({ status: 'active', inviteToken: `retired:${membershipId}` });
    expect(await db.portalApiToken.findUniqueOrThrow({ where: { id: portalToken.id } })).toMatchObject({ tokenHash: `retired:${portalToken.id}`, name: '', prefix: '' });
    expect(await db.portalApiToken.findUniqueOrThrow({ where: { id: liveToken.id } })).toMatchObject({ tokenHash: liveToken.tokenHash, name: 'Live device' });
    expect(await db.mcpOAuthAuthorizationCode.findUniqueOrThrow({ where: { id: code.id } })).toMatchObject({ codeHash: `retired:${code.id}`, codeChallenge: '', redirectUri: '', resource: '', scope: '' });
    expect(await db.emailOAuthAuthorization.findUniqueOrThrow({ where: { id: email.id } })).toMatchObject({ stateHash: createHash('sha256').update(`retired:${email.id}`).digest('hex'), sessionIdHash: '0'.repeat(64), requestedMailboxAddress: null, correlationHash: null, pkceEnvelope: null, nonceHash: null, providerSubject: null, providerMailboxId: null, status: 'COMPLETED' });
  });
});
