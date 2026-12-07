import { ForbiddenException } from '@nestjs/common';
import { Prisma, type EmailExtractionAutomationTask } from '@prisma/client';
import { INBOX_SOURCE_POLICY_VERSION } from './inbox-extraction-source-version';

export function automationEnabled() {
  return process.env.INBOX_EXTRACTION_AUTOMATION === 'true';
}

export const EXTRACTION_PERMISSIONS = [
  'inbox.read',
  'inbox.write',
  'ai.use',
  'products.read',
] as const;
export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type MessageRef = { threadId: string; messageId: string };
type Mode = 'automatic' | 'bulk';
export type AutomationTask = EmailExtractionAutomationTask;

export async function lockAutomationPolicy(
  tx: Prisma.TransactionClient,
  tenantId: string,
) {
  await tx.$queryRaw`SELECT "tenantId" FROM email_extraction_automation_policies WHERE "tenantId" = ${tenantId} FOR UPDATE`;
  return tx.emailExtractionAutomationPolicy.findUnique({ where: { tenantId } });
}

export async function admitExtraction(
  tx: Prisma.TransactionClient,
  tenantId: string,
  ref: MessageRef,
  mode: Mode,
  actorId?: string,
) {
  if (!automationEnabled()) return 'disabled';
  // Intake already owns the thread. Keep the same parent-before-policy order
  // for explicit admission and FK insertion when requests overlap.
  const parent = await tx.$queryRaw<
    Array<{ id: string }>
  >`SELECT id FROM sales_intake_threads
      WHERE id = ${ref.threadId}::uuid AND "tenantId" = ${tenantId} FOR UPDATE`;
  if (!parent.length) return 'ineligible';
  const policy = await lockAutomationPolicy(tx, tenantId);
  if (!policy?.[mode] || !policy.dailyTokenLimit) return 'disabled';
  if (mode === 'bulk' && policy.actorId !== actorId)
    throw new ForbiddenException();
  const since = policy.enabledSince;
  const [source] = await tx.$queryRaw<Array<{ bodyHash: string }>>(Prisma.sql`
      SELECT encode(sha256(convert_to(m."bodyText", 'UTF8')), 'hex') AS "bodyHash"
      FROM sales_intake_messages m JOIN sales_intake_threads t ON t.id = m."threadId"
      WHERE m.id = ${ref.messageId}::uuid AND t.id = ${ref.threadId}::uuid AND t."tenantId" = ${tenantId}
        AND t."sourceType" = 'email' AND m.direction = 'incoming' AND m.channel = 'email'
        AND m."connectorId" = ${policy.connectorId} AND m."emailAttachmentDescriptorStatus" = 'accepted'
        AND m."emailAttachmentDescriptorCount" = 0 AND m."emailAttachmentDescriptorHash" IS NOT NULL
        AND m."emailAttachmentDescriptorSealedAt" IS NOT NULL AND octet_length(m."bodyText") BETWEEN 1 AND 48000
        AND btrim(m."bodyText") <> '' AND NOT EXISTS (SELECT 1 FROM sales_intake_email_attachments a WHERE a."messageId" = m.id)
        ${mode === 'automatic' ? Prisma.sql`AND m."persistedAt" >= ${since} AND m."receivedAt" >= ${since}` : Prisma.empty}`);
  if (!source) return 'ineligible';
  const existing = await tx.emailExtractionAutomationTask.findUnique({
    where: { tenantId_messageId: { tenantId, messageId: ref.messageId } },
  });
  const recoveringOverflow =
    existing?.status === 'queue_full' && mode === 'bulk';
  if (existing && !recoveringOverflow) return existing.status;
  const full =
    (await tx.emailExtractionAutomationTask.count({
      where: { tenantId, status: { in: ['queued', 'running'] } },
    })) >= 50;
  const status = full ? 'queue_full' : 'queued';
  const data = {
    ...ref,
    tenantId,
    actorId: policy.actorId,
    connectorId: policy.connectorId,
    sourceVersion: INBOX_SOURCE_POLICY_VERSION,
    bodyHash: source.bodyHash,
    mode,
    status,
  };
  if (recoveringOverflow) {
    if (!full) {
      const [now] = await tx.$queryRaw<
        Array<{ admitted: Date }>
      >`SELECT clock_timestamp() AS admitted`;
      await tx.emailExtractionAutomationTask.update({
        where: { id: existing.id, tenantId },
        data: { ...data, createdAt: now!.admitted },
      });
    }
  } else {
    await tx.emailExtractionAutomationTask.create({ data });
  }
  return status;
}
