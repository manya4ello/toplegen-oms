import { BadRequestException, ForbiddenException, INestApplication, NotFoundException } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import * as os from 'node:os';
import * as path from 'node:path';
import request from 'supertest';
import { AuthService } from '../auth/auth.service';
import type { AuthUser } from '../auth/auth.types';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { RequestContextMiddleware } from '../common/request-context.middleware';
import { RequestContextService } from '../common/request-context.service';
import { TenantContextService } from '../common/tenant-context.service';
import { TenantGuard } from '../common/tenant.guard';
import { TenantInjectionMiddleware } from '../common/tenant-injection.middleware';
import { PrismaService } from '../database/prisma.service';
import { PortalAuthGuard } from '../portal/portal-auth.guard';
import { PortalAuthService, PortalPrincipal } from '../portal/portal-auth.service';
import { PortalController } from '../portal/portal.controller';
import { PortalIdempotencyService } from '../portal/portal-idempotency.service';
import { PortalService } from '../portal/portal.service';
import { StorageQuotaService } from '../storage-quota/storage-quota.service';
import { AuditService } from '../users/audit.service';
import { AttachmentsService } from './attachments.service';
import type { AttachmentRecord } from './attachments.types';

const fs = jest.requireActual<typeof import('node:fs')>('node:fs');
const TENANT = '10000000-0000-4000-8000-000000000001';
const FOREIGN_TENANT = '10000000-0000-4000-8000-000000000002';
const COMPANY = '20000000-0000-4000-8000-000000000001';
const FOREIGN_COMPANY = '20000000-0000-4000-8000-000000000002';
const RFQ = '30000000-0000-4000-8000-000000000001';
const FOREIGN_COMPANY_RFQ = '30000000-0000-4000-8000-000000000002';
const FOREIGN_TENANT_RFQ = '30000000-0000-4000-8000-000000000003';
const FENCED_RFQ = '30000000-0000-4000-8000-000000000004';
const principal: PortalPrincipal = {
  portalUserId: '40000000-0000-4000-8000-000000000001', activeTenantId: TENANT, allTenantIds: [TENANT],
  companyId: COMPANY, companyName: 'Synthetic customer', canPlaceOrders: true,
  name: 'Portal uploader', email: 'portal-upload@example.test', lang: 'en',
};
const actor: AuthUser = {
  id: principal.portalUserId, tenantId: TENANT, login: principal.email, displayName: principal.name,
  roles: ['portal_user'], portalCompanyId: COMPANY, permissions: ['portal.rfq_create'],
};
const corpus = path.resolve(__dirname, '../../test/fixtures/bug167-upload-compat');
const bytes = fs.readFileSync(path.join(corpus, 'sample.pdf'));
const pngBytes = fs.readFileSync(path.join(corpus, 'small.png'));
const operation = { keyHash: 'synthetic-key', requestHash: 'synthetic-request', contentHash: createHash('sha256').update(bytes).digest('hex') };
const refused = [
  ['payload.exe', 'image/png'], ['payload.html', 'text/html'], ['document.pdf', 'image/png'],
  ['photo.png', 'application/pdf'], ['payload.exe', ''], ['payload.html', 'application/octet-stream'],
] as const;
const accepted = [
  ['Договор שלום.PDF', 'application/pdf'], ['photo.png', 'image/png'], ['legacy.doc', 'application/msword'],
  ['slides.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  ['sheet.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['notes.txt', 'text/plain'], ['prices.csv', 'application/vnd.ms-excel'],
  ['fallback.pdf', ''], ['fallback.png', 'application/octet-stream'],
  ['document.docx', 'application/zip'], ['Фото.PNG', ' IMAGE/PNG '],
] as const;
function file(originalname: string, mimetype: string): Express.Multer.File {
  const fixtures: Record<string, string> = { png: 'small.png', doc: 'legacy.doc', docx: 'sample.docx',
    pptx: 'sample.pptx', xlsx: 'sample.xlsx', txt: 'legacy-cp1251.txt', csv: 'bom-utf8.csv' };
  const fixture = fixtures[originalname.toLowerCase().split('.').pop() ?? ''];
  const content = fixture ? fs.readFileSync(path.join(corpus, fixture)) : bytes;
  return { originalname, mimetype, size: content.length, buffer: Buffer.from(content) } as Express.Multer.File;
}
function graph(context: TenantContextService, profile: DeploymentProfileService) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bug167-u4-'));
  const previousUploads = process.env.UPLOADS_DIR;
  const rows: Record<string, unknown>[] = [];
  const quota = new Map([[TENANT, 100n], [FOREIGN_TENANT, 200n]]);
  const parents = [
    { id: RFQ, tenantId: TENANT, requesterCompanyId: COMPANY, rfqNo: 'RFQ-SYNTHETIC', portalRequesterBindingJson: null },
    { id: FOREIGN_COMPANY_RFQ, tenantId: TENANT, requesterCompanyId: FOREIGN_COMPANY, rfqNo: 'RFQ-OTHER-COMPANY', portalRequesterBindingJson: null },
    { id: FOREIGN_TENANT_RFQ, tenantId: FOREIGN_TENANT, requesterCompanyId: COMPANY, rfqNo: 'RFQ-OTHER-TENANT', portalRequesterBindingJson: null },
    { id: FENCED_RFQ, tenantId: TENANT, requesterCompanyId: COMPANY, rfqNo: 'RFQ-PREVIOUSLY-REASSIGNED', portalRequesterBindingJson: { companyId: FOREIGN_COMPANY } },
  ];
  const membership = { status: 'active', companyId: COMPANY, companyName: principal.companyName,
    canPlaceOrders: true, portalUser: { authorizationEpoch: 0 } };
  const prisma = {
    connectionEnabled: true,
    salesRfq: { findFirst: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
      parents.find(row => Object.entries(where).every(([key, value]) => {
        if (key === 'portalRequesterBindingJson' && (value as { equals?: unknown })?.equals === Prisma.DbNull)
          return row.portalRequesterBindingJson === null;
        return row[key as keyof typeof row] === value;
      })) ?? null) },
    portalUserTenant: { findUnique: jest.fn(async ({ where }: { where: { portalUserId_tenantId: { portalUserId: string; tenantId: string } } }) =>
      where.portalUserId_tenantId.portalUserId === principal.portalUserId && where.portalUserId_tenantId.tenantId === TENANT ? membership : null) },
    attachment: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => { rows.push(data); return data; }),
      findFirst: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        const matches = rows.filter((row) => Object.entries(where).every(([key, value]) => row[key] === value));
        for (const row of matches) Object.assign(row, data); return { count: matches.length };
      }),
    },
    tenant: { findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: string } }) =>
      ({ id: where.id, name: 'Synthetic tenant', storageUsedBytes: quota.get(where.id), storageQuotaBytes: 1_000_000n })) },
    $queryRaw: jest.fn(async (sql: TemplateStringsArray, ...values: unknown[]) => {
      if (!sql.join(' ').includes('FROM sales_rfqs')) return [];
      expect(sql.join(' ')).toContain('FOR SHARE');
      const [id, tenantId] = values;
      return parents.filter(row => row.id === id && row.tenantId === tenantId).map(row => ({ id: row.id }));
    }),
    $executeRaw: jest.fn(async (_sql: TemplateStringsArray, size: bigint, tenantId: string) => {
      if (_sql.join(' ').includes('pg_advisory_xact_lock')) return 1;
      quota.set(tenantId, (quota.get(tenantId) ?? 0n) + size); return 1;
    }),
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(async (execute: (tx: typeof prisma) => Promise<unknown>) => {
    const previousRows = [...rows]; const previousQuota = new Map(quota);
    try { return await execute(prisma); } catch (error) {
      rows.splice(0, rows.length, ...previousRows); quota.clear();
      for (const [id, size] of previousQuota) quota.set(id, size); throw error;
    }
  });
  const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
  const alerts = { createAlert: jest.fn() };
  const storage = new StorageQuotaService(prisma as unknown as PrismaService, context, alerts as never);
  let attachments: AttachmentsService;
  try {
    process.env.UPLOADS_DIR = root;
    attachments = new AttachmentsService(prisma as unknown as PrismaService, audit as unknown as AuditService, context, storage);
  } finally {
    if (previousUploads === undefined) delete process.env.UPLOADS_DIR; else process.env.UPLOADS_DIR = previousUploads;
  }
  const auth = new PortalAuthService(prisma as unknown as PrismaService, {} as never, profile);
  const portal = new PortalService(prisma as never, auth, {} as never, attachments, context, {} as never);
  return { root, rows, quota, prisma, membership, audit, alerts, attachments, auth, portal };
}
type Fixture = ReturnType<typeof graph>;
function cache(fixture: Fixture): AttachmentRecord[] {
  return (fixture.attachments as unknown as { attachments: AttachmentRecord[] }).attachments;
}
function noEffects(fixture: Fixture) {
  expect(fixture.rows).toEqual([]); expect(cache(fixture)).toEqual([]);
  expect(fixture.quota.get(TENANT)).toBe(100n); expect(fixture.quota.get(FOREIGN_TENANT)).toBe(200n);
  expect(fixture.prisma.$transaction).not.toHaveBeenCalled(); expect(fixture.prisma.$executeRaw).not.toHaveBeenCalled();
  expect(fixture.prisma.attachment.create).not.toHaveBeenCalled(); expect(fixture.prisma.attachment.findFirst).not.toHaveBeenCalled();
  expect(fixture.prisma.attachment.updateMany).not.toHaveBeenCalled();
  expect(fixture.audit.recordEvent).not.toHaveBeenCalled(); expect(fixture.alerts.createAlert).not.toHaveBeenCalled();
  expect(fs.readdirSync(fixture.root)).toEqual([]);
}
function assertStored(fixture: Fixture, record: { id: string; fileName: string; fileSize: number; mimeType: string }, upload: Express.Multer.File) {
  expect(record).toMatchObject({ fileName: upload.originalname, fileSize: upload.size, mimeType: upload.mimetype || 'application/octet-stream' });
  expect(fixture.rows).toHaveLength(1); expect(cache(fixture)).toHaveLength(1);
  const stored = fixture.rows[0];
  expect(stored).toMatchObject({ tenantId: TENANT, entityId: RFQ, uploadedByUserId: principal.portalUserId, uploadedBy: principal.name });
  expect(fs.readFileSync(stored.storageKey as string)).toEqual(upload.buffer);
  expect(fixture.quota.get(TENANT)).toBe(100n + BigInt(upload.size)); expect(fixture.quota.get(FOREIGN_TENANT)).toBe(200n);
  expect(fixture.audit.recordEvent).toHaveBeenCalledTimes(1);
}
function mutationSpies(): jest.SpyInstance[] {
  return [jest.spyOn(fs, 'mkdirSync'), jest.spyOn(fs, 'writeFileSync'), jest.spyOn(fs, 'renameSync'), jest.spyOn(fs, 'unlinkSync')];
}
function dispose(fixture: Fixture) {
  // Every cleanup target is the exclusive directory made by this fixture.
  const relative = path.relative(os.tmpdir(), fixture.root);
  if (path.isAbsolute(relative) || relative.startsWith('..') || !path.basename(fixture.root).startsWith('bug167-u4-')) throw new Error('Unsafe fixture cleanup');
  fs.rmSync(fixture.root, { recursive: true, force: true });
}

