import { createHmac, randomUUID } from 'node:crypto';
import { BadRequestException, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AuthGuard } from '../auth/auth.guard';
import { AuthService } from '../auth/auth.service';
import { PermissionsGuard } from '../auth/permissions.guard';
import { signToken } from '../auth/auth.token';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { AiProviderRegistryService } from '../ai/ai-provider-registry.service';
import { EmailExtractionSettingsService } from './email-extraction-settings.service';
import { SettingsService } from './settings.service';
import { SettingsController } from './settings.controller';
import { SystemSettingsService } from './system-settings.service';

jest.mock('../ai/ai-provider-registry.service', () => ({
  AiProviderRegistryService: class {},
}));
jest.mock('./settings.service', () => ({ SettingsService: class {} }));

describe('SettingsController generic-system compatibility and reserved key', () => {
  const tenant = new TenantContextService();
  const rows = new Map<string, string>();
  const prisma = {
    connectionEnabled: true,
    systemSettings: {
      upsert: jest.fn(
        async ({ create }: { create: { key: string; value: string } }) => {
          rows.set(create.key, create.value);
          return create;
        },
      ),
    },
  };
  let system: SystemSettingsService;
  let controller: SettingsController;

  beforeEach(() => {
    rows.clear();
    jest.clearAllMocks();
    system = new SystemSettingsService(prisma as never, tenant);
    controller = new SettingsController(
      {} as never,
      system,
      prisma as never,
      tenant,
      {} as never,
      {} as never,
    );
  });

  it('preserves accepted generic numeric and ordinary string settings', async () => {
    await controller.updateSystemSetting({
      key: 'min_margin_pct',
      value: '12.5',
    });
    const result = await controller.updateSystemSetting({
      key: 'ordinary',
      value: 'unchanged string',
    });
    expect(result.settings).toMatchObject({
      min_margin_pct: '12.5',
      ordinary: 'unchanged string',
    });
    expect(rows.get('min_margin_pct')).toBe('12.5');
    expect(rows.get('ordinary')).toBe('unchanged string');
  });

  it.each(['-1', 'NaN', 'Infinity'])(
    'rejects invalid existing numeric value %s before memory or DB changes',
    async (value) => {
      await expect(
        controller.updateSystemSetting({ key: 'min_margin_pct', value }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(system.get('min_margin_pct')).toBe('10');
      expect(rows.size).toBe(0);
    },
  );

  it('rejects the reserved extraction key before touching memory or DB', async () => {
    await expect(
      controller.updateSystemSetting({
        key: 'inbox.extraction.matching',
        value: '{}',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(system.get('inbox.extraction.matching')).toBeNull();
    expect(rows.size).toBe(0);
  });

  it('rejects an array-shaped reserved key before it can poison generic GET after a Prisma rejection', async () => {
    prisma.systemSettings.upsert.mockRejectedValueOnce(
      new Error('Prisma expected a scalar String key'),
    );
    const failure = await controller
      .updateSystemSetting({
        key: ['inbox.extraction.matching'],
        value: '{}',
      } as unknown as Parameters<SettingsController['updateSystemSetting']>[0])
      .catch((error: unknown) => error);
    expect(Object.keys(controller.getSystemSettings().settings)).not.toContain(
      'inbox.extraction.matching',
    );
    expect(failure).toBeInstanceOf(BadRequestException);
    expect(prisma.systemSettings.upsert).not.toHaveBeenCalled();
    expect(rows.size).toBe(0);
  });

  it.each([
    { key: 'ordinary', value: ['{}'] },
    { key: 'ordinary', value: { text: '{}' } },
    { key: 7, value: '{}' },
    { key: null, value: '{}' },
    { key: 'ordinary', value: 7 },
    null,
  ])('rejects non-string generic key/value input %j before changing cache or DB', async (body) => {
    await expect(
      controller.updateSystemSetting(
        body as unknown as Parameters<SettingsController['updateSystemSetting']>[0],
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(controller.getSystemSettings().settings).toEqual({
      min_margin_pct: '10',
      price_change_approval_threshold_pct: '5',
    });
    expect(prisma.systemSettings.upsert).not.toHaveBeenCalled();
    expect(rows.size).toBe(0);
  });
});

describe('Email extraction settings HTTP with real authentication and permission guards', () => {
  const tenantId = randomUUID();
  const tenant = new TenantContextService();
  const requestContext = new RequestContextService();
  const profile = new DeploymentProfileService({
    DEPLOYMENT_PROFILE: 'single_company',
    NODE_ENV: 'test',
    SINGLE_COMPANY_TENANT_NAME: 'Synthetic',
    SINGLE_COMPANY_TENANT_SLUG: 'feat066-settings-http',
  });
  const secret = 'feat066-synthetic-http-session-secret';
  const previousSecret = process.env.AUTH_SESSION_SECRET;
  const user = {
    id: randomUUID(),
    tenantId,
    login: 'synthetic-operator',
    displayName: 'Synthetic',
    roles: ['director'],
    permissions: ['settings.read', 'settings.manage'],
  } as AuthUser;
  const foreignUser = { ...user, id: randomUUID(), tenantId: randomUUID() };
  const storedUser = {
    ...user,
    email: null,
    passwordHash: null,
    principalType: 'human',
    authorizationEpoch: 0,
    isActive: true,
    rolesJson: ['director'],
    permissionsJson: [],
    lastLoginAt: null,
  };
  let app: INestApplication;
  let storedPolicy: { tenantId: string; key: string; value: string } | null =
    null;
  let events: Array<Record<string, unknown>> = [];
  const prisma = {
    connectionEnabled: true,
    authUser: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
        where.id === user.id
          ? storedUser
          : where.id === foreignUser.id
            ? {
                ...storedUser,
                id: foreignUser.id,
                tenantId: foreignUser.tenantId,
              }
            : null,
      ),
    },
    systemSettings: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(async () => storedPolicy),
      upsert: jest.fn(
        async ({
          create,
        }: {
          create: { tenantId: string; key: string; value: string };
        }) => {
          storedPolicy = create;
          return create;
        },
      ),
    },
    authAuditEvent: {
      upsert: jest.fn(
        async ({ create }: { create: Record<string, unknown> }) => {
          events.push(create);
          return create;
        },
      ),
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn(prisma),
    ),
  };
  const url = '/settings/email-extraction';
  const token = () => signToken(user, secret);

  beforeAll(async () => {
    process.env.AUTH_SESSION_SECRET = secret;
    profile.selectTenant(tenantId);
    const audit = new AuditService(prisma as never, tenant, requestContext);
    const auth = new AuthService(
      prisma as never,
      audit,
      {} as never,
      tenant,
      {} as never,
      {} as never,
      undefined,
      profile,
    );
    const module = await Test.createTestingModule({
      controllers: [SettingsController],
      providers: [
        AuthGuard,
        PermissionsGuard,
        EmailExtractionSettingsService,
        SystemSettingsService,
        { provide: PrismaService, useValue: prisma },
        { provide: TenantContextService, useValue: tenant },
        { provide: RequestContextService, useValue: requestContext },
        {
          provide: AuditService,
          useValue: {
            recordEventDurably: audit.recordEventDurably.bind(audit),
            rememberEvent: audit.rememberEvent.bind(audit),
          },
        },
        // Authentication uses the actual signature, session revalidation and
        // selected-tenant logic, without unrelated startup/seeding side effects.
        {
          provide: AuthService,
          useValue: {
            authenticateBearerToken: auth.authenticateBearerToken.bind(auth),
          },
        },
        { provide: SettingsService, useValue: {} },
        { provide: AiProviderRegistryService, useValue: {} },
      ],
    }).compile();
    app = module.createNestApplication();
    app.use((_req: unknown, _res: unknown, next: () => void) =>
      tenant.run(tenantId, () =>
        requestContext.run({ requestId: 'feat066-synthetic-http' }, next),
      ),
    );
    await app.init();
  });

  beforeEach(() => {
    storedPolicy = null;
    events = [];
    storedUser.rolesJson = ['director'];
    storedUser.authorizationEpoch = 0;
    jest.clearAllMocks();
  });
  afterAll(async () => {
    await app?.close();
    if (previousSecret === undefined) delete process.env.AUTH_SESSION_SECRET;
    else process.env.AUTH_SESSION_SECRET = previousSecret;
  });

  it('allows GET/PATCH for current settings authority and returns the persisted policy', async () => {
    const current = await request(app.getHttpServer())
      .get(url)
      .set('Authorization', `Bearer ${token()}`)
      .expect(200);
    expect(current.body).toMatchObject({
      revision: 0,
      confidenceThreshold: 0.8,
      falseSkuPatterns: [],
    });
    const saved = await request(app.getHttpServer())
      .patch(url)
      .set('Authorization', `Bearer ${token()}`)
      .send({
        expectedPolicyHash: current.body.policyHash,
        confidenceThreshold: 0.95,
        falseSkuPatterns: [' Private '],
      })
      .expect(200);
    expect(saved.body).toMatchObject({
      revision: 1,
      confidenceThreshold: 0.95,
      falseSkuPatterns: ['private'],
    });
    const reloaded = await request(app.getHttpServer())
      .get(url)
      .set('Authorization', `Bearer ${token()}`)
      .expect(200);
    expect(reloaded.body).toEqual(saved.body);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actorUserId: user.id, tenantId });
  });

  it.each(['get', 'patch'] as const)(
    'denies %s after current role permissions are revoked, ignoring token permission claims',
    async (method) => {
      const credential = token();
      storedUser.rolesJson = ['commercial_director'];
      const result = await request(app.getHttpServer())
        [method](url)
        .set('Authorization', `Bearer ${credential}`)
        .send({})
        .expect(403);
      expect(result.body).toMatchObject({
        code: 'MISSING_PERMISSION',
        missingPermissions: [
          method === 'get' ? 'settings.read' : 'settings.manage',
        ],
      });
      expect(prisma.systemSettings.findUnique).not.toHaveBeenCalled();
      expect(events).toHaveLength(0);
    },
  );

  it.each(['get', 'patch'] as const)(
    'denies %s with foreign tenant credentials before settings reads/writes',
    async (method) => {
      const foreign = signToken(foreignUser, secret);
      await request(app.getHttpServer())
        [method](url)
        .set('Authorization', `Bearer ${foreign}`)
        .send({})
        .expect(401);
      expect(prisma.systemSettings.findUnique).not.toHaveBeenCalled();
      expect(events).toHaveLength(0);
    },
  );

  it.each(['get', 'patch'] as const)(
    'denies %s with separately signed portal credentials',
    async (method) => {
      const payload = Buffer.from(
        JSON.stringify({
          type: 'portal',
          sub: user.id,
          activeTenantId: tenantId,
          exp: Math.floor(Date.now() / 1000) + 300,
        }),
      ).toString('base64url');
      const signature = createHmac('sha256', `portal:${secret}`)
        .update(payload)
        .digest('base64url');
      await request(app.getHttpServer())
        [method](url)
        .set('Authorization', `Bearer ${payload}.${signature}`)
        .send({})
        .expect(401);
      expect(prisma.authUser.findUnique).not.toHaveBeenCalled();
      expect(prisma.systemSettings.findUnique).not.toHaveBeenCalled();
      expect(events).toHaveLength(0);
    },
  );

  it('denies unauthenticated reads and writes', async () => {
    await request(app.getHttpServer()).get(url).expect(401);
    await request(app.getHttpServer()).patch(url).send({}).expect(401);
    expect(prisma.systemSettings.findUnique).not.toHaveBeenCalled();
  });

  it('returns 409 on a stale HTTP save and 400 for an executable pattern request', async () => {
    const current = await request(app.getHttpServer())
      .get(url)
      .set('Authorization', `Bearer ${token()}`)
      .expect(200);
    const body = {
      expectedPolicyHash: current.body.policyHash,
      confidenceThreshold: 0.8,
      falseSkuPatterns: [],
    };
    await request(app.getHttpServer())
      .patch(url)
      .set('Authorization', `Bearer ${token()}`)
      .send(body)
      .expect(200);
    const stale = await request(app.getHttpServer())
      .patch(url)
      .set('Authorization', `Bearer ${token()}`)
      .send(body)
      .expect(409);
    expect(stale.body.code).toBe('EMAIL_EXTRACTION_POLICY_CONFLICT');
    await request(app.getHttpServer())
      .patch(url)
      .set('Authorization', `Bearer ${token()}`)
      .send({ ...body, mode: 'regex' })
      .expect(400);
    expect(events).toHaveLength(1);
  });

  it.each([
    { key: 'inbox.extraction.matching', value: '{}' },
    { key: ['inbox.extraction.matching'], value: '{}' },
    { key: 'ordinary', value: ['{}'] },
  ])('blocks forbidden generic-system input %j through actual guards and keeps the policy/cache intact', async (body) => {
    await request(app.getHttpServer())
      .patch('/settings/system')
      .set('Authorization', `Bearer ${token()}`)
      .send(body)
      .expect(400);
    const system = await request(app.getHttpServer())
      .get('/settings/system')
      .set('Authorization', `Bearer ${token()}`)
      .expect(200);
    expect(system.body.settings).toEqual({
      min_margin_pct: '10',
      price_change_approval_threshold_pct: '5',
    });
    expect(storedPolicy).toBeNull();
    expect(events).toHaveLength(0);
  });
});
