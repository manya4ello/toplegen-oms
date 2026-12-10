import { BadRequestException, ForbiddenException, INestApplication, NotFoundException, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import request from 'supertest';
import { AuthGuard } from '../auth/auth.guard';
import { AuthService } from '../auth/auth.service';
import { signToken } from '../auth/auth.token';
import type { AuthUser, PermissionCode } from '../auth/auth.types';
import { cloneDefaultAuthRoles } from '../auth/auth.seed';
import { PermissionsGuard } from '../auth/permissions.guard';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { IdempotencyService } from '../common/idempotency.service';
import { TenantContextService } from '../common/tenant-context.service';
import { TenantGuard } from '../common/tenant.guard';
import { TenantInjectionMiddleware } from '../common/tenant-injection.middleware';
import { RequestContextService } from '../common/request-context.service';
import { RequestContextMiddleware } from '../common/request-context.middleware';
import { PrismaService } from '../database/prisma.service';
import { StorageQuotaService } from '../storage-quota/storage-quota.service';
import { AuditService } from '../users/audit.service';
import { AttachmentsController } from './attachments.controller';
import { AttachmentsService } from './attachments.service';
import type { AttachmentRecord, UploadAttachmentRequest } from './attachments.types';

const fs = jest.requireActual<typeof import('node:fs')>('node:fs');
const TENANT = '10000000-0000-4000-8000-000000000001';
const FOREIGN = '10000000-0000-4000-8000-000000000002';
const ENTITY = '20000000-0000-4000-8000-000000000001';
const FOREIGN_ENTITY = '20000000-0000-4000-8000-000000000002';
const SECRET = 'synthetic-attachment-registration-session-secret32';
const writePolicies = [
  ['rfq', 'rfq.write', 'salesRfq'], ['quotation', 'quotation.manage', 'salesQuotation'],
  ['sales_order', 'sales_order.manage', 'salesOrder'], ['purchase_order', 'purchase_order.write', 'procPurchaseOrder'],
  ['direct_trade_record', 'purchase_order.write', 'procDirectTradeRecord'], ['shipment', 'shipment.write', 'logShipment'],
  ['claim', 'claim.write', 'claim'], ['return', 'sales_order.manage', 'returnRequest'],
  ['company', 'companies.write', 'crmCompany'], ['product', 'products.write', 'catalogProduct'],
  ['activity', 'companies.write', 'crmActivity'], ['contract', 'companies.write', 'crmContract'],
] as const;
const allWrites = [...new Set(writePolicies.map((row) => row[1]))];
function actor(id: string, permissions: PermissionCode[], roles = ['attachment_writer']): AuthUser {
  return { id, tenantId: TENANT, login: id, displayName: 'Автор שלום', roles, permissions };
}
const writer = actor('registration-writer', allWrites);
const reader = actor('registration-reader', ['companies.read'], ['attachment_reader']);
const body: UploadAttachmentRequest = { entityType: 'company', entityId: ENTITY, fileName: 'Договор שלום.pdf', fileSize: 10, mimeType: 'application/pdf' };
const malformed: Array<[string, unknown]> = [
  ['null body', null], ['array body', []], ['empty object', {}],
  ['missing entityType', { ...body, entityType: undefined }], ['object entityType', { ...body, entityType: {} }],
  ['unknown entityType', { ...body, entityType: 'unknown' }],
  ['dedicated supplier response', { ...body, entityType: 'proc_supplier_response' }],
  ['internal inbound message', { ...body, entityType: 'sales_intake_message' }],
  ['numeric entityId', { ...body, entityId: 42 }], ['non-UUID entityId', { ...body, entityId: 'not-an-id' }],
  ['missing fileName', { ...body, fileName: undefined }], ['object fileName', { ...body, fileName: {} }],
  ['blank fileName', { ...body, fileName: ' ' }],
  ['numeric-string size', { ...body, fileSize: '10' }], ['boolean size', { ...body, fileSize: true }],
  ['fractional size', { ...body, fileSize: 1.5 }], ['zero size', { ...body, fileSize: 0 }],
  ['negative size', { ...body, fileSize: -1 }], ['over-limit size', { ...body, fileSize: 25 * 1024 * 1024 + 1 }],
  ['object MIME', { ...body, mimeType: {} }], ['boolean MIME', { ...body, mimeType: false }],
  ['unsupported MIME', { ...body, mimeType: 'application/x-msdownload' }],
  ['incomplete MIME', { ...body, mimeType: 'text/' }],
  ['MIME with control characters', { ...body, mimeType: 'text/plain\r\n' }],
  ['object label', { ...body, entityLabel: {} }], ['numeric notes', { ...body, notes: 42 }],
  ['invalid category', { ...body, category: 'not-a-category' }], ['object category', { ...body, category: {} }],
];
type Where = Record<string, unknown>;
function graph(context: TenantContextService) {
  const rows: Array<Record<string, unknown>> = [];
  const quota = new Map([[TENANT, 100n], [FOREIGN, 200n]]);
  const ownParent = { id: ENTITY, tenantId: TENANT, managerUserId: writer.id, companyId: ENTITY, status: 'active',
    company: { tenantId: TENANT, managerUserId: writer.id }, requesterCompanyId: ENTITY, portalRequesterBindingJson: null };
  const foreignParent = { ...ownParent, id: FOREIGN_ENTITY, tenantId: FOREIGN, companyId: FOREIGN_ENTITY, requesterCompanyId: FOREIGN_ENTITY };
  const match = (row: Record<string, unknown>, where: Where): boolean => Object.entries(where).every(([key, value]) => {
    if (key === 'portalRequesterBindingJson' && (value as { equals?: unknown })?.equals === Prisma.DbNull)
      return row.portalRequesterBindingJson === null;
    if (value && typeof value === 'object') return Boolean(row[key] && match(row[key] as Record<string, unknown>, value as Where));
    return row[key] === value;
  });
  const parents = Object.fromEntries(writePolicies.map(([, , delegate]) => [delegate, {
    findFirst: jest.fn(async ({ where }: { where: Where }) => [ownParent, foreignParent].find((item) => match(item, where)) ?? null),
  }]));
  const principalRows = [writer, reader].map((user) => ({ ...user, rolesJson: user.roles, permissionsJson: [],
    isActive: true, authorizationEpoch: 0, principalType: 'human', passwordHash: 'unused' }));
  const roleRows = [...cloneDefaultAuthRoles(),
    { code: 'attachment_writer', displayName: 'Write-only attachment fixture', description: '', permissions: allWrites, isSystem: false },
    { code: 'attachment_reader', displayName: 'Read-only attachment fixture', description: '', permissions: reader.permissions, isSystem: false },
  ].map((role) => ({ ...role, tenantId: TENANT, permissionsJson: role.permissions }));
  const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
  const email = { requireMessageCapability: jest.fn().mockResolvedValue(undefined) };
  const prisma = {
    ...parents, connectionEnabled: true, connectIfConfigured: jest.fn().mockResolvedValue(false),
    // Existing dedicated supplier parent really exists; generic metadata must
    // reject its client entity before a successful parent can reach persistence.
    procSupplierResponse: { findFirst: jest.fn(async ({ where }: { where: Where }) => [ownParent, foreignParent].find((item) => match(item, where)) ?? null) },
    authUser: { findUnique: jest.fn(async ({ where }: { where: { id: string } }) => principalRows.find((user) => user.id === where.id) ?? null), findMany: jest.fn().mockResolvedValue(principalRows) },
    authRole: { findMany: jest.fn().mockResolvedValue(roleRows) },
    attachment: {
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => { const row = { ...data, uploadedAt: new Date() }; rows.push(row); return row; }),
    },
    tenant: { findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: string } }) => ({ name: 'Registration fixture', storageUsedBytes: quota.get(where.id), storageQuotaBytes: 50_000_000n })) },
    $queryRaw: jest.fn(async (sql: TemplateStringsArray, id: string, tenantId: string) => {
      expect(sql.join(' ')).toMatch(/FROM sales_rfqs.*FOR SHARE/);
      return [ownParent, foreignParent].filter(row => row.id === id && row.tenantId === tenantId).map(row => ({ id: row.id }));
    }),
    $executeRaw: jest.fn(async (_sql: TemplateStringsArray, ...values: unknown[]) => {
      const size = BigInt(values[0] as bigint); const tenant = values[1] as string;
      const used = quota.get(tenant)!; if (used + size > 50_000_000n) return 0;
      quota.set(tenant, used + size); return 1;
    }),
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(async (work: (tx: typeof prisma) => Promise<unknown>) => {
    const oldRows = structuredClone(rows); const oldQuota = new Map(quota);
    try { return await work(prisma); } catch (error) {
      rows.splice(0, rows.length, ...oldRows); quota.clear(); for (const [id, size] of oldQuota) quota.set(id, size); throw error;
    }
  });
  const storage = new StorageQuotaService(prisma as unknown as PrismaService, context, { createAlert: jest.fn() } as never);
  const service = new AttachmentsService(prisma as unknown as PrismaService, audit as unknown as AuditService, context, storage, email as never);
  return { rows, quota, prisma, parents, ownParent, audit, email, service };
}
function cache(service: AttachmentsService): AttachmentRecord[] {
  return (service as unknown as { attachments: AttachmentRecord[] }).attachments;
}
function noEffects(fixture: ReturnType<typeof graph>) {
  expect(fixture.rows).toHaveLength(0); expect(cache(fixture.service)).toHaveLength(0);
  expect(fixture.quota.get(TENANT)).toBe(100n); expect(fixture.quota.get(FOREIGN)).toBe(200n);
  expect(fixture.prisma.$transaction).not.toHaveBeenCalled(); expect(fixture.prisma.$executeRaw).not.toHaveBeenCalled();
  expect(fixture.prisma.attachment.create).not.toHaveBeenCalled(); expect(fixture.audit.recordEvent).not.toHaveBeenCalled();
}

