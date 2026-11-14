import { BadRequestException, ConflictException, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma, type RetentionRun } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PiiErasureJournalService } from '../pii-erasure/pii-erasure-journal.service';
import { CREDENTIAL_SOURCES, RetentionCredentialsService } from './retention-credentials.service';
import { PRIVATE_PAYLOAD_SOURCES, RetentionPrivatePayloadsService } from './retention-private-payloads.service';
import { STORAGE_SECURITY_SOURCES, RetentionStorageSecurityService } from './retention-storage-security.service';
import { REVIEW_SOURCES, RetentionReviewCandidatesService } from './retention-review-candidates.service';
import { RETENTION_CATEGORIES, RETENTION_POLICY_VERSION, RETENTION_REPORT_MAX_AGE_MS } from './retention-category-policy';
import { assertRetentionRunFence, type RetentionRunFence } from './retention-run-fence';
import { readDiagnosticProof } from './retention-diagnostics-proof';

interface Candidate { id: string; source: string; categoryId: string; fingerprint: string; eligible: boolean; reason: string; deadline: string | null; reviewReady?: boolean }
interface Page { items: Candidate[]; nextCursor: string | null; exceptions?: readonly string[]; exclusions?: readonly string[] }
interface Source { key: string; preview: (tenant: string, after: string | null, now: Date) => Promise<Page>; cleanup?: (tenant: string, item: Candidate, revision: number, now: Date, fence: RetentionRunFence) => Promise<{ status: string }> }
interface Counter { categoryId: string; status: string; candidateCount: number | null; scanned: number; reviewReady: number; held: number; cleaned: number; skipped: number; reasons: Record<string, number> }
interface Checkpoint { source: number; after: string | null }
interface Summary { schemaVersion: number; categories: Counter[]; exclusions: string[]; executionReady: boolean; reasonCodes: string[] }
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const LEASE_MS = 120_000;
const DAY = 86_400_000;
const MAX_ITEMS = 100;

/** Finite source list, bounded pages, and one durable lease per tenant. */
@Injectable()
export class RetentionSweepService {
  private readonly logger = new Logger(RetentionSweepService.name);
  private running = false;
  constructor(private readonly prisma: PrismaService, private readonly context: TenantContextService,
    private readonly credentials: RetentionCredentialsService, private readonly payloads: RetentionPrivatePayloadsService,
    private readonly storage: RetentionStorageSecurityService, private readonly review: RetentionReviewCandidatesService,
    private readonly journal: PiiErasureJournalService) {}

  private sources(): Source[] {
    return [
      ...CREDENTIAL_SOURCES.map(source => ({ key: `credentials:${source}`, preview: (t: string, c: string | null, n: Date) => this.credentials.preview(t, source, c, 25, n), cleanup: (t: string, i: Candidate, r: number, n: Date, f: RetentionRunFence) => this.credentials.cleanup(t, { ...i, source } as Parameters<RetentionCredentialsService['cleanup']>[1], r, n, f) })),
      ...PRIVATE_PAYLOAD_SOURCES.map(source => ({ key: `payloads:${source}`, preview: (t: string, c: string | null, n: Date) => this.payloads.preview(t, source, c, 25, n), cleanup: (t: string, i: Candidate, r: number, n: Date, f: RetentionRunFence) => this.payloads.cleanup(t, { ...i, source }, r, n, f) })),
      ...STORAGE_SECURITY_SOURCES.map(source => ({ key: `storage:${source}`, preview: (t: string, c: string | null, n: Date) => this.storage.preview(t, source, c, 25, n), cleanup: (t: string, i: Candidate, r: number, n: Date, f: RetentionRunFence) => this.storage.cleanup(t, { ...i, source }, r, n, f) })),
      ...REVIEW_SOURCES.map(source => ({ key: `review:${source}`, preview: (t: string, c: string | null, n: Date) => this.review.preview(t, source, c, 25, n) })),
    ];
  }

  async readiness(tenant: string) {
    const journal = await this.journal.readiness(tenant);
    const diagnostics = readDiagnosticProof(tenant, RETENTION_POLICY_VERSION);
    const reasonCodes = [...journal.reasonCodes, ...diagnostics.reasonCodes];
    return { ready: journal.ready && diagnostics.ready, reasonCodes, journal, diagnostics };
  }

  private initial(): Summary {
    return { schemaVersion: 2, categories: RETENTION_CATEGORIES.map(c => ({ categoryId: c.id,
      status: c.action === 'preserve' ? 'preserved_by_policy' : c.action === 'delegated_existing' ? 'managed_separately' : c.id === 'personal_caches' ? 'native_erasure_invalidation' : c.id === 'diagnostic_logs' ? 'blocked' : 'incomplete',
      candidateCount: c.action === 'preserve' || c.action === 'delegated_existing' || ['personal_caches', 'diagnostic_logs'].includes(c.id) ? null : 0,
      scanned: 0, reviewReady: 0, held: 0, cleaned: 0, skipped: 0, reasons: {} })), exclusions: [], executionReady: false, reasonCodes: [] };
  }

