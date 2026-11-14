import { Prisma, PrismaClient, PiiResidualOperation } from '@prisma/client';
import { closeSync, fsyncSync, openSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { JournalTransport } from './pii-journal-transport';
import { ErasureInstruction, validateInstructions } from './pii-journal-instructions';
import { captureErasureSubject } from './pii-journal-subject';
import { residualReplayDigest } from './pii-retained-receipt';
import { residualFieldNullable } from './pii-residual-erasure.types';

/** Export only reconstructable confirmed effects. Unknown history stays an exclusion. */
function historicalInstructions(row: any): ErasureInstruction[] {
  const selection = row.selectionJson, results = row.resultJson;
  if (!selection || selection.retention || !Array.isArray(results)) throw new Error('historical_selectors_missing');
  const steps: ErasureInstruction[] = [];
  if (selection.kind === 'local_files/v2' || selection.kind === 'activity_files') {
    for (const result of results.filter((r: any) => ['deleted', 'metadata_deleted'].includes(r.state))) {
      const source = row.sourcesJson?.files?.find((f: any) => f.id === result.id && f.store === result.store);
      if (!source || !source.parentId || (!source.metadataOnly && (!source.canonicalPath || !source.hash))) throw new Error('historical_file_identity_missing');
      steps.push({ kind: 'file', table: source.store, id: source.id, parentId: source.parentId, parentType: source.parentType ?? 'activity', metadataOnly: !!source.metadataOnly,
        key: source.metadataOnly ? null : relative(resolve(process.env.UPLOADS_DIR || './uploads'), source.canonicalPath).split(sep).join('/'), hash: source.metadataOnly ? null : source.hash, bytes: source.size });
    }
  } else for (const target of selection.targets ?? []) {
    const result = results.find((r: any) => selection.kind === 'portal_subject/v1' ? r.membershipId === target.membershipId : r.id === target.id && r.family === target.family);
    if (!result) throw new Error('historical_outcome_missing');
    if (result.outcome === 'preserved') continue;
    if (result.outcome !== 'erased') throw new Error('historical_outcome_unknown');
    if (selection.kind === 'portal_subject/v1') {
      if (typeof result.effects?.anonymizeGlobalIdentity !== 'boolean') throw new Error('historical_portal_scope_missing');
      steps.push({ kind: 'portal', id: target.portalUserId, membership: target.membershipId, global: result.effects.anonymizeGlobalIdentity });
    } else if (selection.kind === 'staff_contact/v1' && target.effect === 'identity-erasure') {
      steps.push({ kind: 'staff', id: target.id, caches: (result.effects?.privateCaches ?? []).filter((c: any) => c.outcome === 'erase').map((c: any) => c.id) });
    } else if (selection.kind === 'messenger_subject/v1' && target.effect === 'identity-erasure') steps.push({ kind: 'messenger', table: target.family, id: target.id });
    else if (target.family === 'user_saved_views') throw new Error('historical_view_owner_missing');
    else for (const field of target.fields ?? []) {
      if (!field.wholeField) throw new Error('historical_text_poststate_missing');
      const nullable = ['staff_contact/v1', 'messenger_subject/v1'].includes(selection.kind) || residualFieldNullable(target.family, field.field, selection.kind === 'current_text/v1');
      steps.push({ kind: 'field', table: target.family, id: target.id, field: field.field, value: nullable ? null : '[Erased]' });
    }
  }
  validateInstructions(steps); return steps;
}

export async function enrollJournal(prisma: PrismaClient, transport: JournalTransport) {
  const tenants = await prisma.tenant.findMany({ select: { id: true } });
  if (tenants.length !== 1 || tenants[0]!.id !== transport.config.tenant) throw new Error('PII_JOURNAL_SINGLE_TENANT_REQUIRED');
  const { head } = await transport.read();
  const marker = resolve(dirname(process.env.PII_JOURNAL_CONFIG_FILE || '/run/toplegen-erasure/config.json'), 'enrolled.json');
  // Provisioned pin/key remain outside restore targets. Marker is sticky.
  writeFileSync(marker, JSON.stringify({ installation: transport.config.installation, tenant: transport.config.tenant }) + '\n', { mode: 0o600 });
  const fd = openSync(marker, 'r'); try { fsyncSync(fd); } finally { closeSync(fd); }
  const directory = openSync(dirname(marker), 'r'); try { fsyncSync(directory); } finally { closeSync(directory); }
  const existing = await prisma.piiJournalState.findUnique({ where: { tenantId: transport.config.tenant } });
  if (existing && existing.installation !== transport.config.installation) throw new Error('PII_JOURNAL_INSTALLATION_MISMATCH');
  if (!existing) {
    if (head.cursor !== 0) throw new Error('PII_JOURNAL_EXISTING_HISTORY_REQUIRES_RESTORE');
    await prisma.piiJournalState.create({ data: { tenantId: transport.config.tenant, installation: transport.config.installation, cursor: head.cursor, headHash: head.hash } });
  }
  return exportJournalHistory(prisma, transport);
}

export async function exportJournalHistory(prisma: PrismaClient, transport: JournalTransport) {
  const tenantId = transport.config.tenant;
  const state = await prisma.piiJournalState.findUniqueOrThrow({ where: { tenantId } });
  if (state.installation !== transport.config.installation) throw new Error('PII_JOURNAL_INSTALLATION_MISMATCH');
  let after: string | undefined;
  let exported = 0, exclusions = 0;
  const exclude = async (jobId: string, operationId: string, code: string) => {
    await transport.append({ id: `${operationId}:history-exclusion`, operation: operationId, phase: 'exclusion', payload: { code, jobId, operationId } }); exclusions++;
  };
  for (;;) {
    const jobs = await prisma.dataErasureJob.findMany({ where: { tenantId, ...(after ? { id: { gt: after } } : {}) }, orderBy: { id: 'asc' }, take: 100 });
    for (const job of jobs) {
      if (job.status === 'pending') continue;
      if (await prisma.piiJournalOutbox.findFirst({ where: { tenantId, operationId: job.id } })) continue;
      // Legacy records do not distinguish scopes which never ran from writes lost
      // before logging; email logs also overstated address sides in older releases.
      await exclude(job.id, job.id, 'historical_legacy_scope_outcome_unproven');
    }
    after = jobs.at(-1)?.id; if (jobs.length < 100) break;
  }
  after = undefined;
  for (;;) {
    const rows: PiiResidualOperation[] = await prisma.piiResidualOperation.findMany({ where: { tenantId, ...(after ? { id: { gt: after } } : {}), state: { not: 'preview' } }, orderBy: { id: 'asc' }, take: 100 });
    for (const row of rows) {
      if (await prisma.piiJournalOutbox.findFirst({ where: { tenantId, operationId: row.id } })) continue;
      if (row.state !== 'completed_with_exceptions') { await exclude(row.jobId, row.id, 'historical_partial_outcome_unknown'); continue; }
      let instructions: ErasureInstruction[];
      try { instructions = historicalInstructions(row); }
      catch (error) { await exclude(row.jobId, row.id, error instanceof Error && /^[a-z_]+$/.test(error.message) ? error.message : 'historical_selector_invalid'); continue; }
      await prisma.$transaction(async db => {
        await db.$queryRaw`SELECT id FROM pii_residual_operations WHERE id = ${row.id}::uuid AND "tenantId" = ${tenantId} FOR UPDATE`;
        const current = await db.piiResidualOperation.findUniqueOrThrow({ where: { id: row.id } });
        if (residualReplayDigest(current) !== residualReplayDigest(row)) throw new Error('PII_HISTORY_CHANGED');
        const subject = await captureErasureSubject(db, tenantId, row.jobId, instructions.flatMap(s => s.kind === 'field' && s.table === 'crm_contacts' ? [s.id] : [])), id = `${row.id}:history`;
        const intent = await transport.append({ id: `${id}:intent`, operation: id, phase: 'intent', payload: { version: 'pii-replay/v1', jobId: row.jobId, subject, instructions } });
        await db.piiJournalOutbox.create({ data: { id, tenantId, operationId: row.id, jobId: row.jobId, instructions: instructions as unknown as Prisma.InputJsonValue, intentCursor: intent.cursor, intentHash: intent.hash, committedAt: new Date() } });
      }, { timeout: 30000 });
      exported++;
    }
    after = rows.at(-1)?.id; if (rows.length < 100) break;
  }
  await reconcileJournalExports(prisma, transport);
  await prisma.piiJournalState.update({ where: { tenantId }, data: { historyReady: true } });
  return { exported, exclusions };
}

export async function reconcileJournalExports(prisma: PrismaClient, transport: JournalTransport) {
  const journal = await transport.read();
  for (const intent of journal.records.filter(r => r.event.phase === 'intent')) {
    if (journal.records.some(r => r.event.operation === intent.event.operation && r.event.phase === 'abort')) continue;
    const row = await prisma.piiJournalOutbox.findUnique({ where: { id: intent.event.operation } });
    if (!row?.committedAt || row.intentHash !== intent.hash || row.tenantId !== transport.config.tenant) throw new Error('PII_JOURNAL_UNKNOWN_OUTCOME');
    await transport.append({ id: `${row.id}:commit`, operation: row.id, phase: 'commit', payload: { intentHash: row.intentHash } });
    await prisma.piiJournalOutbox.update({ where: { id: row.id }, data: { exportedAt: new Date() } });
  }
  // ACK only exact exported snapshots. Missing native completion remains visible.
  const rows = await prisma.piiJournalOutbox.findMany({ where: { tenantId: transport.config.tenant, exportedAt: { not: null } }, select: { operationId: true } });
  for (const operationId of new Set(rows.map(r => r.operationId))) await prisma.$transaction(async db => {
    await db.$queryRaw`SELECT id FROM pii_residual_operations WHERE id::text = ${operationId} AND "tenantId" = ${transport.config.tenant} FOR UPDATE`;
    const operation = await db.piiResidualOperation.findFirst({ where: { id: operationId, tenantId: transport.config.tenant, state: 'completed_with_exceptions' } });
    if (operation) await db.piiResidualOperation.update({ where: { id: operationId }, data: { replayJournalDigest: residualReplayDigest(operation), replayJournalAckAt: new Date() } });
    const completion = await db.piiJournalOutbox.findFirst({ where: { tenantId: transport.config.tenant, operationId, id: `${operationId}:legacy-complete`, committedAt: { not: null }, exportedAt: { not: null } } });
    if (completion) await db.dataErasureJob.updateMany({ where: { id: operationId, tenantId: transport.config.tenant, status: 'completed', subjectReceiptJson: { not: Prisma.DbNull } }, data: { replayJournalAckAt: new Date() } });
  });
  const { head } = await transport.read();
  await prisma.piiJournalState.update({ where: { tenantId: transport.config.tenant }, data: { cursor: head.cursor, headHash: head.hash } });
  return head;
}
