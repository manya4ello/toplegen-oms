import { Controller, Get, HttpException, INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { SkipThrottle, ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { AuthController } from '../src/auth/auth.controller';
import { AuthService } from '../src/auth/auth.service';
import { AuthGuard } from '../src/auth/auth.guard';
import { ClaimCodeService } from '../src/auth/claim-code.service';
import { PortalAuthController } from '../src/portal/portal.controller';
import { PortalAuthService } from '../src/portal/portal-auth.service';
import { CaptchaGuard } from '../src/security/captcha.guard';
import { TurnstileService } from '../src/security/turnstile.service';
import { RequireClientIp } from '../src/security/client-ip';
import { ClientIpThrottlerGuard } from '../src/security/client-ip-throttler.guard';

@Controller('identity-fixture')
class FixtureController {
  @Get('health') health() { return { ok: true }; }
  @Get('controller-429') controller429() { throw new HttpException('Controller refusal', 429); }
  @Get('skipped')
  @SkipThrottle()
  @RequireClientIp()
  skipped() { return { ok: true }; }
}

// Real HTTP, Nest guards, decorators, and throttler storage; business services are stubs.
// This is not a Caddy/Cloudflare or production-topology proof.
describe('login client identity HTTP boundary', () => {
  const secret = 'a'.repeat(64);
  const originalEnv = process.env;
  let app: INestApplication;
  let staff: { login: jest.Mock; register: jest.Mock; requestPasswordReset: jest.Mock; resetPassword: jest.Mock };
  let consume: jest.Mock;
  let portal: { login: jest.Mock; requestPasswordReset: jest.Mock; resetPassword: jest.Mock; acceptInvite: jest.Mock; getInviteInfo: jest.Mock };
  let verify: jest.Mock;
  beforeEach(async () => {
    process.env = { ...originalEnv, NODE_ENV: 'production', AUTH_CLIENT_IP_SECRET: secret };
    staff = { login: jest.fn().mockResolvedValue({ ok: true }), register: jest.fn().mockResolvedValue({ claimCode: 'exchange' }), requestPasswordReset: jest.fn(), resetPassword: jest.fn() };
    consume = jest.fn().mockReturnValue('claimed-session');
    portal = { ...staff, login: jest.fn().mockResolvedValue({ ok: true }), acceptInvite: jest.fn(), getInviteInfo: jest.fn().mockReturnValue({ name: 'Customer' }) };
    verify = jest.fn().mockResolvedValue(true);
    const module = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 60 }])],
      controllers: [AuthController, PortalAuthController, FixtureController],
      providers: [
        { provide: AuthService, useValue: staff },
        { provide: ClaimCodeService, useValue: { consume } },
        { provide: PortalAuthService, useValue: portal },
        { provide: TurnstileService, useValue: { verify } },
        CaptchaGuard,
        { provide: APP_GUARD, useClass: ClientIpThrottlerGuard },
      ],
    })
      // Used only by /auth/me, which this public-auth boundary fixture does not exercise.
      .overrideGuard(AuthGuard).useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication();
    app.getHttpAdapter().getInstance().set('trust proxy', false);
    await app.init();
    await app.listen(0, '127.0.0.1');
  });
  afterEach(async () => { await app?.close(); process.env = originalEnv; });
  function post(path: string, ip = '192.0.2.1') {
    return request(app.getHttpServer()).post(path)
      .set('X-Auth-Client-IP', ip).set('X-Auth-Client-Proof', secret)
      .send({ login: 'owner', email: 'owner@test', password: 'test', captchaToken: 'test' });
  }
  it.each(['/auth/login', '/auth/register', '/auth/claim/code', '/auth/forgot-password', '/auth/reset-password',
    '/portal/auth/login', '/portal/auth/forgot-password', '/portal/auth/reset-password',
    '/portal/auth/invite/token/accept'])('rejects missing identity before business effects on %s', async (path) => {
    await request(app.getHttpServer()).post(path).send({}).expect(403);
    for (const fn of [...Object.values(staff), ...Object.values(portal), consume, verify]) expect(fn).not.toHaveBeenCalled();
  });
  it('keeps registration assertions in its existing three-request budget and supplies CAPTCHA identity', async () => {
    for (let i = 0; i < 3; i++) await post('/auth/register', i % 2 ? '::ffff:c000:201' : '192.0.2.1').expect(201);
    await post('/auth/register').set('X-Forwarded-For', '198.51.100.1').expect(429);
    expect(staff.register).toHaveBeenCalledTimes(3);
    expect(verify).toHaveBeenLastCalledWith('test', '192.0.2.1');
    await post('/auth/register', '192.0.2.2').expect(201);
    await post('/auth/login').expect(201);
  });
  it('keeps claim assertions in the existing handler budget across rotating codes', async () => {
    for (let i = 0; i < 10; i++) {
      await post(`/auth/claim/code-${i}`, i % 2 ? '::ffff:c000:201' : '192.0.2.1')
        .expect(201, { token: 'claimed-session' });
    }
    await post('/auth/claim/new-code').set('X-Real-IP', '198.51.100.1').expect(429);
    expect(consume).toHaveBeenCalledTimes(10);
    expect(consume).toHaveBeenLastCalledWith('code-9');
    await post('/auth/claim/other-source', '192.0.2.2').expect(201);
    await post('/auth/register').expect(201);
  });
  it('accepts verified invite assertions while keeping invite-info GET public', async () => {
    portal.acceptInvite.mockResolvedValue({ token: 'portal-session' });
    await post('/portal/auth/invite/token/accept').expect(201, { token: 'portal-session' });
    expect(portal.acceptInvite).toHaveBeenCalledWith('token', 'test');
    await request(app.getHttpServer()).get('/portal/auth/invite/token').expect(200, { name: 'Customer' });
    expect(portal.getInviteInfo).toHaveBeenCalledWith('token');
  });
  it('keeps direct and BFF assertions in one handler budget; spoofed public headers cannot reset it', async () => {
    for (let i = 0; i < 5; i++) {
      await post('/auth/login', i % 2 ? '::ffff:c000:201' : '192.0.2.1')
        .set('X-Forwarded-For', `198.51.100.${i + 1}`).expect(201);
    }
    const rejected = await post('/auth/login')
      .set('X-Forwarded-For', '203.0.113.1').set('Forwarded', 'for=203.0.113.2')
      .set('X-Real-IP', '203.0.113.3').expect(429);
    expect(rejected.headers['x-auth-source-throttled']).toBe('1');
    expect(rejected.headers['retry-after']).toBeDefined();
    expect(staff.login).toHaveBeenCalledTimes(5);
    expect(staff.login).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ ip: '192.0.2.1' }));
    await post('/auth/login', '192.0.2.2').expect(201);
    await post('/auth/forgot-password').expect(201);
    expect(verify).toHaveBeenCalledWith('test', '192.0.2.1');
  });
  it('uses the same canonical IPv6 budget for equivalent representations', async () => {
    for (let i = 0; i < 5; i++) await post('/auth/login', '2001:0DB8:0:0:0:0:0:1').expect(201);
    await post('/auth/login', '2001:db8::1').expect(429);
  });
  it('rejects bad proof without incrementing the legitimate budget', async () => {
    await post('/auth/login').set('X-Auth-Client-Proof', 'b'.repeat(64)).expect(403);
    for (let i = 0; i < 5; i++) await post('/auth/login').expect(201);
    expect(staff.login).toHaveBeenCalledTimes(5);
  });
  it('does not attach the source marker to a controller 429', async () => {
    const response = await request(app.getHttpServer()).get('/identity-fixture/controller-429').expect(429);
    expect(response.headers['x-auth-source-throttled']).toBeUndefined();
  });
  it('requires identity even for skipped throttling and leaves health usable', async () => {
    await request(app.getHttpServer()).get('/identity-fixture/skipped').expect(403);
    await request(app.getHttpServer()).get('/identity-fixture/health').expect(200);
  });
  it('supplies portal login audit context', async () => {
    await post('/portal/auth/login').set('User-Agent', 'identity-fixture').expect(201);
    expect(portal.login).toHaveBeenLastCalledWith('owner@test', 'test', {
      ip: '192.0.2.1', userAgent: 'identity-fixture',
    });
  });
});
