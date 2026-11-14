import { Injectable } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { JournalTransport, journalConfiguration, journalJson } from './pii-journal-transport';
import { ErasureInstruction, validateInstructions } from './pii-journal-instructions';
import { residualReplayDigest } from './pii-retained-receipt';
import { captureErasureSubject } from './pii-journal-subject';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

type Db = Prisma.TransactionClient;
@Injectable()
export class PiiErasureJournalService {
  constructor(private readonly prisma: PrismaService) {}
  transport(): JournalTransport | null { const config = journalConfiguration(); return config ? new JournalTransport(config) : null; }
  async begin(db: Db, tenantId: string, jobId: string, operationId: string, instructions: ErasureInstruction[], suffix = 'effect'): Promise<string | null> {
    const transport = this.transport();
    const state = await db.piiJournalState.findUnique({ where: { tenantId } });
    if (!transport) { if (state) throw new Error('PII_JOURNAL_ENROLLED_CONFIG_MISSING'); return null; }
    if (!state || !state.historyReady || state.installation !== transport.config.installation || transport.config.tenant !== tenantId) throw new Error('PII_JOURNAL_NOT_ENROLLED');
    validateInstructions(instructions);
    const id = `${operationId}:${suffix}`;
    const subject = await captureErasureSubject(db, tenantId, jobId, instructions.flatMap(s => s.kind === 'field' && s.table === 'crm_contacts' ? [s.id] : []));
    const record = await transport.append({ id: `${id}:intent`, operation: id, phase: 'intent', payload: { version: 'pii-replay/v1', jobId, subject, instructions } });
    const old = await db.piiJournalOutbox.findUnique({ where: { id } });
    if (old && journalJson(old.instructions) !== journalJson(instructions)) throw new Error('PII_JOURNAL_OUTBOX_CONFLICT');
    if (!old) await db.piiJournalOutbox.create({ data: { id, tenantId, jobId, operationId, instructions: instructions as unknown as Prisma.InputJsonValue, intentCursor: record.cursor, intentHash: record.hash } });
    return id;
  }
  async committed(db: Db, id: string | null) { if (id) await db.piiJournalOutbox.update({ where: { id }, data: { committedAt: new Date() } }); }
  async publish(tenantId: string, operationId: string): Promise<void> {
    const transport = this.transport();
    if (!transport) { if (await this.prisma.piiJournalState.findUnique({ where: { tenantId } })) throw new Error('PII_JOURNAL_ENROLLED_CONFIG_MISSING'); return; }
    const rows = await this.prisma.piiJournalOutbox.findMany({ where: { tenantId, operationId }, orderBy: { intentCursor: 'asc' } });
    for (const row of rows) {
      if (!row.committedAt) throw new Error('PII_JOURNAL_UNKNOWN_OUTCOME');
      await transport.append({ id: `${row.id}:commit`, operation: row.id, phase: 'commit', payload: { intentHash: row.intentHash } });
      await this.prisma.piiJournalOutbox.update({ where: { id: row.id }, data: { exportedAt: new Date() } });
    }
    const journal = await transport.read();
    await this.prisma.piiJournalState.update({ where: { tenantId }, data: { cursor: journal.head.cursor, headHash: journal.head.hash } });
    await this.prisma.$transaction(async db => {
      await db.$queryRaw`SELECT id FROM pii_residual_operations WHERE id::text = ${operationId} AND "tenantId" = ${tenantId} FOR UPDATE`;
      const residual = await db.piiResidualOperation.findFirst({ where: { id: operationId, tenantId } });
      if (residual?.state === 'completed_with_exceptions' && rows.length && rows.every(r => r.committedAt)) await db.piiResidualOperation.update({ where: { id: residual.id }, data: { replayJournalDigest: residualReplayDigest(residual), replayJournalAckAt: new Date() } });
      const legacy = await db.dataErasureJob.findFirst({ where: { id: operationId, tenantId, status: 'completed' } });
      if (legacy?.subjectReceiptJson && rows.some(r => r.id === `${operationId}:legacy-complete` && r.committedAt)) await db.dataErasureJob.update({ where: { id: operationId }, data: { replayJournalAckAt: new Date() } });
    });
  }
  async readiness(tenantId: string) {
    try {
      const transport = this.transport();
      if (!transport) return { ready: false, reasonCodes: ['journal_not_configured'], generation: null, cursor: null };
      const state = await this.prisma.piiJournalState.findUnique({ where: { tenantId } });
      if (!state || state.installation !== transport.config.installation || transport.config.tenant !== tenantId) return { ready: false, reasonCodes: ['journal_not_enrolled'], generation: null, cursor: null };
      const { head, records } = await transport.read();
      const unresolved = records.filter(r => r.event.phase === 'intent' && !records.some(c => c.event.operation === r.event.operation && ['commit', 'abort'].includes(c.event.phase)));
      const reasons = [ ...(unresolved.length ? ['journal_unknown_outcome'] : []), ...(records.some(r => r.event.phase === 'exclusion') ? ['historical_replay_exclusions'] : []),
        ...(!state.historyReady ? ['journal_history_not_exported'] : []),
        ...(state.cursor !== head.cursor || state.headHash !== head.hash ? ['journal_database_cursor_mismatch'] : []) ];
      return { ready: !reasons.length, reasonCodes: reasons, generation: state.generation, cursor: head.cursor };
    } catch { return { ready: false, reasonCodes: ['journal_continuity_unavailable'], generation: null, cursor: null }; }
  }
}

/** Called before NestFactory.create: no providers, jobs, cache warmups or listeners. */
export async function assertPiiJournalAdmission(prisma: PrismaClient): Promise<void> {
  const states = await prisma.piiJournalState.findMany();
  const config = journalConfiguration();
  const marker = resolve(dirname(process.env.PII_JOURNAL_CONFIG_FILE || '/run/toplegen-erasure/config.json'), 'enrolled.json');
  if (!states.length && !config && !existsSync(marker) && process.env.PII_JOURNAL_REQUIRED !== 'true') return; // Explicit unenrolled legacy rollout, never retention-ready.
  if (!config || states.length !== 1 || states[0]!.tenantId !== config.tenant || states[0]!.installation !== config.installation) throw new Error('PII_JOURNAL_ADMISSION_IDENTITY');
  if (!states[0]!.historyReady) throw new Error('PII_JOURNAL_HISTORY_EXPORT_REQUIRED');
  const journal = await new JournalTransport(config).read();
  for (const record of journal.records.filter(r => r.event.phase === 'intent')) {
    if (journal.records.some(r => r.event.operation === record.event.operation && ['commit', 'abort'].includes(r.event.phase))) continue;
    const outbox = await prisma.piiJournalOutbox.findUnique({ where: { id: record.event.operation } });
    if (!outbox?.committedAt || outbox.intentHash !== record.hash) throw new Error('PII_JOURNAL_ADMISSION_UNKNOWN_OUTCOME');
    // Do not mutate business state during admission. Reconcile known committed export offline.
    throw new Error('PII_JOURNAL_EXPORT_RECONCILIATION_REQUIRED');
  }
  if (states[0]!.cursor !== journal.head.cursor || states[0]!.headHash !== journal.head.hash) throw new Error('PII_JOURNAL_ADMISSION_REPLAY_REQUIRED');
}
