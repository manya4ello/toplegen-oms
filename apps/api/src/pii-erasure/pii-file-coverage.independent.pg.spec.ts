import type { Prisma } from '@prisma/client';
import { AttachmentsService } from '../attachments/attachments.service';
import { randomUUID, createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PrismaService } from '../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { AuditService } from '../users/audit.service';
import { EmailConnectorAccessService } from '../email/email-connector-access.service';
import type { RfqsService } from '../rfqs/rfqs.service';
import type { InboxService } from '../inbox/inbox.service';
import type { AuthUser } from '../auth/auth.types';
import { PiiResidualErasureService } from './pii-residual-erasure.service';
import { PiiFileErasureService } from './pii-file-erasure.service';
import * as storage from './pii-file-storage';
import { CompaniesService } from '../companies/companies.service';
import { WikiService } from '../wiki/wiki.service';
import { StorageQuotaService } from '../storage-quota/storage-quota.service';
import type { AlertsService } from '../alerts/alerts.service';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const suite = process.env.BUG158_RESIDUAL_PG_TESTS === 'true' ? describe : describe.skip;
const fileSystem = jest.requireActual<typeof import('node:fs')>('node:fs');
suite('BUG158 independent native registration ordering', () => {
  const tenantId = randomUUID(), userId = randomUUID(), jobId = randomUUID(), companyId = randomUUID();
  const ownedTenantIds = [tenantId];
  const actor: AuthUser = { id: userId, tenantId, login: 'synthetic', displayName: 'Synthetic', roles: ['system_admin'], permissions: ['compliance.manage', 'companies.read', 'companies.write'] };
  const context = new TenantContextService(), request = new RequestContextService();
  const run = <T>(work: () => T) => context.run(tenantId, () => request.run({ requestId: randomUUID(), auth: { source: 'session', actorUserId: userId, sessionId: randomUUID(), authorizationEpoch: 1 } }, work));
  let base: PrismaService, db: PrismaService, audit: AuditService, service: PiiFileErasureService, root: string;
  const previousRoot = process.env.UPLOADS_DIR;
  beforeAll(async () => {
    if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true' || process.env.TENANT_GUARD_GLOBAL !== 'true') throw new Error('Isolated guarded PostgreSQL required');
    const database = new URL(process.env.DATABASE_URL);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(database.hostname)) throw new Error('Owned loopback BUG158 database required');
    root = fs.mkdtempSync(path.join(process.cwd(), 'bug158-file-coverage-')); process.env.UPLOADS_DIR = root;
    base = new PrismaService(context); await base.connectIfConfigured(); db = wrapPrismaServiceWithTenantGuard(base);
    await base.tenant.create({ data: { id: tenantId, slug: `files-${tenantId}`, name: 'Synthetic', isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    await base.authUser.create({ data: { id: userId, tenantId, login: `${userId}@example.test`, email: `${userId}@example.test`, displayName: 'Synthetic', rolesJson: [], permissionsJson: [] } });
    await base.dataErasureJob.create({ data: { id: jobId, tenantId, targetUserId: userId, targetEmail: `${userId}@example.test`, requestedBy: 'synthetic', status: 'completed' } });
    await base.crmCompany.create({ data: { id: companyId, tenantId, displayName: 'Synthetic', legalName: 'Synthetic' } });
    audit = new AuditService(db, context, request);
    const residual = new PiiResidualErasureService(db, context, request, audit, new EmailConnectorAccessService(db), {} as RfqsService, {} as InboxService);
    service = new PiiFileErasureService(db, residual, audit);
  });
  afterAll(async () => {
    // The upload root lives under cwd (native readers resolve relative paths against it), so it is
    // removed even when metadata cleanup fails; otherwise every failed run leaves a directory behind.
    try {
    if (base) {
      // Only this suite's generated tenants. Clear owned metadata before removing
      // its upload root so later collision checks do not encounter stale aliases.
      await base.wikiDocument.deleteMany({ where: { tenantId: { in: ownedTenantIds } } });
      await base.$transaction(async tx => {
        const generic = await tx.attachment.findMany({ where: { tenantId: { in: ownedTenantIds } } });
        const activity = await tx.crmActivityAttachment.findMany({ where: { activity: { tenantId: { in: ownedTenantIds } } } });
        const rows = [...generic.map(row => ({ ...row, store: 'generic' })), ...activity.map(row => ({ ...row, store: 'activity' }))]
          .sort((a, b) => Number(Boolean(b.piiErasureOperationId)) - Number(Boolean(a.piiErasureOperationId)));
        for (const row of rows) {
          await tx.$executeRaw`SELECT set_config('toplegen.pii_file_operation', ${row.piiErasureOperationId ?? ''}, true)`;
          if (row.store === 'generic') await tx.attachment.delete({ where: { id: row.id } });
          else await tx.crmActivityAttachment.delete({ where: { id: row.id } });
        }
      }, { timeout: 60_000 });
    }
    } finally {
    await base?.$disconnect();
    if (previousRoot === undefined) delete process.env.UPLOADS_DIR; else process.env.UPLOADS_DIR = previousRoot;
    if (root && path.dirname(root) === process.cwd() && path.basename(root).startsWith('bug158-file-coverage-')) fs.rmSync(root, { recursive: true, force: true });
    }
  });
  const fixture = async (store: 'attachments' | 'crm_activity_attachments', entityType = 'activity') => {
    const parent = await base.crmActivity.create({ data: { tenantId, companyId, title: 'Synthetic', body: 'Keep record', type: 'note', date: new Date(), createdBy: 'Synthetic' } });
    const id = randomUUID(), storagePath = path.join(root, id); fs.writeFileSync(storagePath, 'synthetic bytes');
    if (store === 'attachments') {
      await base.attachment.create({ data: { id, tenantId, entityType, entityId: parent.id, fileName: 'synthetic.txt', fileSize: 15, mimeType: 'text/plain', uploadedBy: 'synthetic', uploadedByUserId: userId, storageKey: storagePath } });
      await base.tenant.update({ where: { id: tenantId }, data: { storageUsedBytes: { increment: 15n } } });
    } else await base.crmActivityAttachment.create({ data: { id, activityId: parent.id, fileName: 'synthetic.txt', fileSize: 15, mimeType: 'text/plain', storagePath, uploadedBy: 'synthetic' } });
    return { id, store, parent, storagePath };
  };
  const preview = (file: { id: string; store: string }) => run(() => service.preview(jobId, { idempotencyKey: randomUUID(), files: [{ id: file.id, store: file.store, subjectConfirmed: true, notEvidence: true }] }, actor));
  const confirm = (p: { operationId: string; previewDigest: string }) => run(() => service.confirm(jobId, p.operationId, { previewDigest: p.previewDigest }, actor));

  it.each(['registration-first', 'erasure-first'] as const)('native Wiki vs erasure: %s', async order => {
    let release!: () => void, entered!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const waiting = new Promise<void>(resolve => { entered = resolve; });
    const wikiDb = new Proxy(db, { get(target, key) {
      if (key === '$transaction') return async (work: (tx: Prisma.TransactionClient) => Promise<unknown>, options?: { maxWait?: number; timeout?: number }) => { entered(); await barrier; return target.$transaction(work, options); };
      const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
    } });
    const wiki = new WikiService(wikiDb, context, new StorageQuotaService(db, context, {} as AlertsService));
    let identity = '';
    const originalOpen = fs.openSync;
    const observer = jest.spyOn(fileSystem, 'openSync').mockImplementation((...args: Parameters<typeof fs.openSync>) => {
      const fd = originalOpen(...args);
      if (typeof args[0] === 'string' && args[0].startsWith(path.join(root, 'wiki')) && args[1] === 'wx') identity = args[0];
      return fd;
    });
    const upload = run(() => wiki.uploadDocument('en', { originalname: `${order}.txt`, mimetype: 'text/plain', buffer: Buffer.from('synthetic bytes'), size: 15 } as Express.Multer.File, 'synthetic'));
    const outcome = upload.then(value => ({ value, error: null }), error => ({ value: null, error }));
    try {
      await waiting;
      expect(identity).not.toBe('');
      // Synthetic legacy metadata shares the native, already-written bytes;
      // no caller-controlled path is passed to the erasure endpoint.
      const file = await fixture('attachments');
      await base.attachment.update({ where: { id: file.id }, data: { storageKey: identity } });
      const p = await preview(file);
      expect(p.results[0]?.state).toBe('selected');
      if (order === 'registration-first') {
        release(); expect((await outcome).error).toBeNull();
        const receipt = await confirm(p);
        expect(receipt.results[0]?.state).toBe('preserved');
        expect(fs.readFileSync(identity).toString()).toBe('synthetic bytes');
        expect(await base.piiAnonymizationLog.count({ where: { entityId: file.id } })).toBe(0);
        await base.wikiDocument.deleteMany({ where: { tenantId, storagePath: identity } });
      } else {
        const receipt = await confirm(p);
        expect(receipt.results[0]?.state).toBe('deleted');
        expect(fs.existsSync(identity)).toBe(false);
        release(); expect((await outcome).error).toBeTruthy();
        expect(await base.wikiDocument.count({ where: { tenantId, storagePath: identity } })).toBe(0);
        expect(await base.piiAnonymizationLog.count({ where: { entityId: file.id } })).toBe(1);
      }
    } finally { observer.mockRestore(); release(); await outcome; }
  }, 15000);
  it('keyed native upload reserves then becomes ready and repairs missing bytes without another quota effect', async () => {
    const parent = await base.crmActivity.create({ data: { tenantId, companyId, title: 'Synthetic keyed', body: 'Synthetic', type: 'note', date: new Date(), createdBy: 'Synthetic' } });
    const attachments = new AttachmentsService(db, audit, context, new StorageQuotaService(db, context, {} as AlertsService));
    const bytes = Buffer.from('synthetic bytes');
    const operation = { keyHash: createHash('sha256').update(randomUUID()).digest('hex'), requestHash: createHash('sha256').update(randomUUID()).digest('hex'), contentHash: createHash('sha256').update(bytes).digest('hex') };
    const upload = { originalname: 'synthetic.txt', mimetype: 'text/plain', size: bytes.length, buffer: bytes } as Express.Multer.File;
    const input = { entityType: 'activity' as const, entityId: parent.id };
    const first = await run(() => attachments.uploadBinary(input, upload, actor, operation));
    const record = await base.attachment.findUniqueOrThrow({ where: { id: first.id } });
    expect(record.uploadState).toBe('ready'); expect(record.uploadLeaseToken).toBeNull();
    const quota = (await base.tenant.findUniqueOrThrow({ where: { id: tenantId } })).storageUsedBytes;
    if (!record.storageKey) throw new Error('Native stored path required');
    fs.unlinkSync(record.storageKey);
    const replay = await run(() => attachments.uploadBinary(input, upload, actor, operation));
    expect(replay.id).toBe(first.id); expect(fs.readFileSync(record.storageKey)).toEqual(bytes);
    expect((await base.tenant.findUniqueOrThrow({ where: { id: tenantId } })).storageUsedBytes).toBe(quota);
    expect(await base.attachment.count({ where: { tenantId, operationKeyHash: operation.keyHash } })).toBe(1);
  });

  it('real row-lock wait consumes one deadline and never unlinks later', async () => {
    const file = await fixture('attachments'), p = await preview(file);
    const fault = jest.spyOn(storage, 'unlinkErasureFile').mockImplementationOnce(() => { throw Error('Synthetic pending'); });
    try { expect((await confirm(p)).state).toBe('files_pending'); } finally { fault.mockRestore(); }
    let release!: () => void, acquired!: () => void;
    const held = new Promise<void>(resolve => { acquired = resolve; }), barrier = new Promise<void>(resolve => { release = resolve; });
    const locker = base.$transaction(async tx => { await tx.$queryRaw`SELECT id FROM pii_residual_operations WHERE id = ${p.operationId}::uuid FOR UPDATE`; acquired(); await barrier; }, { timeout: 12000 });
    await held; const start = performance.now();
    try {
      await expect(run(() => service.retry(jobId, p.operationId, actor))).rejects.toThrow();
      expect(performance.now() - start).toBeLessThan(6500);
      expect(fs.existsSync(file.storagePath)).toBe(true);
    } finally { release(); await locker; }
    expect(fs.existsSync(file.storagePath)).toBe(true);
    expect(await base.piiAnonymizationLog.count({ where: { entityId: file.id } })).toBe(0);
    expect((await run(() => service.retry(jobId, p.operationId, actor))).state).toBe('completed_with_exceptions');
  }, 15000);
});