describe('Portal direct binary metadata admission before real storage effects', () => {
  let fixture: Fixture; let context: TenantContextService; let mutations: jest.SpyInstance[];
  beforeEach(() => { context = new TenantContextService(); fixture = graph(context, new DeploymentProfileService()); mutations = mutationSpies(); });
  afterEach(() => { for (const spy of mutations) spy.mockRestore(); dispose(fixture); });
  it.each(refused)('owned portal RFQ refuses %s / %s before effects', async (name, mime) => {
    await expect(fixture.portal.uploadRfqAttachment(RFQ, file(name, mime), principal)).rejects.toBeInstanceOf(BadRequestException);
    noEffects(fixture); for (const spy of mutations) expect(spy).not.toHaveBeenCalled();
  });
  it.each(accepted)('owned portal RFQ preserves %s / %s and original bytes', async (name, mime) => {
    const upload = file(name, mime); const result = await fixture.portal.uploadRfqAttachment(RFQ, upload, principal);
    assertStored(fixture, result, upload);
    const where = { id: RFQ, tenantId: TENANT, requesterCompanyId: COMPANY, portalRequesterBindingJson: { equals: Prisma.DbNull } };
    expect(fixture.prisma.salesRfq.findFirst).toHaveBeenNthCalledWith(1, { where, select: { id: true, rfqNo: true } });
    expect(fixture.prisma.salesRfq.findFirst).toHaveBeenNthCalledWith(3, { where, select: { id: true } });
    expect(fixture.prisma.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(fixture.prisma.salesRfq.findFirst.mock.invocationCallOrder[2]!);
    expect(fixture.prisma.salesRfq.findFirst.mock.invocationCallOrder[2]).toBeLessThan(fixture.prisma.attachment.create.mock.invocationCallOrder[0]!);
  });
  it.each([FOREIGN_COMPANY_RFQ, FOREIGN_TENANT_RFQ, FENCED_RFQ])('inaccessible RFQ %s remains opaque404 before effects', async (id) => {
    await expect(fixture.portal.uploadRfqAttachment(id, file('safe.pdf', 'application/pdf'), principal)).rejects.toBeInstanceOf(NotFoundException);
    noEffects(fixture); for (const spy of mutations) expect(spy).not.toHaveBeenCalled();
  });
  it('direct service still requires the existing RFQ write permission', async () => {
    await expect(context.run(TENANT, () => fixture.attachments.uploadBinary({ entityType: 'rfq', entityId: RFQ }, file('safe.pdf', 'application/pdf'), { ...actor, permissions: [] }))).rejects.toBeInstanceOf(ForbiddenException);
    expect(fixture.prisma.salesRfq.findFirst).not.toHaveBeenCalled(); noEffects(fixture);
  });
  it('keyed direct upload rejects metadata before idempotency lookup or durable effects', async () => {
    await expect(context.run(TENANT, () => fixture.attachments.uploadBinary({ entityType: 'rfq', entityId: RFQ }, file('payload.exe', 'image/png'), actor,
      operation))).rejects.toBeInstanceOf(BadRequestException);
    noEffects(fixture); for (const spy of mutations) expect(spy).not.toHaveBeenCalled();
  });
  it('legitimate keyed direct upload retains the existing ready lease and bytes', async () => {
    const upload = file('safe.pdf', 'application/pdf');
    const result = await context.run(TENANT, () => fixture.attachments.uploadBinary({ entityType: 'rfq', entityId: RFQ }, upload, actor, operation));
    assertStored(fixture, result, upload);
    expect(fixture.rows[0]).toMatchObject({ uploadState: 'ready', uploadLeaseToken: null, operationKeyHash: operation.keyHash });
  });
});

describe('Portal multipart HTTP with actual auth, ownership and binary service', () => {
  let fixture: Fixture; let app: INestApplication; let token: string; let mutations: jest.SpyInstance[];
  const previousSecret = process.env.AUTH_SESSION_SECRET;
  beforeAll(async () => {
    process.env.AUTH_SESSION_SECRET = 'synthetic-portal-binary-session-secret32';
    const profile = new DeploymentProfileService({ NODE_ENV: 'test', DEPLOYMENT_PROFILE: 'single_company', SINGLE_COMPANY_TENANT_NAME: 'Upload fixture', SINGLE_COMPANY_TENANT_SLUG: 'upload-fixture' });
    profile.selectTenant(TENANT); const context = new TenantContextService(profile); fixture = graph(context, profile);
    const module = await Test.createTestingModule({ controllers: [PortalController], providers: [
      { provide: PortalService, useValue: fixture.portal }, { provide: PortalAuthService, useValue: fixture.auth },
      { provide: PortalIdempotencyService, useValue: { run: jest.fn() } }, PortalAuthGuard,
      { provide: PrismaService, useValue: fixture.prisma }, { provide: TenantContextService, useValue: context },
      { provide: DeploymentProfileService, useValue: profile }, { provide: APP_GUARD, useClass: TenantGuard },
    ] }).compile();
    app = module.createNestApplication();
    const staffAuth = new AuthService(fixture.prisma as unknown as PrismaService, fixture.audit as unknown as AuditService, {} as never, context, {} as never, {} as never, {} as never, profile);
    const tenantMiddleware = new TenantInjectionMiddleware(staffAuth, context, fixture.prisma as unknown as PrismaService, profile);
    const requestMiddleware = new RequestContextMiddleware(new RequestContextService());
    app.use(requestMiddleware.use.bind(requestMiddleware)); app.use(tenantMiddleware.use.bind(tenantMiddleware)); await app.init();
    token = fixture.auth.signToken({ id: principal.portalUserId, name: principal.name, email: principal.email, authorizationEpoch: 0 },
      { tenantId: TENANT, companyId: COMPANY, companyName: principal.companyName, canPlaceOrders: true, lang: 'en' }, [TENANT]);
  });
  beforeEach(() => { jest.clearAllMocks(); fixture.membership.status = 'active'; fixture.membership.companyId = COMPANY;
    fixture.rows.length = 0; cache(fixture).length = 0; fixture.quota.set(TENANT, 100n); fixture.quota.set(FOREIGN_TENANT, 200n); mutations = mutationSpies(); });
  afterEach(() => { for (const spy of mutations) spy.mockRestore(); for (const name of fs.readdirSync(fixture.root)) fs.rmSync(path.join(fixture.root, name), { recursive: true, force: true }); });
  afterAll(async () => { await app?.close(); if (fixture) dispose(fixture); if (previousSecret === undefined) delete process.env.AUTH_SESSION_SECRET; else process.env.AUTH_SESSION_SECRET = previousSecret; });
  function post(name: string, mime: string, id = RFQ) {
    return request(app.getHttpServer()).post(`/portal/rfqs/${id}/attachments`).set('Authorization', `Bearer ${token}`).attach('file', file(name, mime).buffer, { filename: name, contentType: mime });
  }
  it.each(refused.slice(0, 4))('HTTP owned RFQ refuses %s / %s before effects', async (name, mime) => {
    expect((await post(name, mime)).status).toBe(400); noEffects(fixture);
    for (const spy of mutations) expect(spy).not.toHaveBeenCalled();
  });
  it.each([
    ['EXE renamed PDF', 'source.pdf', 'application/pdf', Buffer.from([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0])],
    ['HTML renamed PNG', 'source.png', 'image/png', Buffer.from('<html><body>wrong family</body></html>')],
    ['HTML renamed DOCX', 'source.docx', 'application/zip', Buffer.from('<html><body>wrong container</body></html>')],
    ['truncated PNG', 'source.png', 'image/png', pngBytes.subarray(0, 33)],
  ] as const)('U5 HTTP refuses %s before actual storage effects', async (_label, name, mime, buffer) => {
    const response = await request(app.getHttpServer()).post(`/portal/rfqs/${RFQ}/attachments`)
      .set('Authorization', `Bearer ${token}`).attach('file', buffer, { filename: name, contentType: mime });
    expect(response.status).toBe(400); noEffects(fixture);
    for (const spy of mutations) expect(spy).not.toHaveBeenCalled();
    expect(fixture.prisma.portalUserTenant.findUnique).toHaveBeenCalled();
  });
  it.each([['Договор שלום.PDF', 'application/pdf'], ['photo.png', 'image/png'], ['fallback.pdf', 'application/octet-stream']] as const)(
    'HTTP owned RFQ preserves %s / %s and actor attribution', async (name, mime) => {
      const response = await post(name, mime); expect(response.status).toBe(201); assertStored(fixture, response.body, file(name, mime));
      expect(fixture.prisma.portalUserTenant.findUnique).toHaveBeenCalled();
    });
  it.each([FOREIGN_COMPANY_RFQ, FOREIGN_TENANT_RFQ, FENCED_RFQ])('HTTP inaccessible RFQ %s remains opaque404', async (id) => {
    expect((await post('safe.pdf', 'application/pdf', id)).status).toBe(404); noEffects(fixture);
  });
  it('HTTP authoritative membership company overrides the signed stale company', async () => {
    fixture.membership.companyId = FOREIGN_COMPANY;
    expect((await post('safe.pdf', 'application/pdf')).status).toBe(404); noEffects(fixture);
  });
  it('HTTP revoked membership remains401 before RFQ lookup and effects', async () => {
    fixture.membership.status = 'revoked'; expect((await post('safe.pdf', 'application/pdf')).status).toBe(401);
    expect(fixture.prisma.salesRfq.findFirst).not.toHaveBeenCalled(); noEffects(fixture);
  });
  it('HTTP missing portal token remains401 before RFQ lookup and effects', async () => {
    expect((await request(app.getHttpServer()).post(`/portal/rfqs/${RFQ}/attachments`).attach('file', bytes, { filename: 'safe.pdf', contentType: 'application/pdf' })).status).toBe(401);
    expect(fixture.prisma.salesRfq.findFirst).not.toHaveBeenCalled(); noEffects(fixture);
  });
});
