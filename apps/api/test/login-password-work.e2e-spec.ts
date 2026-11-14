import { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import bcrypt from 'bcryptjs';
import { createHash } from 'node:crypto';
import request from 'supertest';
import { AuthController } from '../src/auth/auth.controller';
import { AuthGuard } from '../src/auth/auth.guard';
import { AuthService } from '../src/auth/auth.service';
import { ClaimCodeService } from '../src/auth/claim-code.service';
import { verifyToken } from '../src/auth/auth.token';
import { DeploymentProfileService } from '../src/common/deployment-profile.service';
import { TenantContextService } from '../src/common/tenant-context.service';
import { PortalAuthController } from '../src/portal/portal.controller';
import { PortalAuthService } from '../src/portal/portal-auth.service';
import { CaptchaGuard } from '../src/security/captcha.guard';
import { ClientIpThrottlerGuard } from '../src/security/client-ip-throttler.guard';
import { TurnstileService } from '../src/security/turnstile.service';

// Unrelated authenticated portal controllers are not instantiated in this public
// login fixture. The login controllers, services, source guard and bcrypt are real.
jest.mock('../src/portal/portal.service', () => ({ PortalService: class {} }));
jest.mock('../src/portal/portal-idempotency.service', () => ({ PortalIdempotencyService: class {} }));

const TENANT = '10000000-0000-4000-8000-000000000001';
const FOREIGN = '10000000-0000-4000-8000-000000000002';
const STAFF_ID = '20000000-0000-4000-8000-000000000001';
const PORTAL_ID = '20000000-0000-4000-8000-000000000002';
const PASSWORD = 'synthetic-historical-password';
const DUMMY_PASSWORD = 'tenant-login-dummy-work-only';
const LEGACY_PASSWORD = '  short ';
const LEGACY_HASH = createHash('sha256').update(LEGACY_PASSWORD).digest('hex');
const PROOF = 'a'.repeat(64);
const SECRET = 'synthetic-native-login-work-http-secret32';
const hashes = new Map(Array.from({ length: 10 }, (_, index) => [index + 4, bcrypt.hashSync(PASSWORD, index + 4)] as const));
const malformed = ['$2a$', '$2b$12$short', `$2a$00$${'a'.repeat(53)}`, `$2b$12$${'!'.repeat(53)}`];
type Realm = 'staff' | 'portal';
const realms: Realm[] = ['staff', 'portal'];

describe('login failures finish full bcrypt work and are recorded before the response (staff and portal, over HTTP)', () => {
  let app: INestApplication;
  let auth: AuthService;
  let portal: PortalAuthService;
  const originalEnv = process.env;
  const events: string[] = [];
  const completed: Array<{ hash: string; result: boolean }> = [];
  const failureWork: Array<Array<{ hash: string; result: boolean }>> = [];
  const realCompare = bcrypt.compareSync.bind(bcrypt);
  let hashWork: jest.SpyInstance;
  let locked = false;
  let ipIndex = 0;
  const staffRow = {
    id: STAFF_ID, tenantId: TENANT, login: 'staff@example.test', email: 'staff@example.test',
    displayName: 'Synthetic staff', rolesJson: ['purchaser'], permissionsJson: [],
    principalType: 'human', isActive: true, passwordHash: hashes.get(12)!,
    authorizationEpoch: 7, lastLoginAt: null as Date | null,
  };
  const membership = { tenantId: TENANT, status: 'active', companyId: null, companyName: 'Synthetic tenant', canPlaceOrders: false, lang: 'en' };
  const portalRow = {
    id: PORTAL_ID, email: 'portal@example.test', name: 'Synthetic portal',
    authorizationEpoch: 9, passwordHash: hashes.get(12)!, lastLoginAt: null as Date | null,
    tenants: [{ ...membership, tenantId: FOREIGN }, membership],
  };
  let staffExists = true;
  let portalExists = true;
  let grant: null | {
    id: string; userType: string; userId: string; recoveryTenantId: string;
    recoveryAuthorizationEpoch: number; recoveryExpiresAt: Date;
    recoveryConsumedAt: Date | null; recoveryGrantHash: string;
  } = null;
  const db = {
    connectionEnabled: true,
    // Persistence is a fake graph; no real database/bootstrap connection occurs.
    connectIfConfigured: jest.fn().mockResolvedValue(false),
    authRole: { findMany: jest.fn().mockResolvedValue([]) },
    authUser: {
      findMany: jest.fn(async () => staffExists ? [staffRow] : []),
      findUnique: jest.fn(async () => staffExists ? staffRow : null),
      update: jest.fn(async ({ data }: { data: Partial<typeof staffRow> }) => Object.assign(staffRow, data)),
    },
    portalUser: {
      findUnique: jest.fn(async () => { events.push('portal-candidate-read'); return portalExists ? portalRow : null; }),
      update: jest.fn(async ({ data }: { data: Partial<typeof portalRow> }) => Object.assign(portalRow, data)),
    },
    passwordResetToken: {
      findUnique: jest.fn(async ({ where }: { where: { recoveryGrantHash: string } }) => grant?.recoveryGrantHash === where.recoveryGrantHash ? { ...grant } : null),
      updateMany: jest.fn(async () => { if (!grant || grant.recoveryConsumedAt) return { count: 0 }; grant.recoveryConsumedAt = new Date(); events.push('grant-burned'); return { count: 1 }; }),
    },
    $queryRaw: jest.fn(async (query: { sql: string; values: unknown[] }) => {
      const sql = query.sql.replace(/\s+/g, ' ').trim();
      if (sql === 'SELECT auth_identity_normalize(?) AS value') {
        // This fixture uses one already-normalized ASCII identifier. Database
        // normalization semantics are covered by the identity PG contracts.
        expect(query.values).toEqual([staffRow.login]);
        return [{ value: staffRow.login }];
      }
      if (sql.startsWith('SELECT u.* FROM "auth_users" u')) {
        expect(sql).toContain('AND u."tenantId" = ?');
        expect(sql).toContain('u."isActive"');
        expect(sql).toContain('u."principalType" = \'human\'');
        expect(sql).toContain('u."pendingEmailExpiresAt" > clock_timestamp()');
        expect(query.values).toEqual([TENANT, staffRow.login, staffRow.login, staffRow.login]);
        return staffExists && staffRow.isActive && staffRow.principalType === 'human' ? [{ ...staffRow }] : [];
      }
      if (sql === 'SELECT "id" FROM "auth_users" WHERE "id" = ?::uuid AND "tenantId" = ? FOR UPDATE') {
        expect(query.values).toEqual([STAFF_ID, TENANT]);
        return staffExists ? [{ id: STAFF_ID }] : [];
      }
      if (sql.startsWith('SELECT id FROM "auth_users" WHERE id = ?::uuid AND "tenantId" = ? AND (auth_identity_normalize(login)')) {
        expect(query.values).toEqual([STAFF_ID, TENANT, staffRow.login, staffRow.login]);
        return staffExists ? [{ id: STAFF_ID }] : [];
      }
      // Portal recovery has its own principal/membership fences; do not let
      // the staff identity queries accidentally impersonate this old mock.
      if (sql === 'SELECT "id" FROM "portal_users" WHERE "id" = ?::uuid FOR UPDATE') {
        expect(query.values).toEqual([PORTAL_ID]);
        return portalExists && grant?.userId === PORTAL_ID ? [{ id: PORTAL_ID }] : [];
      }
      if (sql === 'SELECT "id" FROM "portal_user_tenants" WHERE "portalUserId" = ?::uuid ORDER BY "id" FOR UPDATE') {
        expect(query.values).toEqual([PORTAL_ID]);
        return portalExists ? [{ id: 'synthetic-membership' }] : [];
      }
      throw new Error('Unexpected SQL in native login fixture');
    }),
    $transaction: jest.fn(),
  };
  const lockout = {
    check: jest.fn(async () => { events.push('lockout-checked'); return { locked, failures: locked ? 5 : 0, retryAt: new Date(Date.now() + 60_000) }; }),
    record: jest.fn(async ({ success }: { success: boolean }) => {
      events.push(success ? 'success-recorded' : 'failure-recorded');
      if (!success) failureWork.push([...completed]);
    }),
  };
  const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
  const turnstile = { verify: jest.fn().mockRejectedValue(new Error('No external CAPTCHA call expected')) };

  beforeAll(async () => {
    process.env = { ...originalEnv, NODE_ENV: 'production', AUTH_CLIENT_IP_SECRET: PROOF, AUTH_SESSION_SECRET: SECRET };
    const profile = new DeploymentProfileService({ NODE_ENV: 'test', DEPLOYMENT_PROFILE: 'single_company', SINGLE_COMPANY_TENANT_NAME: 'Native work fixture', SINGLE_COMPANY_TENANT_SLUG: 'native-work-fixture' });
    profile.selectTenant(TENANT);
    const context = new TenantContextService(profile);
    const claims = new ClaimCodeService();
    auth = new AuthService(db as never, audit as never, { getTenant: jest.fn().mockRejectedValue(new Error('No tenant-slug lookup required')) } as never,
      context, lockout as never, claims, { initializeTenant: jest.fn(), ensureInitialAdministrator: jest.fn() } as never, profile);
    portal = new PortalAuthService(db as never, lockout as never, profile);
    db.$transaction.mockImplementation(async (work: (tx: typeof db) => Promise<unknown>) => work(db));
    await auth.reloadFromDb();
    const module = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 60 }])],
      controllers: [AuthController, PortalAuthController],
      providers: [
        { provide: AuthService, useValue: auth }, { provide: PortalAuthService, useValue: portal },
        { provide: ClaimCodeService, useValue: claims }, { provide: TurnstileService, useValue: turnstile }, CaptchaGuard,
        { provide: APP_GUARD, useClass: ClientIpThrottlerGuard },
      ],
    }).overrideGuard(AuthGuard).useValue({ canActivate: () => true }).compile();
    // /auth/me is outside this fixture; neither public login route uses AuthGuard.
    app = module.createNestApplication();
    await app.init();
  });
  beforeEach(async () => {
    jest.clearAllMocks(); locked = false; staffExists = true; portalExists = true; grant = null; db.connectionEnabled = true;
    staffRow.passwordHash = hashes.get(12)!; staffRow.lastLoginAt = null; portalRow.passwordHash = hashes.get(12)!; portalRow.lastLoginAt = null;
    await auth.reloadFromDb(); events.length = 0; completed.length = 0; failureWork.length = 0;
    jest.spyOn(bcrypt, 'compareSync').mockImplementation((password, hash) => {
      const result = realCompare(password, hash);
      completed.push({ hash, result }); events.push('bcrypt-completed'); return result;
    });
    hashWork = jest.spyOn(bcrypt, 'hashSync');
  });
  afterEach(() => { expect(turnstile.verify).not.toHaveBeenCalled(); jest.restoreAllMocks(); });
  afterAll(async () => { try { await app?.close(); } finally { process.env = originalEnv; } });

  async function candidate(realm: Realm, hash: string) {
    if (realm === 'staff') { staffRow.passwordHash = hash; await auth.reloadFromDb(); }
    else portalRow.passwordHash = hash;
  }
  async function post(realm: Realm, password: string, extras: Record<string, unknown> = {}, proof = PROOF) {
    const response = await request(app.getHttpServer()).post(realm === 'staff' ? '/auth/login' : '/portal/auth/login')
      .set('X-Auth-Client-IP', `192.0.2.${++ipIndex}`).set('X-Auth-Client-Proof', proof)
      .send({ ...(realm === 'staff' ? { login: staffRow.login } : { email: portalRow.email }), password, ...extras });
    events.push('http-completed'); return response;
  }
  function noCredentialWrites() {
    expect(db.authUser.update).not.toHaveBeenCalled(); expect(db.portalUser.update).not.toHaveBeenCalled(); expect(hashWork).not.toHaveBeenCalled();
  }
  function refused(realm: Realm, response: request.Response) {
    expect(response.status).toBe(401);
    expect(response.body).toEqual({ message: realm === 'staff' ? 'Invalid login or password' : 'Invalid email or password', error: 'Unauthorized', statusCode: 401 });
    expect(response.headers['set-cookie']).toBeUndefined(); expect(response.body.token).toBeUndefined();
    expect(lockout.record).toHaveBeenCalledTimes(1); expect(lockout.record).toHaveBeenCalledWith(expect.objectContaining({ success: false }));
    expect(events.indexOf('failure-recorded')).toBeLessThan(events.indexOf('http-completed')); noCredentialWrites();
  }
  function floorCompletedBeforeFailure() {
    expect(failureWork).toHaveLength(1);
    const calls = failureWork[0]!;
    expect(calls.length).toBeGreaterThanOrEqual(1);
    expect(bcrypt.getRounds(calls[calls.length - 1]!.hash)).toBe(12);
  }

  it.each([4, 11])('staff: a wrong password on a cost-%i hash still completes the 12-round work before the failure is recorded', async (rounds) => {
    const hash = hashes.get(rounds)!; await candidate('staff', hash);
    refused('staff', await post('staff', 'wrong-historical-password')); floorCompletedBeforeFailure();
    expect(completed).toHaveLength(2); expect(completed[0]).toEqual({ hash, result: false }); expect(staffRow.passwordHash).toBe(hash);
  });
  it.each([4, 11])('portal: a wrong password on a cost-%i hash still completes the 12-round work before the failure is recorded', async (rounds) => {
    const hash = hashes.get(rounds)!; await candidate('portal', hash);
    refused('portal', await post('portal', 'wrong-historical-password')); floorCompletedBeforeFailure();
    expect(completed).toHaveLength(2); expect(completed[0]).toEqual({ hash, result: false }); expect(portalRow.passwordHash).toBe(hash);
  });
  describe.each(realms)('%s login over HTTP', (realm) => {
    it.each(malformed)('a malformed hash %p is refused with the generic 401 after full 12-round work', async (hash) => {
      await candidate(realm, hash); refused(realm, await post(realm, 'wrong-malformed-password')); floorCompletedBeforeFailure();
    });
    it('a wrong password on a genuine cost-12 hash does exactly one real compare', async () => {
      const hash = hashes.get(12)!; await candidate(realm, hash); refused(realm, await post(realm, 'wrong-current-password'));
      expect(failureWork).toEqual([[{ hash, result: false }]]); expect(completed).toEqual([{ hash, result: false }]);
    });
    it('the public dummy password cannot log in to an account with a low-cost hash', async () => {
      await candidate(realm, hashes.get(4)!); refused(realm, await post(realm, DUMMY_PASSWORD)); floorCompletedBeforeFailure();
      expect(completed).toHaveLength(2); expect(completed[1]!.result).toBe(true);
    });
    it.each([4, 13])('a correct password on a cost-%i hash returns a session and leaves the hash unchanged', async (rounds) => {
      const hash = hashes.get(rounds)!; await candidate(realm, hash); const response = await post(realm, PASSWORD);
      expect(response.status).toBe(201); expect(response.body.token).toEqual(expect.any(String));
      expect(completed).toEqual([{ hash, result: true }]); expect(hashWork).not.toHaveBeenCalled();
      expect(lockout.record).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
      const update = realm === 'staff' ? db.authUser.update : db.portalUser.update;
      expect(update).toHaveBeenCalledTimes(1); expect(update).toHaveBeenCalledWith(expect.objectContaining({ data: { lastLoginAt: expect.any(Date) } }));
      expect((realm === 'staff' ? staffRow : portalRow).passwordHash).toBe(hash);
      if (realm === 'staff') expect(verifyToken(response.body.token, SECRET)).toMatchObject({ id: STAFF_ID, tenantId: TENANT });
      else {
        expect(portal.verifyToken(response.body.token)).toMatchObject({ portalUserId: PORTAL_ID, activeTenantId: TENANT, allTenantIds: [TENANT] });
        expect(response.body.tenants).toEqual([{ tenantId: TENANT, companyName: membership.companyName, active: true }]);
      }
    });
    it('a legacy SHA hash does not match a trimmed password and fails generically', async () => {
      await candidate(realm, LEGACY_HASH); refused(realm, await post(realm, LEGACY_PASSWORD.trim())); floorCompletedBeforeFailure();
      expect(completed).toHaveLength(1);
    });
    it('an unknown account fails like a wrong password, after the same work', async () => {
      if (realm === 'staff') { staffExists = false; await auth.reloadFromDb(); } else portalExists = false;
      refused(realm, await post(realm, DUMMY_PASSWORD)); floorCompletedBeforeFailure();
      expect(completed).toHaveLength(1); expect(completed[0]!.result).toBe(true);
    });
    it('a locked account is refused before any password work or failure record', async () => {
      locked = true; const response = await post(realm, PASSWORD);
      expect(response.status).toBe(realm === 'staff' ? 423 : 401); expect(completed).toEqual([]); expect(lockout.record).not.toHaveBeenCalled(); noCredentialWrites();
      expect(db.portalUser.findUnique).not.toHaveBeenCalled();
    });
  });
  it('staff with a legacy SHA hash can log in and the hash is upgraded to bcrypt-12', async () => {
    await candidate('staff', LEGACY_HASH); const response = await post('staff', LEGACY_PASSWORD);
    expect(response.status).toBe(201); expect(verifyToken(response.body.token, SECRET)).toMatchObject({ id: STAFF_ID, tenantId: TENANT });
    expect(completed).toEqual([]); expect(hashWork).toHaveBeenCalledWith(LEGACY_PASSWORD, 12);
    expect(db.authUser.update).toHaveBeenCalledWith({ where: { id: STAFF_ID }, data: { passwordHash: expect.stringMatching(/^\$2b\$12\$/) } });
    expect(realCompare(LEGACY_PASSWORD, staffRow.passwordHash)).toBe(true); expect(staffRow.authorizationEpoch).toBe(7);
  });
  it('portal with a legacy SHA hash can log in without an upgrade', async () => {
    await candidate('portal', LEGACY_HASH); const response = await post('portal', LEGACY_PASSWORD);
    expect(response.status).toBe(201); expect(portal.verifyToken(response.body.token)).toMatchObject({ portalUserId: PORTAL_ID });
    expect(completed).toEqual([]); expect(hashWork).not.toHaveBeenCalled(); expect(portalRow.passwordHash).toBe(LEGACY_HASH);
    expect(db.portalUser.update).toHaveBeenCalledWith({ where: { id: PORTAL_ID }, data: { lastLoginAt: expect.any(Date) } });
  });
  it('portal refuses when the database is unavailable before any lockout or password work', async () => {
    db.connectionEnabled = false; const response = await post('portal', PASSWORD);
    expect(response.status).toBe(401); expect(response.body.message).toBe('Database not available'); expect(events).toEqual(['http-completed']);
    expect(lockout.check).not.toHaveBeenCalled(); expect(db.portalUser.findUnique).not.toHaveBeenCalled(); noCredentialWrites();
  });
  it('staff login for the wrong workspace is refused before any lockout or password work', async () => {
    const response = await post('staff', PASSWORD, { tenantId: FOREIGN }); expect(response.status).toBe(401);
    expect(lockout.check).not.toHaveBeenCalled(); expect(completed).toEqual([]); noCredentialWrites();
  });
  it('a portal recovery grant is burned first and bypasses an existing lock, and a wrong password still completes full work', async () => {
    const raw = 'b'.repeat(64); locked = true; await candidate('portal', hashes.get(4)!);
    grant = { id: 'recovery-fixture', userType: 'portal_user', userId: PORTAL_ID, recoveryTenantId: TENANT,
      recoveryAuthorizationEpoch: 9, recoveryExpiresAt: new Date(Date.now() + 60_000), recoveryConsumedAt: null, recoveryGrantHash: createHash('sha256').update(raw).digest('hex') };
    refused('portal', await post('portal', 'wrong-historical-password', { recoveryGrant: raw })); floorCompletedBeforeFailure();
    expect(grant.recoveryConsumedAt).toBeInstanceOf(Date); expect(events[0]).toBe('grant-burned');
    expect(lockout.check).not.toHaveBeenCalled(); expect(completed).toHaveLength(2);
  });
  it('a staff recovery grant is burned even when the workspace turns out to be wrong', async () => {
    const raw = 'c'.repeat(64);
    grant = { id: 'recovery-fixture', userType: 'auth_user', userId: STAFF_ID, recoveryTenantId: TENANT,
      recoveryAuthorizationEpoch: 7, recoveryExpiresAt: new Date(Date.now() + 60_000), recoveryConsumedAt: null, recoveryGrantHash: createHash('sha256').update(raw).digest('hex') };
    const response = await post('staff', PASSWORD, { recoveryGrant: raw, tenantId: FOREIGN }); expect(response.status).toBe(401);
    expect(grant.recoveryConsumedAt).toBeInstanceOf(Date); expect(events).toEqual(['grant-burned', 'http-completed']);
    expect(lockout.check).not.toHaveBeenCalled(); expect(completed).toEqual([]); noCredentialWrites();
  });
  it('a bad client-IP proof is refused with 403 before any login work or history', async () => {
    expect((await post('staff', PASSWORD, {}, 'd'.repeat(64))).status).toBe(403);
    expect(lockout.check).not.toHaveBeenCalled(); expect(lockout.record).not.toHaveBeenCalled(); expect(completed).toEqual([]); noCredentialWrites();
  });
});
