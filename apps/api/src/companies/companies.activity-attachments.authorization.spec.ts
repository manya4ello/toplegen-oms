import { BadRequestException, INestApplication, NotFoundException } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import * as fs from 'node:fs';
import { Readable } from 'node:stream';
import request from 'supertest';
import { AuthGuard } from '../auth/auth.guard';
import { AuthService } from '../auth/auth.service';
import { signToken } from '../auth/auth.token';
import type { AuthUser } from '../auth/auth.types';
import { cloneDefaultAuthRoles, resolvePermissions } from '../auth/auth.seed';
import { PermissionsGuard } from '../auth/permissions.guard';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { RequestContextMiddleware } from '../common/request-context.middleware';
import { RequestContextService } from '../common/request-context.service';
import { TenantContextService } from '../common/tenant-context.service';
import { TenantInjectionMiddleware } from '../common/tenant-injection.middleware';
import { TenantGuard } from '../common/tenant.guard';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { CompaniesController } from './companies.controller';
import { CompaniesService } from './companies.service';

jest.mock('node:fs', () => ({
  ...jest.requireActual('node:fs'),
  mkdirSync: jest.fn(),
  writeFileSync: jest.fn(),
  unlinkSync: jest.fn(),
  existsSync: jest.fn(() => true),
  createReadStream: jest.fn(),
}));

const TENANT = '10000000-0000-4000-8000-000000000001';
const FOREIGN_TENANT = '10000000-0000-4000-8000-000000000002';
const COMPANY = '20000000-0000-4000-8000-000000000001';
const OTHER_COMPANY = '20000000-0000-4000-8000-000000000002';
const FOREIGN_COMPANY = '20000000-0000-4000-8000-000000000003';
const ACTIVITY = '30000000-0000-4000-8000-000000000001';
const OTHER_ACTIVITY = '30000000-0000-4000-8000-000000000002';
const FOREIGN_ACTIVITY = '30000000-0000-4000-8000-000000000003';
const FILE = '40000000-0000-4000-8000-000000000001';
const OTHER_FILE = '40000000-0000-4000-8000-000000000002';
const FOREIGN_FILE = '40000000-0000-4000-8000-000000000003';
const ABSENT_ID = '90000000-0000-4000-8000-000000000001';
const BYTES = Buffer.from('assigned-company attachment');
const SECRET = 'synthetic-u1-http-session-secret-32-characters';
const actions = ['list', 'download', 'upload', 'delete'] as const;
type Action = (typeof actions)[number];
type Route = { companyId: string; activityId: string; fileId: string };
const ownRoute: Route = { companyId: COMPANY, activityId: ACTIVITY, fileId: FILE };

function actor(id: string, roles: string[], permissions?: AuthUser['permissions']): AuthUser {
  return {
    id, tenantId: TENANT, login: id, displayName: `Actor ${id}`, roles,
    permissions: permissions ?? resolvePermissions(roles, cloneDefaultAuthRoles()),
  };
}
const assigned = actor('manager-assigned', ['sales_manager']);
const unassigned = actor('manager-unassigned', ['sales_manager']);
const director = actor('director', ['director', 'sales_manager']);
const purchaser = actor('purchaser', ['purchaser']);
const noPermissions = actor('no-permissions', ['accountant']);
const readOnly = actor('read-only', ['company_reader'], ['companies.read']);
const writeOnly = actor('write-only', ['company_writer'], ['companies.write']);

function upload(): Express.Multer.File {
  return { originalname: 'evidence.txt', mimetype: 'text/plain', size: BYTES.length, buffer: BYTES } as Express.Multer.File;
}

