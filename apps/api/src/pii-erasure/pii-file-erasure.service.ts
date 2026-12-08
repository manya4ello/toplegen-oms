import { isMinimized, assertRetainedConfirmation } from './pii-retained-receipt';
import { PiiErasureJournalService } from './pii-erasure-journal.service';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Prisma, type PiiResidualOperation } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { candidatePage, candidateQuery } from './pii-subject-candidates';
import * as path from 'node:path';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { CompaniesService } from '../companies/companies.service';
import type { AuthUser } from '../auth/auth.types';
import { PiiResidualErasureService } from './pii-residual-erasure.service';
import { identityDigest, residualDigest, RESIDUAL_POLICY, UUID } from './pii-residual-erasure.types';
import { erasureStorageLookup, inspectErasureFile, unlinkErasureFile, uniqueErasureStorage } from './pii-file-storage';

type Store = 'attachments' | 'crm_activity_attachments' | 'wiki_documents';
type ParentType = 'activity' | 'rfq' | 'quotation' | 'sales_intake_message' | 'wiki';
interface FileChoice { store: Store; id: string; subjectConfirmed: true; notEvidence: true }
interface FileSource { store: Store; id: string; parentId: string | null; parentType?: ParentType; metadataOnly?: boolean; fingerprint: string; hash: string | null; canonicalPath?: string; size: number; reason: string | null }
interface FileResult { store: Store; id: string; state: 'selected' | 'preserved' | 'pending' | 'deleted' | 'metadata_deleted'; reason?: string }
const json = (value: unknown) => value as Prisma.InputJsonValue;
function parse(input: unknown) {
  const body = input as { kind?: unknown; idempotencyKey?: unknown; files?: unknown } | null;
  if (!body || Object.keys(body).some(key => !['kind', 'idempotencyKey', 'files'].includes(key)) || (body.kind !== undefined && body.kind !== 'local_files/v2') || typeof body.idempotencyKey !== 'string'
    || !/^[A-Za-z0-9_-]{8,128}$/.test(body.idempotencyKey) || !Array.isArray(body.files) || !body.files.length || body.files.length > 50) throw new BadRequestException('Invalid file selection');
  const seen = new Set<string>();
  const files = body.files.map((value: unknown): FileChoice => {
    const item = value as FileChoice | null;
    if (!item || Object.keys(item).some(key => !['store', 'id', 'subjectConfirmed', 'notEvidence'].includes(key))
      || !(body.kind === 'local_files/v2' ? ['attachments', 'crm_activity_attachments', 'wiki_documents'] : ['attachments', 'crm_activity_attachments']).includes(item.store) || typeof item.id !== 'string' || !UUID.test(item.id)
      || item.subjectConfirmed !== true || item.notEvidence !== true || seen.has(`${item.store}:${item.id}`)) throw new BadRequestException('Explicit personal non-evidence file selection required');
    seen.add(`${item.store}:${item.id}`); return item;
  }).sort((a, b) => `${a.store}:${a.id}`.localeCompare(`${b.store}:${b.id}`));
  return { kind: body.kind === 'local_files/v2' ? 'local_files/v2' : 'activity_files', idempotencyKey: body.idempotencyKey, files };
}

@Injectable()
export class PiiFileErasureService {
  constructor(private readonly db: PrismaService, private readonly residual: PiiResidualErasureService, private readonly audit: AuditService,
    @Optional() private readonly journal?: PiiErasureJournalService) {}