  private locked<T>(tenant: string, work: (tx: Prisma.TransactionClient) => Promise<T>) {
    return this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`retention-policy:${tenant}`}, 0))`;
      return work(tx);
    });
  }

  private async claim(tenant: string, kind: 'preview' | 'sweep', actor: string, reportId?: string): Promise<{ finished: RetentionRun } | { run: RetentionRun; fence: RetentionRunFence } | null> {
    if (!tenant || (reportId && !UUID.test(reportId))) throw new BadRequestException('Invalid retention run');
    return this.locked(tenant, async tx => {
      const now = (await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`)[0]!.now;
      const state = await tx.retentionExecutionState.upsert({ where: { tenantId: tenant }, update: {}, create: { tenantId: tenant, policyVersion: RETENTION_POLICY_VERSION } });
      if (state.leaseToken && state.leaseExpiresAt && state.leaseExpiresAt > now!) throw new ConflictException('Retention run already in progress');
      if (kind === 'sweep' && (state.mode !== 'active' || !state.approvedRunId || state.policyVersion !== RETENTION_POLICY_VERSION)) return null;
      const id = reportId ?? (kind === 'sweep' ? state.sweepRunId : null);
      let run = id ? await tx.retentionRun.findFirst({ where: { id, tenantId: tenant, kind } }) : null;
      if (reportId && !run) throw new BadRequestException('Retention report not found');
      if (run && (run.policyVersion !== RETENTION_POLICY_VERSION || run.policyRevision !== state.revision || (kind === 'preview' && run.expiresAt <= now!))) {
        if (kind === 'preview') throw new ConflictException('Candidate report is stale; start a new preview');
        run = null;
      }
      if (run?.status === 'complete' || run?.status === 'blocked') {
        if (kind === 'sweep') {
          // Recover a crash after the final checkpoint but before release().
          // A terminal pointer must never pin all future daily passes.
          await tx.retentionExecutionState.update({ where: { tenantId: tenant }, data: {
            currentRunId: null, sweepRunId: null, leaseToken: null, leaseExpiresAt: null,
            nextSweepAt: state.nextSweepAt ?? new Date(now.getTime() + DAY),
          } });
        }
        return { finished: run };
      }
      if (!run && kind === 'sweep' && state.nextSweepAt && state.nextSweepAt > now!) return null;
      run ??= await tx.retentionRun.create({ data: { tenantId: tenant, policyVersion: RETENTION_POLICY_VERSION,
        policyRevision: state.revision, kind, status: 'incomplete', createdBy: actor, createdAt: now!, expiresAt: new Date(now!.getTime() + (kind === 'preview' ? RETENTION_REPORT_MAX_AGE_MS : 7 * DAY)),
        summaryJson: this.initial() as unknown as Prisma.InputJsonValue, checkpointJson: { source: 0, after: null } } });
      const token = randomUUID();
      const claimed = await tx.retentionExecutionState.update({ where: { tenantId: tenant }, data: {
        currentRunId: run.id, leaseToken: token, leaseEpoch: { increment: 1 }, leaseExpiresAt: new Date(now!.getTime() + LEASE_MS), ...(kind === 'sweep' ? { sweepRunId: run.id } : {}),
      } });
      return { run, fence: { runId: run.id, token, epoch: claimed.leaseEpoch } };
    });
  }

  private async checkpoint(tenant: string, run: RetentionRun, fence: RetentionRunFence, point: Checkpoint, summary: Summary, status: string) {
    return this.locked(tenant, async tx => {
      await assertRetentionRunFence(tx, tenant, fence);
      const state = await tx.retentionExecutionState.findUniqueOrThrow({ where: { tenantId: tenant } });
      if (state.revision !== run.policyRevision || state.policyVersion !== run.policyVersion || (run.kind === 'sweep' && state.mode !== 'active')) throw new ConflictException('Retention policy changed during run');
      const updated = await tx.retentionRun.update({ where: { id: run.id, tenantId: tenant }, data: {
        status, checkpointJson: point as unknown as Prisma.InputJsonValue, summaryJson: summary as unknown as Prisma.InputJsonValue,
      } });
      await tx.$executeRaw`UPDATE retention_execution_states SET "leaseExpiresAt" = clock_timestamp() + interval '120 seconds' WHERE "tenantId" = ${tenant}`;
      return updated;
    });
  }

  private async release(tenant: string, run: RetentionRun, fence: RetentionRunFence, finished: boolean) {
    await this.locked(tenant, async tx => {
      const result = await tx.retentionExecutionState.updateMany({ where: { tenantId: tenant, leaseToken: fence.token, leaseEpoch: fence.epoch, currentRunId: run.id }, data: { leaseToken: null, leaseExpiresAt: null,
        ...(finished ? { currentRunId: null, ...(run.kind === 'sweep' ? { sweepRunId: null } : {}) } : {}),
      } });
      if (result.count && finished && run.kind === 'sweep') await tx.$executeRaw`UPDATE retention_execution_states SET "nextSweepAt" = clock_timestamp() + interval '1 day' WHERE "tenantId" = ${tenant}`;
    });
  }

  /** One bounded request; caller resumes the same report, never an unbounded scan. */
  async preview(tenant: string, actor: string, reportId?: string) { return this.run(tenant, 'preview', actor, reportId); }

  async run(tenant: string, kind: 'preview' | 'sweep', actor: string, reportId?: string): Promise<RetentionRun | null> {
    const readiness = await this.readiness(tenant);
    if (kind === 'sweep') {
      const state = await this.prisma.retentionExecutionState.findUnique({ where: { tenantId: tenant } });
      if (!state || state.mode !== 'active') return null;
    }
    const claimed = await this.claim(tenant, kind, actor, reportId);
    if (!claimed) return null;
    if ('finished' in claimed) return claimed.finished!;
    const { run, fence } = claimed;
    const sources = this.sources(), summary = run.summaryJson as unknown as Summary;
    let point = run.checkpointJson as unknown as Checkpoint;
    if (!Number.isInteger(point.source)) point = { source: 0, after: null };
    summary.executionReady = readiness.ready; summary.reasonCodes = readiness.reasonCodes;
    const diagnostics = summary.categories.find(c => c.categoryId === 'diagnostic_logs');
    if (diagnostics) diagnostics.status = readiness.diagnostics?.ready ? 'managed_separately' : 'blocked';
    if (readiness.diagnostics?.proof) summary.exclusions = [...new Set([...summary.exclusions, ...readiness.diagnostics.proof.exclusions.map(code => `diagnostics:${code}`)])];
    let processed = 0, pages = 0, finished = false, output = run;
    try {
      if (kind === 'sweep' && !readiness.ready) {
        finished = true;
        return await this.checkpoint(tenant, run, fence, point, summary, 'blocked');
      }
      while (point.source < sources.length && processed < MAX_ITEMS && pages++ < sources.length + 4) {
        const source = sources[point.source]!;
        const page = await source.preview(tenant, point.after, run.createdAt);
        summary.exclusions = [...new Set([...summary.exclusions, ...(page.exceptions ?? []), ...(page.exclusions ?? [])])];
        for (const item of page.items) {
          if (processed >= MAX_ITEMS) break;
          const counter = summary.categories.find(c => c.categoryId === item.categoryId);
          if (!counter) throw new Error('UNKNOWN_RETENTION_CATEGORY');
          // Exceptions are fixed adapter reason codes, never raw errors or payloads.
          let outcome = item.reason;
          if (kind === 'sweep' && item.eligible && source.cleanup) {
            const currentReadiness = await this.journal.readiness(tenant);
            if (!currentReadiness.ready) throw new ConflictException('Erasure journal no longer ready');
            outcome = (await source.cleanup(tenant, item, run.policyRevision, run.createdAt, fence)).status;
          }
          counter.scanned++; if (item.eligible) counter.candidateCount = (counter.candidateCount ?? 0) + 1;
          if (item.reviewReady) counter.reviewReady++;
          if (outcome === 'hold') counter.held++;
          if (outcome === 'cleaned') counter.cleaned++; else if (kind === 'sweep') counter.skipped++;
          counter.reasons[outcome] = (counter.reasons[outcome] ?? 0) + 1;
          point.after = item.id; processed++;
          output = await this.checkpoint(tenant, run, fence, point, summary, 'incomplete');
        }
        if (!page.nextCursor && (page.items.length === 0 || point.after === page.items.at(-1)?.id)) {
          point = { source: point.source + 1, after: null };
          output = await this.checkpoint(tenant, run, fence, point, summary, 'incomplete');
        }
      }
      finished = point.source === sources.length;
      if (finished) {
        for (const category of summary.categories) if (category.status === 'incomplete') category.status = 'complete_with_exclusions';
        output = await this.checkpoint(tenant, run, fence, point, summary, readiness.ready ? 'complete' : 'blocked');
      }
      return output;
    } catch {
      // Keep the failed item cursor unchanged. A subsequent request retries it;
      // committed cleanup is natively idempotent if checkpointing was interrupted.
      summary.reasonCodes = [...new Set([...summary.reasonCodes, 'source_or_run_failed'])];
      try { await this.checkpoint(tenant, run, fence, point, summary, 'failed'); } catch { /* lease owner changed: never overwrite successor */ }
      throw new ConflictException('Retention run interrupted; inspect and resume the report');
    } finally { await this.release(tenant, run, fence, finished); }
  }

  // New pass at most once a day; unfinished passes resume a bounded chunk.
  @Cron('*/5 * * * *', { name: 'approved-retention', timeZone: 'UTC' })
  async scheduled(): Promise<void> {
    if (!this.prisma.connectionEnabled || this.running) return;
    this.running = true;
    try {
      const states = await this.context.runUnscoped(() => this.prisma.retentionExecutionState.findMany({ where: { mode: 'active', policyVersion: RETENTION_POLICY_VERSION }, select: { tenantId: true }, orderBy: { tenantId: 'asc' }, take: 100 }));
      for (const state of states) {
        try { await this.context.run(state.tenantId, () => this.run(state.tenantId, 'sweep', 'retention-scheduler')); }
        catch { this.logger.warn('Retention run failed; inspect tenant retention reports'); }
      }
    } finally { this.running = false; }
  }
}
