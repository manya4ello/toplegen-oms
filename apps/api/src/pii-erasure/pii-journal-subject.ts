import { Prisma } from '@prisma/client';
export interface ErasureSubjectReceipt { version: 'pii-subject/v1'; userId: string | null; contacts: { id: string; companyId: string }[] }
export function readErasureSubject(value: unknown): ErasureSubjectReceipt | null {
  const v = value as ErasureSubjectReceipt | null;
  const uuid = (id: unknown) => typeof id === 'string' && /^[a-f\d-]{36}$/i.test(id);
  return v?.version === 'pii-subject/v1' && (v.userId === null || uuid(v.userId)) && Array.isArray(v.contacts)
    && v.contacts.length <= 5000 && v.contacts.every(c => uuid(c.id) && uuid(c.companyId)) ? v : null;
}
export async function captureErasureSubject(db: Prisma.TransactionClient, tenantId: string, jobId: string, confirmedContactIds: string[] = []): Promise<ErasureSubjectReceipt> {
  const job = await db.dataErasureJob.findFirstOrThrow({ where: { id: jobId, tenantId } });
  const existing = readErasureSubject(job.subjectReceiptJson);
  if (existing && !confirmedContactIds.length) return existing;
  if (existing) {
    const confirmed = await db.crmContact.findMany({ where: { id: { in: confirmedContactIds }, company: { tenantId } }, select: { id: true, companyId: true } });
    if (confirmed.length !== new Set(confirmedContactIds).size) throw new Error('PII_SUBJECT_CONTACT_CHANGED');
    const contacts = [...new Map([...existing.contacts, ...confirmed].map(c => [c.id, c])).values()].sort((a, b) => a.id.localeCompare(b.id));
    if (contacts.length > 5000) throw new Error('PII_SUBJECT_TRANSITION_UNSUPPORTED');
    const receipt = { ...existing, contacts };
    await db.dataErasureJob.update({ where: { id: jobId }, data: { subjectReceiptJson: receipt as unknown as Prisma.InputJsonValue } });
    return receipt;
  }
  if (job.payloadClearedAt) throw new Error('PII_SUBJECT_HISTORY_UNAVAILABLE');
  const user = await db.authUser.findFirst({ where: { tenantId, ...(job.targetUserId ? { id: job.targetUserId } : { email: job.targetEmail }) }, select: { id: true } });
  const contacts = await db.$queryRaw<Array<{ id: string; companyId: string }>>`SELECT c.id::text AS id, c."companyId"::text AS "companyId" FROM crm_contacts c JOIN crm_companies p ON p.id = c."companyId"
    WHERE p."tenantId" = ${tenantId} AND (c.email = ${job.targetEmail} OR EXISTS (SELECT 1 FROM pii_anonymization_logs l WHERE l."tenantId" = ${tenantId}
      AND l."erasureJobId" = ${jobId}::uuid AND l."entityTable" = 'crm_contacts' AND l."entityId" = c.id::text AND 'email' = ANY(l."fieldsErased"))) ORDER BY c.id LIMIT 5001`;
  if (contacts.length > 5000 || (job.targetUserId && !user)) throw new Error('PII_SUBJECT_TRANSITION_UNSUPPORTED');
  const confirmed = await db.crmContact.findMany({ where: { id: { in: confirmedContactIds }, company: { tenantId } }, select: { id: true, companyId: true } });
  if (confirmed.length !== new Set(confirmedContactIds).size) throw new Error('PII_SUBJECT_CONTACT_CHANGED');
  const merged = [...new Map([...contacts, ...confirmed].map(c => [c.id, c])).values()].sort((a, b) => a.id.localeCompare(b.id));
  if (merged.length > 5000) throw new Error('PII_SUBJECT_TRANSITION_UNSUPPORTED');
  const receipt: ErasureSubjectReceipt = { version: 'pii-subject/v1', userId: user?.id ?? null, contacts: merged };
  await db.dataErasureJob.update({ where: { id: jobId }, data: { subjectReceiptJson: receipt as unknown as Prisma.InputJsonValue } });
  return receipt;
}
