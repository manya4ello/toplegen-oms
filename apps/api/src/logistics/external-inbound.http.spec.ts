import { INestApplication, UnauthorizedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import type { AuthUser, PermissionCode } from '../auth/auth.types';

/**
 * U6 TEST-ONLY checkpoint against the accepted U5 application.
 * No future U6 class is imported and no test controller supplies its routes.
 * Real routing, middleware, AuthGuard and PermissionsGuard remain installed.
 * Only bearer identity resolution is synthetic; this is not token-crypto or PG
 * acceptance. Root must observe missing-route HTTP assertions before U6 code.
 */
describe('U6 inbound intake HTTP admission (accepted U5 predecessor)', () => {
  jest.setTimeout(60_000);
  const base = '/shipments/external-document-import';
  const tenantId = 'd6000000-0000-4000-8000-000000000001';
  const previewId = 'd6000000-0000-4000-8000-000000000002';
  const environment = {
    DEPLOYMENT_PROFILE: 'legacy_saas',
    DATABASE_AUTO_CONNECT: 'false',
    AUTH_SESSION_SECRET: 'u6-http-synthetic-session-secret-at-least-32',
    INTERNAL_SESSION_SECRET: 'u6-http-synthetic-internal-secret-at-least-32',
  };
  const savedEnvironment = new Map<string, string | undefined>();
  let app: INestApplication | undefined;

  function actor(permissions: PermissionCode[]): AuthUser {
    return {
      id: 'd6000000-0000-4000-8000-000000000003',
      tenantId,
      login: 'u6-http-synthetic',
      displayName: 'U6 HTTP synthetic actor',
      roles: [],
      permissions,
    };
  }

  const identities: Record<string, AuthUser> = {
    'u6-reader': actor(['shipment.read']),
    'u6-writer': actor(['shipment.read', 'shipment.write']),
    'u6-no-shipment-access': actor([]),
  };

  beforeAll(async () => {
    for (const [key, value] of Object.entries(environment)) {
      savedEnvironment.set(key, process.env[key]);
      process.env[key] = value;
    }
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = module.createNestApplication();
    await app.init();
    const auth = app.get(AuthService);
    jest
      .spyOn(auth, 'resolveTenantIdFromBearerToken')
      .mockImplementation(async (token) => {
        if (!identities[token]) throw new UnauthorizedException();
        return tenantId;
      });
    jest
      .spyOn(auth, 'authenticateBearerToken')
      .mockImplementation(async (token) => {
        const user = identities[token];
        if (!user) throw new UnauthorizedException();
        return { user, auth: { source: 'api_token', tokenId: token } };
      });
  });

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      jest.restoreAllMocks();
      for (const [key, value] of savedEnvironment) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  function http() {
    if (!app) throw new Error('Application did not initialize');
    return request(app.getHttpServer());
  }

  // Existing routes are positive controls: a broken bootstrap/guard fixture is
  // not an acceptable RED for the missing inbound intake behavior.
  it('control: ordinary shipment list still requires authentication', async () => {
    await http().get('/shipments').expect(401);
  });

  it('control: ordinary shipment list rejects an actor without shipment read', async () => {
    const response = await http()
      .get('/shipments')
      .set('Authorization', 'Bearer u6-no-shipment-access');
    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      code: 'MISSING_PERMISSION',
      missingPermissions: ['shipment.read'],
    });
  });

  it('control: ordinary shipment list remains readable with shipment read alone', async () => {
    await http()
      .get('/shipments')
      .set('Authorization', 'Bearer u6-reader')
      .expect(200);
  });

  it.each(['preview', 'apply'])(
    'inbound %s requires the ordinary bearer authentication contour',
    async (action) => {
      await http().post(`${base}/${action}`).send({}).expect(401);
    },
  );

  it('inbound receipt lookup requires bearer authentication', async () => {
    await http().get(`${base}/preview/${previewId}`).expect(401);
  });

  it.each(['preview', 'lookup'])(
    'inbound %s requires shipment read before inspecting input or receipt',
    async (action) => {
      const pending =
        action === 'preview'
          ? http().post(`${base}/preview`).send({})
          : http().get(`${base}/preview/${previewId}`);
      const response = await pending.set(
        'Authorization',
        'Bearer u6-no-shipment-access',
      );
      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({
        code: 'MISSING_PERMISSION',
        missingPermissions: ['shipment.read'],
      });
    },
  );

  it('inbound apply rejects shipment read-only access before multipart validation', async () => {
    const response = await http()
      .post(`${base}/apply`)
      .set('Authorization', 'Bearer u6-reader')
      .field('payload', '{}');
    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      code: 'MISSING_PERMISSION',
      missingPermissions: ['shipment.write'],
    });
  });

  it('inbound apply requires an operation key from an authorized writer', async () => {
    const response = await http()
      .post(`${base}/apply`)
      .set('Authorization', 'Bearer u6-writer')
      .field('payload', '{}');
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
  });

  it('inbound lookup with shipment read alone reports durable storage unavailable', async () => {
    const response = await http()
      .get(`${base}/preview/${previewId}`)
      .set('Authorization', 'Bearer u6-reader');
    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ code: 'INTAKE_STORAGE_UNAVAILABLE' });
    expect(response.body.receipt).toBeUndefined();
  });

  it('inbound apply cannot return a successful in-memory receipt without PostgreSQL', async () => {
    const before = await http()
      .get('/shipments')
      .set('Authorization', 'Bearer u6-reader')
      .expect(200);
    const response = await http()
      .post(`${base}/apply`)
      .set('Authorization', 'Bearer u6-writer')
      .set('Idempotency-Key', 'u6-http-no-memory-fallback')
      .field(
        'payload',
        JSON.stringify({
          previewId,
          previewHash: 'a'.repeat(64),
          acknowledgedLineIds: [],
        }),
      );
    const after = await http()
      .get('/shipments')
      .set('Authorization', 'Bearer u6-reader')
      .expect(200);
    expect(after.body).toEqual(before.body);
    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ code: 'INTAKE_STORAGE_UNAVAILABLE' });
    expect(response.body.receipt).toBeUndefined();
  });
});
