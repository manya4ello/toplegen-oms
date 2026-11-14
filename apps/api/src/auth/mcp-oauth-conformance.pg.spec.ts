import { createHash, randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { McpOAuthService } from './mcp-oauth.service';
import { findMcpAccessGrant } from './mcp-oauth-grant';
import { hashMcpOAuthSecret } from './mcp-oauth.constants';
import type { AuditService } from '../users/audit.service';
import type { AuthUser } from './auth.types';

const suite = process.env.FEAT130_PG_TESTS === 'true' ? describe : describe.skip;
suite('MCP OAuth refresh-token profiles on PostgreSQL: rotation, reuse detection, legacy compatibility', () => {
  const tenantId = randomUUID(), userId = randomUUID();
  const clients: string[] = [];
  const resource = 'https://feat130.example.test/mcp';
  const previous = { resource: process.env.MCP_RESOURCE_URL, secret: process.env.AUTH_SESSION_SECRET };
  let db: PrismaService, oauth: McpOAuthService;
  const actor = { id: userId, tenantId, login: 'synthetic', displayName: 'Synthetic', roles: [], permissions: [] } as AuthUser;
  const refresh = (clientId: string, token: string) => oauth.exchangeToken({
    grant_type: 'refresh_token', client_id: clientId, refresh_token: token, resource,
  });
  beforeAll(async () => {
    if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL
      || process.env.DATABASE_AUTO_CONNECT !== 'true') throw new Error('Isolated PostgreSQL required');
    process.env.MCP_RESOURCE_URL = resource;
    process.env.AUTH_SESSION_SECRET = 'feat130-synthetic-only-secret-32-characters';
    db = new PrismaService(new TenantContextService()); await db.connectIfConfigured();
    await db.tenant.create({ data: { id: tenantId, slug: `feat130-${tenantId}`, name: 'Synthetic', isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    await db.authUser.create({ data: { id: userId, tenantId, email: `${userId}@example.test`, login: userId,
      displayName: 'Synthetic', rolesJson: [], permissionsJson: [] } });
    oauth = new McpOAuthService(db, { recordEvent: async () => undefined } as unknown as AuditService);
  });
  afterAll(async () => {
    if (db) {
      await db.mcpOAuthClient.deleteMany({ where: { clientId: { in: clients } } });
      await db.authUser.deleteMany({ where: { id: userId, tenantId } });
      await db.tenant.deleteMany({ where: { id: tenantId } }); await db.$disconnect();
    }
    for (const [key, value] of [['MCP_RESOURCE_URL', previous.resource], ['AUTH_SESSION_SECRET', previous.secret]]) {
      if (value === undefined) delete process.env[key!]; else process.env[key!] = value;
    }
  });
  async function issue(legacy = false) {
    const clientId = `synthetic-${randomUUID()}`, redirect = 'https://client.example.test/callback';
    if (legacy) {
      await db.mcpOAuthClient.create({ data: { clientId, clientName: 'Legacy fixture', redirectUris: [redirect], refreshPolicy: 'legacy_stable_v1' } });
    } else {
      const registered = await oauth.registerClient({ client_name: 'Rotating fixture', redirect_uris: [redirect], application_type: 'web' });
      clients.push(registered.client_id);
      return authorize(registered.client_id, redirect);
    }
    clients.push(clientId); return authorize(clientId, redirect);
  }
  async function authorize(clientId: string, redirect: string) {
    const verifier = 'v'.repeat(64);
    const decision = await oauth.decideAuthorization(actor, { client_id: clientId, redirect_uri: redirect,
      response_type: 'code', code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'), resource, approved: true }, { source: 'session', actorUserId: (actor).id, sessionId: 'synthetic-fixture-session', authorizationEpoch: 0 });
    const url = new URL(decision.redirectUrl);
    expect(url.searchParams.get('iss')).toBe('https://feat130.example.test');
    const pair = await oauth.exchangeToken({ grant_type: 'authorization_code', client_id: clientId, redirect_uri: redirect,
      code: url.searchParams.get('code')!, code_verifier: verifier, resource });
    return { clientId, pair };
  }
  it('rotates atomically, keeps original access lease, and commits family revocation on spent-token reuse', async () => {
    const { clientId, pair } = await issue();
    const initial = await findMcpAccessGrant(db, pair.access_token);
    const rotated = await refresh(clientId, pair.refresh_token);
    expect(rotated.refresh_token).not.toBe(pair.refresh_token);
    const old = await findMcpAccessGrant(db, pair.access_token);
    expect(old?.accessExpiresAt).toEqual(initial?.accessExpiresAt);
    expect(old?.revokedAt).toBeNull();
    expect((await findMcpAccessGrant(db, rotated.access_token))?.id).toBe(initial?.id);
    await expect(refresh(clientId, pair.refresh_token)).rejects.toThrow();
    expect((await findMcpAccessGrant(db, rotated.access_token))?.revokedAt).not.toBeNull();
    await expect(refresh(clientId, rotated.refresh_token)).rejects.toThrow();
  });
  it('serializes competing refreshes and detects reuse without rolling back revocation', async () => {
    const { clientId, pair } = await issue();
    const results = await Promise.allSettled([refresh(clientId, pair.refresh_token), refresh(clientId, pair.refresh_token)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    const stored = await db.mcpOAuthTokenHistory.findUnique({ where: { tokenHash: hashMcpOAuthSecret(pair.refresh_token) }, include: { grant: true } });
    expect(stored?.spentAt).not.toBeNull(); expect(stored?.grant.revokedAt).not.toBeNull();
  });
  it('preserves legacy overlapping refresh and absolute refresh expiry; policy cannot be changed', async () => {
    const { clientId, pair } = await issue(true);
    const original = await findMcpAccessGrant(db, pair.access_token);
    const both = await Promise.all([refresh(clientId, pair.refresh_token), refresh(clientId, pair.refresh_token)]);
    expect(both[0]).toEqual(both[1]); expect(both[0]?.refresh_token).toBe(pair.refresh_token);
    expect((await findMcpAccessGrant(db, pair.access_token))?.refreshExpiresAt).toEqual(original?.refreshExpiresAt);
    await expect(db.mcpOAuthClient.update({ where: { clientId }, data: { refreshPolicy: 'rotating_v2' } })).rejects.toThrow();
  });
  it('rejects wrong resource and resolves previous access using its own original expiry', async () => {
    const { clientId, pair } = await issue(); await refresh(clientId, pair.refresh_token);
    const expired = new Date(Date.now() - 1000);
    await db.mcpOAuthTokenHistory.update({ where: { tokenHash: hashMcpOAuthSecret(pair.access_token) }, data: { expiresAt: expired } });
    expect((await findMcpAccessGrant(db, pair.access_token))?.accessExpiresAt).toEqual(expired);
    process.env.MCP_RESOURCE_URL = 'https://other.example.test/mcp';
    try { expect(await findMcpAccessGrant(db, pair.access_token)).toBeNull(); }
    finally { process.env.MCP_RESOURCE_URL = resource; }
  });

  it('refresh lock before native revoke leaves the entire rotated family revoked', async () => {
    const { clientId, pair } = await issue();
    let entered!: () => void, release!: () => void;
    const acquired = new Promise<void>(r => entered = r), unblock = new Promise<void>(r => release = r);
    const original = db.$transaction.bind(db);
    const wrapped = new Proxy(db, { get(target, prop) {
      if (prop === '$transaction') return (fn: any) => original(async (tx: any) => fn(new Proxy(tx, { get(t, key) {
        if (key === '$queryRaw') return async (...args: any[]) => { const value = await t.$queryRaw(...args); if (String(args[0]).includes('FOR UPDATE')) { entered(); await unblock; } return value; };
        return Reflect.get(t, key);
      } })));
      const value = Reflect.get(target, prop); return typeof value === 'function' ? value.bind(target) : value;
    } });
    const held = new McpOAuthService(wrapped, { recordEvent: async () => undefined } as unknown as AuditService);
    const rotating = held.exchangeToken({ grant_type: 'refresh_token', client_id: clientId, refresh_token: pair.refresh_token, resource });
    await acquired;
    const grant = await findMcpAccessGrant(db, pair.access_token);
    const revoking = oauth.revokeConnection(actor, grant!.id);
    release();
    const [next] = await Promise.all([rotating, revoking]);
    expect((await findMcpAccessGrant(db, next.access_token))?.revokedAt).not.toBeNull();
    expect((await findMcpAccessGrant(db, pair.access_token))?.revokedAt).not.toBeNull();
    await expect(refresh(clientId, next.refresh_token)).rejects.toThrow();
  });
  it('committed revoke before queued refresh cannot create a successor generation', async () => {
    const { clientId, pair } = await issue();
    const grant = await findMcpAccessGrant(db, pair.access_token);
    let entered!: () => void, release!: () => void;
    const acquired = new Promise<void>(r => entered = r), unblock = new Promise<void>(r => release = r);
    const before = await db.mcpOAuthTokenHistory.count({ where: { grantId: grant!.id } });
    const revoking = db.$transaction(async tx => { await tx.mcpOAuthGrant.update({ where: { id: grant!.id }, data: { revokedAt: new Date() } }); entered(); await unblock; });
    await acquired;
    const queued = refresh(clientId, pair.refresh_token);
    const outcome = queued.then(() => 'unexpected-success', () => 'denied');
    release(); await revoking;
    expect(await outcome).toBe('denied');
    expect(await db.mcpOAuthTokenHistory.count({ where: { grantId: grant!.id } })).toBe(before);
  });
  it('new consent to an existing legacy registration stays legacy; registering anew alone rotates', async () => {
    const old = await issue(true);
    const again = await authorize(old.clientId, 'https://client.example.test/callback');
    expect((await findMcpAccessGrant(db, again.pair.access_token))?.refreshPolicy).toBe('legacy_stable_v1');
    const current = await issue();
    expect((await findMcpAccessGrant(db, current.pair.access_token))?.refreshPolicy).toBe('rotating_v2');
    const stable = await refresh(old.clientId, again.pair.refresh_token);
    expect(stable.refresh_token).toBe(again.pair.refresh_token);
  });
});
