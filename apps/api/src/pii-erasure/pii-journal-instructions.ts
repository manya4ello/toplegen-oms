import { Prisma } from '@prisma/client';
import { JournalTransport } from './pii-journal-transport';
import { redactResidualValue, type ResidualFieldSelection } from './pii-residual-erasure.types';

export const JOURNAL_FIELDS: Record<string, readonly string[]> = {
  auth_users: ['position', 'email', 'displayName', 'passwordHash', 'avatarUrl', 'inviteToken', 'pendingEmail', 'pendingEmailTokenHash', 'pendingEmailExpiresAt', 'pendingEmailRequestId'],
  crm_contacts: ['fullName', 'email', 'phone', 'mobile', 'fullNameLatin', 'positionTitle', 'notes'],
  auth_audit_events: ['actorLogin', 'entityLabel'], email_sent_log: ['toEmail', 'fromEmail', 'bodyPreview', 'actorName'],
  sales_rfqs: ['requesterContactName', 'notes', 'nextAction'],
  sales_intake_messages: ['senderLogin', 'preparerLogin', 'editorLogin', 'approverLogin', 'senderText', 'bodyText'],
  sales_intake_threads: ['subject', 'senderText', 'latestMessagePreview'], crm_activities: ['title', 'body', 'createdBy'],
  ai_interaction_logs: ['question', 'answer'], sales_quotations: ['notes', 'customerMessage'],
  tasks: ['title', 'notes', 'nextAction', 'waitingReason', 'exceptionReason', 'assigneeName', 'creatorName', 'executorName', 'waitingPartyName'],
  support_tickets: ['subject', 'description', 'createdByName', 'assignedToName'], support_ticket_messages: ['body', 'authorName'],
  crm_company_channels: ['label'],
};
export type ErasureInstruction =
  | { kind: 'field'; table: string; id: string; field: string; value: null | '[Erased]' | '[erased]' | '[Deleted User]'; spans?: { start: number; end: number }[]; pre?: string; post?: string }
  | { kind: 'staff'; id: string; caches: string[] }
  | { kind: 'legacy_staff'; id: string }
  | { kind: 'portal'; id: string; membership: string; global: boolean }
  | { kind: 'messenger'; table: 'messenger_user_links' | 'crm_company_channels'; id: string }
  | { kind: 'view'; id: string; owner: string }
  | { kind: 'file'; table: 'attachments' | 'crm_activity_attachments' | 'wiki_documents'; id: string; key: string | null; hash: string | null; bytes: number; parentId: string; parentType: string; metadataOnly: boolean };
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export function validateInstructions(value: unknown): asserts value is ErasureInstruction[] {
  if (!Array.isArray(value) || value.length > 5000) throw new Error('PII_JOURNAL_INSTRUCTIONS_INVALID');
  for (const step of value) {
    if (!step || !UUID.test(step.id)) throw new Error('PII_JOURNAL_INSTRUCTIONS_INVALID');
    if (step.kind === 'field') {
      if (!JOURNAL_FIELDS[step.table]?.includes(step.field) || ![null, '[Erased]', '[erased]', '[Deleted User]'].includes(step.value)) throw new Error('PII_JOURNAL_FIELD_INVALID');
      if (step.spans && (!Array.isArray(step.spans) || !step.spans.length || step.spans.some((s: any, i: number) => !Number.isSafeInteger(s.start) || !Number.isSafeInteger(s.end) || s.start < 0 || s.end <= s.start || i && s.start < step.spans[i - 1].end)
        || !/^[a-f0-9]{64}$/.test(step.pre) || !/^[a-f0-9]{64}$/.test(step.post))) throw new Error('PII_JOURNAL_SPANS_INVALID');
      if (!step.spans && (step.pre !== undefined || step.post !== undefined)) throw new Error('PII_JOURNAL_EXTRA_FINGERPRINT');
    } else if (step.kind === 'legacy_staff') { /* stable UUID above */ }
    else if (step.kind === 'staff') { if (!Array.isArray(step.caches) || step.caches.some((id: string) => !UUID.test(id))) throw new Error('PII_JOURNAL_STAFF_INVALID'); }
    else if (step.kind === 'portal') { if (!UUID.test(step.membership) || typeof step.global !== 'boolean') throw new Error('PII_JOURNAL_PORTAL_INVALID'); }
    else if (step.kind === 'messenger') { if (!['messenger_user_links', 'crm_company_channels'].includes(step.table)) throw new Error('PII_JOURNAL_MESSENGER_INVALID'); }
    else if (step.kind === 'view') { if (!UUID.test(step.owner)) throw new Error('PII_JOURNAL_VIEW_INVALID'); }
    else if (step.kind === 'file') {
      if (!['attachments', 'crm_activity_attachments', 'wiki_documents'].includes(step.table) || !UUID.test(step.parentId) || !['activity', 'rfq', 'quotation', 'sales_intake_message', 'wiki'].includes(step.parentType)
        || !Number.isSafeInteger(step.bytes) || step.bytes < 0 || typeof step.metadataOnly !== 'boolean'
        || (step.metadataOnly && (step.key !== null || step.hash !== null))
        || (!step.metadataOnly && (typeof step.key !== 'string' || step.key.startsWith('/') || step.key.includes('\\') || step.key.split('/').some((part: string) => part === '..' || part === '' || part === '.') || !/^[a-f0-9]{64}$/.test(step.hash)))) throw new Error('PII_JOURNAL_FILE_INVALID');
    } else throw new Error('PII_JOURNAL_KIND_INVALID');
    const allowed = step.kind === 'field' ? ['kind', 'table', 'id', 'field', 'value', 'spans', 'pre', 'post'] : step.kind === 'legacy_staff' ? ['kind', 'id'] : step.kind === 'staff' ? ['kind', 'id', 'caches'] : step.kind === 'portal' ? ['kind', 'id', 'membership', 'global']
      : step.kind === 'messenger' ? ['kind', 'table', 'id'] : step.kind === 'view' ? ['kind', 'id', 'owner'] : ['kind', 'table', 'id', 'key', 'hash', 'bytes', 'parentId', 'parentType', 'metadataOnly'];
    if (Object.keys(step).some(key => !allowed.includes(key))) throw new Error('PII_JOURNAL_EXTRA_FIELD');
  }
}
export function fieldInstruction(transport: JournalTransport, table: string, id: string, source: string | null, field: ResidualFieldSelection, nullable: boolean): ErasureInstruction {
  const result = redactResidualValue(source, field, nullable);
  const step: ErasureInstruction = { kind: 'field', table, id, field: field.field, value: nullable ? null : '[Erased]',
    ...(!field.wholeField ? { spans: field.spans, pre: transport.fingerprint(source), post: transport.fingerprint(result) } : {}) };
  validateInstructions([step]); return step;
}
export function journalRowScope(table: string, tenantId: string): Prisma.Sql {
  if (table === 'crm_contacts') return Prisma.sql`"companyId" IN (SELECT id FROM crm_companies WHERE "tenantId" = ${tenantId})`;
  if (table === 'sales_intake_messages') return Prisma.sql`"threadId" IN (SELECT id FROM sales_intake_threads WHERE "tenantId" = ${tenantId})`;
  if (table === 'support_ticket_messages') return Prisma.sql`"ticketId" IN (SELECT id FROM support_tickets WHERE "tenantId" = ${tenantId})`;
  if (table === 'crm_activity_attachments') return Prisma.sql`"activityId" IN (SELECT id FROM crm_activities WHERE "tenantId" = ${tenantId})`;
  return Prisma.sql`"tenantId"::text = ${tenantId}`;
}
