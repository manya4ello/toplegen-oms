import { Prisma, PrismaClient } from '@prisma/client';
import { resolve, relative, sep } from 'node:path';
import { JournalTransport } from './pii-journal-transport';
import { ErasureInstruction, journalRowScope, validateInstructions } from './pii-journal-instructions';
import { PRIVATE_REPLAY_REDACTED } from '../common/idempotency-retention';
import { unlinkErasureFile, uniqueErasureStorage } from './pii-file-storage';
import { lockMessengerRoute } from '../messenger/messenger-erasure-fence';
import { readErasureSubject } from './pii-journal-subject';

type Db = Prisma.TransactionClient;
async function assertDraftParent(db: Db, tenantId: string, type: string, id: string) {
  if (type === 'wiki' || type === 'activity') return;
  if (type === 'rfq') {
    const value = await db.salesRfq.findFirst({ where: { id, tenantId }, include: { sourcingOperations: { take: 1 }, sourcingDemandGroups: { take: 1 }, supplierInquiries: { take: 1 } } });
    if (!value || value.status !== 'new' || value.sourcingOperations.length || value.sourcingDemandGroups.length || value.supplierInquiries.length || (Array.isArray(value.linkedQuotationsJson) && value.linkedQuotationsJson.length)
      || await db.salesQuotation.findFirst({ where: { tenantId, linkedRfqId: id } }) || await db.docGeneratedDocument.findFirst({ where: { tenantId, entityType: 'rfq', entityId: id } })
      || await db.procDemandGroup.findFirst({ where: { tenantId, sourceRfqIdsJson: { array_contains: [id] } } })) throw new Error('PII_REPLAY_PARENT_PROTECTED');
  } else if (type === 'quotation') {
    const value = await db.salesQuotation.findFirst({ where: { id, tenantId } });
    const revisions = Array.isArray(value?.revisionsJson) ? value.revisionsJson as Array<Record<string, unknown>> : [];
    if (!value || value.status !== 'draft' || value.documentStatusLegal !== 'draft' || value.documentIssuedAt || value.documentSentAt || value.documentAcceptedAt || value.sentAt || value.currentDeliveryId || value.deliveryState !== 'not_sent' || value.acceptedRevisionJson || value.linkedSalesOrderJson
      || !revisions.length || revisions.some(r => !r || typeof r !== 'object' || r.status !== 'draft' || r.sentAt || r.acceptedAt)
      || await db.salesQuotationDelivery.findFirst({ where: { tenantId, quotationId: id } }) || await db.docGeneratedDocument.findFirst({ where: { tenantId, entityType: 'quotation', entityId: id } }) || await db.docLinkedDocument.findFirst({ where: { tenantId, entityType: 'quotation', entityId: id } })) throw new Error('PII_REPLAY_PARENT_PROTECTED');
  } else if (type === 'sales_intake_message') {
    const value = await db.salesIntakeMessage.findFirst({ where: { id, thread: { tenantId } }, include: { thread: { include: { messages: true, rfqs: { take: 1 }, supplierResponses: { take: 1 }, communicationLinks: { take: 1 } } } } });
    const thread = value?.thread;
    if (!value || !thread || thread.linkedRfqId || thread.linkedEntityId || thread.rfqs.length || thread.supplierResponses.length || thread.communicationLinks.length
      || thread.messages.some(m => m.direction !== 'draft' || !['draft', 'approval_required'].includes(m.state) || m.approvedAt || m.sentAt || m.providerMessageId || m.externalMessageId)
      || await db.communicationMessageLink.findFirst({ where: { messageId: id } }) || await db.communicationDeliveryAttempt.findFirst({ where: { messageId: id } })) throw new Error('PII_REPLAY_PARENT_PROTECTED');
  } else throw new Error('PII_REPLAY_PARENT_UNSUPPORTED');
}
async function row(db: Db, table: string, id: string, tenant: string): Promise<any> {
  const rows = await db.$queryRaw<any[]>(Prisma.sql`SELECT * FROM ${Prisma.raw(table)} WHERE id = ${id}::uuid AND ${journalRowScope(table, tenant)} FOR UPDATE`);
  return rows[0];
}
/** Offline only. No Nest application, provider pollers, actor session or business cache. */
export async function applyJournalInstruction(db: Db, tenant: string, step: ErasureInstruction, transport: JournalTransport, uploadsRoot: string, jobId: string) {
  validateInstructions([step]);
  if (step.kind === 'field') {
    const current = await row(db, step.table, step.id, tenant);
    if (!current) return;
    let value: string | null = step.value;
    if (step.spans) {
      const fingerprint = transport.fingerprint(current[step.field]);
      if (fingerprint === step.post) return;
      if (fingerprint !== step.pre || typeof current[step.field] !== 'string') throw new Error('PII_REPLAY_TEXT_REVISION_UNSUPPORTED');
      const points = Array.from(current[step.field] as string);
      for (const span of [...step.spans].reverse()) { if (span.end > points.length) throw new Error('PII_REPLAY_TEXT_RANGE_INVALID'); points.splice(span.start, span.end - span.start, '[Erased]'); }
      value = points.join('');
      if (transport.fingerprint(value) !== step.post) throw new Error('PII_REPLAY_TEXT_RESULT_INVALID');
    }
    if (current[step.field] === value) return;
    const extra = ['sales_rfqs', 'sales_intake_threads'].includes(step.table) ? Prisma.sql`, "piiRevision" = "piiRevision" + 1, "updatedAt" = NOW()`
      : step.table === 'sales_intake_messages' ? Prisma.sql`, revision = revision + 1`
      : step.table === 'sales_quotations' ? Prisma.sql`, "participantsVersion" = "participantsVersion" + 1, "updatedAt" = NOW()` : Prisma.empty;
    await db.$executeRaw(Prisma.sql`UPDATE ${Prisma.raw(step.table)} SET ${Prisma.raw('"' + step.field + '"')} = ${value} ${extra} WHERE id = ${step.id}::uuid AND ${journalRowScope(step.table, tenant)}`);
  } else if (step.kind === 'legacy_staff') {
    const user = await row(db, 'auth_users', step.id, tenant); if (!user) return;
    if (user.email !== `deleted-${step.id}@erased.invalid` || user.isActive || user.passwordHash) await db.authUser.update({ where: { id: step.id }, data: {
      email: `deleted-${step.id}@erased.invalid`, displayName: '[Deleted User]', passwordHash: null, avatarUrl: null, inviteToken: null, isActive: false,
      authorizationEpoch: { increment: 1 }, pendingEmail: null, pendingEmailTokenHash: null, pendingEmailExpiresAt: null, pendingEmailRequestId: null,
    } });
    await db.passwordResetToken.updateMany({ where: { userType: 'auth_user', userId: step.id, OR: [{ recoveryTenantId: tenant }, { recoveryTenantId: null }], recoveryConsumedAt: null }, data: { usedAt: new Date(), recoveryConsumedAt: new Date() } });
    await db.authIdentityOperation.updateMany({ where: { tenantId: tenant, targetUserId: step.id, status: { not: 'erased' } }, data: { status: 'erased', deliveryStatus: 'suppressed' } });
  } else if (step.kind === 'staff') {
    const user = await row(db, 'auth_users', step.id, tenant); if (!user) return;
    if (user.login !== `erased-${step.id}` || user.isActive || user.passwordHash) await db.authUser.update({ where: { id: step.id }, data: {
      login: `erased-${step.id}`, email: null, displayName: '[Erased]', avatarUrl: null, passwordHash: null, isActive: false,
      authorizationEpoch: { increment: 1 }, identityVersion: { increment: 1 }, inviteToken: null, inviteExpiresAt: null,
      pendingEmail: null, pendingEmailTokenHash: null, pendingEmailExpiresAt: null, pendingEmailRequestId: null,
    } });
    await db.apiToken.updateMany({ where: { tenantId: tenant, userId: step.id, revokedAt: null }, data: { revokedAt: new Date(), name: '[Erased]' } });
    await db.mcpOAuthAuthorizationCode.deleteMany({ where: { tenantId: tenant, userId: step.id } });
    await db.mcpOAuthGrant.updateMany({ where: { tenantId: tenant, userId: step.id, revokedAt: null }, data: { revokedAt: new Date() } });
    await db.passwordResetToken.deleteMany({ where: { userType: 'auth_user', userId: step.id, OR: [{ recoveryTenantId: tenant }, { recoveryTenantId: null }] } });
    await db.apiIdempotencyKey.updateMany({ where: { tenantId: tenant, userId: step.id, id: { in: step.caches } }, data: { responseJson: PRIVATE_REPLAY_REDACTED } });
  } else if (step.kind === 'portal') {
    const member = await row(db, 'portal_user_tenants', step.membership, tenant); if (!member) return;
    if (member.portalUserId !== step.id) throw new Error('PII_REPLAY_PORTAL_SUBJECT_CHANGED');
    const memberships = await db.portalUserTenant.findMany({ where: { portalUserId: step.id }, select: { id: true } });
    if (step.global && (memberships.length !== 1 || memberships[0]?.id !== step.membership)) throw new Error('PII_REPLAY_PORTAL_SCOPE_CHANGED');
    await db.portalUserTenant.update({ where: { id: step.membership }, data: { status: 'suspended', inviteToken: null, inviteExpiresAt: null, telegramChatId: null, telegramBindingId: null, telegramBindingGeneration: null, telegramVerifiedAt: null } });
    if (step.global) {
      const user = await db.portalUser.findUniqueOrThrow({ where: { id: step.id } });
      if (user.email !== `erased-${step.id}@invalid.example` || user.passwordHash) await db.portalUser.update({ where: { id: step.id }, data: { email: `erased-${step.id}@invalid.example`, name: '[Erased]', passwordHash: null, authorizationEpoch: { increment: 1 } } });
    }
    const where = { tenantId: tenant, portalUserId: step.id };
    await db.portalApiToken.updateMany({ where: { ...where, revokedAt: null }, data: { revokedAt: new Date(), name: '[Erased]' } });
    await db.portalApiIdempotencyKey.updateMany({ where, data: { responseJson: PRIVATE_REPLAY_REDACTED } });
    await db.portalTelegramChallenge.updateMany({ where, data: { state: 'revoked', terminalAt: new Date(), chatId: null, userId: null, displayName: null, username: null } });
    await db.passwordResetToken.deleteMany({ where: { userType: 'portal_user', userId: step.id, ...(step.global ? {} : { recoveryTenantId: tenant }) } });
  } else if (step.kind === 'messenger') {
    const current = await row(db, step.table, step.id, tenant); if (!current) return;
    if (step.table === 'messenger_user_links') {
      const marker = await lockMessengerRoute(db, tenant, current.platform, current.platformUserId);
      await db.messengerUserLink.update({ where: { id: step.id }, data: { isActive: false, platformUserId: `erased:${step.id}`, displayName: null, systemUserId: null } });
      // Preserve route tombstone evidence used by native writers after admission.
      if (!await db.piiAnonymizationLog.findFirst({ where: { tenantId: tenant, entityTable: step.table, entityId: step.id, fieldsErased: { has: marker } } })) await db.piiAnonymizationLog.create({ data: { tenantId: tenant, erasureJobId: jobId, entityTable: step.table, entityId: step.id, fieldsErased: ['platformUserId', 'displayName', 'systemUserId', marker] } });
    } else await db.crmCompanyChannel.update({ where: { id: step.id }, data: { isActive: false, externalId: `erased:${step.id}`, label: null } });
  } else if (step.kind === 'view') {
    await db.userSavedView.deleteMany({ where: { id: step.id, tenantId: tenant, userId: step.owner, scope: 'private' } });
  } else {
    const saved = await row(db, step.table, step.id, tenant);
    const file = step.key ? resolve(uploadsRoot, step.key) : null;
    if (file && (relative(resolve(uploadsRoot), file).startsWith('..') || relative(resolve(uploadsRoot), file).split(sep).includes('..'))) throw new Error('PII_REPLAY_FILE_ESCAPE');
    if (saved) {
      const parent = saved.activityId ?? (step.table === 'wiki_documents' ? saved.id : saved.entityId);
      if (parent !== step.parentId || saved.fileSize !== step.bytes) throw new Error('PII_REPLAY_FILE_IDENTITY_CHANGED');
      if (step.table === 'attachments' && saved.entityType !== step.parentType) throw new Error('PII_REPLAY_FILE_PARENT_CHANGED');
      await assertDraftParent(db, tenant, step.parentType, step.parentId);
      if (step.table === 'attachments') {
        const refs = await db.attachment.findUnique({ where: { id: step.id }, select: { supplierResponseEvidenceArtifacts: { take: 1, select: { id: true } }, inboundEmailManifest: { select: { id: true } }, purchaseOrderReceiptImport: { select: { id: true } }, poBuyerOrders: {take:1,select:{id:true}}, externalIntakeSources: { take: 1, select: { attachmentId: true } } } });
        if (refs?.supplierResponseEvidenceArtifacts.length || refs?.inboundEmailManifest || refs?.purchaseOrderReceiptImport || refs?.poBuyerOrders?.length || refs?.externalIntakeSources.length) throw new Error('PII_REPLAY_FILE_EVIDENCE_CHANGED');
      }
    }
    if (!step.metadataOnly) {
      if (!file || !step.hash || await uniqueErasureStorage(db, file, Date.now() + 10000, saved ? 1 : 0) !== 'unique') throw new Error('PII_REPLAY_FILE_SHARED_OR_UNRESOLVED');
      unlinkErasureFile(file, step.bytes, step.hash, undefined, step.table === 'wiki_documents' ? 50 * 1024 * 1024 : undefined);
    }
    if (saved) {
      // Restore replay is offline and still uses the DB-owned file intent fence.
      const operation = saved.piiErasureOperationId || jobId;
      await db.$executeRaw`SELECT set_config('toplegen.pii_file_operation', ${operation}, true)`;
      if (!saved.piiErasureOperationId) {
        if (step.table === 'attachments') await db.attachment.update({ where: { id: step.id }, data: { piiErasureOperationId: operation, uploadState: 'erasure_pending' } });
        else if (step.table === 'wiki_documents') await db.wikiDocument.update({ where: { id: step.id }, data: { piiErasureOperationId: operation, processingStatus: 'erasure_pending' } });
        else await db.crmActivityAttachment.update({ where: { id: step.id }, data: { piiErasureOperationId: operation } });
      }
      if (step.table === 'attachments') await db.attachment.delete({ where: { id: step.id } });
      else if (step.table === 'wiki_documents') await db.wikiDocument.delete({ where: { id: step.id } });
      else await db.crmActivityAttachment.delete({ where: { id: step.id } });
      if (step.table !== 'crm_activity_attachments') await db.$executeRaw`UPDATE tenants SET "storageUsedBytes" = GREATEST(0, "storageUsedBytes" - ${BigInt(step.bytes)}) WHERE id = ${tenant}::uuid`;
    }
  }
}