describe('Attachment metadata direct-service admission and existing write ACL', () => {
  let context: TenantContextService; let fixture: ReturnType<typeof graph>;
  beforeEach(() => { context = new TenantContextService(); fixture = graph(context); });
  it.each(malformed)('rejects %s with400 before persistence/quota/cache/audit', async (_name, input) => {
    await expect(context.run(TENANT, () => fixture.service.registerAttachment(input as never, writer))).rejects.toBeInstanceOf(BadRequestException);
    noEffects(fixture);
  });
  it.each([NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('rejects nonfinite/unsafe size %s before effects', async (fileSize) => {
    await expect(context.run(TENANT, () => fixture.service.registerAttachment({ ...body, fileSize }, writer))).rejects.toBeInstanceOf(BadRequestException);
    noEffects(fixture);
  });
  it.each(writePolicies)('preserves write-only %s registration using %s', async (entityType, permission, delegate) => {
    const record = await context.run(TENANT, () => fixture.service.registerAttachment({ ...body, entityType }, actor('single-writer', [permission], [])));
    expect(record).toMatchObject({ entityType, entityId: ENTITY, storageKey: null });
    expect(fixture.parents[delegate].findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: ENTITY, tenantId: TENANT } }));
    expect(fixture.quota.get(TENANT)).toBe(110n); expect(fixture.quota.get(FOREIGN)).toBe(200n);
  });
  it.each(writePolicies)('keeps %s missing write permission403 before effects', async (entityType) => {
    await expect(context.run(TENANT, () => fixture.service.registerAttachment({ ...body, entityType }, actor('denied', [], [])))).rejects.toBeInstanceOf(ForbiddenException);
    noEffects(fixture);
  });
  it.each(writePolicies)('keeps %s foreign-tenant parent opaque404', async (entityType, permission) => {
    await expect(context.run(TENANT, () => fixture.service.registerAttachment({ ...body, entityType, entityId: FOREIGN_ENTITY }, actor('single-writer', [permission], [])))).rejects.toBeInstanceOf(NotFoundException);
    noEffects(fixture);
  });
  it('preserves Unicode, omitted defaults and ignores injected storage/identity/hashes', async () => {
    const input = { ...body, fileName: '  Договор שלום.pdf  ', mimeType: '', entityLabel: '  Компания שלום  ', notes: '  Заметка שלום  ',
      storageKey: '/synthetic/foreign/path', id: 'injected', tenantId: FOREIGN, uploadedBy: 'Forged', uploadedByUserId: 'forged',
      uploadedAt: '1990-01-01', operationKeyHash: 'forged', operationRequestHash: 'forged', contentHash: 'forged' };
    const record = await context.run(TENANT, () => fixture.service.registerAttachment(input, writer));
    expect(record).toMatchObject({ fileName: 'Договор שלום.pdf', entityLabel: 'Компания שלום', notes: 'Заметка שלום',
      mimeType: 'application/octet-stream', category: 'other', storageKey: null, uploadedBy: writer.displayName, uploadedByUserId: writer.id });
    expect(record.id).not.toBe('injected');
    expect(fixture.rows[0]).toMatchObject({ tenantId: TENANT, storageKey: null, operationKeyHash: null, operationRequestHash: null, contentHash: null });
  });
  it('preserves null/empty optional defaults and existing note truncation', async () => {
    const record = await context.run(TENANT, () => fixture.service.registerAttachment({ ...body, mimeType: undefined, entityLabel: null, notes: 'x'.repeat(600), category: '' } as never, writer));
    expect(record).toMatchObject({ entityLabel: null, mimeType: 'application/octet-stream', category: 'other', notes: 'x'.repeat(500) });
  });
  it.each(['specification', 'signed_document', 'photo', 'certificate', 'invoice', 'insurance', 'customs', 'correspondence', 'other'] as const)('preserves legitimate metadata category %s', async (category) => {
    await expect(context.run(TENANT, () => fixture.service.registerAttachment({ ...body, category }, writer))).resolves.toMatchObject({ category });
  });
  it('retains assigned-company restriction and director override', async () => {
    const manager = actor('unassigned', ['companies.write'], ['sales_manager']);
    await expect(context.run(TENANT, () => fixture.service.registerAttachment(body, manager))).rejects.toBeInstanceOf(NotFoundException);
    noEffects(fixture);
    await expect(context.run(TENANT, () => fixture.service.registerAttachment(body, { ...manager, roles: ['director', 'sales_manager'] }))).resolves.toMatchObject({ entityType: 'company' });
  });
  it('retains portal RFQ-create registration for the current company under the parent fence', async () => {
    const portal = { ...actor('portal', ['portal.rfq_create'], ['portal_user']), portalCompanyId: ENTITY };
    await expect(context.run(TENANT, () => fixture.service.registerAttachment({ ...body, entityType: 'rfq' }, portal)))
      .resolves.toMatchObject({ entityType: 'rfq', storageKey: null });
    const where = { id: ENTITY, tenantId: TENANT, requesterCompanyId: ENTITY, portalRequesterBindingJson: { equals: Prisma.DbNull } };
    expect(fixture.parents.salesRfq.findFirst).toHaveBeenNthCalledWith(2, { where, select: { id: true } });
    expect(fixture.prisma.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(fixture.parents.salesRfq.findFirst.mock.invocationCallOrder[1]!);
    expect(fixture.parents.salesRfq.findFirst.mock.invocationCallOrder[1]).toBeLessThan(fixture.prisma.attachment.create.mock.invocationCallOrder[0]!);
    expect(fixture.quota.get(TENANT)).toBe(110n);
  });
});

