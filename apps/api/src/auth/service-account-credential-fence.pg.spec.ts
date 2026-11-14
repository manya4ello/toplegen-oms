import { UnauthorizedException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { AuthenticatedRequest } from './auth.guard';
import { AuthService } from './auth.service';
import type { AuthUser } from './auth.types';
import { hashPassword } from './auth.seed';
import { signToken } from './auth.token';
import { ServiceAccountsController } from './service-accounts.controller';
import { ServiceAccountsService } from './service-accounts.service';
import type { RequestAuthContext } from '../common/request-context.service';

const suite = process.env.SERVICE_CREDENTIAL_ISSUER_PG_TESTS === 'true' ? describe : describe.skip;
const secret = 'synthetic-service-issuer-session-secret';
const password = 'Synthetic-service-issuer-password-1';
const passwordHash = hashPassword(password);
const audit = { recordEvent: async () => undefined };
type Admission = { actor: AuthUser; proof: RequestAuthContext };
type Mode = 'issue' | 'rotate';
jest.setTimeout(90_000);

suite('service credential issuance fences the administrator separately from the service owner on PostgreSQL', () => {
  let db: PrismaClient;
  let tenantId: string, issuerId: string, ownerId: string;
  const oldSecret = process.env.AUTH_SESSION_SECRET;

  function services(client: unknown) {
    const auth = new AuthService(client as never, audit as never,
      { getTenant: async () => { throw new Error('Synthetic tenant metadata unavailable'); } } as never,
      { getTenantId: () => tenantId, getScopedTenantId: () => tenantId } as never,
      { check: async () => ({ locked: false, failures: 0 }), record: async () => undefined } as never,
      { issue: () => 'synthetic-claim' } as never, undefined,
      { isSingleCompany: false, assertTenantAllowed: () => undefined } as never);
    const accounts = new ServiceAccountsService(client as never, auth, audit as never);
    return { auth, controller: new ServiceAccountsController(accounts) };
  }

  beforeAll(async () => {
    if (!process.env.TEST_POSTGRES_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL
      || process.env.DATABASE_AUTO_CONNECT !== 'true'
      || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(process.env.TEST_POSTGRES_URL).hostname)) {
      throw new Error('Isolated loopback PostgreSQL required');
    }
    process.env.AUTH_SESSION_SECRET = secret;
    db = new PrismaClient({ datasources: { db: { url: process.env.TEST_POSTGRES_URL } },
      transactionOptions: { maxWait: 30_000, timeout: 30_000 } });
    await db.$connect();
    Object.defineProperty(db, 'connectionEnabled', { value: true });
  });

  afterAll(async () => {
    await db?.$disconnect();
    if (oldSecret === undefined) delete process.env.AUTH_SESSION_SECRET;
    else process.env.AUTH_SESSION_SECRET = oldSecret;
  });

  async function admit(id = issuerId): Promise<Admission> {
    const auth = services(db).auth;
    const current = await db.authUser.findUniqueOrThrow({ where: { id } });
    const actor = auth.identityActorFromRecord(current);
    const result = await auth.authenticateBearerToken(signToken(actor, secret, current.authorizationEpoch));
    if (result.auth.source !== 'session') throw new Error('Browser session required');
    expect(result.user).not.toHaveProperty('authorizationEpoch');
    expect(result.user).not.toHaveProperty('sessionId');
    return { actor: result.user, proof: { ...result.auth, actorUserId: result.user.id } };
  }

  async function reset(id = issuerId) {
    const token = randomUUID();
    await db.passwordResetToken.create({ data: { userId: id, userType: 'auth_user', token,
      recoveryTenantId: tenantId, expiresAt: new Date(Date.now() + 60_000) } });
    return services(db).auth.resetPassword(token, `${password}-reset`);
  }

  function run(mode: Mode, admission: Admission, tokenId?: string, target = services(db)) {
    const request = { authContext: admission.proof } as AuthenticatedRequest;
    return mode === 'issue'
      ? target.controller.issueToken(admission.actor, ownerId, { name: 'Synthetic service credential' }, request)
      : target.controller.rotateToken(admission.actor, ownerId, tokenId!, request);
  }

  function barrier(kind: 'issuer-before' | 'issuer-after' | 'account-lookup') {
    let enter!: () => void, release!: () => void, held = false;
    const ready = new Promise<void>(resolve => enter = resolve);
    const resume = new Promise<void>(resolve => release = resolve);
    const locks: string[] = [];
    const client = new Proxy(db, { get(target, key) {
      if (key === 'authUser' && kind === 'account-lookup') return new Proxy(target.authUser, { get(delegate, method) {
        if (method === 'findFirst') return async (args: Parameters<typeof delegate.findFirst>[0]) => {
          const row = await delegate.findFirst(args);
          if (!held && args?.where?.principalType === 'service') { held = true; enter(); await resume; }
          return row;
        };
        return Reflect.get(delegate, method);
      } });
      if (key === '$transaction') return (work: (tx: unknown) => Promise<unknown>, options: unknown) =>
        target.$transaction(async tx => work(new Proxy(tx, { get(transaction, property) {
          if (property === '$queryRaw') return async (...args: unknown[]) => {
            const query = args[0] as { sql?: string; values?: unknown[] };
            const isUserLock = (query.sql ?? '').includes('auth_users') && (query.sql ?? '').includes('FOR UPDATE');
            if (isUserLock) locks.push(String(query.values?.[0]));
            const isIssuer = !held && isUserLock && query.values?.includes(issuerId);
            if (isIssuer) held = true;
            if (isIssuer && kind === 'issuer-before') { enter(); await resume; }
            const result = await Reflect.apply(transaction.$queryRaw, transaction, args);
            if (isIssuer && kind === 'issuer-after') { enter(); await resume; }
            return result;
          };
          return Reflect.get(transaction, property);
        } })), options as never);
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    return { ...services(client), ready, release, locks };
  }

  async function assertRecoveryWaiting() {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const rows = await db.$queryRaw<Array<{ count: bigint }>>`
        SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()
          AND pid <> pg_backend_pid() AND wait_event_type = 'Lock' AND query LIKE '%auth_users%'`;
      if (Number(rows[0]?.count) > 0) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('Recovery never waited on the held issuer row lock');
  }

  for (const order of ['issuer-first', 'owner-first'] as const) describe(order, () => {
    beforeEach(async () => {
      tenantId = randomUUID();
      const low = `10000000${randomUUID().slice(8)}`, high = `f0000000${randomUUID().slice(8)}`;
      [issuerId, ownerId] = order === 'issuer-first' ? [low, high] : [high, low];
      await db.tenant.create({ data: { id: tenantId, slug: `service-fence-${tenantId}`, name: 'Synthetic service fence',
        isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
      await db.authUser.createMany({ data: [
        { id: issuerId, tenantId, login: issuerId, displayName: 'Synthetic administrator', passwordHash,
          rolesJson: ['system_admin'], permissionsJson: ['users.manage'] },
        { id: ownerId, tenantId, login: ownerId, displayName: 'Synthetic service', principalType: 'service' },
      ] });
    });

    for (const mode of ['issue', 'rotate'] as const) {
      for (const winner of ['recovery', 'issuance'] as const) {
        it(`${mode}: ${winner} wins at the issuer fence without coupling service ownership to human recovery`, async () => {
          const admission = await admit();
          const original = mode === 'rotate' ? await run('issue', admission) : undefined;
          const target = barrier(winner === 'recovery' ? 'issuer-before' : 'issuer-after');
          const issuing = run(mode, admission, original?.item.id, target)
            .then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error }));
          let recovering: Promise<unknown> | undefined;
          try {
            await target.ready;
            recovering = reset();
            if (winner === 'recovery') await recovering;
            else await assertRecoveryWaiting();
            target.release();
            const result = await issuing;
            await recovering;
            expect(target.locks).toEqual([issuerId, ownerId].sort());
            expect(result.ok).toBe(winner === 'issuance');
            if (!result.ok) {
              expect(result.error).toBeInstanceOf(UnauthorizedException);
              expect(result.error.getStatus()).toBe(401);
              expect(await db.apiToken.count({ where: { tenantId, userId: ownerId } })).toBe(original ? 1 : 0);
              if (original) {
                expect((await db.apiToken.findUniqueOrThrow({ where: { id: original.item.id } })).revokedAt).toBeNull();
                await expect(services(db).auth.authenticateBearerToken(original.token)).resolves.toBeDefined();
              }
            } else {
              await expect(services(db).auth.authenticateBearerToken(result.value.token))
                .resolves.toMatchObject({ user: { id: ownerId, principalType: 'service' } });
              if (original) expect((await db.apiToken.findUniqueOrThrow({ where: { id: original.item.id } })).revokedAt).not.toBeNull();
            }
            await expect(run('issue', admission)).rejects.toBeInstanceOf(UnauthorizedException);
            await expect(run('issue', await admit())).resolves.toBeDefined();
          } finally {
            target.release();
            await Promise.allSettled([issuing, ...(recovering ? [recovering] : [])]);
          }
        });
      }

      it.each(['login', 'email', 'deactivated', 'reactivated', 'moved', 'removed'] as const)(
        `${mode}: rejects the admitted issuer after %s commits during service lookup`, async transition => {
          const admission = await admit();
          const original = mode === 'rotate' ? await run('issue', admission) : undefined;
          const target = barrier('account-lookup');
          const issuing = run(mode, admission, original?.item.id, target).then(() => null, (error: unknown) => error);
          try {
            await target.ready;
            if (transition === 'removed') await db.authUser.delete({ where: { id: issuerId } });
            else if (transition === 'reactivated') {
              await db.authUser.update({ where: { id: issuerId }, data: { isActive: false, authorizationEpoch: { increment: 1 } } });
              await db.authUser.update({ where: { id: issuerId }, data: { isActive: true, authorizationEpoch: { increment: 1 } } });
            } else await db.authUser.update({ where: { id: issuerId }, data: {
              authorizationEpoch: { increment: 1 },
              ...(transition === 'login' ? { login: `changed-${issuerId}` } : {}),
              ...(transition === 'email' ? { email: `${issuerId}@example.test` } : {}),
              ...(transition === 'deactivated' ? { isActive: false } : {}),
              ...(transition === 'moved' ? { tenantId: `moved-${randomUUID()}` } : {}),
            } });
            target.release();
            expect(await issuing).toBeInstanceOf(UnauthorizedException);
            expect(await db.apiToken.count({ where: { tenantId, userId: ownerId } })).toBe(original ? 1 : 0);
            if (original) expect((await db.apiToken.findUniqueOrThrow({ where: { id: original.item.id } })).revokedAt).toBeNull();
          } finally { target.release(); await issuing; }
        });

      it.each(['inactive', 'moved', 'removed'] as const)(`${mode}: rechecks a service owner that became %s during lookup`, async transition => {
        const admission = await admit();
        const original = mode === 'rotate' ? await run('issue', admission) : undefined;
        const target = barrier('account-lookup');
        const issuing = run(mode, admission, original?.item.id, target).then(() => null, (error: unknown) => error);
        try {
          await target.ready;
          if (transition === 'removed') await db.authUser.delete({ where: { id: ownerId } });
          else await db.authUser.update({ where: { id: ownerId }, data: transition === 'inactive'
            ? { isActive: false } : { tenantId: `moved-${randomUUID()}` } });
          target.release();
          expect(await issuing).toBeInstanceOf(UnauthorizedException);
          if (original && transition !== 'removed') {
            expect((await db.apiToken.findUniqueOrThrow({ where: { id: original.item.id } })).revokedAt).toBeNull();
            expect(await db.apiToken.count({ where: { userId: ownerId } })).toBe(1);
          } else expect(await db.apiToken.count({ where: { userId: ownerId } })).toBe(0);
        } finally { target.release(); await issuing; }
      });
    }

    it('preserves another human PAT and existing service credentials when the issuer resets', async () => {
      const otherId = randomUUID();
      await db.authUser.create({ data: { id: otherId, tenantId, login: otherId, displayName: 'Synthetic unrelated human',
        rolesJson: ['system_admin'], permissionsJson: ['users.manage'] } });
      const other = await admit(otherId), issuer = await admit();
      const otherPat = await services(db).auth.createApiToken(other.actor, { name: 'Other person' }, undefined, other.proof);
      const serviceToken = await run('issue', issuer);
      await reset();
      for (const token of [otherPat.token, serviceToken.token]) {
        await expect(services(db).auth.authenticateBearerToken(token)).resolves.toBeDefined();
      }
      await expect(run('issue', other)).resolves.toBeDefined();
    });
  });
});
