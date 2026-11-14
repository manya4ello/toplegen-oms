import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { PortalAuthController } from '../src/portal/portal.controller';
import { PortalAuthService } from '../src/portal/portal-auth.service';
import { ClientIpThrottlerGuard } from '../src/security/client-ip-throttler.guard';
import { DeploymentProfileService } from '../src/common/deployment-profile.service';
import { hashPassword } from '../src/auth/auth.seed';

// This public-auth fixture does not instantiate the unrelated portal business controller.
jest.mock('../src/portal/portal.service', () => ({ PortalService: class {} }));
jest.mock('../src/portal/portal-idempotency.service', () => ({
  PortalIdempotencyService: class {},
}));

// Real HTTP/controller/service/bcrypt/source guard; persistence is a local fake.
// Transaction isolation and rollback are proven separately by the PG suite.
describe('BUG-167 recovery availability HTTP contract', () => {
  let app: INestApplication;
  const originalEnv = process.env;
  const proof = 'a'.repeat(64);
  let reset: Record<string, any>;
  let user: Record<string, any>;

  beforeEach(async () => {
    process.env = {
      ...originalEnv,
      NODE_ENV: 'production',
      AUTH_CLIENT_IP_SECRET: proof,
      AUTH_SESSION_SECRET: 'synthetic-http-recovery-secret',
    };
    reset = {
      id: 'reset-id',
      token: 'mail-token',
      userId: 'owner-id',
      userType: 'portal_user',
      expiresAt: new Date(Date.now() + 60_000),
      usedAt: null,
      recoveryConsumedAt: null,
      recoveryTenantId: 'tenant-a',
    };
    user = {
      id: 'owner-id',
      email: 'owner@example.test',
      name: 'Owner',
      authorizationEpoch: 1,
      passwordHash: hashPassword('old-test-password'),
      tenants: [
        {
          tenantId: 'tenant-a',
          status: 'active',
          companyName: 'Fixture',
          companyId: null,
          canPlaceOrders: false,
          lang: 'en',
        },
      ],
    };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'owner-id' }]),
      passwordResetToken: {
        findUnique: jest.fn(
          async ({ where }: { where: Record<string, any> }) =>
            where.token === reset.token ||
            (where.recoveryGrantHash &&
              where.recoveryGrantHash === reset.recoveryGrantHash)
              ? { ...reset }
              : null,
        ),
        updateMany: jest.fn(
          async ({
            where,
            data,
          }: {
            where: Record<string, any>;
            data: Record<string, any>;
          }) => {
            if (where.usedAt === null && reset.usedAt) return { count: 0 };
            if (where.recoveryConsumedAt === null && reset.recoveryConsumedAt)
              return { count: 0 };
            Object.assign(reset, data);
            return { count: 1 };
          },
        ),
        update: jest.fn(async ({ data }: { data: Record<string, any> }) =>
          Object.assign(reset, data),
        ),
      },
      portalUser: {
        findUnique: jest.fn(async () => ({ ...user })),
        findUniqueOrThrow: jest.fn(async () => ({ ...user })),
        updateMany: jest.fn(async ({ data }: { data: Record<string, any> }) => {
          user.passwordHash = data.passwordHash;
          user.authorizationEpoch++;
          return { count: 1 };
        }),
        update: jest.fn(async () => ({ ...user })),
      },
    };
    const db = {
      ...tx,
      connectionEnabled: true,
      $transaction: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    };
    const service = new PortalAuthService(
      db as never,
      {
        check: jest.fn().mockResolvedValue({ locked: true }),
        record: jest.fn(),
      } as never,
      new DeploymentProfileService({
        NODE_ENV: 'test',
        DEPLOYMENT_PROFILE: 'legacy_saas',
      }),
    );
    const module = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }])],
      controllers: [PortalAuthController],
      providers: [
        { provide: PortalAuthService, useValue: service },
        { provide: APP_GUARD, useClass: ClientIpThrottlerGuard },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterEach(async () => {
    await app.close();
    process.env = originalEnv;
  });

  function post(path: string, body: unknown, ip = '192.0.2.1') {
    return request(app.getHttpServer())
      .post(`/portal/auth/${path}`)
      .set('X-Auth-Client-IP', ip)
      .set('X-Auth-Client-Proof', proof)
      .send(body);
  }
  const credentials = {
    email: 'owner@example.test',
    password: 'new-test-password',
  };

  it('keeps ordinary reset JSON and issues no session', async () => {
    const response = await post('reset-password', {
      token: 'mail-token',
      newPassword: credentials.password,
    }).expect(201);
    expect(response.body).toEqual({ ok: true });
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('permits one ordinary login after reset despite renewed identifier lockout', async () => {
    await post('login', credentials).expect(401);
    const response = await post('reset-password', {
      token: 'mail-token',
      newPassword: credentials.password,
      requestLoginRecovery: true,
    }).expect(201);
    expect(Object.keys(response.body).sort()).toEqual([
      'loginRecoveryGrant',
      'ok',
    ]);
    const recoveryGrant = response.body.loginRecoveryGrant;
    expect(recoveryGrant).toMatch(/^[a-f0-9]{64}$/);
    await post('login', { ...credentials, recoveryGrant }).expect(201);
    await post('login', { ...credentials, recoveryGrant }).expect(401);
  });

  it('burns the grant on a wrong password even though credential verification fails', async () => {
    const response = await post('reset-password', {
      token: 'mail-token',
      newPassword: credentials.password,
      requestLoginRecovery: true,
    }).expect(201);
    const recoveryGrant = response.body.loginRecoveryGrant;
    await post('login', {
      ...credentials,
      password: 'wrong',
      recoveryGrant,
    }).expect(401);
    expect(reset.recoveryConsumedAt).toBeInstanceOf(Date);
    await post('login', { ...credentials, recoveryGrant }).expect(401);
  });

  it('a source 429 happens before redemption; another verified source can redeem', async () => {
    for (let i = 0; i < 5; i++) await post('login', credentials).expect(401);
    const response = await post('reset-password', {
      token: 'mail-token',
      newPassword: credentials.password,
      requestLoginRecovery: true,
    }).expect(201);
    const recoveryGrant = response.body.loginRecoveryGrant;
    const blocked = await post('login', {
      ...credentials,
      recoveryGrant,
    }).expect(429);
    expect(blocked.headers['x-auth-source-throttled']).toBe('1');
    expect(reset.recoveryConsumedAt).toBeNull();
    await post('login', { ...credentials, recoveryGrant }, '192.0.2.2').expect(
      201,
    );
  });
});
