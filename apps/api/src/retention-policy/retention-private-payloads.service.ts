import { assertRetentionRunFence, type RetentionRunFence } from './retention-run-fence';
import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { RETENTION_POLICY_VERSION } from './retention-category-policy';
import { PRIVATE_REPLAY_REDACTED, isPrivateReplayRedacted } from '../common/idempotency-retention';
import { MINIMIZED_RECEIPT, isMinimized, residualReplayDigest } from '../pii-erasure/pii-retained-receipt';
import { parseResidualSelection, parseCurrentTextSelection, parseIdentitySelection, parsePortalSelection, parseMessengerSelection } from '../pii-erasure/pii-residual-erasure.types';
import { canonicalReviewJson } from '../inbox/extraction/inbox-extraction-review-snapshot';
import { readErasureSubject } from '../pii-erasure/pii-journal-subject';

const DAY = 86400000;
const TABLES = { residual: 'pii_residual_operations', legacy_job: 'data_erasure_jobs', api_replay: 'api_idempotency_keys', portal_replay: 'portal_api_idempotency_keys', extraction_action: 'email_extraction_actions', extraction_job: 'email_extraction_jobs' } as const;
export type PrivatePayloadSource = keyof typeof TABLES;
export const PRIVATE_PAYLOAD_SOURCES = Object.keys(TABLES) as PrivatePayloadSource[];
type Row = Record<string, any> & { id: string };
export interface PrivatePayloadCandidate {
  source: PrivatePayloadSource; id: string; categoryId: string; fingerprint: string;
  eligible: boolean; reason: string; deadline: string | null;
}
const epoch = (value: unknown) => typeof value === 'string' || value instanceof Date ? new Date(value).getTime() : NaN;
const fingerprint = (row: Row) => createHash('sha256').update(JSON.stringify(row)).digest('hex');
const POLICIES = new Set(['confirmed-personal-fields-preserve-evidence/v1', 'confirmed-current-text/v1', 'confirmed-staff-contact/v1', 'confirmed-portal-subject/v1', 'confirmed-messenger-subject/v1']);
/** Closed metadata allowlist: never copy spans, names, free text, pathnames or raw keys. */
function metadata(value: unknown): any {
  if (Array.isArray(value)) return value.map(metadata);
  if (!value || typeof value !== 'object') return {};
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (['id', 'contactId', 'family', 'kind', 'store', 'effect', 'portalUserId', 'membershipId', 'parentId', 'parentType', 'outcome', 'state', 'reason', 'field'].includes(key) && typeof item === 'string') result[key] = item;
    if (['wholeField', 'subjectConfirmed', 'notEvidence'].includes(key) && typeof item === 'boolean') result[key] = item;
    if (key === 'fields' && Array.isArray(item)) result[key] = item.map(field => typeof field === 'string' ? field : metadata(field));
    if (['targets', 'files', 'credentials'].includes(key) && Array.isArray(item)) result[key] = metadata(item);
  }
  return result;
}

/** Internal bounded adapter. Activation and first production approval belong to U7. */
@Injectable()
export class RetentionPrivatePayloadsService {
  constructor(private readonly prisma: PrismaService) {}