  async candidates(jobId: string, store: string, cursor: string | undefined, actor: AuthUser) {
    if (!['attachments', 'crm_activity_attachments', 'wiki_documents', 'draft_attachments'].includes(store) || (cursor !== undefined && !UUID.test(cursor))) throw new BadRequestException('Invalid candidate page');
    if (store === 'draft_attachments') return this.withinBudget(Date.now() + 5_000, async tx => {
      const authorized = await this.residual.authorizeLocalFiles(jobId, actor, tx);
      const items: Array<{ id: string; store: string; reason: string }> = [];
      let after = cursor;
      while (items.length < 51) {
        const rows = await tx.$queryRaw<Array<{ id: string }>>(candidatePage(candidateQuery('draft_attachments', actor.tenantId, authorized.subject, authorized.actor), after));
        for (const row of rows) {
          const record = await tx.attachment.findFirst({ where: { id: row.id, tenantId: actor.tenantId } });
          if (!record || !UUID.test(record.entityId)) continue;
          try {
            const parent = await this.parent(tx, authorized.actor, record.entityType as ParentType, record.entityId, false);
            if (!parent.reason) items.push({ id: row.id, store: 'attachments', reason: 'requires_targeting' });
          } catch (error) { if (!(error instanceof ForbiddenException || error instanceof NotFoundException)) throw error; }
        }
        after = rows.at(-1)?.id;
        if (rows.length < 51) break;
      }
      return { items: items.slice(0, 50), nextCursor: items.length > 50 ? items[49]!.id : null, executable: false, completeErasure: false };
    });
    if (store === 'wiki_documents') return this.withinBudget(Date.now() + 5_000, async tx => {
      const authorized = await this.residual.authorizeLocalFiles(jobId, actor, tx);
      await this.parent(tx, authorized.actor, 'wiki', '', false);
      const rows = await tx.$queryRaw<Array<{ id: string }>>(candidatePage(candidateQuery('wiki_documents', actor.tenantId, authorized.subject, authorized.actor), cursor));
      const items = rows.slice(0, 50).map(({ id }) => ({ id, store, reason: 'requires_targeting' }));
      return { items, nextCursor: rows.length > 50 ? items.at(-1)!.id : null, executable: false, completeErasure: false };
    });
    const subject = await this.residual.authorizeFiles(jobId, actor);
    const rows = await this.db.$queryRaw<Array<{ id: string }>>(candidatePage(candidateQuery(store as Store, actor.tenantId, subject, actor), cursor));
    const items = rows.slice(0, 50).map(({ id }) => ({ id, store, reason: 'requires_targeting' }));
    return { items, nextCursor: rows.length > 50 ? items.at(-1)!.id : null, executable: false, completeErasure: false };
  }

  private async parent(tx: Prisma.TransactionClient, actor: AuthUser, type: ParentType, id: string, lock: boolean) {
    if (type === 'wiki') {
      if (!actor.permissions.includes('settings.manage')) throw new ForbiddenException('Wiki management permission required');
      return { row: null, reason: null };
    }
    if (type !== 'activity') return this.residual.localFileParent(tx, actor,
      type === 'rfq' ? 'sales_rfqs' : type === 'quotation' ? 'sales_quotations' : 'sales_intake_messages', id, lock);
    if (!actor.permissions.includes('companies.read') || !actor.permissions.includes('companies.write')) throw new ForbiddenException('Company read and write permissions required');
    if (lock) await tx.$queryRaw`SELECT id FROM crm_activities WHERE id = ${id}::uuid AND "tenantId" = ${actor.tenantId} FOR UPDATE`;
    const row = await tx.crmActivity.findFirst({ where: { id, tenantId: actor.tenantId }, include: { company: true } });
    if (!row || !CompaniesService.isVisibleTo(row.company, actor)) throw new NotFoundException('Activity not found');
    return { row, reason: null };
  }

