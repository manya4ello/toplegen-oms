import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';

/**
 * HTTP-level coverage for FEAT-089 security hardening.
 *
 * Defence-in-depth has two layers on /auth/login:
 *   1. @Throttle 5/min per IP — fired by `@nestjs/throttler` (this spec).
 *   2. Per-identifier account lockout 5 fail / 15 min → 423 Locked — covered
 *      by login-lockout.service.spec.ts unit tests (needs a real DB row, not
 *      reachable in this E2E because DATABASE_AUTO_CONNECT=false).
 *
 * Layer 1 fires before layer 2, so this proves the outer wall holds even
 * when the inner one is unavailable (e.g. the DB connection drops).
 */
describe('Security hardening (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'false';
    process.env.AUTH_SESSION_SECRET = 'e2e-test-secret-at-least-32-chars!!!';
    process.env.INTERNAL_SESSION_SECRET = 'e2e-test-internal-secret-32chars!!';

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  describe('POST /auth/login — IP rate limit', () => {
    it('returns 429 after exceeding 5 failed login attempts in a minute', async () => {
      const send = () =>
        request(app.getHttpServer())
          .post('/auth/login')
          .send({ login: 'nobody', password: 'nope' });

      // First 5 should be honest 401 — credentials wrong.
      for (let i = 0; i < 5; i++) {
        const res = await send();
        expect(res.status).toBe(401);
      }
      // 6th hits the IP throttle (5/min decorator on /auth/login).
      const blocked = await send();
      expect(blocked.status).toBe(429);
    });
  });
});
