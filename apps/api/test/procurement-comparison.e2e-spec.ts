/* eslint-disable @typescript-eslint/require-await */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AuthGuard } from '../src/auth/auth.guard';
import { AuthService } from '../src/auth/auth.service';
import { PermissionsGuard } from '../src/auth/permissions.guard';
import type { AuthUser } from '../src/auth/auth.types';
import { RequestContextService } from '../src/common/request-context.service';
import { TenantContextService } from '../src/common/tenant-context.service';
import { PrismaService } from '../src/database/prisma.service';
import { CurrenciesService } from '../src/currencies/currencies.service';
import { AuditService } from '../src/users/audit.service';
import { ProcurementComparisonService } from '../src/procurement/comparison.service';
import { ProcurementController } from '../src/procurement/procurement.controller';

const tenantId = '11111111-1111-4111-8111-111111111111';

const users: Record<string, AuthUser['permissions']> = {
  reader: ['purchase_order.read'],
  writer: ['purchase_order.read', 'purchase_order.write'],
  nobody: [],
};

/**
 * The procurement comparison routes with the real guards and a stand-in
 * service: who may call them and what reaches the service. The comparison
 * rules themselves are covered in comparison.service.spec.ts and the
 * comparison.*.pg.spec.ts files.
 */
describe('Procurement comparison routes (HTTP)', () => {
  let app: INestApplication<App>;
  const comparison = {
    listDemandGroups: jest.fn(async () => ({ items: [] })),
    createDemandGroup: jest.fn(async () => ({ id: 'group-1' })),
    getComparison: jest.fn(async (id: string) => ({ demandGroupId: id })),
    award: jest.fn(async () => ({ awarded: true })),
  };
  const authService = {
    authenticateBearerToken: jest.fn(async (token: string) => {
      const permissions = users[token] ?? [];
      const user: AuthUser = {
        id: '22222222-2222-4222-8222-222222222222',
        tenantId,
        login: `${token}@example.test`,
        displayName: token,
        roles: ['purchaser'],
        permissions,
      };
      return { user, auth: { actorType: 'user', actorId: user.id, tenantId } };
    }),
  };

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      controllers: [ProcurementController],
      providers: [
        AuthGuard,
        PermissionsGuard,
        { provide: AuthService, useValue: authService },
        { provide: RequestContextService, useValue: { setAuth: jest.fn() } },
        { provide: ProcurementComparisonService, useValue: comparison },
      ],
    })
      .useMocker(() => ({}))
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => jest.clearAllMocks());

  const body = {
    label: 'Q4',
    items: [{ description: 'A', needQty: 1, uom: 'pcs' }],
  };
  const award = { decisions: [{ demandItemId: 'i', splits: [] }] };
  const server = () => request(app.getHttpServer());
  const routes = [
    {
      name: 'list demand groups',
      needs: 'read',
      call: () => server().get('/procurement/demand-groups'),
    },
    {
      name: 'create a demand group',
      needs: 'write',
      call: () => server().post('/procurement/demand-groups').send(body),
    },
    {
      name: 'open a comparison',
      needs: 'read',
      call: () => server().get('/procurement/comparison/group-1'),
    },
    {
      name: 'award a comparison',
      needs: 'write',
      call: () =>
        server().post('/procurement/comparison/group-1/award').send(award),
    },
  ];

  it.each(routes)('requires a login to $name', async ({ call }) => {
    await call().expect(401);

    expect(
      Object.values(comparison).every((fn) => fn.mock.calls.length === 0),
    ).toBe(true);
  });

  it.each(routes)(
    'refuses a user without purchase-order permissions to $name',
    async ({ call }) => {
      await call().set('Authorization', 'Bearer nobody').expect(403);

      expect(
        Object.values(comparison).every((fn) => fn.mock.calls.length === 0),
      ).toBe(true);
    },
  );

  it.each(routes.filter((route) => route.needs === 'write'))(
    'refuses a read-only user to $name',
    async ({ call }) => {
      await call().set('Authorization', 'Bearer reader').expect(403);

      expect(
        Object.values(comparison).every((fn) => fn.mock.calls.length === 0),
      ).toBe(true);
    },
  );

  it('lets a reader list demand groups and open a comparison', async () => {
    await server()
      .get('/procurement/demand-groups')
      .set('Authorization', 'Bearer reader')
      .expect(200, { items: [] });
    await server()
      .get('/procurement/comparison/group-1')
      .set('Authorization', 'Bearer reader')
      .expect(200, { demandGroupId: 'group-1' });

    expect(comparison.getComparison).toHaveBeenCalledWith('group-1');
  });

  it('lets a writer create a demand group as themselves', async () => {
    await server()
      .post('/procurement/demand-groups')
      .set('Authorization', 'Bearer writer')
      .send(body)
      .expect(201);

    expect(comparison.createDemandGroup).toHaveBeenCalledWith(
      body,
      expect.objectContaining({ tenantId, login: 'writer@example.test' }),
    );
  });

  it('passes the idempotency key of an award to the service', async () => {
    await server()
      .post('/procurement/comparison/group-1/award')
      .set('Authorization', 'Bearer writer')
      .set('Idempotency-Key', 'key-123')
      .send(award)
      .expect(201);

    expect(comparison.award).toHaveBeenCalledWith(
      'group-1',
      award,
      expect.objectContaining({ tenantId }),
      'key-123',
    );
  });
});