function fixture(tenantContext: TenantContextService) {
  const companies = [
    { id: COMPANY, tenantId: TENANT, managerUserId: assigned.id },
    { id: OTHER_COMPANY, tenantId: TENANT, managerUserId: unassigned.id },
    { id: FOREIGN_COMPANY, tenantId: FOREIGN_TENANT, managerUserId: assigned.id },
  ];
  const activities = [
    { id: ACTIVITY, companyId: COMPANY, tenantId: TENANT },
    { id: OTHER_ACTIVITY, companyId: OTHER_COMPANY, tenantId: TENANT },
    { id: FOREIGN_ACTIVITY, companyId: FOREIGN_COMPANY, tenantId: FOREIGN_TENANT },
  ];
  const attachments = [FILE, OTHER_FILE, FOREIGN_FILE].map((id, index) => ({
    piiErasureOperationId: null,
    id, activityId: activities[index].id, fileName: 'evidence.txt', mimeType: 'text/plain',
    fileSize: BYTES.length, storagePath: `/synthetic/${id}.txt`, uploadedBy: assigned.displayName,
    uploadedAt: new Date('2026-10-05T00:00:00Z'),
  }));
  type Where = Record<string, unknown>;
  const findCompany = (id: string) => companies.find((company) => company.id === id);
  const findActivity = (id: string) => {
    const activity = activities.find((item) => item.id === id);
    return activity && { ...activity, company: findCompany(activity.companyId) };
  };
  const matches = (row: object, where: Where): boolean => Object.entries(where).every(([key, value]) => {
    const actual = (row as Where)[key];
    return value !== null && typeof value === 'object'
      ? actual !== null && typeof actual === 'object' && matches(actual, value as Where)
      : actual === value;
  });
  const roleRows = [...cloneDefaultAuthRoles(),
    { code: 'company_reader', displayName: 'Company reader', description: '', permissions: readOnly.permissions, isSystem: false },
    { code: 'company_writer', displayName: 'Company writer', description: '', permissions: writeOnly.permissions, isSystem: false },
  ].map((role) => ({ ...role, tenantId: TENANT, permissionsJson: role.permissions }));
  const principalRows = [assigned, unassigned, director, purchaser, noPermissions, readOnly, writeOnly]
    .map((user) => ({ ...user, rolesJson: user.roles, permissionsJson: user.permissions,
    isActive: true, authorizationEpoch: 0, principalType: 'human', passwordHash: 'unused',
  }));
  // Only persistence/storage are fakes. Visibility, HTTP authentication, guards,
  // CurrentUser, and request/tenant contexts are the production implementation.
  const prisma = {
    connectionEnabled: true,
    connectIfConfigured: jest.fn().mockResolvedValue(false),
    $queryRaw: jest.fn().mockResolvedValue([]),
    $executeRaw: jest.fn().mockResolvedValue(1),
    crmCompany: {
      findFirst: jest.fn(async ({ where }: { where: Where }) => companies.find((item) => matches(item, where)) ?? null),
    },
    crmActivity: {
      findFirst: jest.fn(async ({ where }: { where: Where }) => activities.map((item) => findActivity(item.id)!)
        .find((item) => matches(item, where)) ?? null),
    },
    crmActivityAttachment: {
      findMany: jest.fn(async ({ where }: { where: Where }) => attachments.filter((item) => matches(item, where))),
      findUnique: jest.fn(async ({ where }: { where: Where }) => {
        const item = attachments.find((attachment) => matches(attachment, where));
        return item ? { ...item, activity: findActivity(item.activityId) } : null;
      }),
      findFirst: jest.fn(async ({ where }: { where: Where }) => attachments
        .map((item) => ({ ...item, activity: findActivity(item.activityId) }))
        .find((item) => matches(item, where)) ?? null),
      create: jest.fn(async ({ data }: { data: Omit<(typeof attachments)[number], 'uploadedAt'> }) => ({ ...data, uploadedAt: new Date() })),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    authUser: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => principalRows.find((user) => user.id === where.id) ?? null),
      findMany: jest.fn().mockResolvedValue(principalRows),
    },
    authRole: { findMany: jest.fn().mockResolvedValue(roleRows) },
  };
  Object.assign(prisma, { $transaction: async (work: (tx: typeof prisma) => Promise<unknown>) => work(prisma) });
  const audit = { recordEvent: jest.fn(), listEntityEvents: jest.fn() };
  const service = new CompaniesService(prisma as unknown as PrismaService, audit as unknown as AuditService, tenantContext);
  return { prisma, audit, service, companies, activities, attachments };
}

