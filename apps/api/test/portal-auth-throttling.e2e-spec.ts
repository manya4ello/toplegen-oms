import { HttpException, INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { getStorageToken, ThrottlerModule, ThrottlerStorage } from '@nestjs/throttler';
import { THROTTLER_LIMIT, THROTTLER_TTL } from '@nestjs/throttler/dist/throttler.constants';
import request from 'supertest';
import { PortalAuthController } from '../src/portal/portal.controller';
import { PortalAuthService } from '../src/portal/portal-auth.service';
import { ClientIpThrottlerGuard } from '../src/security/client-ip-throttler.guard';

const routes = [
  { handler: 'login', service: 'login', path: 'login', limit: 5 },
  { handler: 'forgotPassword', service: 'requestPasswordReset', path: 'forgot-password', limit: 3 },
  { handler: 'resetPassword', service: 'resetPassword', path: 'reset-password', limit: 3 },
  { handler: 'acceptInvite', service: 'acceptInvite', path: 'invite', limit: 5 },
] as const;
type Route = (typeof routes)[number];
type BusinessSpies = Record<Route['service'] | 'getInviteInfo', jest.Mock>;

// Real controller, HTTP, global guard and Nest storage. Business calls are the
// effect boundary; this fixture does not exercise the web BFF or ingress topology.
describe('portal auth source budgets (BUG-167 U2)', () => {
  const secret = 'a'.repeat(64);
  const originalEnv = process.env;
  let app: INestApplication;
  let business: BusinessSpies;
  let increment: jest.SpyInstance;

  beforeEach(async () => {
    process.env = { ...originalEnv, NODE_ENV: 'production', AUTH_CLIENT_IP_SECRET: secret };
    business = {
      login: jest.fn().mockResolvedValue({ token: 'test-session' }),
      requestPasswordReset: jest.fn().mockResolvedValue(undefined),
      resetPassword: jest.fn().mockResolvedValue({ ok: true }),
      acceptInvite: jest.fn().mockResolvedValue({ token: 'test-session' }),
      getInviteInfo: jest.fn().mockReturnValue({ name: 'Customer' }),
    };
    const module = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 60 }])],
      controllers: [PortalAuthController],
      providers: [
        { provide: PortalAuthService, useValue: business },
        { provide: APP_GUARD, useClass: ClientIpThrottlerGuard },
      ],
    }).compile();
    // Call through to real storage, including production expiration/blocking.
    increment = jest.spyOn(module.get<ThrottlerStorage>(getStorageToken()), 'increment');
    app = module.createNestApplication();
    app.getHttpAdapter().getInstance().set('trust proxy', false);
    await app.init();
    await app.listen(0, '127.0.0.1');
  });

  afterEach(async () => {
    await app?.close();
    jest.restoreAllMocks();
    process.env = originalEnv;
  });

  function post(route: Route, attempt = 0, ip = '192.0.2.1', transport: 'direct' | 'bff' = 'direct') {
    const path = route.path === 'invite' ? `invite/token-${attempt}/accept` : route.path;
    const call = request(app.getHttpServer()).post(`/portal/auth/${path}?attempt=${attempt}`)
      .set('X-Auth-Client-IP', ip).set('X-Auth-Client-Proof', secret);
    // Both transports arrive at this API handler with the same verified assertion.
    // Public forwarding headers are deliberately varied and must not select keys.
    if (transport === 'bff') {
      call.set('X-Forwarded-For', `198.51.100.${attempt + 1}`)
        .set('X-Real-IP', '203.0.113.2').set('Forwarded', 'for=203.0.113.3');
    }
    return call.send({
      email: `customer-${attempt}@example.test`, password: 'test-password',
      token: `reset-${attempt}`, newPassword: 'new-test-password',
    });
  }

  it.each(routes)('$handler declares its exact default production budget and 60000ms TTL', (route) => {
    const handler = PortalAuthController.prototype[route.handler];
    expect(Reflect.getMetadata(THROTTLER_LIMIT + 'default', handler)).toBe(route.limit);
    expect(Reflect.getMetadata(THROTTLER_TTL + 'default', handler)).toBe(60_000);
  });

  it.each(routes)('$handler shares direct/BFF and mapped IPv4 budgets despite rotating inputs', async (route) => {
    for (let i = 0; i < route.limit; i++) {
      await post(route, i, i % 2 ? '::ffff:c000:201' : '192.0.2.1', i % 2 ? 'bff' : 'direct')
        .expect(201);
    }
    const blocked = await post(route, route.limit, '::ffff:192.0.2.1', 'bff').expect(429);
    expect(blocked.headers['x-auth-source-throttled']).toBe('1');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(business[route.service]).toHaveBeenCalledTimes(route.limit);

    // A second verified source behind the same socket/BFF owns a full budget.
    for (let i = 0; i < route.limit; i++) {
      await post(route, i, '192.0.2.2', 'bff').expect(201);
    }
    await post(route, route.limit, '192.0.2.2', 'bff').expect(429);
    expect(business[route.service]).toHaveBeenCalledTimes(route.limit * 2);
    await post(route, route.limit + 1).expect(429);
    expect(business[route.service]).toHaveBeenCalledTimes(route.limit * 2);
  });

  describe.each(routes)('$handler proof boundary', (route) => {
    it.each(['missing', 'invalid'])('rejects %s proof before storage or business work', async (proof) => {
      const call = post(route);
      if (proof === 'missing') call.unset('X-Auth-Client-Proof');
      else call.set('X-Auth-Client-Proof', 'b'.repeat(64));
      const rejected = await call.expect(403);
      expect(rejected.headers['x-auth-source-throttled']).toBeUndefined();
      expect(increment).not.toHaveBeenCalled();
      for (const spy of Object.values(business)) expect(spy).not.toHaveBeenCalled();
      for (let i = 0; i < route.limit; i++) await post(route, i).expect(201);
      await post(route, route.limit).expect(429);
      expect(business[route.service]).toHaveBeenCalledTimes(route.limit);
    });
  });

  it('exhausting forgot leaves full login, reset and invite-acceptance budgets', async () => {
    const forgot = routes[1];
    for (let i = 0; i < forgot.limit; i++) {
      await post(forgot, i).expect(201, { ok: true });
    }
    await post(forgot, forgot.limit).expect(429);
    for (const route of [routes[0], routes[2], routes[3]]) {
      for (let i = 0; i < route.limit; i++) await post(route, i).expect(201);
      await post(route, route.limit).expect(429);
      expect(business[route.service]).toHaveBeenCalledTimes(route.limit);
    }
    expect(business.requestPasswordReset).toHaveBeenCalledTimes(3);
  });

  it.each(routes)('$handler counts business refusals without labelling them source throttles', async (route) => {
    business[route.service].mockRejectedValue(new HttpException('Business refusal', 429));
    for (let i = 0; i < route.limit; i++) {
      const response = await post(route, i).expect(429);
      expect(response.body.message).toBe('Business refusal');
      expect(response.headers['x-auth-source-throttled']).toBeUndefined();
    }
    const response = await post(route, route.limit).expect(429);
    expect(response.headers['x-auth-source-throttled']).toBe('1');
    expect(business[route.service]).toHaveBeenCalledTimes(route.limit);
  });

  it('keeps invite-info GET public after the acceptance budget is exhausted', async () => {
    const invite = routes[3];
    for (let i = 0; i < invite.limit; i++) await post(invite, i).expect(201);
    await post(invite, invite.limit).expect(429);
    await request(app.getHttpServer()).get('/portal/auth/invite/public-token')
      .expect(200, { name: 'Customer' });
    expect(business.getInviteInfo).toHaveBeenCalledWith('public-token');
    expect(business.acceptInvite).toHaveBeenCalledTimes(5);
  });
});