describe('Procurement comparison routes without a database (HTTP)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      controllers: [ProcurementController],
      providers: [
        AuthGuard,
        PermissionsGuard,
        {
          provide: AuthService,
          useValue: {
            authenticateBearerToken: jest.fn(async () => {
              const user: AuthUser = {
                id: '22222222-2222-4222-8222-222222222222',
                tenantId,
                login: 'writer@example.test',
                displayName: 'Writer',
                roles: ['purchaser'],
                permissions: users.writer,
              };
              return {
                user,
                auth: { actorType: 'user', actorId: user.id, tenantId },
              };
            }),
          },
        },
        { provide: RequestContextService, useValue: { setAuth: jest.fn() } },
        ProcurementComparisonService,
        { provide: PrismaService, useValue: { connectionEnabled: false } },
        {
          provide: TenantContextService,
          useValue: { getTenantId: () => tenantId },
        },
        { provide: AuditService, useValue: { recordEvent: jest.fn() } },
        { provide: CurrenciesService, useValue: {} },
      ],
    })
      .useMocker(() => ({}))
      .compile();
    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  const server = () => request(app.getHttpServer());
  const as = (call: request.Test) => call.set('Authorization', 'Bearer writer');
  const item = { description: 'A', needQty: 1, uom: 'pcs' };

  it('lists no demand groups', async () => {
    await as(server().get('/procurement/demand-groups')).expect(200, {
      items: [],
    });
  });

  it.each([
    ['an empty label', { label: '   ', items: [item] }],
    ['no items', { label: 'X', items: [] }],
    ['a zero quantity', { label: 'X', items: [{ ...item, needQty: 0 }] }],
  ])('rejects a demand group with %s as 400', async (_name, body) => {
    const response = await as(server().post('/procurement/demand-groups'))
      .send(body)
      .expect(400);

    expect(response.body.message).not.toMatch(/database/i);
  });

  it.each([
    [
      'create a demand group',
      () =>
        as(server().post('/procurement/demand-groups')).send({
          label: 'Q4',
          items: [item],
        }),
    ],
    [
      'open a comparison',
      () => as(server().get('/procurement/comparison/anything')),
    ],
    [
      'award a comparison',
      () =>
        as(server().post('/procurement/comparison/anything/award')).send({
          decisions: [],
        }),
    ],
  ])(
    'refuses to %s with 400 instead of pretending to save',
    async (_name, call) => {
      const response = await call().expect(400);

      expect(response.body.message).toMatch(/database connection required/i);
    },
  );
});