export async function replayErasureJournal(prisma: PrismaClient, transport: JournalTransport, floor: { cursor: number; hash: string }, uploadsRoot: string) {
  const journal = await transport.read();
  if (!Number.isSafeInteger(floor.cursor) || floor.cursor < 0 || floor.cursor > journal.head.cursor || (floor.cursor ? journal.records[floor.cursor - 1]!.hash : '0'.repeat(64)) !== floor.hash) throw new Error('PII_REPLAY_FLOOR_INVALID');
  if (journal.records.some(r => r.event.phase === 'exclusion')) throw new Error('PII_REPLAY_HISTORICAL_EXCLUSIONS');
  const committed = journal.records.filter(r => r.event.phase === 'commit');
  const effects = journal.records.filter(r => r.event.phase === 'intent').filter(intent => committed.some(c => c.event.operation === intent.event.operation && c.cursor > floor.cursor));
  // Conservative floors can precede several edits of the same field already in
  // the dump. Locate the latest proven post-state, never apply old spans twice.
  const alreadyApplied = new Map<string, number>();
  for (const intent of effects) {
    const candidate = intent.event.payload as { instructions?: unknown };
    validateInstructions(candidate.instructions);
    for (const step of candidate.instructions) if (step.kind === 'field') {
      const current = await row(prisma as unknown as Db, step.table, step.id, transport.config.tenant);
      if (current && (step.spans ? transport.fingerprint(current[step.field]) === step.post : current[step.field] === step.value)) alreadyApplied.set(`${step.table}:${step.id}:${step.field}`, intent.cursor);
    }
  }
  for (const intent of journal.records.filter(r => r.event.phase === 'intent')) {
    const commit = committed.find(r => r.event.operation === intent.event.operation);
    if (!commit) {
      if (!journal.records.some(r => r.event.phase === 'abort' && r.event.operation === intent.event.operation)) throw new Error('PII_REPLAY_UNKNOWN_OUTCOME');
      continue;
    }
    if ((commit.event.payload as any)?.intentHash !== intent.hash) throw new Error('PII_REPLAY_COMMIT_MISMATCH');
    if (commit.cursor <= floor.cursor) continue;
    const payload = intent.event.payload as { version: string; jobId: string; subject?: unknown; instructions: unknown };
    if (payload.version !== 'pii-replay/v1') throw new Error('PII_REPLAY_VERSION_INVALID');
    validateInstructions(payload.instructions);
    await prisma.$transaction(async db => {
      const subject = readErasureSubject(payload.subject);
      if (!subject) throw new Error('PII_REPLAY_SUBJECT_MISSING');
      const savedJob = await db.dataErasureJob.findUnique({ where: { id: payload.jobId } });
      if (savedJob && savedJob.tenantId !== transport.config.tenant) throw new Error('PII_REPLAY_JOB_SCOPE_CHANGED');
      if (!savedJob) await db.dataErasureJob.create({ data: { id: payload.jobId, tenantId: transport.config.tenant, targetUserId: subject.userId,
        targetEmail: '[erased]', requestedBy: '[erased]', status: 'completed', completedAt: new Date(), payloadClearedAt: new Date(), replayJournalAckAt: new Date(), subjectReceiptJson: subject as unknown as Prisma.InputJsonValue } });
      else await db.dataErasureJob.update({ where: { id: payload.jobId }, data: { subjectReceiptJson: subject as unknown as Prisma.InputJsonValue } });
      for (const instruction of payload.instructions as ErasureInstruction[]) {
        if (instruction.kind === 'field' && (alreadyApplied.get(`${instruction.table}:${instruction.id}:${instruction.field}`) ?? -1) >= intent.cursor) continue;
        await applyJournalInstruction(db, transport.config.tenant, instruction, transport, uploadsRoot, payload.jobId);
        const table = instruction.kind === 'field' || instruction.kind === 'file' || instruction.kind === 'messenger' ? instruction.table
          : instruction.kind === 'portal' ? 'portal_user_tenants' : instruction.kind === 'view' ? 'user_saved_views' : 'auth_users';
        const entityId = instruction.kind === 'portal' ? instruction.membership : instruction.id;
        const fields = instruction.kind === 'field' ? [instruction.field] : instruction.kind === 'staff' || instruction.kind === 'legacy_staff' ? ['email', 'credentials'] : instruction.kind === 'file' ? ['file'] : ['identity'];
        if (!await db.piiAnonymizationLog.findFirst({ where: { tenantId: transport.config.tenant, erasureJobId: payload.jobId, entityTable: table, entityId, fieldsErased: { hasEvery: fields } } })) await db.piiAnonymizationLog.create({ data: { tenantId: transport.config.tenant, erasureJobId: payload.jobId, entityTable: table, entityId, fieldsErased: fields } });
      }
    }, { timeout: 30000 });
  }
  const final = await transport.read();
  if (final.head.hash !== journal.head.hash) throw new Error('PII_REPLAY_JOURNAL_CHANGED');
  await prisma.piiJournalState.upsert({ where: { tenantId: transport.config.tenant }, create: { tenantId: transport.config.tenant, installation: transport.config.installation, cursor: final.head.cursor, headHash: final.head.hash, historyReady: true }, update: { installation: transport.config.installation, cursor: final.head.cursor, headHash: final.head.hash, historyReady: true, generation: { increment: 1 } } });
  return final.head;
}