function invoke(service: CompaniesService, action: Action, user: AuthUser, route = ownRoute) {
  if (action === 'list') return service.listActivityAttachments(route.companyId, route.activityId, user);
  if (action === 'download') return service.downloadActivityAttachment(route.companyId, route.activityId, route.fileId, user);
  if (action === 'upload') return service.uploadActivityAttachment(route.companyId, route.activityId, upload(), user);
  return service.deleteActivityAttachment(route.companyId, route.activityId, route.fileId, user);
}
function resetStorage() {
  for (const fn of [fs.mkdirSync, fs.writeFileSync, fs.unlinkSync, fs.existsSync, fs.createReadStream]) (fn as jest.Mock).mockClear();
  (fs.createReadStream as jest.Mock).mockImplementation(() => Readable.from(BYTES));
}
function expectNoEffects(graph: ReturnType<typeof fixture>) {
  for (const fn of [fs.mkdirSync, fs.writeFileSync, fs.unlinkSync, fs.existsSync, fs.createReadStream,
    graph.prisma.crmActivityAttachment.create, graph.prisma.crmActivityAttachment.deleteMany, graph.audit.recordEvent]) {
    expect(fn).not.toHaveBeenCalled();
  }
}
const deniedRoutes = [
  ['unassigned manager', unassigned, ownRoute],
  ['wrong route company', assigned, { ...ownRoute, companyId: OTHER_COMPANY }],
  ['foreign tenant activity', assigned, { companyId: FOREIGN_COMPANY, activityId: FOREIGN_ACTIVITY, fileId: FOREIGN_FILE }],
  ['missing activity', assigned, { ...ownRoute, activityId: ABSENT_ID }],
] as const;

describe('Activity attachment company visibility — service', () => {
  let context: TenantContextService;
  let graph: ReturnType<typeof fixture>;
  beforeEach(() => { context = new TenantContextService(); graph = fixture(context); resetStorage(); });

  describe.each(actions)('%s', (action) => {
    it.each(deniedRoutes)('returns opaque404 for %s before storage or mutations', async (_name, user, route) => {
      await expect(context.run(TENANT, () => invoke(graph.service, action, user, route))).rejects.toBeInstanceOf(NotFoundException);
      expectNoEffects(graph);
    });
    it('rejects an activity linked to a foreign-tenant company', async () => {
      graph.companies[0].tenantId = FOREIGN_TENANT;
      await expect(context.run(TENANT, () => invoke(graph.service, action, assigned))).rejects.toBeInstanceOf(NotFoundException);
      expectNoEffects(graph);
    });
    it('returns opaque404 for an actor who belongs to another tenant', async () => {
      const outsider = { ...assigned, tenantId: FOREIGN_TENANT };
      await expect(context.run(TENANT, () => invoke(graph.service, action, outsider))).rejects.toBeInstanceOf(NotFoundException);
      expectNoEffects(graph);
    });
  });
  describe('attachment storage rules', () => {
    it('hides an attachment whose erasure is pending from listing, download and delete', async () => {
      graph.attachments[0].piiErasureOperationId = 'erasure-1' as never;
      await expect(context.run(TENANT, () => invoke(graph.service, 'download', assigned))).rejects.toBeInstanceOf(NotFoundException);
      await expect(context.run(TENANT, () => invoke(graph.service, 'delete', assigned))).rejects.toBeInstanceOf(BadRequestException);
      expect(fs.createReadStream).not.toHaveBeenCalled();
      expect(fs.unlinkSync).not.toHaveBeenCalled();
      expect(graph.prisma.crmActivityAttachment.deleteMany).not.toHaveBeenCalled();
      const listed = await context.run(TENANT, () => invoke(graph.service, 'list', assigned)) as { items: unknown[] };
      expect(listed.items).toEqual([]);
    });
    it('answers 404 when the file is missing from storage', async () => {
      (fs.existsSync as jest.Mock).mockReturnValueOnce(false);
      await expect(context.run(TENANT, () => invoke(graph.service, 'download', assigned))).rejects.toBeInstanceOf(NotFoundException);
      expect(fs.createReadStream).not.toHaveBeenCalled();
    });
    it('removes the stored file together with its record on delete', async () => {
      await context.run(TENANT, () => invoke(graph.service, 'delete', assigned));
      expect(fs.unlinkSync).toHaveBeenCalledWith(`/synthetic/${FILE}.txt`);
      expect(graph.prisma.crmActivityAttachment.deleteMany).toHaveBeenCalledTimes(1);
    });
    it('removes the file it just wrote when saving its record fails', async () => {
      const failure = new Error('database unavailable');
      graph.prisma.crmActivityAttachment.create.mockRejectedValueOnce(failure);
      await expect(context.run(TENANT, () => invoke(graph.service, 'upload', assigned))).rejects.toBe(failure);
      const written = (fs.writeFileSync as jest.Mock).mock.calls[0][0];
      expect(fs.unlinkSync).toHaveBeenCalledWith(written);
    });
  });
  it.each(['download', 'delete'] as const)('rejects another activity file on %s before disk access', async (action) => {
    await expect(context.run(TENANT, () => invoke(graph.service, action, assigned, { ...ownRoute, fileId: OTHER_FILE }))).rejects.toBeInstanceOf(NotFoundException);
    expectNoEffects(graph);
  });
  it.each([assigned, director, purchaser])('preserves all four actions for $login', async (user) => {
    const listed = await context.run(TENANT, () => invoke(graph.service, 'list', user)) as { items: { id: string }[] };
    expect(listed.items.map((item) => item.id)).toEqual([FILE]);
    const downloaded = await context.run(TENANT, () => invoke(graph.service, 'download', user)) as { stream: Readable; fileName: string; mimeType: string };
    const chunks: Buffer[] = [];
    for await (const chunk of downloaded.stream) chunks.push(Buffer.from(chunk));
    expect(Buffer.concat(chunks)).toEqual(BYTES);
    expect(downloaded.fileName).toBe('evidence.txt');
    expect(downloaded.mimeType).toBe('text/plain');
    await context.run(TENANT, () => invoke(graph.service, 'upload', user));
    expect(graph.prisma.crmActivityAttachment.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ activityId: ACTIVITY, uploadedBy: user.displayName }) }));
    expect(fs.writeFileSync).toHaveBeenCalledWith(expect.any(String), BYTES, { flag: 'wx' });
    await context.run(TENANT, () => invoke(graph.service, 'delete', user));
    expect(graph.prisma.crmActivityAttachment.deleteMany).toHaveBeenCalledWith({ where: { id: FILE, activityId: ACTIVITY } });
  });
});