  private async source(tx: Prisma.TransactionClient, file: FileChoice, actor: AuthUser, lock: boolean, deadline: number, modern: boolean, lookup: ReturnType<typeof erasureStorageLookup>): Promise<{ source: FileSource; storagePath: string | null }> {
    const record = file.store === 'attachments'
      ? await tx.attachment.findFirst({ where: { id: file.id, tenantId: actor.tenantId } })
      : file.store === 'wiki_documents' ? await tx.wikiDocument.findFirst({ where: { id: file.id, tenantId: actor.tenantId } })
        : await tx.crmActivityAttachment.findFirst({ where: { id: file.id, activity: { tenantId: actor.tenantId } } });
    if (!record) throw new NotFoundException('Selected file not found');
    const parentType: ParentType | null = 'collectionId' in record ? 'wiki' : 'activityId' in record ? 'activity'
      : (modern ? ['activity', 'rfq', 'quotation', 'sales_intake_message'] : ['activity']).includes(record.entityType) ? record.entityType as ParentType : null;
    const parentId = parentType === 'wiki' ? file.id : 'entityId' in record ? (parentType && UUID.test(record.entityId) ? record.entityId : null) : 'activityId' in record ? record.activityId : null;
    if (!parentId) return { source: { store: file.store, id: file.id, parentId: null, fingerprint: residualDigest(record), hash: null, size: record.fileSize, reason: 'operational_or_unknown_parent_preserved' }, storagePath: null };
    if (lock) {
      await this.parent(tx, actor, parentType!, parentId, true);
      await tx.$queryRaw(Prisma.sql`SELECT id FROM ${Prisma.raw(file.store)} WHERE id = ${file.id}::uuid FOR UPDATE`);
      const storedPath = 'collectionId' in record ? record.storagePath : 'storageKey' in record ? record.storageKey : record.storagePath;
      if (storedPath) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('pii-file-storage-identities', 0))`;
      }
      // A reparenting writer may have committed while the parent lock was acquired.
      const loaded = await this.source(tx, file, actor, false, deadline, modern, lookup);
      if (loaded.source.parentId !== parentId) throw new ConflictException('File parent changed');
      return loaded;
    }
    const parent = await this.parent(tx, actor, parentType!, parentId, false);
    let reason: string | null = record.piiErasureOperationId ? 'file_erasure_pending' : parent.reason;
    const storagePath = 'collectionId' in record ? record.storagePath : 'storageKey' in record ? record.storageKey : record.storagePath;
    if ('uploadState' in record && record.uploadState !== 'ready') reason = 'file_not_ready';
    if ('entityType' in record) {
      const references = await tx.attachment.findFirst({ where: { id: file.id }, select: {
        supplierResponseEvidenceArtifacts: { select: { id: true }, take: 1 }, inboundEmailManifest: { select: { id: true } },
        purchaseOrderReceiptImport: { select: { id: true } }, poBuyerOrders: {take:1,select:{id:true}}, externalIntakeSources: { select: { attachmentId: true }, take: 1 },
      } });
      if (references?.supplierResponseEvidenceArtifacts.length || references?.inboundEmailManifest || references?.purchaseOrderReceiptImport || references?.poBuyerOrders?.length || references?.externalIntakeSources.length) reason = 'protected_reference';
    }
    let hash: string | null = null;
    const metadataOnly = modern && !storagePath && !('collectionId' in record && record.storageKey);
    if (!storagePath && !metadataOnly) reason = 'unknown_storage';
    if ('collectionId' in record && !storagePath && record.storageKey && /^[a-z][a-z0-9+.-]*:\/\//i.test(record.storageKey)) reason = 'external_storage_preserved';
    if (storagePath && /^[a-z][a-z0-9+.-]*:\/\//i.test(storagePath)) reason = 'external_storage_preserved';
    if (!reason && storagePath) {
      // These are storage identities, not tenant data returned to the caller.
      const uniqueness = await lookup(storagePath);
      if (uniqueness !== 'unique') reason = uniqueness === 'incomplete' ? 'storage_scan_incomplete' : 'shared_or_ambiguous_storage';
      else {
        try { this.remaining(deadline); hash = inspectErasureFile(storagePath, record.fileSize, false, file.store === 'wiki_documents' ? 50 * 1024 * 1024 : undefined).digest; }
        catch { reason = 'unsafe_or_unavailable_storage'; }
      }
    }
    return { source: { store: file.store, id: file.id, parentId, ...(modern ? { parentType: parentType!, metadataOnly } : {}), fingerprint: modern ? identityDigest({ record, parent: parent.row }) : residualDigest({ record, parent: parent.row }), hash, ...(hash && storagePath ? { canonicalPath: path.resolve(storagePath) } : {}), size: record.fileSize, reason }, storagePath };
  }

  async preview(jobId: string, input: unknown, actor: AuthUser) {
    const deadline = Date.now() + 5_000;
    const selection = parse(input);
    const modern = selection.kind === 'local_files/v2', digest = modern ? identityDigest : residualDigest;
    const requestDigest = digest({ jobId, selection, policy: RESIDUAL_POLICY }), keyHash = residualDigest(selection.idempotencyKey);
    return this.withinBudget(deadline, async tx => {
      const authorized = modern ? await this.residual.authorizeLocalFiles(jobId, actor, tx) : null;
      if (authorized) actor = authorized.actor;
      const subject = authorized?.subject ?? await this.residual.authorizeFiles(jobId, actor, tx);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${actor.tenantId}:${actor.id}:pii:${keyHash}`}, 0))`;
      const existing = await tx.piiResidualOperation.findFirst({ where: { tenantId: actor.tenantId, actorUserId: actor.id, keyHash } });
      if (existing) {
        if (existing.requestDigest !== requestDigest) throw new ConflictException('Idempotency key is bound to another selection');
        return this.dto(modern ? await this.operation(tx, jobId, existing.id, actor) : existing);
      }
      const files: FileSource[] = [], results: FileResult[] = [];
      const lookup = erasureStorageLookup(tx, deadline);
      for (const file of selection.files) {
        const { source } = await this.source(tx, file, actor, false, deadline, modern, lookup); files.push(source);
        results.push({ store: file.store, id: file.id, state: source.reason ? 'preserved' : 'selected', ...(source.reason ? { reason: source.reason } : {}) });
      }
      const sources = { subject: digest(subject), files };
      return this.dto(await tx.piiResidualOperation.create({ data: { tenantId: actor.tenantId, actorUserId: actor.id, jobId, policyVersion: RESIDUAL_POLICY,
        keyHash, requestDigest, previewDigest: digest({ requestDigest, sources }), selectionJson: json(selection), sourcesJson: json(sources), resultJson: json(results), expiresAt: new Date(Date.now() + 30 * 60_000) } }));
    });
  }

  async confirm(jobId: string, operationId: string, input: unknown, actor: AuthUser) {
    const deadline = Date.now() + 5_000;
    if (!UUID.test(operationId)) throw new BadRequestException('Invalid operation');
    const body = input as { previewDigest?: unknown } | null;
    if (!body || Object.keys(body).length !== 1 || typeof body.previewDigest !== 'string') throw new BadRequestException('Exact preview required');
    const confirmed = await this.withinBudget(deadline, async tx => {
      actor = await this.operationActor(tx, jobId, operationId, actor);
      await tx.$queryRaw`SELECT id FROM pii_residual_operations WHERE id = ${operationId}::uuid AND "tenantId" = ${actor.tenantId} FOR UPDATE`;
      const row = await this.operation(tx, jobId, operationId, actor);
      if (isMinimized(row.selectionJson)) { assertRetainedConfirmation(row, body.previewDigest); return row; }
      if (row.previewDigest !== body.previewDigest) throw new ConflictException('Preview changed');
      if (row.state !== 'preview') return row;
      if (row.expiresAt.getTime() <= Date.now()) throw new ConflictException('Preview expired');
      const sources = row.sourcesJson as unknown as { subject: string; files: FileSource[] };
      const modern = (row.selectionJson as { kind?: string }).kind === 'local_files/v2';
      const subject = modern ? (await this.residual.authorizeLocalFiles(jobId, actor, tx)).subject : await this.residual.authorizeFiles(jobId, actor, tx);
      if (sources.subject !== (modern ? identityDigest : residualDigest)(subject)) throw new ConflictException('Subject changed');
      const results = row.resultJson as unknown as FileResult[];
      // Parent order is global across both stores.
      for (const file of [...sources.files].sort((a, b) => `${a.parentType ?? 'activity'}:${a.parentId}`.localeCompare(`${b.parentType ?? 'activity'}:${b.parentId}`))) {
        if (file.parentId) await this.parent(tx, actor, file.parentType ?? 'activity', file.parentId, true);
      }
      // Acquire every selected row before any source scan can take the storage fence.
      for (const file of [...sources.files].sort((a, b) => `${a.store}:${a.id}`.localeCompare(`${b.store}:${b.id}`))) {
        await tx.$queryRaw(Prisma.sql`SELECT id FROM ${Prisma.raw(file.store)} WHERE id = ${file.id}::uuid FOR UPDATE`);
      }
      const lookup = erasureStorageLookup(tx, deadline);
      for (const file of sources.files) {
        const current = await this.source(tx, { ...file, subjectConfirmed: true, notEvidence: true }, actor, true, deadline, modern, lookup);
        if (current.source.fingerprint !== file.fingerprint) throw new ConflictException('Selected file or parent changed');
        if (file.canonicalPath && current.storagePath && path.resolve(current.storagePath) !== file.canonicalPath) throw new ConflictException('Storage identity changed');
        const result = results.find(item => item.store === file.store && item.id === file.id)!;
        // Before publishing an intent, newly discovered safety failures preserve
        // the file without taking ownership or changing quota/audit erasure logs.
        if (current.source.reason && result.state === 'selected') {
          result.state = 'preserved'; result.reason = current.source.reason;
        } else if (!current.source.reason && current.source.hash !== file.hash && result.state === 'selected') throw new ConflictException('Selected file or parent changed');
      }
      await tx.$executeRaw`SELECT set_config('toplegen.pii_file_operation', ${operationId}, true)`;
      for (const result of results) {
        if (result.state !== 'selected') continue;
        if (result.store === 'attachments') await tx.attachment.update({ where: { id: result.id }, data: { piiErasureOperationId: operationId, uploadState: 'erasure_pending' } });
        else if (result.store === 'wiki_documents') await tx.wikiDocument.update({ where: { id: result.id }, data: { piiErasureOperationId: operationId, processingStatus: 'erasure_pending' } });
        else await tx.crmActivityAttachment.update({ where: { id: result.id }, data: { piiErasureOperationId: operationId } });
        result.state = 'pending';
      }
      const confirmed = await tx.piiResidualOperation.update({ where: { id: operationId }, data: {
        state: results.some(file => file.state === 'pending') ? 'files_pending' : 'completed_with_exceptions', resultJson: json(results),
      } });
      await this.audit.recordEventDurably({ actorUserId: actor.id, actorLogin: null, action: 'pii_erasure.files_selected', entityType: 'PiiResidualOperation', entityId: operationId, detail: { jobId, results } }, randomUUID(), tx);
      return confirmed;
    });
    // No fresh authorization/read/lock may start after this operation's budget.
    // This snapshot is returned only after its transaction actually committed.
    if (Date.now() >= deadline || confirmed.state === 'completed_with_exceptions') return this.dto(confirmed);
    return this.retryWithinDeadline(jobId, operationId, actor, deadline, confirmed);
  }

  async retry(jobId: string, operationId: string, actor: AuthUser) {
    return this.retryWithinDeadline(jobId, operationId, actor, Date.now() + 5_000);
  }

  private async retryWithinDeadline(jobId: string, operationId: string, actor: AuthUser, deadline: number, confirmed?: PiiResidualOperation) {
    if (!UUID.test(operationId)) throw new BadRequestException('Invalid operation');
    let row = confirmed ?? await this.withinBudget(deadline, async tx => {
      actor = await this.operationActor(tx, jobId, operationId, actor);
      await tx.$queryRaw`SELECT id FROM pii_residual_operations WHERE id = ${operationId}::uuid AND "tenantId" = ${actor.tenantId} FOR UPDATE`;
      const current = await this.operation(tx, jobId, operationId, actor);
      if (current.state === 'files_pending' && !(current.resultJson as unknown as FileResult[]).some(file => file.state === 'pending')) {
        // Compatibility with an older receipt that committed its last result
        // before updating the operation state. This uses the same deadline.
        return tx.piiResidualOperation.update({ where: { id: operationId }, data: { state: 'completed_with_exceptions' } });
      }
      return current;
    });
    if (isMinimized(row.selectionJson)) { assertRetainedConfirmation(row, row.previewDigest); return this.dto(row); }
    if (row.state === 'preview') throw new ConflictException('Explicit confirmation required');
    const sources = row.sourcesJson as unknown as { files: FileSource[] };
    for (const file of sources.files) {
      if (Date.now() >= deadline) break;
      // A terminal result cannot become pending again in this operation. Skip
      // its transaction using only a committed receipt, never a scan cache.
      const saved = (row.resultJson as unknown as FileResult[]).find(item => item.store === file.store && item.id === file.id);
      if (!saved || saved.state !== 'pending') continue;
      try {
        const committed = await this.withinBudget(deadline, async tx => {
          actor = await this.operationActor(tx, jobId, operationId, actor);
          await tx.$queryRaw`SELECT id FROM pii_residual_operations WHERE id = ${operationId}::uuid AND "tenantId" = ${actor.tenantId} FOR UPDATE`;
          const current = await this.operation(tx, jobId, operationId, actor), results = current.resultJson as unknown as FileResult[];
          const result = results.find(item => item.store === file.store && item.id === file.id);
          if (!result || result.state !== 'pending') return current;
          if (!file.parentId || (!file.hash && !file.metadataOnly)) throw new ConflictException('Invalid pending intent');
          const parent = await this.parent(tx, actor, file.parentType ?? 'activity', file.parentId, true);
          if (parent.reason) throw new ConflictException('Parent evidence changed');
          await tx.$queryRaw(Prisma.sql`SELECT id FROM ${Prisma.raw(file.store)} WHERE id = ${file.id}::uuid FOR UPDATE`);
          const record = file.store === 'attachments' ? await tx.attachment.findUnique({ where: { id: file.id } }) : file.store === 'wiki_documents' ? await tx.wikiDocument.findUnique({ where: { id: file.id } }) : await tx.crmActivityAttachment.findUnique({ where: { id: file.id } });
          if (!record || record.piiErasureOperationId !== operationId) throw new ConflictException('Pending file intent changed');
          const storagePath = 'collectionId' in record ? record.storagePath : 'storageKey' in record ? record.storageKey : record.storagePath;
          if (!storagePath && !file.metadataOnly) throw new ConflictException('Missing storage identity');
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('pii-file-storage-identities', 0))`;
          // New intents pin native path meaning. Old absolute intents remain compatible.
          if (file.canonicalPath && (!storagePath || path.resolve(storagePath) !== file.canonicalPath)) throw new ConflictException('Storage identity changed');
          const identity = file.canonicalPath ?? storagePath;
          const root = path.resolve(process.env.UPLOADS_DIR || './uploads');
          const key = identity ? path.relative(root, path.resolve(identity)).split(path.sep).join('/') : null;
          const journalId = await this.journal?.begin(tx, actor.tenantId, jobId, operationId, [{ kind: 'file', table: file.store, id: file.id,
            key, hash: file.hash, bytes: file.size, parentId: file.parentId, parentType: file.parentType ?? 'activity', metadataOnly: !!file.metadataOnly }], `file-${file.id}`);
          if (!file.metadataOnly) {
            if (!identity || !file.hash || await uniqueErasureStorage(tx, identity, deadline) !== 'unique') throw new ConflictException('Shared or ambiguous storage');
            this.remaining(deadline);
            unlinkErasureFile(identity, file.size, file.hash, deadline, file.store === 'wiki_documents' ? 50 * 1024 * 1024 : undefined);
          } else if (identity) throw new ConflictException('Metadata-only identity changed');
          await tx.$executeRaw`SELECT set_config('toplegen.pii_file_operation', ${operationId}, true)`;
          if (file.store === 'attachments') {
            await tx.attachment.delete({ where: { id: file.id } });
            await tx.$executeRaw`UPDATE tenants SET "storageUsedBytes" = GREATEST(0, "storageUsedBytes" - ${BigInt(file.size)}) WHERE id = ${actor.tenantId}::uuid`;
          } else if (file.store === 'wiki_documents') {
            await tx.wikiDocument.delete({ where: { id: file.id } });
            await tx.$executeRaw`UPDATE tenants SET "storageUsedBytes" = GREATEST(0, "storageUsedBytes" - ${BigInt(file.size)}) WHERE id = ${actor.tenantId}::uuid`;
          } else await tx.crmActivityAttachment.delete({ where: { id: file.id } });
          result.state = file.metadataOnly ? 'metadata_deleted' : 'deleted';
          await tx.piiAnonymizationLog.create({ data: { tenantId: actor.tenantId, erasureJobId: jobId, entityTable: file.store, entityId: file.id, fieldsErased: file.metadataOnly ? ['metadata'] : file.store === 'wiki_documents' ? ['file', 'textContent', 'metadata'] : ['file'] } });
          await this.audit.recordEventDurably({ actorUserId: actor.id, actorLogin: null, action: 'pii_erasure.file_deleted', entityType: 'PiiResidualOperation', entityId: operationId, detail: { jobId, store: file.store, fileId: file.id } }, randomUUID(), tx);
          const completed = await tx.piiResidualOperation.update({ where: { id: operationId }, data: {
            resultJson: json(results), state: results.some(item => item.state === 'pending') ? 'files_pending' : 'completed_with_exceptions',
          } });
          await this.journal?.committed(tx, journalId ?? null);
          return completed;
        });
        row = committed;
      } catch { /* Durable pending metadata survives unlink or DB failures. Receipt remains truthful and retryable. */ }
    }
    // No tail transaction. An expired/failed attempt returns the last committed
    // snapshot, conservatively pending if unlink happened before a rollback.
    this.audit.invalidateCache();
    await this.journal?.publish(actor.tenantId, operationId);
    return this.dto(row);
  }

  private async operation(tx: Prisma.TransactionClient, jobId: string, id: string, actor: AuthUser) {
    const row = await tx.piiResidualOperation.findFirst({ where: { id, jobId, tenantId: actor.tenantId, actorUserId: actor.id, policyVersion: RESIDUAL_POLICY } });
    if (!row || !['activity_files', 'local_files/v2'].includes((row.selectionJson as { kind: string })?.kind)) throw new NotFoundException('File operation not found');
    const sources = row.sourcesJson as unknown as { files: FileSource[] };
    for (const file of sources.files) {
      if (file.parentId) await this.parent(tx, actor, file.parentType ?? 'activity', file.parentId, false);
    }
    return row;
  }
  private async operationActor(tx: Prisma.TransactionClient, jobId: string, id: string, actor: AuthUser) {
    const row = await tx.piiResidualOperation.findFirst({ where: { id, jobId, tenantId: actor.tenantId, actorUserId: actor.id } });
    if (!row) throw new NotFoundException('File operation not found');
    if ((row.selectionJson as { kind?: string }).kind === 'local_files/v2') return (await this.residual.authorizeLocalFiles(jobId, actor, tx)).actor;
    await this.residual.authorizeFiles(jobId, actor, tx); return actor;
  }
  private withinBudget<T>(deadline: number, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    // Prisma's elapsed transaction timeout includes the aggregate queries. Each
    // SQL/lock timeout below also uses the remaining operation time, not 5s anew.
    const remaining = this.remaining(deadline);
    return this.db.$transaction(async tx => {
      // Pool wait also spends the operation budget. Every query, including
      // authorization and receipt writes, gets the then-remaining SQL limit.
      const wrap = (target: object) => new Proxy(target, {
        get: (object, property) => {
          const value = Reflect.get(object, property);
          if (typeof value !== 'function') return value;
          return async (...args: unknown[]) => {
            await this.limitQuery(tx, deadline);
            return Reflect.apply(value, object, args);
          };
        },
      });
      const budgeted = new Proxy(tx, {
        get: (client, property) => {
          const value = Reflect.get(client, property);
          return typeof value === 'object' && value !== null ? wrap(value)
            : typeof value === 'function' ? Reflect.get(wrap(client), property) : value;
        },
      });
      const result = await work(budgeted);
      this.remaining(deadline); // Never commit a callback that outlived its budget.
      return result;
    }, { maxWait: remaining, timeout: remaining }).catch((error: unknown) => {
      if (error instanceof Prisma.PrismaClientKnownRequestError &&
          (error.code === 'P2028' || (error.code === 'P2010' && ['57014', '55P03'].includes(String(error.meta?.code))))) {
        throw new ConflictException('storage_scan_incomplete');
      }
      throw error;
    });
  }

  private remaining(deadline: number) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new ConflictException('storage_scan_incomplete');
    return remaining;
  }

  private async limitQuery(tx: Prisma.TransactionClient, deadline: number) {
    const milliseconds = this.remaining(deadline) + 'ms';
    await tx.$executeRaw`SELECT set_config('statement_timeout', ${milliseconds}, true), set_config('lock_timeout', ${milliseconds}, true)`;
  }

  async get(jobId: string, operationId: string, actor: AuthUser) {
    if (!UUID.test(operationId)) throw new BadRequestException('Invalid operation');
    return this.withinBudget(Date.now() + 5_000, async tx => {
      actor = await this.operationActor(tx, jobId, operationId, actor);
      return this.dto(await this.operation(tx, jobId, operationId, actor));
    });
  }
  private dto(row: { id: string; jobId: string; state: string; previewDigest: string; resultJson: unknown; expiresAt: Date }) {
    return { operationId: row.id, jobId: row.jobId, state: row.state === 'preview' && isMinimized((row as { selectionJson?: unknown }).selectionJson) ? 'expired' : row.state, previewDigest: row.previewDigest, expiresAt: row.expiresAt.toISOString(), results: row.resultJson, payloadMinimized: isMinimized((row as { selectionJson?: unknown }).selectionJson),
      completeErasure: false, limitations: ['Only explicitly selected supported local files and metadata are covered.', 'Pending files remain unavailable until the same actor can retry with the required access; protected files are preserved. Unrelated uploads remain available.'] };
  }
}