describe('Attachment registration genuine HTTP ValidationPipe/auth/tenant graph', () => {
  let app: INestApplication; let fixture: ReturnType<typeof graph>; let fsEffects: jest.SpyInstance[]; let fsOpens: jest.SpyInstance[];
  const previousSecret = process.env.AUTH_SESSION_SECRET;
  beforeAll(async () => {
    process.env.AUTH_SESSION_SECRET = SECRET;
    const profile = new DeploymentProfileService({ NODE_ENV: 'test', DEPLOYMENT_PROFILE: 'single_company', SINGLE_COMPANY_TENANT_NAME: 'Registration fixture', SINGLE_COMPANY_TENANT_SLUG: 'registration-fixture' });
    profile.selectTenant(TENANT); const context = new TenantContextService(profile); fixture = graph(context);
    const auth = new AuthService(fixture.prisma as unknown as PrismaService, fixture.audit as unknown as AuditService, {} as never, context, {} as never, {} as never, {} as never, profile);
    await auth.reloadFromDb(); const requestContext = new RequestContextService();
    const module = await Test.createTestingModule({ controllers: [AttachmentsController], providers: [
      { provide: AttachmentsService, useValue: fixture.service }, { provide: IdempotencyService, useValue: { run: jest.fn() } },
      { provide: PrismaService, useValue: fixture.prisma }, { provide: AuthService, useValue: auth },
      { provide: TenantContextService, useValue: context }, { provide: RequestContextService, useValue: requestContext },
      { provide: DeploymentProfileService, useValue: profile }, AuthGuard, PermissionsGuard, { provide: APP_GUARD, useClass: TenantGuard },
    ] }).compile();
    app = module.createNestApplication(); app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
    const tenantMiddleware = new TenantInjectionMiddleware(auth, context, fixture.prisma as unknown as PrismaService, profile);
    const requestMiddleware = new RequestContextMiddleware(requestContext);
    app.use(requestMiddleware.use.bind(requestMiddleware)); app.use(tenantMiddleware.use.bind(tenantMiddleware)); await app.init();
  });
  beforeEach(() => {
    jest.clearAllMocks(); fixture.rows.length = 0; cache(fixture.service).length = 0; fixture.quota.set(TENANT, 100n); fixture.quota.set(FOREIGN, 200n);
    fsEffects = [jest.spyOn(fs, 'writeFileSync'), jest.spyOn(fs, 'unlinkSync'), jest.spyOn(fs, 'mkdirSync'),
      jest.spyOn(fs.promises, 'writeFile'), jest.spyOn(fs.promises, 'unlink'), jest.spyOn(fs.promises, 'mkdir'), jest.spyOn(fs.promises, 'rm')];
    fsOpens = [jest.spyOn(fs, 'openSync'), jest.spyOn(fs.promises, 'open')];
  });
  afterEach(() => { for (const spy of [...fsEffects, ...fsOpens]) spy.mockRestore(); });
  afterAll(async () => { await app?.close(); if (previousSecret === undefined) delete process.env.AUTH_SESSION_SECRET; else process.env.AUTH_SESSION_SECRET = previousSecret; });
  function post(input: unknown, user = writer) {
    return request(app.getHttpServer()).post('/attachments').set('Authorization', `Bearer ${signToken(user, SECRET)}`).set('Content-Type', 'application/json').send(JSON.stringify(input));
  }
  function noFileMutations() {
    for (const spy of fsEffects) expect(spy).not.toHaveBeenCalled();
    const mutationFlags = fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_APPEND;
    for (const spy of fsOpens) {
      const mutations = spy.mock.calls.filter(([, flags]) => typeof flags === 'string' ? /[wa+]/.test(flags) : (flags & mutationFlags) !== 0);
      expect(mutations).toEqual([]);
    }
  }
  it.each(malformed)('HTTP %s gives400 before effects', async (_name, input) => {
    const response = await post(input); expect(response.status).toBe(400); noEffects(fixture);
    noFileMutations();
  });
  it('HTTP Unicode/write-only registration preserves defaults and ignores injected server fields', async () => {
    const response = await post({ ...body, mimeType: '', notes: '  שלום  ', storageKey: '/synthetic/foreign/path', uploadedBy: 'Forged', uploadedByUserId: 'Forged', operationKeyHash: 'forged', contentHash: 'forged' });
    expect(response.status).toBe(201); expect(response.body).toMatchObject({ fileName: body.fileName, mimeType: 'application/octet-stream', category: 'other', notes: 'שלום', storageKey: null, uploadedBy: writer.displayName, uploadedByUserId: writer.id });
    expect(fixture.rows[0]).toMatchObject({ tenantId: TENANT, operationKeyHash: null, contentHash: null });
    expect(fixture.quota.get(TENANT)).toBe(110n); expect(fixture.quota.get(FOREIGN)).toBe(200n);
    noFileMutations();
  });
  it('HTTP read-only actor keeps403 and no effects', async () => {
    expect((await post(body, reader)).status).toBe(403); noEffects(fixture);
    noFileMutations();
  });
  it('HTTP foreign parent stays opaque404 with no effects', async () => {
    expect((await post({ ...body, entityId: FOREIGN_ENTITY })).status).toBe(404); noEffects(fixture);
    noFileMutations();
  });
  it('HTTP unsigned registration remains401 with no effects', async () => {
    expect((await request(app.getHttpServer()).post('/attachments').send(body)).status).toBe(401); noEffects(fixture);
    noFileMutations();
  });
});