describe('Activity attachments — real Nest auth/permission/tenant HTTP boundary', () => {
  let app: INestApplication;
  let graph: ReturnType<typeof fixture>;
  const originalSecret = process.env.AUTH_SESSION_SECRET;

  beforeAll(async () => {
    process.env.AUTH_SESSION_SECRET = SECRET;
    const profile = new DeploymentProfileService({ NODE_ENV: 'test', DEPLOYMENT_PROFILE: 'single_company',
      SINGLE_COMPANY_TENANT_NAME: 'U1 fixture', SINGLE_COMPANY_TENANT_SLUG: 'u1-fixture' });
    profile.selectTenant(TENANT);
    const context = new TenantContextService(profile);
    graph = fixture(context);
    const requestContext = new RequestContextService();
    const auth = new AuthService(graph.prisma as unknown as PrismaService, graph.audit as unknown as AuditService,
      {} as never, context, {} as never, {} as never, {} as never, profile);
    // AuthService derives current permissions from the persisted role catalog,
    // deliberately ignoring a user's permissionsJson and signed-token claims.
    await auth.reloadFromDb();
    const module = await Test.createTestingModule({
      controllers: [CompaniesController], providers: [
        { provide: CompaniesService, useValue: graph.service },
        { provide: PrismaService, useValue: graph.prisma }, { provide: AuthService, useValue: auth },
        { provide: RequestContextService, useValue: requestContext },
        { provide: TenantContextService, useValue: context }, { provide: DeploymentProfileService, useValue: profile },
        AuthGuard, PermissionsGuard, { provide: APP_GUARD, useClass: TenantGuard },
      ],
    }).compile();
    app = module.createNestApplication();
    const tenantMiddleware = new TenantInjectionMiddleware(auth, context, graph.prisma as unknown as PrismaService, profile);
    const requestMiddleware = new RequestContextMiddleware(requestContext);
    app.use(requestMiddleware.use.bind(requestMiddleware));
    app.use(tenantMiddleware.use.bind(tenantMiddleware));
    await app.init();
  });
  afterAll(async () => {
    await app?.close();
    if (originalSecret === undefined) delete process.env.AUTH_SESSION_SECRET;
    else process.env.AUTH_SESSION_SECRET = originalSecret;
  });
  beforeEach(() => { jest.clearAllMocks(); resetStorage(); });

  function send(action: Action, user: AuthUser, route = ownRoute, bearer = signToken(user, SECRET)) {
    const base = `/companies/${route.companyId}/activities/${route.activityId}/attachments`;
    if (action === 'list') return request(app.getHttpServer()).get(base).set('Authorization', `Bearer ${bearer}`);
    if (action === 'download') return request(app.getHttpServer()).get(`${base}/${route.fileId}/download`).set('Authorization', `Bearer ${bearer}`);
    if (action === 'upload') return request(app.getHttpServer()).post(base).set('Authorization', `Bearer ${bearer}`)
      .attach('file', BYTES, { filename: 'evidence.txt', contentType: 'text/plain' });
    return request(app.getHttpServer()).delete(`${base}/${route.fileId}`).set('Authorization', `Bearer ${bearer}`);
  }
  describe.each(actions)('%s', (action) => {
    it.each(deniedRoutes)('returns opaque404 for %s without effects', async (_name, user, route) => {
      const response = await send(action, user, route);
      expect(response.status).toBe(404);
      expectNoEffects(graph);
    });
    it('returns403 for missing companies permission before service/IO', async () => {
      const response = await send(action, noPermissions);
      expect(response.status).toBe(403);
      expect(graph.prisma.crmActivity.findFirst).not.toHaveBeenCalled();
      expectNoEffects(graph);
    });
    it('rejects a token signed by another secret before IO', async () => {
      expect((await send(action, assigned, ownRoute, signToken(assigned, 'other-synthetic-secret'))).status).toBe(401);
      expectNoEffects(graph);
    });
  });
  it('rejects an upload request that carries no file', async () => {
    const response = await request(app.getHttpServer())
      .post(`/companies/${COMPANY}/activities/${ACTIVITY}/attachments`)
      .set('Authorization', `Bearer ${signToken(assigned, SECRET)}`);
    expect(response.status).toBe(400);
    expectNoEffects(graph);
  });
  it.each(['download', 'delete'] as const)('does not accept another activity file through %s HTTP', async (action) => {
    expect((await send(action, assigned, { ...ownRoute, fileId: OTHER_FILE })).status).toBe(404);
    expectNoEffects(graph);
  });
  it.each([assigned, director, purchaser])('keeps the persisted $login actor across all four actions', async (user) => {
    expect((await send('list', user)).body.items.map((item: { id: string }) => item.id)).toEqual([FILE]);
    const downloaded = await send('download', user);
    expect(downloaded.status).toBe(200);
    expect(downloaded.text).toBe(BYTES.toString());
    expect(downloaded.headers['content-disposition']).toContain('attachment');
    const uploaded = await send('upload', user);
    expect(uploaded.status).toBe(201);
    expect(uploaded.body.uploadedBy).toBe(user.displayName);
    expect((await send('delete', user)).status).toBe(204);
  });
  it('uses the current persisted actor instead of elevated roles in a signed token', async () => {
    const stale = { ...unassigned, roles: ['director'], permissions: director.permissions };
    expect((await send('list', stale)).status).toBe(404);
    expectNoEffects(graph);
  });
  it.each(['list', 'download'] as const)('allows read-only role to %s', async (action) => {
    expect((await send(action, readOnly)).status).toBe(200);
  });
  it.each(['upload', 'delete'] as const)('denies read-only role on %s before service/IO', async (action) => {
    expect((await send(action, readOnly)).status).toBe(403);
    expect(graph.prisma.crmActivity.findFirst).not.toHaveBeenCalled();
    expectNoEffects(graph);
  });
  it.each(['upload', 'delete'] as const)('allows write-only role to %s without requiring companies.read', async (action) => {
    const response = await send(action, writeOnly);
    expect(response.status).toBe(action === 'upload' ? 201 : 204);
    if (action === 'upload') expect(response.body.uploadedBy).toBe(writeOnly.displayName);
  });
  it.each(['list', 'download'] as const)('denies write-only role on %s before service/IO', async (action) => {
    expect((await send(action, writeOnly)).status).toBe(403);
    expect(graph.prisma.crmActivity.findFirst).not.toHaveBeenCalled();
    expectNoEffects(graph);
  });
});
