import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, NotFoundException } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { DeploymentProfileService } from '../src/common/deployment-profile.service';
import { SingleCompanyBootstrapService } from '../src/tenants/single-company-bootstrap.service';

/**
 * E2E Bootstrap test.
 *
 * Most critical test in the suite — if any NestJS module has a broken
 * dependency (missing export, circular ref, wrong provider), this test fails
 * before any code touches production.
 *
 * DATABASE_AUTO_CONNECT is forced to 'false' so no real DB is required.
 */
describe('App bootstrap (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    process.env.DEPLOYMENT_PROFILE = 'legacy_saas';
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

  it('should initialise all modules without DI errors', () => {
    expect(app).toBeDefined();
  });

  it('GET /health returns health response', () => {
    return request(app.getHttpServer())
      .get('/health')
      .expect(200)
      .expect((res) => {
        expect(res.body).toMatchObject({
          status: 'ok',
          service: 'toplegen-api',
        });
      });
  });

  it('POST /auth/login with wrong password returns 401', () => {
    return request(app.getHttpServer())
      .post('/auth/login')
      .send({ login: 'admin', password: 'wrong' })
      .expect(401);
  });

  it('POST /auth/login with default credentials returns token', () => {
    return request(app.getHttpServer())
      .post('/auth/login')
      .send({
        login: process.env.AUTH_BOOTSTRAP_LOGIN ?? 'admin',
        password: process.env.AUTH_BOOTSTRAP_PASSWORD ?? 'admin123',
      })
      .expect(201)
      .expect((res) => {
        expect(res.body).toHaveProperty('token');
        expect(res.body).toHaveProperty('user');
        expect(res.body.user).toHaveProperty('login');
      });
  });

  it('GET /auth/me without token returns 401', () => {
    return request(app.getHttpServer()).get('/auth/me').expect(401);
  });

  it('GET /auth/me with valid token returns current user', async () => {
    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({
        login: process.env.AUTH_BOOTSTRAP_LOGIN ?? 'admin',
        password: process.env.AUTH_BOOTSTRAP_PASSWORD ?? 'admin123',
      });

    const { token } = loginRes.body as { token: string };

    return request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(200)
      .expect((res) => {
        const user = res.body.user ?? res.body;
        expect(user).toHaveProperty('id');
        expect(user).toHaveProperty('roles');
        expect(user).not.toHaveProperty('sessionId');
        expect(user).not.toHaveProperty('authorizationEpoch');
      });
  });
});

describe('Single-company HTTP boundary (e2e)', () => {
  let app: INestApplication<App>;
  const tenantId = '11111111-1111-4111-8111-111111111111';
  const unavailable = () => {
    throw new NotFoundException('Unavailable in single-company deployment');
  };

  beforeAll(async () => {
    process.env.DEPLOYMENT_PROFILE = 'single_company';
    process.env.SINGLE_COMPANY_TENANT_NAME = 'Acme Industrial';
    process.env.SINGLE_COMPANY_TENANT_SLUG = 'acme-industrial';
    process.env.DATABASE_AUTO_CONNECT = 'false';
    process.env.AUTH_SESSION_SECRET = 'e2e-test-secret-at-least-32-chars!!!';
    process.env.INTERNAL_SESSION_SECRET = 'e2e-test-internal-secret-32chars!!';

    const deploymentProfile = {
      isSingleCompany: true,
      selectedTenantId: tenantId,
      profile: {
        kind: 'single_company',
        tenant: { name: 'Acme Industrial', slug: 'acme-industrial' },
      },
      assertPublicRegistrationAvailable: unavailable,
      assertTenantCreationAvailable: unavailable,
      assertInternalPlatformAvailable: unavailable,
      assertTenantAllowed: (candidate: string | null | undefined) => {
        if (candidate !== tenantId) unavailable();
      },
      env: () => undefined,
    };

    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DeploymentProfileService)
      .useValue(deploymentProfile)
      .overrideProvider(SingleCompanyBootstrapService)
      .useValue({
        initializeTenant: jest.fn().mockResolvedValue(tenantId),
        ensureInitialAdministrator: jest.fn().mockResolvedValue(false),
      })
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    process.env.DEPLOYMENT_PROFILE = 'legacy_saas';
    delete process.env.SINGLE_COMPANY_TENANT_NAME;
    delete process.env.SINGLE_COMPANY_TENANT_SLUG;
  });

  it.each([
    ['/auth/register', { companyName: 'Other Company' }],
    ['/registration/apply', { email: 'owner@other.test' }],
    ['/internal-auth/login', { login: 'platform', password: 'secret' }],
  ])('POST %s is unavailable', (path, body) =>
    request(app.getHttpServer()).post(path).send(body).expect(404),
  );

  it('GET /tenants/check-slug is unavailable', () =>
    request(app.getHttpServer())
      .get('/tenants/check-slug?slug=another-company')
      .expect(404));
});
