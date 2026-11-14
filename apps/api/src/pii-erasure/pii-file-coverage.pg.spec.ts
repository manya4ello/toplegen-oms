import { randomUUID } from 'node:crypto';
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

// 2026-10-20: Windows without Developer Mode cannot create 'dir' symlinks (EPERM). A junction is the
// unprivileged Windows directory link: Node reports it as a symbolic link and realpath resolves it, so
// the same alias is exercised. Linux ignores the type argument and creates the same symlink as before.
const directoryLinkType = process.platform === 'win32' ? 'junction' : 'dir';
const suite = process.env.BUG158_RESIDUAL_PG_TESTS === 'true' ? describe : describe.skip;
const fileSystem = jest.requireActual<typeof import('node:fs')>('node:fs');
suite('local file erasure: path aliases, shared deadline, crash recovery and storage lock', () => {
  const tenantId = randomUUID(), userId = randomUUID(), jobId = randomUUID(), companyId = randomUUID();
  const ownedTenantIds = [tenantId];
  const actor: AuthUser = { id: userId, tenantId, login: 'synthetic', displayName: 'Synthetic', roles: ['system_admin'], permissions: ['compliance.manage', 'companies.read', 'companies.write'] };
  const context = new TenantContextService(), request = new RequestContextService();
  const run = <T>(work: () => T) => context.run(tenantId, () => request.run({ requestId: randomUUID(), auth: { source: 'session', actorUserId: userId, sessionId: randomUUID(), authorizationEpoch: 1 } }, work));
  let base: PrismaService, db: PrismaService, audit: AuditService, service: PiiFileErasureService, root: string;
  const previousRoot = process.env.UPLOADS_DIR;
  beforeAll(async () => {
    if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true' || process.env.TENANT_GUARD_GLOBAL !== 'true') throw new Error('Isolated guarded PostgreSQL required');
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
  // Every operation has one 5s budget, kept by two clocks: the service's own Date.now deadline
  // and Prisma's real-time transaction timer. Rescanning every stored reference took 3.3-5.1s on
  // a busy host, so cases about what happens inside the budget failed or passed by host speed.
  // They run with Date.now frozen (a case advances it to expire the deadline) and the real timer
  // lifted; only the clock the test controls can end the budget.
  const unhurried = async <T>(work: (clock: { advance(ms: number): void }) => Promise<T>) => {
    let now = Date.now();
    const frozen = jest.spyOn(Date, 'now').mockImplementation(() => now);
    const transaction = base.$transaction.bind(base) as (...args: unknown[]) => unknown;
    const lifted = jest.spyOn(base, '$transaction').mockImplementation(((body: unknown, options?: object) =>
      typeof body === 'function' ? transaction(body, { ...options, maxWait: 120_000, timeout: 120_000 }) : transaction(body, options)) as never);
    try { return await work({ advance: ms => { now += ms; } }); } finally { lifted.mockRestore(); frozen.mockRestore(); }
  };

  const wikiAlias = async (identity: string, foreign = false) => {
    const aliasTenant = foreign ? randomUUID() : tenantId;
    if (foreign) {
      ownedTenantIds.push(aliasTenant);
      await base.tenant.create({ data: { id: aliasTenant, slug: `wiki-${aliasTenant}`, name: 'Synthetic foreign', isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    }
    const collection = await base.wikiCollection.upsert({ where: { tenantId_locale: { tenantId: aliasTenant, locale: 'en' } }, create: { tenantId: aliasTenant, locale: 'en' }, update: {} });
    return base.wikiDocument.create({ data: { tenantId: aliasTenant, collectionId: collection.id, locale: 'en', fileName: 'protected.txt', fileSize: 15, mimeType: 'text/plain', uploadedBy: 'synthetic', storagePath: identity } });
  };

  it('erases native cwd-relative bytes once, pins the path and releases quota once', async () => {
    const file = await fixture('attachments');
    const relative = path.relative(process.cwd(), file.storagePath);
    expect(relative.startsWith('..')).toBe(false);
    await base.attachment.update({ where: { id: file.id }, data: { storageKey: relative } });
    const before = (await base.tenant.findUniqueOrThrow({ where: { id: tenantId } })).storageUsedBytes;
    const p = await preview(file);
    const saved = await base.piiResidualOperation.findUniqueOrThrow({ where: { id: p.operationId } });
    expect(JSON.stringify(saved.sourcesJson)).toContain(file.storagePath.replace(/\\/g, '\\\\'));
    expect((await confirm(p)).state).toBe('completed_with_exceptions');
    expect(fs.existsSync(file.storagePath)).toBe(false);
    await run(() => service.retry(jobId, p.operationId, actor));
    expect((await base.tenant.findUniqueOrThrow({ where: { id: tenantId } })).storageUsedBytes).toBe(before - 15n);
    expect(await base.piiAnonymizationLog.count({ where: { tenantId, entityId: file.id } })).toBe(1);
  });

  it('scans beyond ten thousand valid references and protects a later Wiki alias', async () => {
    const file = await fixture('attachments');
    const unrelated = path.join(root, 'unrelated'); fs.writeFileSync(unrelated, 'unrelated');
    const ids: string[] = [];
    try {
      for (let start = 0; start < 10001; start += 500) {
        const rows = Array.from({ length: Math.min(500, 10001 - start) }, () => ({ id: randomUUID(), tenantId, entityType: 'company', entityId: companyId, fileName: 'other', fileSize: 9, uploadedBy: 'synthetic', uploadedByUserId: userId, storageKey: unrelated }));
        ids.push(...rows.map(row => row.id)); await base.attachment.createMany({ data: rows });
      }
      expect(JSON.stringify((await unhurried(() => preview(file))).results)).toContain('selected');
      const alias = await wikiAlias(file.storagePath, true);
      const p = await unhurried(() => preview(file));
      expect(JSON.stringify(p.results)).toContain('shared_or_ambiguous_storage');
      expect(JSON.stringify(p)).not.toContain(alias.id);
      await unhurried(() => confirm(p));
      expect(fs.existsSync(file.storagePath)).toBe(true);
      await base.wikiDocument.delete({ where: { id: alias.id } });
    } finally { await base.attachment.deleteMany({ where: { id: { in: ids }, tenantId } }); }
    // Jest limit, not a product budget: 10,001 inserts plus three full scans, now unhurried, so the
    // scan speed of the host sets the time (120s was reached with half the cores busy). A body
    // abandoned at the limit keeps running with its 10,001 rows and later cases fail in cascade.
  }, 300_000);

  it.each(['same', 'parent-symlink', 'hardlink'] as const)('protects foreign Wiki %s aliases without disclosure', async kind => {
    const file = await fixture('attachments');
    let identity = file.storagePath;
    if (kind === 'parent-symlink') {
      const aliasDir = path.join(root, randomUUID()); fs.symlinkSync(root, aliasDir, directoryLinkType);
      identity = path.join(aliasDir, path.basename(file.storagePath));
    } else if (kind === 'hardlink') { identity = path.join(root, randomUUID()); fs.linkSync(file.storagePath, identity); }
    const alias = await wikiAlias(identity, true);
    try {
      const p = await preview(file);
      expect(JSON.stringify(p.results)).toContain('preserved');
      expect(JSON.stringify(p)).not.toContain(alias.id);
      await confirm(p); expect(fs.existsSync(file.storagePath)).toBe(true);
      expect(await base.piiAnonymizationLog.count({ where: { entityId: file.id } })).toBe(0);
    } finally { await base.wikiDocument.delete({ where: { id: alias.id } }); }
  });

  it('preserves newly shared files before intent, but retains file-local intent after unlink uncertainty', async () => {
    const file = await fixture('attachments'), p = await preview(file);
    const alias = await wikiAlias(file.storagePath);
    const result = await confirm(p);
    expect(JSON.stringify(result.results)).toContain('preserved');
    expect((await base.attachment.findUniqueOrThrow({ where: { id: file.id } })).piiErasureOperationId).toBeNull();
    await base.wikiDocument.delete({ where: { id: alias.id } });

    const p2 = await preview(file), original = audit.recordEventDurably.bind(audit);
    const fault = jest.spyOn(audit, 'recordEventDurably').mockImplementation(async (...args) => {
      if (args[0].action === 'pii_erasure.file_deleted') throw new Error('synthetic failed receipt');
      return original(...args);
    });
    try { expect((await confirm(p2)).state).toBe('files_pending'); } finally { fault.mockRestore(); }
    expect(fs.existsSync(file.storagePath)).toBe(false);
    // Registration between attempts succeeds. Its new reference, including to
    // the missing leaf, prevents a false completed receipt on recovery.
    const postCrash = await wikiAlias(file.storagePath);
    expect((await run(() => service.retry(jobId, p2.operationId, actor))).state).toBe('files_pending');
    expect(await base.piiAnonymizationLog.count({ where: { entityId: file.id } })).toBe(0);
    await base.wikiDocument.delete({ where: { id: postCrash.id } });
    expect((await run(() => service.retry(jobId, p2.operationId, actor))).state).toBe('completed_with_exceptions');
  });

  it('shares one deadline across fifty files and leaves unstarted effects pending', async () => {
    const files = [];
    for (let i = 0; i < 50; i++) files.push(await fixture('attachments'));
    const p = await unhurried(() => run(() => service.preview(jobId, { idempotencyKey: randomUUID(), files: files.map(file => ({ id: file.id, store: file.store, subjectConfirmed: true, notEvidence: true })) }, actor)));
    // Each unlink spends `cost` of the frozen clock, so the budget ends after a known number of files.
    const originalUnlink = storage.unlinkErasureFile;
    const spend = (clock: { advance(ms: number): void }, cost: number) =>
      jest.spyOn(storage, 'unlinkErasureFile').mockImplementation((...args) => { originalUnlink(...args); clock.advance(cost); });
    await unhurried(async clock => {
      const unlink = spend(clock, 5001);
      try {
        expect((await confirm(p)).state).toBe('files_pending');
        expect(files.filter(file => !fs.existsSync(file.storagePath))).toHaveLength(1);
        // Deadline expired immediately after unlink: no later receipt/quota write
        // is started. Durable pending intent honestly covers that unknown effect.
        expect(await base.piiAnonymizationLog.count({ where: { entityId: { in: files.map(file => file.id) } } })).toBe(0);
      } finally { unlink.mockRestore(); }
    });
    // Each retry is one explicit operator request with its own five-second budget. The service must
    // not run a hidden completion loop: a request that runs out of budget finishes part of the
    // files, and every request must still make progress. Twenty unlinks of 251ms use one budget,
    // so the 49 remaining files take three requests: each request rescans every stored reference.
    // Files the service refuses to erase are reported with their reason.
    let deleted = 0;
    let state = 'files_pending';
    let notDeleted: Array<{ state: string; reason?: string }> = [];
    let attempts = 0;
    for (let attempt = 1; attempt <= files.length; attempt++) {
      attempts = attempt;
      const receipt = await unhurried(async clock => {
        const unlink = spend(clock, 251);
        try { return await run(() => service.retry(jobId, p.operationId, actor)); } finally { unlink.mockRestore(); }
      });
      state = receipt.state;
      const results = receipt.results as Array<{ state: string; reason?: string }>;
      notDeleted = results.filter(item => item.state !== 'deleted').map(({ state: s, reason }) => ({ state: s, reason }));
      const completed = results.filter(item => item.state === 'deleted').length;
      expect({ attempt, progressed: completed > deleted }).toEqual({ attempt, progressed: true });
      deleted = completed;
      if (state === 'completed_with_exceptions') break;
    }
    expect(attempts).toBeGreaterThan(1);
    expect(state).toBe('completed_with_exceptions');
    expect({ deleted, notDeleted }).toEqual({ deleted: 50, notDeleted: [] });
    expect(await base.piiAnonymizationLog.count({ where: { entityId: { in: files.map(file => file.id) } } })).toBe(50);
    expect(files.every(file => !fs.existsSync(file.storagePath))).toBe(true);
    // Jest limit, not a product budget: 50 fixtures plus preview, confirm and three retries.
  }, 300_000);

  it('keeps unrelated uploads available while a permanent file error leaves an intent pending', async () => {
    const file = await fixture('attachments'), p = await preview(file);
    const fault = jest.spyOn(storage, 'unlinkErasureFile').mockImplementationOnce(() => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); });
    try { expect((await confirm(p)).state).toBe('files_pending'); } finally { fault.mockRestore(); }
    const other = await fixture('attachments');
    await base.attachment.update({ where: { id: other.id }, data: { notes: 'Metadata edits still work' } });
    const companies = new CompaniesService(db, audit, context);
    const upload = await run(() => companies.uploadActivityAttachment(companyId, other.parent.id, { originalname: 'synthetic.txt', mimetype: 'text/plain', buffer: Buffer.from('synthetic bytes'), size: 15 } as Express.Multer.File, actor));
    expect(upload.id).toBeTruthy();
    const originalBytes = fs.readFileSync(file.storagePath);
    fs.writeFileSync(file.storagePath, Buffer.alloc(originalBytes.length, 'x'));
    expect((await run(() => service.retry(jobId, p.operationId, actor))).state).toBe('files_pending');
    expect(fs.readFileSync(file.storagePath)).not.toEqual(originalBytes);
    fs.writeFileSync(file.storagePath, originalBytes);
    expect((await run(() => service.retry(jobId, p.operationId, actor))).state).toBe('completed_with_exceptions');
  });
  it.each(['intent', 'unlink'] as const)('recovers a cwd-relative intent after actual process death at %s', async checkpoint => {
    const file = await fixture('attachments');
    await base.attachment.update({ where: { id: file.id }, data: { storageKey: path.relative(process.cwd(), file.storagePath) } });
    const p = await preview(file), before = (await base.tenant.findUniqueOrThrow({ where: { id: tenantId } })).storageUsedBytes;
    const child = `
      const {PrismaService}=require('./dist/database/prisma.service');
      const {wrapPrismaServiceWithTenantGuard}=require('./dist/database/tenant-guard.proxy');
      const {TenantContextService}=require('./dist/common/tenant-context.service');
      const {RequestContextService}=require('./dist/common/request-context.service');
      const {AuditService}=require('./dist/users/audit.service');
      const {EmailConnectorAccessService}=require('./dist/email/email-connector-access.service');
      const {PiiResidualErasureService}=require('./dist/pii-erasure/pii-residual-erasure.service');
      const {PiiFileErasureService}=require('./dist/pii-erasure/pii-file-erasure.service');
      const storage=require('./dist/pii-erasure/pii-file-storage');
      const p=JSON.parse(process.env.SYNTHETIC_PROOF_INPUT);
      (async()=>{const c=new TenantContextService(),r=new RequestContextService(),base=new PrismaService(c);await base.connectIfConfigured();const db=wrapPrismaServiceWithTenantGuard(base),a=new AuditService(db,c,r);
      const unlink=storage.unlinkErasureFile;storage.unlinkErasureFile=(...args)=>{if(p.checkpoint==='intent')process.exit(81);unlink(...args);process.exit(81);};
      const residual=new PiiResidualErasureService(db,c,r,a,new EmailConnectorAccessService(db),{},{}),s=new PiiFileErasureService(db,residual,a);
      await c.run(p.tenantId,()=>r.run({requestId:'synthetic',auth:{source:'session',actorUserId:p.actor.id}},()=>s.confirm(p.jobId,p.operationId,{previewDigest:p.previewDigest},p.actor)));throw Error('Checkpoint not reached');})().catch(e=>{console.error(e.message);process.exitCode=1;});
    `;
    try {
      await promisify(execFile)(process.execPath, ['-e', child], { cwd: process.cwd(), env: { ...process.env, SYNTHETIC_PROOF_INPUT: JSON.stringify({ tenantId, actor, jobId, operationId: p.operationId, previewDigest: p.previewDigest, checkpoint }) }, timeout: 90_000 });
      throw new Error('Child did not crash');
    } catch (error) { expect({ code: (error as { code: unknown }).code, stderr: (error as { stderr?: unknown }).stderr }).toMatchObject({ code: 81 }); }
    expect(fs.existsSync(file.storagePath)).toBe(checkpoint === 'intent');
    const unrelated = await fixture('attachments'); // Released lock after process death.
    expect(unrelated.id).toBeTruthy();
    await expect(run(() => service.retry(jobId, p.operationId, { ...actor, roles: [], permissions: [] }))).rejects.toThrow();
    expect((await base.attachment.findUniqueOrThrow({ where: { id: file.id } })).piiErasureOperationId).toBe(p.operationId);
    expect((await run(() => service.retry(jobId, p.operationId, actor))).state).toBe('completed_with_exceptions');
    expect((await base.tenant.findUniqueOrThrow({ where: { id: tenantId } })).storageUsedBytes).toBe(before); // +15 unrelated, -15 erased.
    expect(await base.piiAnonymizationLog.count({ where: { entityId: file.id } })).toBe(1);
    expect(await base.authAuditEvent.count({ where: { tenantId, entityId: p.operationId, action: 'pii_erasure.file_deleted' } })).toBe(1);
    // The child loads the compiled API and connects before it crashes itself; on a busy host that
    // took longer than the former 20s. The child limit only catches a child that never crashes.
  }, 180_000);

  it('native Wiki upload revalidates bytes after waiting for the storage transaction', async () => {
    const wiki = new WikiService(db, context, new StorageQuotaService(db, context, {} as AlertsService));
    let unlock!: () => void, acquired!: () => void, written!: (value: string) => void;
    const released = new Promise<void>(resolve => { unlock = resolve; });
    const held = new Promise<void>(resolve => { acquired = resolve; });
    const wroteFile = new Promise<string>(resolve => { written = resolve; });
    const locker = base.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('pii-file-storage-identities', 0))`;
      acquired(); await released;
    }, { timeout: 10000 });
    await held;
    const originalOpen = fs.openSync;
    const observer = jest.spyOn(fileSystem, 'openSync').mockImplementation((...args: Parameters<typeof fs.openSync>) => {
      const fd = originalOpen(...args);
      if (typeof args[0] === 'string' && args[0].startsWith(path.join(root, 'wiki')) && args[1] === 'wx') written(args[0]);
      return fd;
    });
    const upload = run(() => wiki.uploadDocument('en', { originalname: 'new.txt', mimetype: 'text/plain', buffer: Buffer.from('synthetic bytes'), size: 15 } as Express.Multer.File, 'synthetic'));
    // Capture rejection immediately so the intentionally failed operation never
    // becomes an unhandled promise while the test coordinates the lock.
    const outcome = upload.then(value => ({ value, error: null }), error => ({ value: null, error }));
    try {
      const identity = await wroteFile;
      fs.unlinkSync(identity); // File effect of the transaction holding the lock.
      unlock(); await locker;
      expect((await outcome).error).toBeTruthy();
      expect(await base.wikiDocument.count({ where: { tenantId, storagePath: identity } })).toBe(0);
      expect(fs.existsSync(identity)).toBe(false);
    } finally { observer.mockRestore(); unlock(); await locker; }
    const success = await run(() => wiki.uploadDocument('en', { originalname: 'new.txt', mimetype: 'text/plain', buffer: Buffer.from('synthetic bytes'), size: 15 } as Express.Multer.File, 'synthetic'));
    expect(success.id).toBeTruthy();
  }, 15000);

  it.each(['attachments', 'crm_activity_attachments', 'wiki_documents'] as const)('direct SQL %s identity registration waits only for an active storage transaction', async store => {
    const other = await fixture('attachments');
    const activity = await fixture('crm_activity_attachments');
    const wiki = await wikiAlias(other.storagePath);
    let unlock!: () => void, acquired!: () => void;
    const release = new Promise<void>(resolve => { unlock = resolve; });
    const held = new Promise<void>(resolve => { acquired = resolve; });
    const locker = base.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('pii-file-storage-identities', 0))`;
      acquired(); await release;
    }, { timeout: 10000 });
    await held;
    let finished = false;
    const write = store === 'attachments'
      ? base.$executeRaw`UPDATE attachments SET "storageKey" = ${activity.storagePath} WHERE id = ${other.id}::uuid`
      : store === 'crm_activity_attachments'
        ? base.$executeRaw`UPDATE crm_activity_attachments SET "storagePath" = ${other.storagePath} WHERE id = ${activity.id}::uuid`
        : base.$executeRaw`UPDATE wiki_documents SET "storagePath" = ${activity.storagePath} WHERE id = ${wiki.id}::uuid`;
    const pending = write.then(value => { finished = true; return value; });
    try {
      // Observe real PostgreSQL waiting state rather than infer it from a timer.
      let waiting = false;
      for (let i = 0; i < 100; i++) {
        const rows = await base.$queryRaw<Array<{ waiting: boolean }>>`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event='advisory' AND pid<>pg_backend_pid()) AS waiting`;
        if (rows[0].waiting) { waiting = true; break; }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(waiting).toBe(true); expect(finished).toBe(false);
    } finally { unlock(); await locker; }
    expect(await pending).toBe(1);
    await base.wikiDocument.delete({ where: { id: wiki.id } });
  });
});
