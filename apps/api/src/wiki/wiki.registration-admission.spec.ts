import { BadRequestException, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AuthGuard } from '../auth/auth.guard';
import { AuthService } from '../auth/auth.service';
import { signToken } from '../auth/auth.token';
import type { AuthUser } from '../auth/auth.types';
import { cloneDefaultAuthRoles, resolvePermissions } from '../auth/auth.seed';
import { PermissionsGuard } from '../auth/permissions.guard';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { TenantContextService } from '../common/tenant-context.service';
import { TenantInjectionMiddleware } from '../common/tenant-injection.middleware';
import { RequestContextService } from '../common/request-context.service';
import { RequestContextMiddleware } from '../common/request-context.middleware';
import { PrismaService } from '../database/prisma.service';
import { StorageQuotaGuard } from '../storage-quota/storage-quota.guard';
import { StorageQuotaService } from '../storage-quota/storage-quota.service';
import { AuditService } from '../users/audit.service';
import { WikiController } from './wiki.controller';
import { WikiService } from './wiki.service';
import request from 'supertest';

// Namespace exports can be non-configurable getters under ts-jest. Spy on the
// actual configurable module; ordinary FS calls still use that same module.
const fileSystem = jest.requireActual<typeof import('node:fs')>('node:fs');

const TENANT = '10000000-0000-4000-8000-000000000001';
const FOREIGN = '10000000-0000-4000-8000-000000000002';
const OLD_ID = '20000000-0000-4000-8000-000000000001';
const FOREIGN_ID = '20000000-0000-4000-8000-000000000002';
const OLD_BYTES = Buffer.from('previous wiki evidence');
const NEW_BYTES = Buffer.from('replacement wiki evidence');
const SECRET = 'synthetic-wiki-admission-session-secret-32chars';
const owner: AuthUser = { id: 'wiki-owner', tenantId: TENANT, login: 'wiki-owner', displayName: 'Wiki owner',
  roles: ['system_admin'], permissions: resolvePermissions(['system_admin'], cloneDefaultAuthRoles()) };
type Row = Record<string, unknown> & { id: string; tenantId: string; storagePath: string | null; fileSize: number };
type Query = { where: Record<string, unknown>; data?: Record<string, unknown> };
const metadata = { locale: 'en', fileName: 'new.txt', fileSize: NEW_BYTES.length, mimeType: 'text/plain' };
function file(overrides: Partial<Express.Multer.File> = {}): Express.Multer.File {
  return { originalname: 'original.txt', mimetype: 'text/plain', size: NEW_BYTES.length, buffer: NEW_BYTES, ...overrides } as Express.Multer.File;
}