  private validate(tenantId: string, source: PrivatePayloadSource) {
    if (!tenantId?.trim() || !Object.prototype.hasOwnProperty.call(TABLES, source)) throw new BadRequestException('Invalid private retention scope');
  }
  private async rows(db: Prisma.TransactionClient, tenantId: string, source: PrivatePayloadSource, after: string | null, limit: number, id?: string): Promise<Row[]> {
    const extra = source === 'extraction_job' ? Prisma.sql`, EXISTS (SELECT 1 FROM email_extraction_reviews v WHERE v."jobId" = r.id) AS "hasReview"` : Prisma.empty;
    const rows = await db.$queryRaw<Array<{ row: Row }>>(Prisma.sql`SELECT to_jsonb(s) AS row FROM (
      SELECT r.* ${extra} FROM ${Prisma.raw(TABLES[source])} r WHERE r."tenantId"::text = ${tenantId}
      ${after ? Prisma.sql`AND r.id > ${after}::uuid` : Prisma.empty}
      ${id ? Prisma.sql`AND r.id = ${id}::uuid` : Prisma.empty} ORDER BY r.id LIMIT ${limit}) s`);
    return rows.map(r => r.row);
  }
  private assess(source: PrivatePayloadSource, row: Row, now: Date): PrivatePayloadCandidate {
    const categoryId = source === 'legacy_job' ? 'completed_erasure_payload' : source === 'residual' ? row.state === 'preview' ? 'unused_erasure_preview' : 'completed_erasure_payload'
      : source === 'extraction_job' ? 'terminal_private_payload_without_ttl' : 'expired_private_payload';
    const base: PrivatePayloadCandidate = { source, id: row.id, categoryId, fingerprint: fingerprint(row), eligible: false, reason: 'unknown_or_active', deadline: null };
    // targetEmail still participates in native subject authorization. U6 owns
    // its atomic journal export + stable-subject transition, not a TTL rewrite.
    if (source === 'legacy_job') {
      if (row.payloadClearedAt) return { ...base, reason: 'already_minimized' };
      if (!readErasureSubject(row.subjectReceiptJson) || !Number.isFinite(epoch(row.replayJournalAckAt))) return { ...base, reason: 'unsupported_until_journal_subject_transition' };
      if (row.status !== 'completed') return { ...base, reason: 'running_or_unknown_outcome' };
      const deadline = epoch(row.completedAt) + 30 * DAY;
      if (!Number.isFinite(deadline)) return { ...base, reason: 'unknown_terminal_date' };
      return { ...base, deadline: new Date(deadline).toISOString(), eligible: deadline <= now.getTime(), reason: deadline <= now.getTime() ? 'eligible' : 'retention_window' };
    }
    let deadline: number;
    if (source === 'residual') {
      if (row.payloadClearedAt || isMinimized(row.selectionJson)) return { ...base, reason: 'already_minimized' };
      if (!POLICIES.has(row.policyVersion) || !row.selectionJson || typeof row.selectionJson !== 'object' || !Array.isArray(row.resultJson)) return { ...base, reason: 'unsupported_payload_version' };
      try {
        const parsers: Record<string, (input: unknown) => unknown> = { 'current_text/v1': parseCurrentTextSelection, 'staff_contact/v1': parseIdentitySelection, 'portal_subject/v1': parsePortalSelection, 'messenger_subject/v1': parseMessengerSelection };
        const kind = row.selectionJson.kind;
        if (kind === 'activity_files' || kind === 'local_files/v2') {
          if (!Array.isArray(row.selectionJson.files) || !Array.isArray(row.sourcesJson?.files)) throw new Error('Invalid files');
        } else if (kind && !parsers[kind]) throw new Error('Unknown selection');
        else (parsers[kind] ?? parseResidualSelection)(row.selectionJson);
      } catch { return { ...base, reason: 'unsupported_payload_version' }; }
      if (row.state === 'preview') deadline = epoch(row.expiresAt) + DAY;
      else if (row.state === 'completed_with_exceptions') {
        if (!Number.isFinite(epoch(row.replayJournalAckAt)) || row.replayJournalDigest !== residualReplayDigest(row as Parameters<typeof residualReplayDigest>[0])) return { ...base, reason: 'restore_journal_not_acknowledged' };
        deadline = epoch(row.completedAt) + 30 * DAY;
      }
      else return { ...base, reason: 'running_or_unknown_outcome' };
    } else if (source === 'api_replay' || source === 'portal_replay') {
      if (isPrivateReplayRedacted(row.responseJson)) return { ...base, reason: 'already_minimized' };
      if (row.statusCode !== 200 || row.leaseUntil) return { ...base, reason: 'running_or_unknown_outcome' };
      // Current company workspace responses are private; financial, stock,
      // quotations, unknown DTOs and portal commercial decisions are evidence.
      const companyId = row.responseJson?.company?.id;
      if (source !== 'api_replay' || typeof companyId !== 'string' || !/^[a-f\d-]{36}$/i.test(companyId)
        || !((row.method === 'POST' && row.path === '/api/v1/companies') || (row.method === 'PATCH' && row.path === `/api/v1/companies/${companyId}`))) return { ...base, reason: 'business_or_unknown_receipt_preserved' };
      deadline = epoch(row.expiresAt) + DAY;
    } else if (source === 'extraction_action') {
      if (isMinimized(row.preparedJson)) return { ...base, reason: 'already_minimized' };
      if (row.committedAt || row.confirmOperationId || row.receiptJson) return { ...base, reason: 'committed_source_evidence_preserved' };
      if (row.preparedJson?.schemaVersion !== 1 || !['rfq.create', 'rfq.add', 'quotation.create', 'quotation.add', 'product.create', 'company.create'].includes(row.kind)
        || row.preparedJson.kind !== row.kind || row.preparedJson.review?.id !== row.reviewId
        || createHash('sha256').update(canonicalReviewJson(row.preparedJson)).digest('hex') !== row.preparedHash) return { ...base, reason: 'unsupported_payload_version' };
      deadline = epoch(row.expiresAt) + DAY;
    } else {
      if (row.hasReview || row.status === 'completed') return { ...base, reason: 'canonical_review_source_preserved' };
      if (row.status !== 'failed') return { ...base, reason: 'running_or_unknown_outcome' };
      if (row.payloadClearedAt) return { ...base, reason: 'already_minimized' };
      deadline = epoch(row.terminalAt) + 7 * DAY;
    }
    if (!Number.isFinite(deadline)) return { ...base, reason: 'unknown_terminal_date' };
    return { ...base, deadline: new Date(deadline).toISOString(), eligible: deadline <= now.getTime(), reason: deadline <= now.getTime() ? 'eligible' : 'retention_window' };
  }
  private async held(db: Prisma.TransactionClient, tenantId: string, candidate: PrivatePayloadCandidate, row: Row) {
    const principal = candidate.source === 'portal_replay' ? 'portal_user' : 'auth_user';
    const principalId = row.actorUserId ?? row.userId ?? row.portalUserId ?? row.actorId ?? row.requestedByUserId;
    const rows = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT id FROM retention_holds
      WHERE "tenantId" = ${tenantId} AND "releasedAt" IS NULL AND ("categoryId" IS NULL OR ("categoryId" = ${candidate.categoryId} AND (
        "subjectType" IS NULL OR ("subjectType" = ${candidate.source} AND "subjectId" = ${candidate.id}) OR
        ("subjectType" = ${principal} AND "subjectId" = ${String(principalId ?? '')})))) LIMIT 1`);
    return rows.length > 0;
  }
  async preview(tenantId: string, source: PrivatePayloadSource, after: string | null = null, limit = 50, now = new Date()) {
    this.validate(tenantId, source);
    if (!Number.isFinite(now.getTime()) || !Number.isInteger(limit) || limit < 1 || limit > 100 || (after && !/^[a-f\d-]{36}$/i.test(after))) throw new BadRequestException('Invalid private retention page');
    const rows = await this.rows(this.prisma, tenantId, source, after, limit + 1), items: PrivatePayloadCandidate[] = [];
    for (const row of rows.slice(0, limit)) {
      const candidate = this.assess(source, row, now);
      items.push(await this.held(this.prisma, tenantId, candidate, row) ? { ...candidate, eligible: false, reason: 'hold' } : candidate);
    }
    return { items, nextCursor: rows.length > limit ? items[items.length - 1]!.id : null };
  }
  async cleanup(tenantId: string, expected: PrivatePayloadCandidate, revision: number, now = new Date(), fence?: RetentionRunFence) {
    this.validate(tenantId, expected.source);
    if (!/^[a-f\d-]{36}$/i.test(expected.id) || !Number.isFinite(now.getTime())) throw new BadRequestException('Invalid private cleanup');
    return this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`retention-policy:${tenantId}`}, 0))`;
      await assertRetentionRunFence(tx, tenantId, fence, true);
      const state = await tx.retentionExecutionState.findUnique({ where: { tenantId } });
      if (!state || state.mode !== 'active' || state.policyVersion !== RETENTION_POLICY_VERSION || state.revision !== revision || !state.approvedRunId) throw new ConflictException('Private cleanup is not activated for this revision');
      await tx.$queryRaw(Prisma.sql`SELECT id FROM ${Prisma.raw(TABLES[expected.source])} WHERE "tenantId"::text = ${tenantId} AND id = ${expected.id}::uuid FOR UPDATE`);
      const row = (await this.rows(tx, tenantId, expected.source, null, 1, expected.id))[0];
      if (!row) return { status: 'missing', id: expected.id };
      const candidate = this.assess(expected.source, row, now);
      if (candidate.fingerprint !== expected.fingerprint) return { status: 'source_changed', id: row.id };
      if (!candidate.eligible) return { status: candidate.reason, id: row.id };
      if (await this.held(tx, tenantId, candidate, row)) return { status: 'hold', id: row.id };
      if (expected.source === 'legacy_job') {
        await tx.dataErasureJob.update({ where: { id: row.id }, data: { targetEmail: '[erased]', requestedBy: '[erased]', errorJson: Prisma.DbNull, payloadClearedAt: now } });
      } else if (expected.source === 'residual') {
        const selection = { ...metadata(row.selectionJson), retention: MINIMIZED_RECEIPT };
        // Only parent IDs survive for native file authorization. No storage paths.
        const sources = { files: Array.isArray(row.sourcesJson?.files) ? metadata(row.sourcesJson.files) : [] };
        await tx.piiResidualOperation.update({ where: { id: row.id }, data: { selectionJson: selection,
          // Native result arrays are already value-free execution evidence
          // (IDs, field names, effect flags/counts, outcomes and reason codes).
          // Keep the established DB lifecycle CHECK. Minimized preview remains
          // a non-executed preview; native DTO exposes expired and confirm denies it.
          sourcesJson: sources, payloadClearedAt: now } });
      } else if (expected.source === 'api_replay') {
        await tx.apiIdempotencyKey.update({ where: { id: row.id }, data: { responseJson: PRIVATE_REPLAY_REDACTED } });
      } else if (expected.source === 'extraction_action') {
        await tx.emailExtractionAction.update({ where: { id: row.id }, data: { preparedJson: { retention: MINIMIZED_RECEIPT } } });
      } else if (expected.source === 'extraction_job') {
        await tx.$executeRaw`UPDATE email_extraction_jobs SET "sourceSnapshotJson" = NULL, "providerResponseId" = NULL, "payloadClearedAt" = ${now} WHERE id = ${row.id}::uuid`;
        await tx.emailExtractedItem.deleteMany({ where: { tenantId, jobId: row.id } });
      }
      return { status: 'cleaned', id: row.id };
    });
  }
}
