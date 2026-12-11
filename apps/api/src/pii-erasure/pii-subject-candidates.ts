import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { companyVisibilityWhere } from '../companies/company-visibility';

export interface CandidateSubject { email: string; jobId: string; userId: string | null; contacts?: { id: string; companyId: string }[] }
export type CandidateFamily = 'crm_contacts' | 'sales_rfqs' | 'sales_quotations' | 'sales_intake_threads' | 'sales_intake_messages'
  | 'crm_activities' | 'crm_activity_attachments' | 'attachments' | 'draft_attachments' | 'wiki_documents' | 'ai_interaction_logs';

/** A closed SQL selector keeps erased-contact evidence relational, never an unbounded ID array. */
export function candidateQuery(family: CandidateFamily, tenantId: string, subject: CandidateSubject, actor?: AuthUser): Prisma.Sql {
  const visibility = companyVisibilityWhere(actor);
  const visibleCompany = Prisma.sql`SELECT c.id FROM crm_companies c WHERE c."tenantId" = ${tenantId}
    ${visibility.managerUserId ? Prisma.sql`AND c."managerUserId" = ${actor!.id}` : Prisma.empty}`;
  const contacts = Prisma.sql`SELECT c.id FROM crm_contacts c WHERE c."companyId" IN (${visibleCompany})
    AND ((${!!subject.email} AND c.email = ${subject.email}) OR EXISTS (SELECT 1 FROM jsonb_to_recordset(${JSON.stringify(subject.contacts ?? [])}::jsonb) AS s(id text, "companyId" text) WHERE s.id = c.id::text AND s."companyId" = c."companyId"::text) OR EXISTS (SELECT 1 FROM pii_anonymization_logs l
      WHERE l."tenantId" = ${tenantId} AND l."erasureJobId" = ${subject.jobId}::uuid
      AND l."entityTable" = 'crm_contacts' AND l."entityId" = c.id::text AND 'email' = ANY(l."fieldsErased")))`;
  const rfqs = Prisma.sql`SELECT r.id FROM sales_rfqs r WHERE r."tenantId" = ${tenantId}
    AND r."requesterContactId" IN (${contacts})
    ${actor ? Prisma.sql`AND r."requesterCompanyId" IN (${visibleCompany})` : Prisma.empty}`;
  const activities = Prisma.sql`SELECT a.id FROM crm_activities a WHERE a."tenantId" = ${tenantId}
    AND a."companyId" IN (SELECT c."companyId" FROM crm_contacts c WHERE c.id IN (${contacts}))`;
  const threads = Prisma.sql`SELECT t.id FROM sales_intake_threads t WHERE t."tenantId" = ${tenantId} AND t."contactId" IN (${contacts})`;
  switch (family) {
    case 'crm_contacts': return contacts;
    case 'wiki_documents': return Prisma.sql`SELECT w.id FROM wiki_documents w WHERE w."tenantId" = ${tenantId} AND w."piiErasureOperationId" IS NULL`;
    case 'draft_attachments': return Prisma.sql`SELECT f.id FROM attachments f WHERE f."tenantId" = ${tenantId}
      AND f."entityType" IN ('rfq','quotation','sales_intake_message') AND f."piiErasureOperationId" IS NULL
      AND f."uploadedByUserId"::text = ${subject.userId}`;
    case 'sales_rfqs': return rfqs;
    case 'sales_quotations': return Prisma.sql`SELECT q.id FROM sales_quotations q WHERE q."tenantId" = ${tenantId} AND q."linkedRfqId" IN (${rfqs})`;
    case 'sales_intake_threads': return threads;
    case 'sales_intake_messages': return Prisma.sql`SELECT m.id, m."threadId" FROM sales_intake_messages m
      JOIN sales_intake_threads t ON t.id = m."threadId" WHERE t."tenantId" = ${tenantId}
      AND (t.id IN (${threads}) OR ${subject.userId}::text IN (m."senderUserId"::text, m."preparerUserId"::text, m."editorUserId"::text, m."approverUserId"::text))`;
    case 'crm_activities': return activities;
    case 'crm_activity_attachments': return Prisma.sql`SELECT f.id FROM crm_activity_attachments f WHERE f."activityId" IN (${activities})`;
    case 'attachments': return Prisma.sql`SELECT f.id FROM attachments f WHERE f."tenantId" = ${tenantId}
      AND f."entityType" = 'activity' AND EXISTS (SELECT 1 FROM crm_activities a
        WHERE a.id::text = f."entityId" AND a."tenantId" = ${tenantId} AND a."companyId" IN (${visibleCompany})
        AND (a.id IN (${activities}) OR f."uploadedByUserId"::text = ${subject.userId}))`;
    case 'ai_interaction_logs': return Prisma.sql`SELECT a.id FROM ai_interaction_logs a WHERE a."tenantId" = ${tenantId} AND a."userId"::text = ${subject.userId}`;
  }
}

export function candidatePage(query: Prisma.Sql, cursor?: string, take = 51): Prisma.Sql {
  return Prisma.sql`SELECT * FROM (${query}) candidates ${cursor ? Prisma.sql`WHERE id > ${cursor}::uuid` : Prisma.empty} ORDER BY id ASC LIMIT ${take}`;
}