function makeGraph(root: string, context: TenantContextService) {
  const oldPath = path.join(root, 'wiki', TENANT, 'en', 'old-original.txt');
  const foreignPath = path.join(root, 'wiki', FOREIGN, 'en', 'foreign.txt');
  fs.mkdirSync(path.dirname(oldPath), { recursive: true });
  fs.mkdirSync(path.dirname(foreignPath), { recursive: true });
  fs.writeFileSync(oldPath, OLD_BYTES);
  fs.writeFileSync(foreignPath, 'foreign evidence');
  const oldRow: Row = { id: OLD_ID, tenantId: TENANT, collectionId: 'own-collection', locale: 'en',
    fileName: 'original.txt', relativePath: 'guides/original.txt', fileSize: OLD_BYTES.length, mimeType: 'text/plain',
    storagePath: oldPath, storageKey: null, textContent: OLD_BYTES.toString(), processingStatus: 'indexed',
    uploadedBy: 'Previous owner', uploadedAt: new Date('2026-10-01T00:00:00Z'), errorMessage: null, piiErasureOperationId: null };
  const docs = new Map<string, Row>([[OLD_ID, structuredClone(oldRow)],
    [FOREIGN_ID, { ...oldRow, id: FOREIGN_ID, tenantId: FOREIGN, collectionId: 'foreign-collection', storagePath: foreignPath }]]);
  const collections = [ { id: 'own-collection', tenantId: TENANT, locale: 'en' },
    { id: 'foreign-collection', tenantId: FOREIGN, locale: 'en' } ];
  const tenants = new Map([[TENANT, { name: 'Own tenant', storageUsedBytes: BigInt(100 + OLD_BYTES.length), storageQuotaBytes: 1_000_000n }],
    [FOREIGN, { name: 'Foreign tenant', storageUsedBytes: 777n, storageQuotaBytes: 1_000_000n }]]);
  const failures = { create: false, update: false, collection: false, delete: false, commit: false };
  const matches = (row: Record<string, unknown>, where: Record<string, unknown>) => Object.entries(where)
    .every(([key, value]) => row[key] === value);
  const prisma = {
    connectionEnabled: true, connectIfConfigured: jest.fn().mockResolvedValue(false),
    tenant: {
      findUniqueOrThrow: jest.fn(async ({ where }: Query) => ({ ...tenants.get(where.id as string)! })),
      update: jest.fn(async ({ where, data }: Query) => {
        const tenant = tenants.get(where.id as string)!;
        Object.assign(tenant, data);
        return { ...tenant };
      }),
    },
    wikiCollection: {
      findFirst: jest.fn(async ({ where }: Query) => collections.find((item) => matches(item, where)) ?? null),
      update: jest.fn(async () => { if (failures.collection) throw new Error('collection failed'); return {}; }),
      create: jest.fn(async ({ data }: Query) => {
        if (failures.collection) throw new Error('collection failed');
        const item = data as unknown as (typeof collections)[number]; collections.push(item); return item;
      }),
      deleteMany: jest.fn(async ({ where }: Query) => {
        let count = 0;
        for (let index = collections.length - 1; index >= 0; index--) {
          const { documents, ...fields } = where;
          if (matches(collections[index], fields) && (!documents || ![...docs.values()].some(doc => doc.collectionId === collections[index].id))) { collections.splice(index, 1); count++; }
        }
        return { count };
      }),
    },
    wikiDocument: {
      findUnique: jest.fn(async ({ where }: Query) => docs.get(where.id as string) ?? null),
      findFirst: jest.fn(async ({ where }: Query) => [...docs.values()].find((item) => matches(item, where)) ?? null),
      findMany: jest.fn(async ({ where }: Query) => [...docs.values()].filter((item) => matches(item, where))),
      create: jest.fn(async ({ data }: Query) => {
        if (failures.create) throw new Error('document create failed');
        const row = { relativePath: null, storagePath: null, errorMessage: null, piiErasureOperationId: null, uploadedAt: new Date(), ...data } as Row;
        docs.set(row.id, row); return { ...row };
      }),
      update: jest.fn(async ({ where, data }: Query) => {
        if (failures.update) throw new Error('document update failed');
        const row = docs.get(where.id as string)!; Object.assign(row, data); return { ...row };
      }),
      delete: jest.fn(async ({ where }: Query) => {
        if (failures.delete) throw new Error('prior document delete failed');
        const row = docs.get(where.id as string); docs.delete(where.id as string); return row;
      }),
      deleteMany: jest.fn(async ({ where }: Query) => {
        const rows = [...docs.values()].filter((item) => matches(item, where));
        for (const row of rows) docs.delete(row.id);
        return { count: rows.length };
      }),
    },
    authUser: { findUnique: jest.fn(async () => ({ ...owner, rolesJson: owner.roles, permissionsJson: owner.permissions,
      isActive: true, principalType: 'human', authorizationEpoch: 0, passwordHash: 'unused' })) },
    $queryRaw: jest.fn(async (query: TemplateStringsArray | { sql: string; values: unknown[] }, ...values: unknown[]) => {
      const sql = 'sql' in query ? query.sql : query.join('?');
      const parameters = 'sql' in query ? query.values : values;
      if (sql.includes('FOR UPDATE') && sql.includes('FROM wiki_documents')) {
        return [...docs.values()].filter(row => parameters.includes(row.id) || parameters.includes(row.tenantId)).map(row => ({ id: row.id }));
      }
      if (sql.includes('AS identity')) {
        if (sql.includes('FROM attachments') || sql.includes('FROM crm_activity_attachments')) return [];
        if (sql.includes('FROM wiki_documents')) return [...docs.values()]
          .filter(row => row.storagePath !== null && (!parameters.length || row.id > String(parameters[0])))
          .sort((a, b) => a.id.localeCompare(b.id)).slice(0, 256).map(row => ({ id: row.id, identity: row.storagePath }));
      }
      throw new Error(`Unexpected fixture query: ${sql}`);
    }),
    $executeRaw: jest.fn(async (query: TemplateStringsArray, ...values: unknown[]) => {
      const sql = query.join('?');
      if (sql.includes('pg_advisory_xact_lock')) return 1;
      if (sql.includes('UPDATE tenants') && sql.includes('GREATEST')) {
        const tenant = tenants.get(values[1] as string)!;
        const remaining = tenant.storageUsedBytes - BigInt(values[0] as bigint);
        tenant.storageUsedBytes = remaining > 0n ? remaining : 0n;
        return 1;
      }
      throw new Error(`Unexpected fixture mutation: ${sql}`);
    }),
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(async (work: (tx: typeof prisma) => Promise<unknown>) => {
    const snapshot = structuredClone([...docs.entries()]);
    const collectionSnapshot = structuredClone(collections);
    const tenantSnapshot = structuredClone([...tenants.entries()]);
    try {
      const result = await work(prisma);
      if (failures.commit) throw new Error('transaction commit failed');
      return result;
    } catch (error) {
      docs.clear(); for (const [id, row] of snapshot) docs.set(id, row);
      collections.splice(0, collections.length, ...collectionSnapshot);
      tenants.clear(); for (const [id, tenant] of tenantSnapshot) tenants.set(id, tenant);
      throw error;
    }
  });
  const quota = new StorageQuotaService(prisma as unknown as PrismaService, context, { createAlert: jest.fn() } as never);
  const reserve = jest.spyOn(quota, 'checkAndReserve');
  const release = jest.spyOn(quota, 'release');
  const service = new WikiService(prisma as unknown as PrismaService, context, quota);
  return { docs, collections, oldRow, oldPath, foreignPath, tenants, failures, prisma, service, quota, reserve, release };
}
function filesWithin(root: string): string[] {
  return fs.readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const name = path.join(root, entry.name);
    return entry.isDirectory() ? filesWithin(name) : [name];
  }).sort();
}
const invalidMetadata: Array<[string, unknown]> = [
  ['null body', null], ['array body', []], ['missing fileName', { ...metadata, fileName: undefined }],
  ['numeric fileName', { ...metadata, fileName: 42 }], ['blank fileName', { ...metadata, fileName: ' ' }],
  ['numeric-string fileSize', { ...metadata, fileSize: '10' }], ['fractional fileSize', { ...metadata, fileSize: 1.5 }],
  ['boolean fileSize', { ...metadata, fileSize: true }], ['NaN fileSize', { ...metadata, fileSize: NaN }],
  ['nonfinite fileSize', { ...metadata, fileSize: Infinity }], ['zero fileSize', { ...metadata, fileSize: 0 }],
  ['numeric locale', { ...metadata, locale: 42 }], ['object MIME', { ...metadata, mimeType: {} }],
  ['object storageKey', { ...metadata, storageKey: {} }], ['unsupported file extension', { ...metadata, fileName: 'payload.exe' }],
];

