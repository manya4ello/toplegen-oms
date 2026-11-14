import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { AuthService } from './auth.service';
import { McpOAuthService } from './mcp-oauth.service';
import { hashPassword } from './auth.seed';
import { signToken } from './auth.token';
import { hashMcpOAuthSecret } from './mcp-oauth.constants';
import type { AuthUser } from './auth.types';
import type { RequestAuthContext } from '../common/request-context.service';
import { HttpException } from '@nestjs/common';

const suite = process.env.AUTH_CREDENTIAL_RECOVERY_PG_TESTS === 'true' ? describe : describe.skip;
const resource = 'https://credential-recovery.example.test/mcp';
const secret = 'synthetic-credential-recovery-session-secret';
const password = 'Synthetic-credential-recovery-password-1';
const audit = { recordEvent: async () => undefined };
const redirect = 'https://client.example.test/callback';
const verifier = 'v'.repeat(64);
jest.setTimeout(90_000);

type Admission = { actor: AuthUser; proof: RequestAuthContext };
type Mode = 'PAT' | 'PAT rotation' | 'consent code' | 'code redemption' | 'legacy refresh' | 'rotating refresh';

function expectRecoveryDenial(error: unknown, mode: Mode) {
  expect(error).toBeInstanceOf(HttpException);
  const failure = error as HttpException;
  if (mode === 'PAT' || mode === 'PAT rotation' || mode === 'consent code') {
    expect(failure.getStatus()).toBe(401);
    expect(failure.getResponse()).toMatchObject({ message: 'Session security state changed' });
  } else {
    expect(failure.getStatus()).toBe(400);
    expect(failure.getResponse()).toMatchObject({ error: 'invalid_grant' });
  }
}

