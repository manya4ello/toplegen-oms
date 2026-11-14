import { randomUUID } from 'node:crypto';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { PrismaClient, type Prisma } from '@prisma/client';
import { TenantContextService } from '../common/tenant-context.service';
import { AuditService } from '../users/audit.service';
import { AuthService } from './auth.service';
import { McpOAuthService } from './mcp-oauth.service';
import { hashMcpOAuthSecret } from './mcp-oauth.constants';
import type { AuthUser } from './auth.types';
import { UserCredentialsService } from './user-credentials.service';

const pg = process.env.USER_CREDENTIALS_PG_TESTS === 'true' ? describe : describe.skip;
const resource = 'https://synthetic-employee-credentials.example.test/mcp';
type Operation = 'list' | 'personal-tokens' | 'mcp-connections';
jest.setTimeout(60_000);

pg('employee credential administration on PostgreSQL', () => {
  let db: PrismaClient, auth: AuthService, audit: AuditService, service: UserCredentialsService;
  let tenantId: string, actor: AuthUser, ownerId: string;
  const context = new TenantContextService();
  const profile = { isSingleCompany: false, assertTenantAllowed: () => undefined };
  const previousResource = process.env.MCP_RESOURCE_URL;
  const previousSecret = process.env.AUTH_SESSION_SECRET;

  function services(client: unknown = db, auditService = audit) {
    const authService = new AuthService(client as never, auditService, {} as never, context,
      { check: async () => ({ locked: false }), record: async () => undefined } as never,
      {} as never, undefined, profile as never);
    return {
      auth: authService,
      service: new UserCredentialsService(client as never, authService, auditService, context, profile as never),
      oauth: new McpOAuthService(client as never, auditService),
    };
  }

  beforeAll(async () => {
    const url = process.env.TEST_POSTGRES_URL;
    if (!url || url !== process.env.DATABASE_URL || process.env.DATABASE_AUTO_CONNECT !== 'true'
      || !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname)) throw new Error('Explicit isolated loopback PostgreSQL required');
    process.env.MCP_RESOURCE_URL = resource;
    process.env.AUTH_SESSION_SECRET = 'synthetic-employee-credentials-secret';
    db = new PrismaClient({ datasources: { db: { url } }, transactionOptions: { maxWait: 15_000, timeout: 30_000 } });
    await db.$connect();
    Object.defineProperty(db, 'connectionEnabled', { value: true });
  });
  beforeEach(async () => {
    tenantId = randomUUID(); ownerId = randomUUID();
    const actorId = randomUUID();
    await db.tenant.create({ data: { id: tenantId, slug: tenantId, name: 'Synthetic employee credentials', isTestTenant: true, trialEndsAt: new Date('2099-01-01') } });
    await db.authUser.createMany({ data: [
      { id: actorId, tenantId, login: actorId, displayName: 'Synthetic admin', rolesJson: ['system_admin'] },
      { id: ownerId, tenantId, login: ownerId, displayName: 'Synthetic employee', rolesJson: [] },
    ] });
    audit = new AuditService(db as never, context, { get: () => undefined } as never);
    ({ auth, service } = services());
    actor = auth.identityActorFromRecord(await db.authUser.findUniqueOrThrow({ where: { id: actorId } }));
  });
  afterAll(async () => {
    await db?.$disconnect();
    if (previousResource === undefined) delete process.env.MCP_RESOURCE_URL; else process.env.MCP_RESOURCE_URL = previousResource;
    if (previousSecret === undefined) delete process.env.AUTH_SESSION_SECRET; else process.env.AUTH_SESSION_SECRET = previousSecret;
  });

  async function credentials(userId = ownerId, policy = 'rotating_v2', tid = tenantId) {
    const pat = `tpl_pat_${randomUUID()}`, access = `tpl_mcp_at_${randomUUID()}`, refresh = `tpl_mcp_rt_${randomUUID()}`;
    const clientId = `tpl_mcp_client_${randomUUID()}`;
    const expiresAt = new Date(Date.now() + 3_600_000);
    const token = await db.apiToken.create({ data: { tenantId: tid, userId, name: 'Synthetic PAT', prefix: 'tpl_pat_safe', tokenHash: hashMcpOAuthSecret(pat), expiresAt } });
    await db.mcpOAuthClient.create({ data: { clientId, clientName: 'Synthetic client', redirectUris: ['https://client.example.test/cb'], refreshPolicy: policy } });
    const grant = await db.mcpOAuthGrant.create({ data: { tenantId: tid, userId, clientId, refreshPolicy: policy,
      accessTokenHash: hashMcpOAuthSecret(access), refreshTokenHash: hashMcpOAuthSecret(refresh), tokenPrefix: 'tpl_mcp_safe', resource,
      scope: 'mcp:tools', accessExpiresAt: expiresAt, refreshExpiresAt: expiresAt } });
    if (policy === 'rotating_v2') await db.mcpOAuthTokenHistory.create({ data: { tokenHash: hashMcpOAuthSecret(refresh), grantId: grant.id, kind: 'refresh', expiresAt } });
    return { pat, access, refresh, token, grant, clientId };
  }

  async function invoke(operation: Operation, using = service, issued?: Awaited<ReturnType<typeof credentials>>) {
    if (operation === 'list') return using.list(ownerId, actor);
    if (!issued) throw new Error('Credential fixture required');
    return using.revoke(ownerId, operation, operation === 'personal-tokens' ? issued.token.id : issued.grant.id, actor);
  }

  async function waitForBlockedUser() {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const rows = await db.$queryRaw<Array<{ count: bigint }>>`
        SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()
        AND pid <> pg_backend_pid() AND wait_event_type = 'Lock' AND query LIKE '%auth_users%'`;
      if (Number(rows[0]?.count) > 0) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error('Expected a real auth_users lock waiter');
  }

  function principalBarrier(lockCount: number) {
    let entered!: () => void, release!: () => void;
    const ready = new Promise<void>(resolve => { entered = resolve; });
    const resume = new Promise<void>(resolve => { release = resolve; });
    let locks = 0;
    const client = new Proxy(db, { get(target, key) {
      if (key === '$transaction') return (work: (tx: unknown) => Promise<unknown>, options: unknown) => target.$transaction(async tx =>
        work(new Proxy(tx, { get(transaction, property) {
          if (property === '$queryRaw') return async (...args: unknown[]) => {
            const result = await Reflect.apply(transaction.$queryRaw, transaction, args);
            const query = args[0] as { sql?: string };
            const sql = query.sql ?? String(query);
            if (sql.includes('auth_users') && sql.includes('FOR UPDATE') && ++locks === lockCount) { entered(); await resume; }
            return result;
          };
          return Reflect.get(transaction, property);
        } })), options as never);
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    return { ...services(client), ready, release };
  }

  it('projects safe owner-only summaries and leaves other human and service credentials untouched', async () => {
    const issued = await credentials();
    const otherId = randomUUID(), robotId = randomUUID();
    await db.authUser.createMany({ data: [
      { id: otherId, tenantId, login: otherId, displayName: 'Other human' },
      { id: robotId, tenantId, login: robotId, displayName: 'Service', principalType: 'service' },
    ] });
    const other = await credentials(otherId), robot = await credentials(robotId);
    const summary = await service.list(ownerId, actor);
    expect(summary.personalTokens.map(row => row.id)).toEqual([issued.token.id]);
    expect(summary.mcpConnections.map(row => row.id)).toEqual([issued.grant.id]);
    const serialized = JSON.stringify(summary);
    for (const forbidden of [issued.pat, issued.access, issued.refresh, issued.token.tokenHash, issued.grant.accessTokenHash,
      issued.grant.refreshTokenHash, 'tokenHash', 'tokenHistory', 'codeHash', 'sessionId']) expect(serialized).not.toContain(forbidden);
    await expect(service.revoke(ownerId, 'personal-tokens', other.token.id, actor)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.revoke(ownerId, 'mcp-connections', robot.grant.id, actor)).rejects.toBeInstanceOf(NotFoundException);
    await service.revoke(ownerId, 'personal-tokens', issued.token.id, actor);
    await expect(auth.authenticateBearerToken(issued.pat)).rejects.toThrow('Invalid or expired API token');
    await expect(service.revoke(ownerId, 'personal-tokens', issued.token.id, actor)).rejects.toBeInstanceOf(NotFoundException);
    for (const token of [other.pat, other.access, robot.pat, issued.access]) await expect(auth.authenticateBearerToken(token)).resolves.toBeDefined();
    const event = await db.authAuditEvent.findFirstOrThrow({ where: { tenantId, entityId: issued.token.id } });
    expect(event.actorUserId).toBe(actor.id);
    expect(event.actorLogin).toBe(actor.login);
    expect(event.detailJson).toMatchObject({ ownerUserId: ownerId });
  });

  it('refuses cross-company, self and non-human owners and survives rollback when audit fails', async () => {
    const issued = await credentials();
    const otherTenant = randomUUID(), otherId = randomUUID(), robotId = randomUUID();
    await db.tenant.create({ data: { id: otherTenant, slug: otherTenant, name: 'Other company', trialEndsAt: new Date('2099-01-01') } });
    await db.authUser.createMany({ data: [
      { id: otherId, tenantId: otherTenant, login: otherId, displayName: 'Other company employee' },
      { id: robotId, tenantId, login: robotId, displayName: 'AI', principalType: 'ai' },
    ] });
    const foreign = await credentials(otherId, 'rotating_v2', otherTenant);
    for (const id of [otherId, robotId, randomUUID()]) await expect(service.list(id, actor)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.list(actor.id, actor)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.revoke(ownerId, 'personal-tokens', foreign.token.id, actor)).rejects.toBeInstanceOf(NotFoundException);
    const failingAudit = Object.create(audit) as AuditService;
    failingAudit.recordEventDurably = async () => { throw new Error('synthetic audit persistence failure'); };
    await expect(services(db, failingAudit).service.revoke(ownerId, 'personal-tokens', issued.token.id, actor)).rejects.toThrow('synthetic audit persistence failure');
    expect((await db.apiToken.findUniqueOrThrow({ where: { id: issued.token.id } })).revokedAt).toBeNull();
    await expect(auth.authenticateBearerToken(issued.pat)).resolves.toBeDefined();
    await expect(auth.authenticateBearerToken(foreign.pat)).resolves.toBeDefined();
  });

  for (const operation of ['list', 'personal-tokens', 'mcp-connections'] as const) {
    for (const mutation of ['administrator deactivation', 'administrator permission loss', 'owner becomes service'] as const) {
      it(`${operation} observes ${mutation} committed before its principal locks`, async () => {
        const issued = await credentials();
        let entered!: () => void, release!: () => void;
        const ready = new Promise<void>(resolve => { entered = resolve; });
        const resume = new Promise<void>(resolve => { release = resolve; });
        const userId = mutation === 'owner becomes service' ? ownerId : actor.id;
        const data: Prisma.AuthUserUpdateInput = mutation === 'administrator deactivation' ? { isActive: false }
          : mutation === 'administrator permission loss' ? { rolesJson: [] } : { principalType: 'service' };
        const changing = db.$transaction(async tx => {
          await tx.$queryRaw`SELECT id FROM auth_users WHERE id = ${userId}::uuid FOR UPDATE`;
          await tx.authUser.update({ where: { id: userId }, data });
          entered(); await resume;
        });
        await ready;
        const pending = invoke(operation, service, issued).then(value => ({ value, error: null }), error => ({ error }));
        try {
          await waitForBlockedUser(); release(); await changing;
          const result = await pending;
          expect(result.error).toBeInstanceOf(mutation === 'owner becomes service' ? NotFoundException : ForbiddenException);
          expect((await db.apiToken.findUniqueOrThrow({ where: { id: issued.token.id } })).revokedAt).toBeNull();
          expect((await db.mcpOAuthGrant.findUniqueOrThrow({ where: { id: issued.grant.id } })).revokedAt).toBeNull();
          expect(await db.authAuditEvent.count({ where: { tenantId } })).toBe(0);
        } finally { release(); await Promise.allSettled([changing, pending]); }
      });
    }

    it(`${operation} completes under both locks before a later administrator deactivation`, async () => {
      const issued = await credentials(), barrier = principalBarrier(2);
      const pending = invoke(operation, barrier.service, issued);
      let changing: Promise<unknown> | undefined;
      try {
        await barrier.ready;
        changing = db.authUser.update({ where: { id: actor.id }, data: { isActive: false } }).then(value => value);
        await waitForBlockedUser(); barrier.release();
        await expect(pending).resolves.toBeDefined(); await changing;
        await expect(invoke(operation, service, issued)).rejects.toBeInstanceOf(ForbiddenException);
        if (operation !== 'list') {
          const event = await db.authAuditEvent.findFirstOrThrow({ where: { tenantId, actorUserId: actor.id } });
          expect(event.detailJson).toMatchObject({ ownerUserId: ownerId });
        }
      } finally { barrier.release(); await Promise.allSettled([pending, ...(changing ? [changing] : [])]); }
    });
  }

  for (const policy of ['legacy_stable_v1', 'rotating_v2']) {
    for (const winner of ['revoke', 'refresh'] as const) {
      it(`${policy}: ${winner} wins the owner lock and every old or refreshed grant token stays revoked`, async () => {
        const issued = await credentials(ownerId, policy), barrier = principalBarrier(winner === 'revoke' ? 2 : 1);
        const refresh = (oauth: McpOAuthService) => oauth.exchangeToken({ grant_type: 'refresh_token', client_id: issued.clientId, refresh_token: issued.refresh, resource });
        const pendingRevoke = winner === 'revoke' ? barrier.service.revoke(ownerId, 'mcp-connections', issued.grant.id, actor) : null;
        const pendingRefresh = winner === 'refresh' ? refresh(barrier.oauth) : null;
        let later: Promise<unknown> | undefined;
        let pair: Awaited<ReturnType<McpOAuthService['exchangeToken']>> | undefined;
        try {
          await barrier.ready;
          if (winner === 'revoke') later = refresh(services().oauth).then(value => ({ value }), error => ({ error }));
          else later = service.revoke(ownerId, 'mcp-connections', issued.grant.id, actor);
          await waitForBlockedUser(); barrier.release();
          if (pendingRefresh) pair = await pendingRefresh;
          if (pendingRevoke) await pendingRevoke;
          const result = await later;
          if (winner === 'revoke') expect(result).toMatchObject({ error: { response: { error: 'invalid_grant' } } });
          await db.authUser.update({ where: { id: ownerId }, data: { isActive: false } });
          await db.authUser.update({ where: { id: ownerId }, data: { isActive: true } });
          const fresh = services();
          for (const access of [issued.access, ...(pair ? [pair.access_token] : [])]) await expect(fresh.auth.authenticateBearerToken(access)).rejects.toThrow('Invalid or expired AI connection token');
          for (const token of [issued.refresh, ...(pair ? [pair.refresh_token] : [])]) {
            await expect(fresh.oauth.exchangeToken({ grant_type: 'refresh_token', client_id: issued.clientId, refresh_token: token, resource })).rejects.toMatchObject({ response: { error: 'invalid_grant' } });
          }
          await expect(fresh.auth.authenticateBearerToken(issued.pat)).resolves.toBeDefined();
          expect((await db.mcpOAuthGrant.findUniqueOrThrow({ where: { id: issued.grant.id } })).revokedAt).not.toBeNull();
          const event = await db.authAuditEvent.findFirstOrThrow({ where: { tenantId, entityId: issued.grant.id } });
          expect(event.actorUserId).toBe(actor.id); expect(event.detailJson).toMatchObject({ ownerUserId: ownerId });
        } finally {
          barrier.release(); await Promise.allSettled([...(pendingRevoke ? [pendingRevoke] : []), ...(pendingRefresh ? [pendingRefresh] : []), ...(later ? [later] : [])]);
        }
      });
    }
  }
});
