import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PrismaService } from '../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { AuthService } from '../auth/auth.service';
import type { AuthUser } from '../auth/auth.types';
import { AuditService } from '../users/audit.service';
import { EmailConnectorAccessService } from '../email/email-connector-access.service';
import { WikiService } from '../wiki/wiki.service';
import { StorageQuotaService } from '../storage-quota/storage-quota.service';
import { PiiResidualErasureService } from './pii-residual-erasure.service';
import { PiiFileErasureService } from './pii-file-erasure.service';
import { PiiResidualErasureController } from './pii-residual-erasure.controller';
import * as storage from './pii-file-storage';

// 2026-10-20: Windows without Developer Mode cannot create 'dir' symlinks (EPERM). A junction is the
// unprivileged Windows directory link: Node reports it as a symbolic link and realpath resolves it, so
// the same alias is exercised. Linux ignores the type argument and creates the same symlink as before.
const directoryLinkType = process.platform === 'win32' ? 'junction' : 'dir';
const suite = process.env.BUG158_FILE_MODELS_PG_TESTS === 'true' ? describe : describe.skip;
suite('erasure of Wiki, RFQ, quotation and intake files on PostgreSQL and the real filesystem', () => {
  const tenantId = randomUUID(), otherTenant = randomUUID(), companyId = randomUUID();
  const context = new TenantContextService(), requests = new RequestContextService();
  let base: PrismaService, db: PrismaService, service: PiiFileErasureService, wiki: WikiService, controller: PiiResidualErasureController;
  let actor: AuthUser, jobId: string, root: string;
  const previousRoot = process.env.UPLOADS_DIR;
  const run = <T>(fn: () => T, who = actor) => context.run(who.tenantId, () => requests.run({ requestId: randomUUID(), auth: { source: 'session', actorUserId: who.id, sessionId: randomUUID(), authorizationEpoch: 0 } }, fn));
  const upload = (name: string, text = 'synthetic bytes') => ({ originalname: name, mimetype: 'text/plain', buffer: Buffer.from(text), size: Buffer.byteLength(text) }) as Express.Multer.File;
  beforeAll(async () => {
    if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true' || process.env.TENANT_GUARD_GLOBAL !== 'true') throw new Error('Isolated guarded PostgreSQL required');
    root = fs.mkdtempSync(path.join(process.cwd(), 'bug158-u13-')); process.env.UPLOADS_DIR = root;
    base = new PrismaService(context); await base.connectIfConfigured(); db = wrapPrismaServiceWithTenantGuard(base);
    for (const id of [tenantId, otherTenant]) await base.tenant.create({ data: { id, slug: `u13-${id}`, name: 'Synthetic', isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    await base.crmCompany.create({ data: { id: companyId, tenantId, displayName: 'Synthetic', legalName: 'Synthetic' } });
    const operator = await base.authUser.create({ data: { tenantId, login: randomUUID(), email: `${randomUUID()}@example.test`, displayName: 'Synthetic', rolesJson: ['system_admin'] } });
    const audit = new AuditService(db, context, requests), auth = new AuthService(db, audit, {} as never, context, {} as never, {} as never);
    actor = auth.identityActorFromRecord(operator);
    jobId = (await base.dataErasureJob.create({ data: { tenantId, targetUserId: actor.id, targetEmail: operator.email!, requestedBy: 'synthetic', status: 'completed' } })).id;
    const residual = new PiiResidualErasureService(db, context, requests, audit, new EmailConnectorAccessService(db), {} as never, {} as never, undefined, undefined, undefined, undefined, auth);
    service = new PiiFileErasureService(db, residual, audit); controller = new PiiResidualErasureController(residual, service);
    wiki = new WikiService(db, context, new StorageQuotaService(db, context, {} as never));
  });
  afterAll(async () => {
    // The upload root lives under cwd (native readers resolve relative paths against it), so it is
    // removed even when metadata cleanup fails; otherwise every failed run leaves a directory behind.
    try {
    if (base) await base.$transaction(async tx => {
      // Only this suite's tenants and synthetic rows, including pending intents.
      for (const row of await tx.wikiDocument.findMany({ where: { tenantId: { in: [tenantId, otherTenant] } } })) {
        await tx.$executeRaw`SELECT set_config('toplegen.pii_file_operation', ${row.piiErasureOperationId ?? ''}, true)`;
        await tx.wikiDocument.delete({ where: { id: row.id } });
      }
      for (const row of await tx.attachment.findMany({ where: { tenantId: { in: [tenantId, otherTenant] } }, orderBy: { piiErasureOperationId: 'asc' } })) {
        await tx.$executeRaw`SELECT set_config('toplegen.pii_file_operation', ${row.piiErasureOperationId ?? ''}, true)`;
        await tx.attachment.delete({ where: { id: row.id } });
      }
      await tx.crmActivityAttachment.deleteMany({ where: { activity: { tenantId } } });
    }, { timeout: 60_000 });
    } finally {
    await base?.$disconnect();
    if (previousRoot === undefined) delete process.env.UPLOADS_DIR; else process.env.UPLOADS_DIR = previousRoot;
    if (root && path.dirname(root) === process.cwd() && path.basename(root).startsWith('bug158-u13-')) fs.rmSync(root, { recursive: true, force: true });
    }
  });
  const preview = (id: string, store = 'wiki_documents') => run(() => controller.previewFiles(jobId, { kind: 'local_files/v2', idempotencyKey: randomUUID(), files: [{ id, store, subjectConfirmed: true, notEvidence: true }] }, actor));
  const confirm = (p: { operationId: string; previewDigest: string }) => run(() => controller.confirmFiles(jobId, p.operationId, { previewDigest: p.previewDigest }, actor));
  const quota = async () => (await base.tenant.findUniqueOrThrow({ where: { id: tenantId } })).storageUsedBytes;
  const document = async () => {
    const item = await run(() => wiki.uploadDocument('en', upload(`${randomUUID()}.txt`), 'synthetic'));
    return base.wikiDocument.findUniqueOrThrow({ where: { id: item.id } });
  };
  const activity = () => base.crmActivity.create({ data: { tenantId, companyId, title: 'Synthetic', body: 'Preserve', type: 'note', date: new Date(), createdBy: 'Synthetic' } });
  async function attachment(entityType: string, entityId: string, storageKey?: string | null, foreign = false) {
    const id = randomUUID();
    if (storageKey === undefined) { storageKey = path.join(root, id); fs.writeFileSync(storageKey, 'synthetic bytes'); }
    const row = await base.attachment.create({ data: { id, tenantId: foreign ? otherTenant : tenantId, entityType, entityId, fileName: 'synthetic.txt', fileSize: 15, mimeType: 'text/plain', uploadedBy: 'synthetic', uploadedByUserId: actor.id, storageKey } });
    await base.tenant.update({ where: { id: row.tenantId }, data: { storageUsedBytes: { increment: 15n } } }); return row;
  }
  async function quote() {
    return base.salesQuotation.create({ data: { tenantId, quotationNo: `U13-${randomUUID()}`, status: 'draft', currentRevisionNo: 1,
      requesterCompanyId: companyId, requesterCompanyName: 'Synthetic', responsibleUserName: 'Synthetic', currencyCode: 'USD', totalAmount: 'USD 0', validUntil: '2030-01-01',
      revisionsJson: [{ revisionId: randomUUID(), revisionNo: 1, status: 'draft' }], timelineJson: [] } });
  }

  it('HTTP facade selects Wiki bytes/text/name; quota, audit and replay are exact once', async () => {
    const row = await document(), other = await document(), before = await quota(), p = await preview(row.id);
    expect(JSON.stringify(p.results)).toContain('selected');
    const result = await confirm(p);
    expect(result.results).toEqual([{ store: 'wiki_documents', id: row.id, state: 'deleted' }]);
    expect(await confirm(p)).toEqual(result);
    expect(await run(() => controller.getFiles(jobId, p.operationId, actor))).toEqual(result);
    expect(fs.existsSync(row.storagePath!)).toBe(false);
    expect(await base.wikiDocument.findUnique({ where: { id: row.id } })).toBeNull();
    expect(await base.wikiDocument.findUnique({ where: { id: other.id } })).toEqual(other);
    expect(await quota()).toBe(before - 15n);
    expect(await base.piiAnonymizationLog.count({ where: { tenantId, entityId: row.id } })).toBe(1);
  });

  it.each(['lexical', 'symlink', 'hardlink'] as const)('preserves cross-tenant Attachment %s aliases without disclosure', async kind => {
    const row = await document(); let aliasPath = row.storagePath!;
    if (kind === 'symlink') { const dir = path.join(root, randomUUID()); fs.symlinkSync(path.dirname(aliasPath), dir, directoryLinkType); aliasPath = path.join(dir, path.basename(aliasPath)); }
    if (kind === 'hardlink') { aliasPath = path.join(root, randomUUID()); fs.linkSync(row.storagePath!, aliasPath); }
    const alias = await attachment('company', companyId, aliasPath, true), result = await confirm(await preview(row.id));
    expect(JSON.stringify(result)).toContain('shared_or_ambiguous_storage'); expect(JSON.stringify(result)).not.toContain(alias.id);
    expect(fs.readFileSync(row.storagePath!, 'utf8')).toBe('synthetic bytes');
    await base.attachment.delete({ where: { id: alias.id } });
    if (kind === 'hardlink') fs.unlinkSync(aliasPath);
  });

  it('pending Wiki blocks native delete, locale and replacement before byte/quota effects and hides reads', async () => {
    const row = await document(), p = await preview(row.id), before = await quota();
    const fault = jest.spyOn(storage, 'unlinkErasureFile').mockImplementationOnce(() => { throw new Error('synthetic EBUSY'); });
    try { expect((await confirm(p)).state).toBe('files_pending'); } finally { fault.mockRestore(); }
    await expect(run(() => wiki.deleteDocument(row.id))).rejects.toThrow('pending');
    await expect(run(() => wiki.deleteLocale('en'))).rejects.toThrow('pending');
    await expect(run(() => wiki.uploadDocument('en', upload(row.fileName), 'synthetic', row.relativePath!))).rejects.toThrow('pending');
    expect(fs.readFileSync(row.storagePath!, 'utf8')).toBe('synthetic bytes'); expect(await quota()).toBe(before);
    expect(await run(() => wiki.getDocumentFile(row.id))).toBeNull(); expect(await run(() => wiki.getDocumentContent(row.id))).toBeNull();
    expect((await run(() => wiki.search('synthetic'))).some(item => item.id === row.id)).toBe(false);
    expect((await run(() => wiki.listDocuments())).some(item => item.id === row.id)).toBe(false);
    await expect(base.wikiDocument.update({ where: { id: row.id }, data: { processingStatus: 'indexed' } })).rejects.toThrow();
    expect((await run(() => service.retry(jobId, p.operationId, actor))).state).toBe('completed_with_exceptions');
    expect(await quota()).toBe(before - 15n);
  });

  it('actual process death after Wiki unlink retains durable intent and never removes replacement bytes', async () => {
    const row = await document();
    await base.wikiDocument.update({ where: { id: row.id }, data: { storagePath: path.relative(process.cwd(), row.storagePath!) } });
    const p = await preview(row.id), before = await quota();
    const child = `
      const {PrismaService}=require('./dist/database/prisma.service');
      const {wrapPrismaServiceWithTenantGuard}=require('./dist/database/tenant-guard.proxy');
      const {TenantContextService}=require('./dist/common/tenant-context.service');
      const {RequestContextService}=require('./dist/common/request-context.service');
      const {AuditService}=require('./dist/users/audit.service');
      const {AuthService}=require('./dist/auth/auth.service');
      const {EmailConnectorAccessService}=require('./dist/email/email-connector-access.service');
      const {PiiResidualErasureService}=require('./dist/pii-erasure/pii-residual-erasure.service');
      const {PiiFileErasureService}=require('./dist/pii-erasure/pii-file-erasure.service');
      const storage=require('./dist/pii-erasure/pii-file-storage'),p=JSON.parse(process.env.SYNTHETIC_PROOF_INPUT);
      (async()=>{const c=new TenantContextService(),r=new RequestContextService(),b=new PrismaService(c);await b.connectIfConfigured();const db=wrapPrismaServiceWithTenantGuard(b),a=new AuditService(db,c,r),auth=new AuthService(db,a,{},c,{},{});
      const unlink=storage.unlinkErasureFile;storage.unlinkErasureFile=(...args)=>{unlink(...args);process.exit(81);};
      const residual=new PiiResidualErasureService(db,c,r,a,new EmailConnectorAccessService(db),{},{},undefined,undefined,undefined,undefined,auth),s=new PiiFileErasureService(db,residual,a);
      await c.run(p.tenantId,()=>r.run({requestId:'synthetic',auth:{source:'session',actorUserId:p.actor.id,authorizationEpoch:0}},()=>s.confirm(p.jobId,p.operationId,{previewDigest:p.previewDigest},p.actor)));throw Error('Checkpoint not reached');})().catch(e=>{console.error(e.message);process.exitCode=1;});`;
    await expect(promisify(execFile)(process.execPath, ['-e', child], { cwd: process.cwd(), env: { ...process.env, SYNTHETIC_PROOF_INPUT: JSON.stringify({ tenantId, actor, jobId, ...p }) }, timeout: 90_000 })).rejects.toMatchObject({ code: 81 });
    expect(fs.existsSync(row.storagePath!)).toBe(false);
    expect((await base.wikiDocument.findUniqueOrThrow({ where: { id: row.id } })).piiErasureOperationId).toBe(p.operationId);
    fs.writeFileSync(row.storagePath!, 'replacement data');
    expect((await run(() => service.retry(jobId, p.operationId, actor))).state).toBe('files_pending');
    expect(fs.readFileSync(row.storagePath!, 'utf8')).toBe('replacement data'); expect(await quota()).toBe(before);
    fs.unlinkSync(row.storagePath!);
    expect((await run(() => service.retry(jobId, p.operationId, actor))).state).toBe('completed_with_exceptions');
    expect(await quota()).toBe(before - 15n);
  }, 180_000); // the child loads the compiled API before it crashes itself; 20 s was not enough on a busy host

  it.each(['rfq', 'quotation', 'sales_intake_message'] as const)('deletes a selected draft %s file; pending intent protects parent transitions', async kind => {
    let id: string;
    if (kind === 'quotation') id = (await quote()).id;
    else if (kind === 'rfq') id = (await base.salesRfq.create({ data: { tenantId, rfqNo: randomUUID(), requesterCompanyId: companyId, requesterCompanyName: 'Synthetic', responsibleUserName: 'Synthetic', status: 'new', receivedAt: new Date() } })).id;
    else {
      const thread = await base.salesIntakeThread.create({ data: { tenantId, sourceType: 'manual', status: 'new', ownerUserId: actor.id } });
      id = (await base.salesIntakeMessage.create({ data: { threadId: thread.id, direction: 'draft', state: 'draft', bodyText: 'Synthetic', receivedAt: new Date() } })).id;
    }
    const row = await attachment(kind, id), p = await preview(row.id, 'attachments');
    expect(JSON.stringify(p.results)).toContain('selected');
    const fault = jest.spyOn(storage, 'unlinkErasureFile').mockImplementationOnce(() => { throw new Error('busy'); });
    try { expect((await confirm(p)).state).toBe('files_pending'); } finally { fault.mockRestore(); }
    const transition = kind === 'quotation' ? base.salesQuotation.update({ where: { id }, data: { status: 'sent' } })
      : kind === 'rfq' ? base.salesRfq.update({ where: { id }, data: { status: 'quoted' } }) : base.salesIntakeMessage.update({ where: { id }, data: { state: 'sent', sentAt: new Date() } });
    await expect(transition).rejects.toThrow();
    expect((await run(() => service.retry(jobId, p.operationId, actor))).state).toBe('completed_with_exceptions');
    expect(fs.existsSync(row.storageKey!)).toBe(false);
  });

  it('draft issuance between preview and confirm preserves bytes; sent parent is never selected', async () => {
    const q = await quote(), row = await attachment('quotation', q.id), p = await preview(row.id, 'attachments');
    await base.salesQuotation.update({ where: { id: q.id }, data: { documentStatusLegal: 'issued', documentIssuedAt: new Date() } });
    await expect(confirm(p)).rejects.toThrow('changed'); expect(fs.existsSync(row.storageKey!)).toBe(true);
    expect(JSON.stringify((await preview(row.id, 'attachments')).results)).toContain('operational_or_document_evidence');
  });

  it.each(['replacement', 'locale'] as const)('native %s DB rollback keeps old bytes, rows and quota intact', async operation => {
    const row = await document(), other = await document(), before = await quota();
    const failingDb = new Proxy(db, { get(target, key) {
      if (key === '$transaction') return (work: (tx: unknown) => Promise<unknown>) => target.$transaction(async tx => {
        await work(tx); throw new Error('synthetic failure before database commit');
      });
      return Reflect.get(target, key);
    } });
    const failingWiki = new WikiService(failingDb, context, new StorageQuotaService(db, context, {} as never));
    await expect(run(() => operation === 'locale' ? failingWiki.deleteLocale('en') : failingWiki.uploadDocument('en', upload(row.fileName, 'new synthetic bytes'), 'synthetic', row.relativePath!))).rejects.toThrow('synthetic failure');
    expect(fs.readFileSync(row.storagePath!, 'utf8')).toBe('synthetic bytes');
    expect(fs.readFileSync(other.storagePath!, 'utf8')).toBe('synthetic bytes');
    expect(await base.wikiDocument.findUnique({ where: { id: row.id } })).toEqual(row);
    expect(await quota()).toBe(before);
  });

  it('native locale deletion preserves unregistered files and shared foreign bytes', async () => {
    const name = `${randomUUID()}.txt`, item = await run(() => wiki.uploadDocument('zz', upload(name), 'synthetic'));
    const row = await base.wikiDocument.findUniqueOrThrow({ where: { id: item.id } });
    const unregistered = path.join(path.dirname(row.storagePath!), 'unregistered.txt'); fs.writeFileSync(unregistered, 'unregistered');
    const alias = await attachment('company', companyId, row.storagePath, true);
    expect(await run(() => wiki.deleteLocale('zz'))).toEqual({ ok: true, deletedCount: 1 });
    expect(fs.readFileSync(unregistered, 'utf8')).toBe('unregistered');
    expect(fs.readFileSync(row.storagePath!, 'utf8')).toBe('synthetic bytes');
    await base.attachment.delete({ where: { id: alias.id } });
  });

  it('metadata-only outcomes do not unlink or double refund; URL and unsafe path remain preserved', async () => {
    const parent = await activity(), row = await attachment('activity', parent.id, null);
    const crm = await base.crmActivityAttachment.create({ data: { activityId: parent.id, fileName: 'metadata.txt', fileSize: 15, mimeType: 'text/plain', storagePath: '', uploadedBy: 'synthetic' } });
    const before = await quota();
    const spy = jest.spyOn(storage, 'unlinkErasureFile');
    try {
      expect(JSON.stringify((await confirm(await preview(row.id, 'attachments'))).results)).toContain('metadata_deleted');
      expect(JSON.stringify((await confirm(await preview(crm.id, 'crm_activity_attachments'))).results)).toContain('metadata_deleted');
      expect(spy).not.toHaveBeenCalled(); expect(await quota()).toBe(before - 15n);
    } finally { spy.mockRestore(); }
    const remote = await attachment('activity', parent.id, 'https://example.test/private.txt');
    expect(JSON.stringify((await preview(remote.id, 'attachments')).results)).toContain('external_storage_preserved');
    await base.attachment.delete({ where: { id: remote.id } });
    const unsafe = await attachment('activity', parent.id, path.join(root, '..', 'not-owned'));
    expect(JSON.stringify((await preview(unsafe.id, 'attachments')).results)).toContain('preserved');
    await base.attachment.delete({ where: { id: unsafe.id } });
  });
});
