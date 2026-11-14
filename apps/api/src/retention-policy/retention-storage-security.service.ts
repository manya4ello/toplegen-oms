import { assertRetentionRunFence, type RetentionRunFence } from './retention-run-fence';
import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { inspectErasureFile, uniqueErasureStorage, unlinkErasureFile } from '../pii-erasure/pii-file-storage';
import { RETENTION_POLICY_VERSION, retentionDeadline } from './retention-category-policy';

const TABLES = { login_attempt: 'auth_login_attempts', security_audit: 'auth_audit_events', temporary_attachment: 'attachments' } as const;
export type StorageSecuritySource = keyof typeof TABLES;
export const STORAGE_SECURITY_SOURCES = Object.keys(TABLES) as StorageSecuritySource[];
type Row = Record<string, any> & { id: string };
export interface StorageSecurityCandidate {
  source: StorageSecuritySource; id: string; categoryId: string; fingerprint: string;
  eligible: boolean; reason: string; deadline: string | null;
}
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const SECURITY_ACTIONS = ['auth.login', 'auth.login_blocked'];
const digest = (row: Row) => createHash('sha256').update(JSON.stringify(row, Object.keys(row).filter(k => !['retentionDeletionDigest', 'uploadState'].includes(k)).sort())).digest('hex');