suite('credential issuance and account recovery share the principal fence on PostgreSQL', () => {
  let db: PrismaClient, auth: AuthService, oauth: McpOAuthService;
  let tenantId: string, userId: string;
  const oldEnv = { resource: process.env.MCP_RESOURCE_URL, secret: process.env.AUTH_SESSION_SECRET };

  function services(client: unknown) {
    const auth = new AuthService(client as never, audit as never,
      { getTenant: async () => { throw new Error('Synthetic tenant metadata unavailable'); } } as never,
      { getTenantId: () => tenantId, getScopedTenantId: () => tenantId } as never,
      { check: async () => ({ locked: false, failures: 0 }), record: async () => undefined } as never,
      { issue: () => 'synthetic-claim' } as never, undefined,
      { isSingleCompany: false, assertTenantAllowed: () => undefined } as never);
    return { auth, oauth: new McpOAuthService(client as never, audit as never) };
  }

  beforeAll(async () => {
    if (!process.env.TEST_POSTGRES_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL
      || process.env.DATABASE_AUTO_CONNECT !== 'true') throw new Error('Isolated PostgreSQL required');
    process.env.MCP_RESOURCE_URL = resource;
    process.env.AUTH_SESSION_SECRET = secret;
    db = new PrismaClient({ datasources: { db: { url: process.env.TEST_POSTGRES_URL } },
      transactionOptions: { maxWait: 30_000, timeout: 30_000 } });
    await db.$connect();
    Object.defineProperty(db, 'connectionEnabled', { value: true });
  });

  beforeEach(async () => {
    tenantId = randomUUID(); userId = randomUUID();
    await db.tenant.create({ data: { id: tenantId, slug: `credential-${tenantId}`, name: 'Synthetic recovery',
      isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    await db.authUser.create({ data: { id: userId, tenantId, login: userId, email: `${userId}@example.test`,
      displayName: 'Synthetic person', passwordHash: hashPassword(password), rolesJson: [], permissionsJson: [] } });
    ({ auth, oauth } = services(db));
  });

  afterAll(async () => {
    await db?.$disconnect();
    for (const [key, value] of [['MCP_RESOURCE_URL', oldEnv.resource], ['AUTH_SESSION_SECRET', oldEnv.secret]]) {
      if (value === undefined) delete process.env[key!]; else process.env[key!] = value;
    }
  });

  async function admit(id = userId): Promise<Admission> {
    const current = await db.authUser.findUniqueOrThrow({ where: { id } });
    const actor = auth.identityActorFromRecord(current);
    // A genuine signed fixture JWT goes through the production authenticator;
    // capture exactly the internal context AuthGuard binds before admission.
    const result = await auth.authenticateBearerToken(signToken(actor, secret, current.authorizationEpoch));
    if (result.auth.source !== 'session') throw new Error('Browser session required');
    expect(result.user).not.toHaveProperty('authorizationEpoch');
    expect(result.user).not.toHaveProperty('sessionId');
    return { actor: result.user, proof: { ...result.auth, actorUserId: result.user.id } };
  }

  async function reset() {
    const token = randomUUID();
    await db.passwordResetToken.create({ data: { userId, userType: 'auth_user', token,
      recoveryTenantId: tenantId, expiresAt: new Date(Date.now() + 60_000) } });
    return auth.resetPassword(token, `${password}-reset`);
  }

  function principalBarrier(when: 'before' | 'after') {
    let entered!: () => void, release!: () => void, held = false;
    const ready = new Promise<void>(resolve => entered = resolve);
    const resume = new Promise<void>(resolve => release = resolve);
    const client = new Proxy(db, { get(target, key) {
      if (key === '$transaction') return (work: (tx: unknown) => Promise<unknown>, options: unknown) =>
        target.$transaction(async tx => work(new Proxy(tx, { get(transaction, property) {
          if (property === '$queryRaw') return async (...args: unknown[]) => {
            const query = args[0] as { sql?: string };
            const isPrincipal = !held && (query.sql ?? String(query)).includes('auth_users')
              && (query.sql ?? String(query)).includes('FOR UPDATE');
            if (isPrincipal) held = true;
            if (isPrincipal && when === 'before') { entered(); await resume; }
            const result = await Reflect.apply(transaction.$queryRaw, transaction, args);
            if (isPrincipal && when === 'after') { entered(); await resume; }
            return result;
          };
          return Reflect.get(transaction, property);
        } })), options as never);
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    return { ...services(client), ready, release };
  }

  async function blockedPrincipal() {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const rows = await db.$queryRaw<Array<{ count: bigint }>>`
        SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()
          AND pid <> pg_backend_pid() AND wait_event_type = 'Lock' AND query LIKE '%auth_users%'`;
      if (Number(rows[0]?.count) > 0) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('Recovery never waited on the held principal lock');
  }

  async function authorization(admission: Admission, legacy = false) {
    const clientId = `synthetic-${randomUUID()}`;
    await db.mcpOAuthClient.create({ data: { clientId, clientName: 'Synthetic recovery client', redirectUris: [redirect],
      refreshPolicy: legacy ? 'legacy_stable_v1' : 'rotating_v2' } });
    const input = { client_id: clientId, redirect_uri: redirect, response_type: 'code', code_challenge_method: 'S256',
      code_challenge: Buffer.from(hashMcpOAuthSecret(verifier), 'hex').toString('base64url'), resource, approved: true };
    const issueCode = (service = oauth) => service.decideAuthorization(admission.actor, input, admission.proof);
    return { clientId, issueCode };
  }

  async function operation(mode: Mode, admission: Admission, target: ReturnType<typeof services>) {
    if (mode === 'PAT') return () => target.auth.createApiToken(admission.actor, { name: 'Synthetic admitted PAT' }, undefined, admission.proof);
    if (mode === 'PAT rotation') {
      const old = await auth.createApiToken(admission.actor, { name: 'Synthetic original PAT' }, undefined, admission.proof);
      return () => target.auth.rotateApiToken(admission.actor, old.item.id, undefined, admission.proof);
    }
    const authorizationInput = await authorization(admission, mode === 'legacy refresh');
    if (mode === 'consent code') return () => authorizationInput.issueCode(target.oauth);
    const code = new URL((await authorizationInput.issueCode()).redirectUrl).searchParams.get('code')!;
    const redeem = (service = oauth) => service.exchangeToken({ grant_type: 'authorization_code',
      client_id: authorizationInput.clientId, redirect_uri: redirect, code, code_verifier: verifier, resource });
    if (mode === 'code redemption') return () => redeem(target.oauth);
    const pair = await redeem();
    return () => target.oauth.exchangeToken({ grant_type: 'refresh_token', client_id: authorizationInput.clientId,
      refresh_token: pair.refresh_token, resource });
  }

  for (const mode of ['PAT', 'PAT rotation', 'consent code', 'code redemption', 'legacy refresh', 'rotating refresh'] as Mode[]) {
    for (const winner of ['recovery', 'issuance'] as const) {
      it(`${mode}: ${winner} wins without leaving a surviving old credential`, async () => {
        const admission = await admit();
        const barrier = principalBarrier(winner === 'recovery' ? 'before' : 'after');
        const run = await operation(mode, admission, barrier);
        const issuing = run().then(value => ({ ok: true, value }), error => ({ ok: false, error }));
        let recovering: Promise<unknown> | undefined;
        try {
          await barrier.ready;
          recovering = reset();
          if (winner === 'recovery') await recovering;
          else await blockedPrincipal();
          barrier.release();
          const result = await issuing;
          await recovering;
          expect(result.ok).toBe(winner === 'issuance');
          if ('error' in result) expectRecoveryDenial(result.error, mode);
          expect(await db.apiToken.count({ where: { tenantId, userId, revokedAt: null } })).toBe(0);
          expect(await db.mcpOAuthGrant.count({ where: { tenantId, userId, revokedAt: null } })).toBe(0);
          expect(await db.mcpOAuthAuthorizationCode.count({ where: { tenantId, userId, consumedAt: null } })).toBe(0);
          const stale = await auth.createApiToken(admission.actor, { name: 'Old session after reset' }, undefined, admission.proof)
            .then(() => null, (error: unknown) => error);
          expectRecoveryDenial(stale, 'PAT');
        } finally {
          barrier.release(); await Promise.allSettled([issuing, ...(recovering ? [recovering] : [])]);
        }
      });
    }
  }

  it('accepts a newly authenticated session after recovery and preserves other humans and the service-account issuance path', async () => {
    const otherId = randomUUID(), robotId = randomUUID();
    await db.authUser.createMany({ data: [
      { id: otherId, tenantId, login: otherId, displayName: 'Synthetic other human' },
      { id: robotId, tenantId, login: robotId, displayName: 'Synthetic service', principalType: 'service' },
    ] });
    const other = await admit(otherId);
    const otherToken = await auth.createApiToken(other.actor, { name: 'Other human' }, undefined, other.proof);
    const robot = auth.identityActorFromRecord(await db.authUser.findUniqueOrThrow({ where: { id: robotId } }));
    const serviceToken = await auth.createApiToken(robot, { name: 'Separate service token' }, other.actor, other.proof);
    await reset();
    const fresh = await admit();
    const pat = await auth.createApiToken(fresh.actor, { name: 'Fresh session PAT' }, undefined, fresh.proof);
    const input = await authorization(fresh);
    const code = new URL((await input.issueCode()).redirectUrl).searchParams.get('code')!;
    const pair = await oauth.exchangeToken({ grant_type: 'authorization_code', client_id: input.clientId,
      redirect_uri: redirect, code, code_verifier: verifier, resource });
    for (const token of [pat.token, otherToken.token, serviceToken.token, pair.access_token]) {
      await expect(auth.authenticateBearerToken(token)).resolves.toBeDefined();
    }
    await expect(auth.createApiToken(robot, { name: 'Service issuance after human recovery' }, other.actor, other.proof)).resolves.toBeDefined();
  });

  it('rolls token rotation back when successor persistence fails', async () => {
    const admission = await admit();
    const original = await auth.createApiToken(admission.actor, { name: 'Must survive rollback' }, undefined, admission.proof);
    const client = new Proxy(db, { get(target, key) {
      if (key === '$transaction') return (work: (tx: unknown) => Promise<unknown>) => target.$transaction(async tx =>
        work(new Proxy(tx, { get(transaction, property) {
          if (property === 'apiToken') return { ...transaction.apiToken,
            create: async () => { throw new Error('Synthetic successor insert failure'); } };
          return Reflect.get(transaction, property);
        } })));
      const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
    } });
    await expect(services(client).auth.rotateApiToken(admission.actor, original.item.id, undefined, admission.proof))
      .rejects.toThrow('Synthetic successor insert failure');
    expect((await db.apiToken.findUniqueOrThrow({ where: { id: original.item.id } })).revokedAt).toBeNull();
    await expect(auth.authenticateBearerToken(original.token)).resolves.toBeDefined();
    expect(await db.apiToken.count({ where: { tenantId, userId } })).toBe(1);
  });

  it.each(['mcpOAuthGrant', 'mcpOAuthAuthorizationCode'] as const)(
    'rolls recovery and every earlier credential revocation back when %s revocation fails', async failingTable => {
      const admission = await admit();
      await auth.createApiToken(admission.actor, { name: 'Recovery rollback PAT' }, undefined, admission.proof);
      const input = await authorization(admission);
      const code = new URL((await input.issueCode()).redirectUrl).searchParams.get('code')!;
      await oauth.exchangeToken({ grant_type: 'authorization_code', client_id: input.clientId,
        redirect_uri: redirect, code, code_verifier: verifier, resource });
      await input.issueCode();
      const resetToken = randomUUID();
      await db.passwordResetToken.create({ data: { userId, userType: 'auth_user', token: resetToken,
        recoveryTenantId: tenantId, expiresAt: new Date(Date.now() + 60_000) } });
      const snapshot = async () => ({
        user: await db.authUser.findUniqueOrThrow({ where: { id: userId } }),
        pats: await db.apiToken.findMany({ where: { tenantId, userId }, orderBy: { id: 'asc' } }),
        grants: await db.mcpOAuthGrant.findMany({ where: { tenantId, userId }, orderBy: { id: 'asc' } }),
        codes: await db.mcpOAuthAuthorizationCode.findMany({ where: { tenantId, userId }, orderBy: { id: 'asc' } }),
        reset: await db.passwordResetToken.findUniqueOrThrow({ where: { token: resetToken } }),
      });
      const before = await snapshot();
      let sawRevokedPat = false, sawRevokedGrant = false;
      const client = new Proxy(db, { get(target, key) {
        if (key === '$transaction') return (work: (tx: unknown) => Promise<unknown>) => target.$transaction(async tx =>
          work(new Proxy(tx, { get(transaction, property) {
            if (property === failingTable) return new Proxy(transaction[failingTable], { get(delegate, method) {
              if (method === 'updateMany') return async () => {
                sawRevokedPat = await transaction.apiToken.count({ where: { tenantId, userId, revokedAt: { not: null } } }) === 1;
                sawRevokedGrant = await transaction.mcpOAuthGrant.count({ where: { tenantId, userId, revokedAt: { not: null } } }) === 1;
                throw new Error('Synthetic recovery revocation failure');
              };
              return Reflect.get(delegate, method);
            } });
            return Reflect.get(transaction, property);
          } })));
        const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
      } });
      await expect(services(client).auth.resetPassword(resetToken, `${password}-reset`))
        .rejects.toThrow('Synthetic recovery revocation failure');
      expect(sawRevokedPat).toBe(true);
      expect(sawRevokedGrant).toBe(failingTable === 'mcpOAuthAuthorizationCode');
      expect(await snapshot()).toEqual(before);
    },
  );

  it('refuses a queued old-tenant issuance after the principal moved', async () => {
    const admission = await admit(), barrier = principalBarrier('before');
    const issuing = barrier.auth.createApiToken(admission.actor, { name: 'Old tenant' }, undefined, admission.proof)
      .then(() => 'issued', () => 'denied');
    try {
      await barrier.ready;
      await db.authUser.update({ where: { id: userId }, data: { tenantId: `moved-${randomUUID()}` } });
      barrier.release();
      expect(await issuing).toBe('denied');
      expect(await db.apiToken.count({ where: { userId } })).toBe(0);
    } finally { barrier.release(); await issuing; }
  });
});
