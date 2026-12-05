import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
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
import { AttachmentsService } from '../attachments/attachments.service';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// 2026-10-20: Windows without Developer Mode cannot create 'dir' symlinks (EPERM). A junction is the
// unprivileged Windows directory link: Node reports it as a symbolic link and realpath resolves it, so
// the same alias is exercised. Linux ignores the type argument and creates the same symlink as before.
const directoryLinkType = process.platform === 'win32' ? 'junction' : 'dir';
const suite = process.env.BUG158_RESIDUAL_PG_TESTS === 'true' ? describe : describe.skip;
suite('erasure of selected activity files: bytes, quota, aliases, fences and crash recovery', () => {
  const tenantId = randomUUID(), userId = randomUUID(), jobId = randomUUID(), companyId = randomUUID();
  const ownedTenantIds = [tenantId];
  const actor: AuthUser = { id: userId, tenantId, login: 'synthetic', displayName: 'Synthetic', roles: ['system_admin'], permissions: ['compliance.manage', 'companies.read', 'companies.write'] };
  const context = new TenantContextService(), request = new RequestContextService();
  const run = <T>(work: () => T) => context.run(tenantId, () => request.run({ requestId: randomUUID(), auth: { source: 'session', actorUserId: userId, sessionId: randomUUID(), authorizationEpoch: 1 } }, work));
  let base: PrismaService, db: PrismaService, audit: AuditService, service: PiiFileErasureService, root: string;
  const previousRoot = process.env.UPLOADS_DIR;
  beforeAll(async () => {
    if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true' || process.env.TENANT_GUARD_GLOBAL !== 'true') throw new Error('Isolated guarded PostgreSQL required');
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'bug158-files-')); process.env.UPLOADS_DIR = root;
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
    // The upload root is removed even when metadata cleanup fails.
    try {
    if (base) {
      // Only this suite's generated tenants. Clear owned metadata before removing
      // its upload root so later collision checks do not encounter stale aliases.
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
    if (root && path.dirname(root) === path.resolve(os.tmpdir()) && path.basename(root).startsWith('bug158-files-')) fs.rmSync(root, { recursive: true, force: true });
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

  it.each(['attachments', 'crm_activity_attachments'] as const)('removes only selected %s bytes and replays without duplicate logs', async store => {
    const file = await fixture(store), p = await preview(file);
    const result = await confirm(p);
    expect(result.state).toBe('completed_with_exceptions'); expect(fs.existsSync(file.storagePath)).toBe(false);
    expect(await confirm(p)).toEqual(result);
    expect(await base.piiAnonymizationLog.count({ where: { tenantId, entityId: file.id } })).toBe(1);
    expect((await base.crmActivity.findUniqueOrThrow({ where: { id: file.parent.id } })).body).toBe('Keep record');
  });
  it('preserves operational parents and rejects changed activity consent', async () => {
    const protectedFile = await fixture('attachments', 'quotation');
    expect(JSON.stringify((await confirm(await preview(protectedFile))).results)).toContain('preserved');
    expect(fs.existsSync(protectedFile.storagePath)).toBe(true);
    const file = await fixture('crm_activity_attachments'), p = await preview(file);
    await base.crmActivity.update({ where: { id: file.parent.id }, data: { title: 'Changed' } });
    await expect(confirm(p)).rejects.toThrow('changed'); expect(fs.existsSync(file.storagePath)).toBe(true);
  });
  it('keeps failed unlink pending and fences parent edits, reparenting and storage reuse until retry', async () => {
    const file = await fixture('attachments'), p = await preview(file);
    const fault = jest.spyOn(storage, 'unlinkErasureFile').mockImplementationOnce(() => { throw Object.assign(new Error('synthetic busy'), { code: 'EBUSY' }); });
    try { expect((await confirm(p)).state).toBe('files_pending'); } finally { fault.mockRestore(); }
    expect(fs.existsSync(file.storagePath)).toBe(true);
    await expect(base.crmActivity.update({ where: { id: file.parent.id }, data: { body: 'Changed' } })).rejects.toThrow();
    await expect(base.crmActivity.delete({ where: { id: file.parent.id } })).rejects.toThrow();
    await expect(base.attachment.update({ where: { id: file.id }, data: { entityType: 'company', entityId: companyId } })).rejects.toThrow();
    await expect(base.crmActivityAttachment.create({ data: { activityId: file.parent.id, fileName: 'copy', fileSize: 15, mimeType: 'text/plain', storagePath: file.storagePath, uploadedBy: 'synthetic' } })).rejects.toThrow();
    // Idle intents no longer globally block registration. A new alias must
    // instead be found by the next complete scan before any unlink.
    const alias = await base.attachment.create({ data: { tenantId, entityType: 'company', entityId: companyId, fileName: 'alias', fileSize: 15, uploadedBy: 'synthetic', uploadedByUserId: userId, storageKey: file.storagePath } });
    expect((await run(() => service.retry(jobId, p.operationId, actor))).state).toBe('files_pending');
    expect(fs.existsSync(file.storagePath)).toBe(true);
    await base.attachment.delete({ where: { id: alias.id } });
    const companies = new CompaniesService(db, audit, context);
    const uploadDir = path.join(root, 'activities', tenantId, file.parent.id);
    await expect(run(() => companies.uploadActivityAttachment(companyId, file.parent.id, { originalname: 'synthetic.txt', mimetype: 'text/plain', buffer: Buffer.from('synthetic bytes'), size: 15 } as Express.Multer.File, actor))).rejects.toThrow();
    expect(fs.existsSync(uploadDir)).toBe(false);
    expect((await run(() => service.retry(jobId, p.operationId, actor))).state).toBe('completed_with_exceptions');
    await base.crmActivity.update({ where: { id: file.parent.id }, data: { body: 'Allowed after completion' } });
  });
  it('preserves an existing path alias across stores instead of deleting shared bytes', async () => {
    const file = await fixture('attachments');
    fs.mkdirSync(path.join(root, 'sub'));
    await base.crmActivityAttachment.create({ data: { activityId: file.parent.id, fileName: 'alias', fileSize: 15, mimeType: 'text/plain', storagePath: `${root}/sub/../${path.basename(file.storagePath)}`, uploadedBy: 'synthetic' } });
    const p = await preview(file);
    expect(JSON.stringify(p.results)).toContain('shared_or_ambiguous_storage');
    expect((await confirm(p)).state).toBe('completed_with_exceptions');
    expect(fs.readFileSync(file.storagePath, 'utf8')).toBe('synthetic bytes');
    expect(await base.attachment.findUnique({ where: { id: file.id } })).not.toBeNull();
  });
  it('preserves bytes referenced by foreign metadata through an existing symlink directory', async () => {
    const file = await fixture('attachments'), foreignTenant = randomUUID();
    ownedTenantIds.push(foreignTenant);
    await base.tenant.create({ data: { id: foreignTenant, slug: `alias-${foreignTenant}`, name: 'Synthetic foreign', isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    const link = path.join(root, `directory-link-${randomUUID()}`);
    fs.symlinkSync(root, link, directoryLinkType);
    await base.attachment.create({ data: { tenantId: foreignTenant, entityType: 'company', entityId: randomUUID(), fileName: 'foreign-alias', fileSize: 15,
      uploadedBy: 'synthetic', uploadedByUserId: randomUUID(), storageKey: path.join(link, path.basename(file.storagePath)) } });
    const p = await preview(file);
    expect(JSON.stringify(p.results)).toContain('shared_or_ambiguous_storage');
    await confirm(p);
    expect(fs.readFileSync(file.storagePath, 'utf8')).toBe('synthetic bytes');
    expect(await base.attachment.findUnique({ where: { id: file.id } })).not.toBeNull();
  });
  it('recovers missing bytes only after durable intent when post-unlink audit fails', async () => {
    const file = await fixture('attachments'), p = await preview(file), original = audit.recordEventDurably.bind(audit);
    const fault = jest.spyOn(audit, 'recordEventDurably').mockImplementation(async (...args) => {
      if (args[0].action === 'pii_erasure.file_deleted') throw new Error('synthetic audit failure');
      return original(...args);
    });
    try { expect((await confirm(p)).state).toBe('files_pending'); } finally { fault.mockRestore(); }
    expect(fs.existsSync(file.storagePath)).toBe(false);
    expect(await base.attachment.findUnique({ where: { id: file.id } })).not.toBeNull();
    expect((await run(() => service.retry(jobId, p.operationId, actor))).state).toBe('completed_with_exceptions');
    expect(await base.attachment.findUnique({ where: { id: file.id } })).toBeNull();
    expect(await base.piiAnonymizationLog.count({ where: { tenantId, entityId: file.id } })).toBe(1);
  });
  it.each(['intent','unlink','receipt'])('recovers after the process dies at %s without duplicate quota or audit', async checkpoint => {
    const file=await fixture('attachments'),p=await preview(file);
    const before=(await base.tenant.findUniqueOrThrow({where:{id:tenantId}})).storageUsedBytes;
    const payload={tenantId,actor,jobId,operationId:p.operationId,previewDigest:p.previewDigest,checkpoint};
    const child=`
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
      const originalUnlink=storage.unlinkErasureFile;storage.unlinkErasureFile=(...args)=>{if(p.checkpoint==='intent')process.exit(81);originalUnlink(...args);if(p.checkpoint==='unlink')process.exit(81);};
      const originalAudit=a.recordEventDurably.bind(a);a.recordEventDurably=(...args)=>{if(p.checkpoint==='receipt'&&args[0].action==='pii_erasure.file_deleted')process.exit(81);return originalAudit(...args);};
      const residual=new PiiResidualErasureService(db,c,r,a,new EmailConnectorAccessService(db),{},{}),s=new PiiFileErasureService(db,residual,a);
      await c.run(p.tenantId,()=>r.run({requestId:'synthetic',auth:{source:'session',actorUserId:p.actor.id}},()=>s.confirm(p.jobId,p.operationId,{previewDigest:p.previewDigest},p.actor)));throw Error('Checkpoint not reached');})().catch(e=>{console.error(e.message);process.exitCode=1;});
    `;
    try {await promisify(execFile)(process.execPath,['-e',child],{cwd:process.cwd(),env:{...process.env,SYNTHETIC_PROOF_INPUT:JSON.stringify(payload)},timeout:90_000});throw Error('Child did not crash');}
    catch(error){expect({code:(error as {code:unknown}).code,stderr:(error as {stderr?:unknown}).stderr}).toMatchObject({code:81});}
    const pending=await base.attachment.findUniqueOrThrow({where:{id:file.id}});expect(pending.piiErasureOperationId).toBe(p.operationId);
    expect(fs.existsSync(file.storagePath)).toBe(checkpoint==='intent');
    expect((await base.tenant.findUniqueOrThrow({where:{id:tenantId}})).storageUsedBytes).toBe(before);
    expect((await run(()=>service.retry(jobId,p.operationId,actor))).state).toBe('completed_with_exceptions');
    await run(()=>service.retry(jobId,p.operationId,actor));
    expect((await base.tenant.findUniqueOrThrow({where:{id:tenantId}})).storageUsedBytes).toBe(before-15n);
    expect(await base.piiAnonymizationLog.count({where:{tenantId,entityId:file.id}})).toBe(1);
    expect(await base.authAuditEvent.count({where:{tenantId,entityId:p.operationId,action:'pii_erasure.file_deleted'}})).toBe(1);
    expect(fs.existsSync(file.storagePath)).toBe(false);
  }, 180_000); // the child loads the compiled API before it crashes itself; 20 s was not enough on a busy host
  it.each(['attachments','crm_activity_attachments'] as const)('blocks native reads, deletes and parent edits while an erasure is pending for %s', async store => {
    const file=await fixture(store),p=await preview(file);
    const companies=new CompaniesService(db,audit,context),attachments=new AttachmentsService(db,audit,context);
    if(store==='attachments')await run(()=>attachments.getAttachment(file.id,actor));
    const fault=jest.spyOn(storage,'unlinkErasureFile').mockImplementationOnce(()=>{throw Object.assign(new Error('synthetic denied'),{code:'EACCES'});});
    try{expect((await confirm(p)).state).toBe('files_pending');}finally{fault.mockRestore();}
    await expect(run(()=>companies.updateActivity(companyId,file.parent.id,{title:'Changed'},actor))).rejects.toThrow();
    await expect(run(()=>companies.deleteActivity(companyId,file.parent.id,actor))).rejects.toThrow();
    if(store==='attachments'){
      await expect(run(()=>attachments.getAttachment(file.id,actor))).rejects.toThrow();
      await expect(run(()=>attachments.getBinary(file.id,actor))).rejects.toThrow();
      await expect(run(()=>attachments.deleteAttachment(file.id,actor))).rejects.toThrow();
      expect((await run(()=>attachments.listByEntity('activity',file.parent.id,actor))).items).toHaveLength(0);
    } else {
      await expect(run(()=>companies.downloadActivityAttachment(companyId,file.parent.id,file.id,actor))).rejects.toThrow();
      await expect(run(()=>companies.deleteActivityAttachment(companyId,file.parent.id,file.id,actor))).rejects.toThrow();
      expect((await run(()=>companies.listActivityAttachments(companyId,file.parent.id,actor))).items).toHaveLength(0);
    }
    expect(fs.readFileSync(file.storagePath,'utf8')).toBe('synthetic bytes');
    expect((await run(()=>service.retry(jobId,p.operationId,actor))).state).toBe('completed_with_exceptions');
  });
});