/** Internal selectors only. U7 owns scheduling and reviewed run admission. */
@Injectable()
export class RetentionStorageSecurityService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}
  private validate(tenant: string, source: StorageSecuritySource) {
    if (!tenant?.trim() || !Object.hasOwn(TABLES, source)) throw new BadRequestException('Invalid storage/security retention scope');
  }
  private async rows(db: Prisma.TransactionClient, tenant: string, source: StorageSecuritySource, after: string | null, limit: number, id?: string): Promise<Row[]> {
    const scope = source === 'login_attempt' ? Prisma.sql`r."retentionTenantId" = ${tenant}` : Prisma.sql`r."tenantId" = ${tenant}`;
    const result = await db.$queryRaw<Array<{ row: Row }>>(Prisma.sql`SELECT to_jsonb(r) AS row FROM ${Prisma.raw(TABLES[source])} r WHERE ${scope}
      ${source === 'security_audit' ? Prisma.sql`AND r.action IN ('auth.login', 'auth.login_blocked')` : Prisma.empty}
      ${after ? Prisma.sql`AND r.id > ${after}::uuid` : Prisma.empty} ${id ? Prisma.sql`AND r.id = ${id}::uuid` : Prisma.empty}
      ORDER BY r.id LIMIT ${limit}`);
    return result.map(r => r.row);
  }
  private async assess(db: Prisma.TransactionClient, source: StorageSecuritySource, row: Row, now: Date): Promise<StorageSecurityCandidate> {
    const base: StorageSecurityCandidate = { source, id: row.id, categoryId: source === 'temporary_attachment' ? 'temporary_uploads' : 'security_events', fingerprint: digest(row), eligible: false, reason: 'protected', deadline: null };
    if (source === 'login_attempt' && !['resolved_user', 'single_company_installation'].includes(row.retentionAttribution)) return { ...base, reason: 'unknown_attribution' };
    if (source === 'security_audit' && !SECURITY_ACTIONS.includes(row.action)) return base;
    const time = source === 'temporary_attachment' ? row.retentionLastActivityAt : row.attemptedAt ?? row.createdAt;
    if (!time) return { ...base, reason: 'unknown_activity' };
    const deadline = retentionDeadline(new Date(time), source === 'temporary_attachment' ? { unit: 'days', value: 7 } : { unit: 'calendar_months', value: 24 });
    if (!deadline) return { ...base, reason: 'unknown_activity' };
    base.deadline = deadline.toISOString();
    if (deadline > now) return { ...base, reason: 'retention_window' };
    if (source === 'temporary_attachment') {
      // All normal ready attachments are business material, not temporary files.
      // Native failed-upload recovery remains separate and keeps its own leases.
      if (!['pending', 'cleanup', 'retention_pending'].includes(row.uploadState) || row.piiErasureOperationId
        || row.operationKeyHash || row.sharedOperationKeyHash || row.inboundEmailOperationKeyHash
        || (row.uploadLeaseUntil && new Date(row.uploadLeaseUntil) > now)) return { ...base, reason: 'linked_or_owned_upload' };
      // Only failed, unkeyed uploads to deleted activity parents can be proven
      // temporary. Other entity families may carry financial/legal evidence.
      if (row.entityType !== 'activity' || row.category !== 'other' || !uuid.test(row.entityId)) return { ...base, reason: 'protected_parent_family' };
      const links = await db.$queryRaw<Array<{ linked: boolean }>>(Prisma.sql`SELECT (
        EXISTS (SELECT 1 FROM crm_activities WHERE id = ${row.entityId}::uuid) OR
        EXISTS (SELECT 1 FROM proc_supplier_response_evidence_artifacts WHERE "attachmentId" = ${row.id}::uuid) OR
        EXISTS (SELECT 1 FROM sales_intake_email_attachments WHERE "attachmentId" = ${row.id}::uuid) OR
        EXISTS (SELECT 1 FROM proc_purchase_order_receipt_imports WHERE "attachmentId" = ${row.id}::uuid) OR
        EXISTS (SELECT 1 FROM external_intake_sources WHERE "attachmentId" = ${row.id}::uuid)
      ) AS linked`);
      if (links[0]?.linked !== false) return { ...base, reason: 'reference_or_active_work' };
      if (!row.storageKey) return { ...base, reason: 'unknown_storage' };
    }
    return { ...base, eligible: true, reason: 'eligible' };
  }
  private async held(db: Prisma.TransactionClient, tenant: string, candidate: StorageSecurityCandidate, row: Row) {
    const holds = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT id FROM retention_holds WHERE "tenantId" = ${tenant} AND "releasedAt" IS NULL
      AND ("categoryId" IS NULL OR ("categoryId" = ${candidate.categoryId} AND ("subjectType" IS NULL OR
      ("subjectType" = ${candidate.source} AND "subjectId" = ${candidate.id}) OR
      ("subjectType" = 'auth_user' AND "subjectId" = ${String(row.userId ?? row.actorUserId ?? '')})))) LIMIT 1`);
    return holds.length > 0;
  }
  async preview(tenant: string, source: StorageSecuritySource, after: string | null = null, limit = 50, now = new Date()) {
    this.validate(tenant, source);
    if (!Number.isFinite(now.getTime()) || !Number.isInteger(limit) || limit < 1 || limit > 100 || (after && !uuid.test(after))) throw new BadRequestException('Invalid storage/security page');
    const rows = await this.rows(this.prisma, tenant, source, after, limit + 1), items: StorageSecurityCandidate[] = [];
    for (const row of rows.slice(0, limit)) {
      const candidate = await this.assess(this.prisma, source, row, now);
      items.push(await this.held(this.prisma, tenant, candidate, row) ? { ...candidate, eligible: false, reason: 'hold' } : candidate);
    }
    return { items, nextCursor: rows.length > limit ? items.at(-1)!.id : null,
      // Never disclose unscoped identifiers/counts in a tenant report.
      exceptions: source === 'login_attempt' ? ['legacy_unattributed_attempts_require_installation_review'] : [] };
  }
  async cleanup(tenant: string, expected: StorageSecurityCandidate, revision: number, now = new Date(), fence?: RetentionRunFence) {
    this.validate(tenant, expected.source);
    if (!uuid.test(expected.id) || !Number.isFinite(now.getTime())) throw new BadRequestException('Invalid storage/security cleanup');
    const perform = async (finalize: boolean) => this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`retention-policy:${tenant}`}, 0))`;
      await assertRetentionRunFence(tx, tenant, fence, true);
      const state = await tx.retentionExecutionState.findUnique({ where: { tenantId: tenant } });
      if (!state || state.mode !== 'active' || state.policyVersion !== RETENTION_POLICY_VERSION || state.revision !== revision || !state.approvedRunId) throw new ConflictException('Storage/security cleanup is not activated');
      await tx.$queryRaw(Prisma.sql`SELECT id FROM ${Prisma.raw(TABLES[expected.source])} WHERE id = ${expected.id}::uuid FOR UPDATE`);
      const row = (await this.rows(tx, tenant, expected.source, null, 1, expected.id))[0];
      if (!row) return { status: 'missing', id: expected.id };
      const candidate = await this.assess(tx, expected.source, row, now);
      if (candidate.fingerprint !== expected.fingerprint) return { status: 'source_changed', id: row.id };
      if (!candidate.eligible || await this.held(tx, tenant, candidate, row)) return { status: candidate.eligible ? 'hold' : candidate.reason, id: row.id };
      if (expected.source === 'temporary_attachment') {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('pii-file-storage-identities', 0))`;
        const until = Date.now() + 5000;
        const unique = await uniqueErasureStorage(tx, row.storageKey, until);
        if (unique !== 'unique') return { status: unique, id: row.id };
        if (!row.retentionDeletionDigest) {
          const file = inspectErasureFile(row.storageKey, row.fileSize);
          await tx.$executeRaw`UPDATE attachments SET "uploadState" = 'retention_pending', "retentionDeletionDigest" = ${file.digest} WHERE id = ${row.id}::uuid`;
          return { status: 'prepared', id: row.id };
        }
        if (!finalize) return { status: 'prepared', id: row.id };
        unlinkErasureFile(row.storageKey, row.fileSize, row.retentionDeletionDigest, until);
        await tx.$executeRaw`DELETE FROM attachments WHERE id = ${row.id}::uuid`;
        await tx.$executeRaw`UPDATE tenants SET "storageUsedBytes" = GREATEST(0, "storageUsedBytes" - ${BigInt(row.fileSize)}) WHERE id = ${tenant}::uuid`;
      } else {
        await tx.$executeRaw(Prisma.sql`DELETE FROM ${Prisma.raw(TABLES[expected.source])} WHERE id = ${row.id}::uuid`);
      }
      return { status: 'cleaned', id: row.id };
    });
    let result = await perform(false);
    if (result.status === 'prepared') result = await perform(true);
    if (result.status === 'cleaned' && expected.source === 'security_audit') this.audit.invalidateCache();
    return result;
  }
}