describe('Wiki registration, path and replacement admission — real FS/quota', () => {
  let root: string;
  let graph: ReturnType<typeof makeGraph>;
  let context: TenantContextService;
  let initialQuota: bigint;
  const originalUploads = process.env.UPLOADS_DIR;
  const originalSecret = process.env.AUTH_SESSION_SECRET;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'bug167-wiki-'));
    process.env.UPLOADS_DIR = root;
    context = new TenantContextService(); graph = makeGraph(root, context);
    initialQuota = graph.tenants.get(TENANT)!.storageUsedBytes;
  });
  afterEach(() => {
    jest.restoreAllMocks();
    if (originalUploads === undefined) delete process.env.UPLOADS_DIR; else process.env.UPLOADS_DIR = originalUploads;
    if (originalSecret === undefined) delete process.env.AUTH_SESSION_SECRET; else process.env.AUTH_SESSION_SECRET = originalSecret;
    const prefix = path.resolve(os.tmpdir(), 'bug167-wiki-');
    if (!path.resolve(root).startsWith(prefix)) throw new Error('Unowned test scratch directory');
    fs.rmSync(root, { recursive: true, force: true });
  });
  function expectOriginal() {
    expect(graph.docs.get(OLD_ID)).toEqual(graph.oldRow);
    expect(fs.readFileSync(graph.oldPath)).toEqual(OLD_BYTES);
    expect(graph.tenants.get(TENANT)!.storageUsedBytes).toBe(initialQuota);
    expect(graph.tenants.get(FOREIGN)!.storageUsedBytes).toBe(777n);
    expect(fs.readFileSync(graph.foreignPath).toString()).toBe('foreign evidence');
  }
  function expectBeforeEffects() {
    expect(graph.reserve).not.toHaveBeenCalled();
    expect(graph.prisma.wikiCollection.create).not.toHaveBeenCalled();
    expect(graph.prisma.wikiCollection.update).not.toHaveBeenCalled();
    expect(graph.prisma.wikiDocument.create).not.toHaveBeenCalled();
    expectOriginal();
    expect(filesWithin(root)).toEqual([graph.oldPath, graph.foreignPath].sort());
  }
  it.each(invalidMetadata)('rejects %s at direct service boundary before effects', async (_name, body) => {
    await expect(context.run(TENANT, () => graph.service.registerDocument(body as never, owner.displayName))).rejects.toBeInstanceOf(BadRequestException);
    expectBeforeEffects();
  });
  it.each(['../', '..', 'en/ru', 'en\\ru', '/tmp', 'C:\\tmp'])('rejects locale %j before reservation or filesystem writes', async (locale) => {
    await expect(context.run(TENANT, () => graph.service.uploadDocument(locale, file(), owner.displayName))).rejects.toBeInstanceOf(BadRequestException);
    expectBeforeEffects();
  });
  it.each(['../', '..', 'en/ru', 'en\\ru', '/tmp', 'C:\\tmp'])('rejects metadata locale %j before reservation or record writes', async (locale) => {
    await expect(context.run(TENANT, () => graph.service.registerDocument({ ...metadata, locale }, owner.displayName))).rejects.toBeInstanceOf(BadRequestException);
    expectBeforeEffects();
  });
  it('rejects an escaping tenant target before reservation or filesystem writes', async () => {
    await expect(context.run('../escaped', () => graph.service.uploadDocument('en', file(), owner.displayName))).rejects.toBeInstanceOf(BadRequestException);
    expectBeforeEffects();
  });
  it.each(['ru', 'en', 'he', 'pt-BR', 'zh_CN', ''])('preserves safe locale/default %j, real bytes and one reservation', async (locale) => {
    const doc = await context.run(TENANT, () => graph.service.uploadDocument(locale, file({ originalname: 'new.txt' }), owner.displayName));
    expect(doc.locale).toBe(locale.trim().toLowerCase() || 'en');
    expect((await context.run(TENANT, () => graph.service.getDocumentFile(doc.id)))!.buffer).toEqual(NEW_BYTES);
    expect(graph.tenants.get(TENANT)!.storageUsedBytes).toBe(initialQuota + BigInt(NEW_BYTES.length));
    expect(graph.reserve).toHaveBeenCalledTimes(1);
    expect(graph.tenants.get(FOREIGN)!.storageUsedBytes).toBe(777n);
  });
  it('reserves a legitimate legacy metadata document exactly once and preserves defaults', async () => {
    const doc = await context.run(TENANT, () => graph.service.registerDocument({ ...metadata, locale: '', mimeType: '', storageKey: 'legacy-reference' }, owner.displayName));
    expect(doc).toEqual(expect.objectContaining({ locale: 'en', mimeType: 'application/octet-stream', fileName: 'new.txt', processingStatus: 'pending' }));
    expect(graph.docs.get(doc.id)!.storageKey).toBe('legacy-reference');
    expect(graph.reserve).toHaveBeenCalledTimes(1);
    expect(graph.tenants.get(TENANT)!.storageUsedBytes).toBe(initialQuota + BigInt(NEW_BYTES.length));
  });
  it('releases a registration reservation if document persistence fails', async () => {
    graph.failures.create = true;
    await expect(context.run(TENANT, () => graph.service.registerDocument(metadata, owner.displayName))).rejects.toThrow('document create failed');
    expectOriginal();
    expect(graph.release).toHaveBeenCalledWith(NEW_BYTES.length);
  });
  it('rolls back a new collection and reservation if metadata persistence fails', async () => {
    graph.failures.create = true;
    await expect(context.run(TENANT, () => graph.service.registerDocument({ ...metadata, locale: 'he' }, owner.displayName))).rejects.toThrow('document create failed');
    expectOriginal();
    expect(graph.collections.some((item) => item.tenantId === TENANT && item.locale === 'he')).toBe(false);
    expect(graph.release).toHaveBeenCalledWith(NEW_BYTES.length);
  });
  it.each(['create', 'update', 'collection'] as const)('preserves prior row/download/quota and cleans new artifact on replacement %s failure', async (step) => {
    graph.failures[step] = true;
    await expect(context.run(TENANT, () => graph.service.uploadDocument('en', file(), owner.displayName, 'guides/original.txt'))).rejects.toThrow();
    expectOriginal();
    expect((await context.run(TENANT, () => graph.service.getDocumentFile(OLD_ID)))!.buffer).toEqual(OLD_BYTES);
    expect(filesWithin(root)).toEqual([graph.oldPath, graph.foreignPath].sort());
  });
  it('retains the old evidence when persistence fails even if old-file unlink would fail', async () => {
    graph.failures.create = true;
    const originalUnlink = fs.unlinkSync;
    const unlink = jest.spyOn(fileSystem, 'unlinkSync').mockImplementation((target) => {
      if (target === graph.oldPath) throw new Error('old file cleanup failed');
      return originalUnlink(target);
    });
    await expect(context.run(TENANT, () => graph.service.uploadDocument('en', file(), owner.displayName, 'guides/original.txt'))).rejects.toThrow('document create failed');
    expectOriginal();
    expect(unlink).not.toHaveBeenCalledWith(graph.oldPath);
    expect(filesWithin(root)).toEqual([graph.oldPath, graph.foreignPath].sort());
  });
  it.each(['delete', 'commit'] as const)('rolls back replacement %s failure, preserving old evidence and reservation', async (step) => {
    graph.failures[step] = true;
    await expect(context.run(TENANT, () => graph.service.uploadDocument('en', file(), owner.displayName, 'guides/original.txt'))).rejects.toThrow();
    expectOriginal();
    expect((await context.run(TENANT, () => graph.service.getDocumentFile(OLD_ID)))!.buffer).toEqual(OLD_BYTES);
    expect(filesWithin(root)).toEqual([graph.oldPath, graph.foreignPath].sort());
  });
  it('cleans a partially written owned new file and releases only its reservation', async () => {
    const originalWrite = fs.writeFileSync;
    jest.spyOn(fileSystem, 'writeFileSync').mockImplementation((target, bytes) => {
      originalWrite(target, (bytes as Buffer).subarray(0, 3));
      throw new Error('new file write failed');
    });
    await expect(context.run(TENANT, () => graph.service.uploadDocument('en', file(), owner.displayName, 'guides/original.txt'))).rejects.toThrow('new file write failed');
    expectOriginal();
    expect(filesWithin(root)).toEqual([graph.oldPath, graph.foreignPath].sort());
    expect(graph.release).toHaveBeenCalledTimes(1);
    expect(graph.release).toHaveBeenCalledWith(NEW_BYTES.length);
    expect(graph.prisma.wikiDocument.create).not.toHaveBeenCalled();
  });
  it('releases its reservation when exclusive new-file creation fails', async () => {
    jest.spyOn(fileSystem, 'openSync').mockImplementation(() => { throw new Error('new file open failed'); });
    await expect(context.run(TENANT, () => graph.service.uploadDocument('en', file(), owner.displayName, 'guides/original.txt'))).rejects.toThrow('new file open failed');
    jest.restoreAllMocks();
    expectOriginal();
    expect(filesWithin(root)).toEqual([graph.oldPath, graph.foreignPath].sort());
  });
  it('replaces one logical document successfully with the new bytes and matching quota', async () => {
    const doc = await context.run(TENANT, () => graph.service.uploadDocument('en', file(), owner.displayName, 'guides/original.txt'));
    const rows = [...graph.docs.values()].filter((row) => row.tenantId === TENANT && row.relativePath === 'guides/original.txt');
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(doc.id);
    expect(fs.existsSync(graph.oldPath)).toBe(false);
    expect((await context.run(TENANT, () => graph.service.getDocumentFile(doc.id)))!.buffer).toEqual(NEW_BYTES);
    expect(graph.tenants.get(TENANT)!.storageUsedBytes).toBe(initialQuota - BigInt(OLD_BYTES.length) + BigInt(NEW_BYTES.length));
    expect(graph.tenants.get(FOREIGN)!.storageUsedBytes).toBe(777n);
  });
  it('keeps foreign tenant document opaque and its reservation unchanged', async () => {
    expect(await context.run(TENANT, () => graph.service.getDocumentFile(FOREIGN_ID))).toBeNull();
    expectOriginal();
  });

  it.each(['..', '../', `../${FOREIGN}`, 'en\\ru', ''])('rejects delete locale %j before querying or recursive deletion', async (locale) => {
    const remove = jest.spyOn(fileSystem, 'rmSync'); // passthrough: observe actual owned scratch effects
    const outcome = await context.run(TENANT, () => graph.service.deleteLocale(locale)).then(() => null, (error: unknown) => error);
    // Check bytes first so RED records actual destruction outside the selected locale.
    expect(fs.existsSync(graph.foreignPath)).toBe(true);
    expect(fs.existsSync(graph.oldPath)).toBe(true);
    expect(outcome).toBeInstanceOf(BadRequestException);
    expectOriginal();
    expect(remove).not.toHaveBeenCalled();
    expect(graph.prisma.wikiDocument.findMany).not.toHaveBeenCalled();
    expect(graph.prisma.wikiDocument.deleteMany).not.toHaveBeenCalled();
    expect(graph.release).not.toHaveBeenCalled();
  });
  it('deletes a valid normalized en locale with matching bytes/quota and preserves foreign data', async () => {
    const result = await context.run(TENANT, () => graph.service.deleteLocale(' EN '));
    expect(result).toEqual({ ok: true, deletedCount: 1 });
    expect(graph.docs.has(OLD_ID)).toBe(false);
    expect(fs.existsSync(graph.oldPath)).toBe(false);
    expect(graph.tenants.get(TENANT)!.storageUsedBytes).toBe(initialQuota - BigInt(OLD_BYTES.length));
    expect(graph.tenants.get(FOREIGN)!.storageUsedBytes).toBe(777n);
    expect(fs.readFileSync(graph.foreignPath).toString()).toBe('foreign evidence');
  });
  it('deletes a safe pt-BR alias while preserving other locales and foreign bytes', async () => {
    const doc = await context.run(TENANT, () => graph.service.uploadDocument('pt-BR', file({ originalname: 'new.txt' }), owner.displayName));
    expect(await context.run(TENANT, () => graph.service.deleteLocale('pt-BR'))).toEqual({ ok: true, deletedCount: 1 });
    expect(graph.docs.has(doc.id)).toBe(false);
    // Exact registered-file cleanup intentionally leaves the directory itself intact.
    expect(filesWithin(path.join(root, 'wiki', TENANT, 'pt-br'))).toEqual([]);
    expectOriginal();
  });

  async function httpApp(): Promise<INestApplication> {
    process.env.AUTH_SESSION_SECRET = SECRET;
    const profile = new DeploymentProfileService({ NODE_ENV: 'test', DEPLOYMENT_PROFILE: 'single_company',
      SINGLE_COMPANY_TENANT_NAME: 'Wiki fixture', SINGLE_COMPANY_TENANT_SLUG: 'wiki-fixture' });
    profile.selectTenant(TENANT);
    const auth = new AuthService(graph.prisma as unknown as PrismaService, { recordEvent: jest.fn() } as unknown as AuditService,
      {} as never, context, {} as never, {} as never, {} as never, profile);
    const requestContext = new RequestContextService();
    const module = await Test.createTestingModule({ controllers: [WikiController], providers: [
      { provide: WikiService, useValue: graph.service }, { provide: AuthService, useValue: auth },
      { provide: StorageQuotaService, useValue: graph.quota }, { provide: RequestContextService, useValue: requestContext },
      AuthGuard, PermissionsGuard, StorageQuotaGuard,
    ] }).compile();
    const app = module.createNestApplication();
    const tenantMiddleware = new TenantInjectionMiddleware(auth, context, graph.prisma as unknown as PrismaService, profile);
    const requestMiddleware = new RequestContextMiddleware(requestContext);
    app.use(requestMiddleware.use.bind(requestMiddleware)); app.use(tenantMiddleware.use.bind(tenantMiddleware));
    await app.init(); return app;
  }
  it.each([
    ['invalid name with positive size', { ...metadata, fileName: ' ' }],
    ['string fileSize', { ...metadata, fileSize: '10' }],
    ['fractional fileSize', { ...metadata, fileSize: 1.5 }],
    ['non-string locale', { ...metadata, locale: {} }],
    ['non-string MIME', { ...metadata, mimeType: {} }],
  ])('HTTP rejects %s with400 before real quota mutation', async (_name, body) => {
    const app = await httpApp();
    try {
      const response = await request(app.getHttpServer()).post('/wiki/documents').set('Authorization', `Bearer ${signToken(owner, SECRET)}`).send(body);
      expect(response.status).toBe(400); expectBeforeEffects();
    } finally { await app.close(); }
  });
  it('HTTP reserves legitimate registration once while preserving the current actor', async () => {
    const app = await httpApp();
    try {
      const response = await request(app.getHttpServer()).post('/wiki/documents').set('Authorization', `Bearer ${signToken(owner, SECRET)}`).send(metadata);
      expect(response.status).toBe(201); expect(response.body.uploadedBy).toBe(owner.displayName);
      expect(graph.reserve).toHaveBeenCalledTimes(1);
      expect(graph.tenants.get(TENANT)!.storageUsedBytes).toBe(initialQuota + BigInt(NEW_BYTES.length));
    } finally { await app.close(); }
  });
  it.each([`..%2F${FOREIGN}`, '%2E%2E%2F', 'en%5Cru'])('HTTP encoded DELETE locale %s is rejected before outside effects', async (encoded) => {
    const app = await httpApp();
    const remove = jest.spyOn(fileSystem, 'rmSync');
    try {
      const response = await request(app.getHttpServer()).delete(`/wiki/locales/${encoded}`).set('Authorization', `Bearer ${signToken(owner, SECRET)}`);
      expect(fs.existsSync(graph.foreignPath)).toBe(true);
      expect(fs.existsSync(graph.oldPath)).toBe(true);
      expect(response.status).toBe(400);
      expectOriginal();
      expect(remove).not.toHaveBeenCalled();
      expect(graph.prisma.wikiDocument.findMany).not.toHaveBeenCalled();
      expect(graph.prisma.wikiDocument.deleteMany).not.toHaveBeenCalled();
      expect(graph.release).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
  it('HTTP missing DELETE locale stays404 without mutation', async () => {
    const app = await httpApp();
    try {
      const response = await request(app.getHttpServer()).delete('/wiki/locales/').set('Authorization', `Bearer ${signToken(owner, SECRET)}`);
      expect(response.status).toBe(404);
      expectOriginal();
      expect(graph.prisma.wikiDocument.findMany).not.toHaveBeenCalled();
      expect(graph.prisma.wikiDocument.deleteMany).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
});
