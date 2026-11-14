import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import type { ErasureAssessment, ErasureAssessmentFamily } from './pii-erasure-assessment.types';

import { candidatePage, candidateQuery, type CandidateFamily } from './pii-subject-candidates';

import { CURRENT_TEXT_FIELDS, IDENTITY_FIELDS } from './pii-residual-erasure.types';
import { readErasureSubject } from './pii-journal-subject';

const PAGE = { take: 50, orderBy: { id: 'asc' as const }, select: { id: true } };

@Injectable()
export class PiiErasureAssessmentService {
  constructor(private readonly prisma: PrismaService, private readonly context: TenantContextService) {}

  async assess(tenantId: string, jobId: string): Promise<ErasureAssessment> {
    if (!tenantId || this.context.getTenantId() !== tenantId) throw new ForbiddenException('Tenant context mismatch');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(jobId)) throw new BadRequestException('Invalid job ID');
    const job = await this.prisma.dataErasureJob.findFirst({ where: { id: jobId, tenantId }, select: { id: true, targetUserId: true, targetEmail: true, subjectReceiptJson: true, payloadClearedAt: true, replayJournalAckAt: true } });
    if (!job) throw new NotFoundException('Erasure job not found');
    let identity: ErasureAssessment['identity'] = 'unresolved';
    let userId: string | undefined;
    const stable = readErasureSubject(job.subjectReceiptJson);
    if (job.payloadClearedAt && (!stable || !job.replayJournalAckAt)) throw new BadRequestException('Stable subject evidence unavailable');
    const user = await this.prisma.authUser.findFirst({
      where: { tenantId, ...(job.targetUserId ? { id: job.targetUserId } : { email: job.targetEmail }) }, select: { id: true, email: true },
    });
    if (job.targetUserId && !user) throw new BadRequestException('Job subject is not a user in this tenant');
    if (user) {
      if (user.email === job.targetEmail || (job.payloadClearedAt && stable?.userId === user.id)) { identity = 'current_user'; userId = user.id; }
      else {
        const evidence = await this.prisma.piiAnonymizationLog.findFirst({ where: {
          tenantId, erasureJobId: job.id, entityTable: 'auth_users', entityId: user.id, fieldsErased: { has: 'email' },
        }, select: { id: true } });
        if (!evidence) throw new BadRequestException('Job subject identity requires verification');
        identity = 'erasure_log_verified'; userId = user.id;
      }
    }
    const families: ErasureAssessmentFamily[] = [];
    const add = async (family: string, linkage: ErasureAssessmentFamily['linkage'], reason: string, fields: string[],
      count: Promise<number>, rows: Promise<{ id: string }[]>, coverage: string) => {
      const [candidateCount, candidates] = await Promise.all([count, rows]);
      families.push({ family, linkage, decision: 'requires_targeting', reason, fields,
        candidateCount, candidateIds: candidates.map(row => row.id), truncated: candidateCount > candidates.length, coverage });
    };
    const subject = { email: job.payloadClearedAt ? '' : job.targetEmail, jobId: job.id, userId: job.payloadClearedAt ? stable!.userId : userId ?? null, contacts: job.payloadClearedAt ? stable!.contacts : undefined };
    const addLinked = async (family: CandidateFamily, linkage: ErasureAssessmentFamily['linkage'], reason: string, fields: string[], coverage: string) => {
      const query = candidateQuery(family, tenantId, subject);
      await add(family, linkage, reason, fields,
        this.prisma.$queryRaw<Array<{ count: bigint }>>(Prisma.sql`SELECT count(*) AS count FROM (${query}) candidates`).then(rows => {
          const aggregate = rows[0];
          if (!aggregate) throw new Error('Candidate count query returned no aggregate row');
          return Number(aggregate.count);
        }),
        this.prisma.$queryRaw<Array<{ id: string }>>(candidatePage(query, undefined, 50)), coverage);
    };
    await addLinked('sales_rfqs', 'direct', 'Contact linked by exact email or same-job email erasure evidence', ['requesterContactName'], 'Unlinked snapshots, notes and staff names are unassessed.');
    await addLinked('sales_quotations', 'contextual', 'Linked RFQ; issued, sent and accepted evidence is preserved', ['notes', 'customerMessage'], 'All matching RFQs are traversed relationally. Explicit current_text/v1 selection supports unissued notes/customerMessage; revisions, issued/generated documents and legal acceptance remain evidence.');
    await addLinked('sales_intake_threads', 'contextual', 'Contact linked by exact email or same-job email erasure evidence', ['senderText', 'subject', 'latestMessagePreview'], 'Thread contact does not identify every message author.');
    await addLinked('sales_intake_messages', 'contextual', 'Contact thread or verified sender/preparer/editor/approver role', ['senderText', 'bodyText', 'senderLogin', 'preparerLogin', 'editorLogin', 'approverLogin'], 'Role linkage is not content ownership; unlinked messages remain unassessed.');
    await addLinked('crm_activities', 'contextual', 'Same company as candidate contact only', ['title', 'body', 'createdBy'], 'Company membership cannot authorize redaction of any activity.');
    await addLinked('crm_activity_attachments', 'contextual', 'Parent activity belongs to candidate contact company', ['fileName', 'uploadedBy', 'file_content'], 'No file opened; mixed content and shared ownership require explicit selection.');
    const ai: Prisma.AiInteractionLogWhereInput = { tenantId, userId: { in: userId ? [userId] : [] } };
    await add('ai_interaction_logs', 'direct', 'Verified interaction userId; content may mention other parties', ['question', 'answer'],
      this.prisma.aiInteractionLog.count({ where: ai }), this.prisma.aiInteractionLog.findMany({ where: ai, ...PAGE }), 'Other users may mention the subject; their content is not searched.');
    const audit: Prisma.AuthAuditEventWhereInput = { tenantId, actorUserId: { in: userId ? [userId] : [] } };
    await add('audit_detail', 'contextual', 'Verified actorUserId only; arbitrary detailJson remains protected', ['detailJson'],
      this.prisma.authAuditEvent.count({ where: audit }), this.prisma.authAuditEvent.findMany({ where: audit, ...PAGE }), 'Subject entity references and nested text lack an approved action/path allowlist; not searched.');
    const legal: Prisma.LegalAcceptanceWhereInput = { tenantId, userId: { in: userId ? [userId] : [] } };
    await add('legal_acceptances', 'direct', 'Verified userId; acceptance evidence preserved by owner policy', ['ip', 'userAgent'],
      this.prisma.legalAcceptance.count({ where: legal }), this.prisma.legalAcceptance.findMany({ where: legal, ...PAGE }), 'Legal evidence is preserved. No retention deadline is inferred.');
    const files: Prisma.AttachmentWhereInput = { tenantId, uploadedByUserId: { in: userId ? [userId] : [] } };
    await add('attachments', 'contextual', 'Uploader role only; supplier evidence, PO originals and external intake sources stay protected', ['fileName', 'notes', 'uploadedBy', 'file_content'],
      this.prisma.attachment.count({ where: files }), this.prisma.attachment.findMany({ where: files, ...PAGE }), 'No file opened. Explicit local_files/v2 supports activity and unissued RFQ/quotation/intake-message parents, metadata-only attachments and Wiki. Evidence and external bytes are preserved; uploader is not proof of ownership.');
    return { jobId: job.id, assessedAt: new Date().toISOString(), executable: false, completeErasure: false, identity, families,
      sourceCoverage: [
        { source: 'auth_users', status: 'requires_explicit_selection', reason: 'Explicit staff_contact/v1 ID assertion supports position field-redaction or separately confirmed identity-erasure; this assessment does not select either effect.' },
        { source: 'crm_contacts', status: 'requires_explicit_selection', reason: 'Explicit staff_contact/v1 contact ID assertion supports positionTitle and Unicode notes spans, including contacts without email; native company visibility still applies.' },
        { source: 'staff_credentials_and_private_replay_cache', status: 'requires_explicit_selection', reason: 'Only explicit staff identity-erasure revokes access. Selected completed company workspace caches can be removed; business, financial, issued and unknown receipts are preserved.' },
        { source: 'wiki_documents', status: 'requires_explicit_selection', reason: 'local_files/v2 supports individually selected Wiki bytes and document metadata; shared or ambiguous aliases, unavailable storage and external files are preserved with exact reasons.' },
        { source: 'sales_intake_email_attachments', status: 'protected_evidence', reason: 'Provider manifests and original provider files are preserved.' },
        { source: 'doc_generated_documents', status: 'protected_evidence', reason: 'Issued generated documents and embedded PDF bytes are preserved.' },
        { source: 'doc_linked_documents', status: 'protected_evidence', reason: 'Linked business-document metadata is preserved.' },
        { source: 'messenger_user_links', status: 'requires_explicit_selection', reason: 'Explicit messenger_subject/v1 stable ID and personal assertion support routing tombstone and cache invalidation; no username or email inference.' },
        { source: 'crm_company_channels', status: 'requires_explicit_selection', reason: 'Explicit personal channel selection supports unreferenced routing erasure or selected label spans; quotation and shipment delivery evidence is preserved.' },
        { source: 'portal_users', status: 'requires_explicit_selection', reason: 'Explicit portal_subject/v1 user and membership IDs with subject assertion support local erasure; global identity is anonymized only when no other memberships exist. No email inference.' },
        { source: 'portal_telegram_challenges', status: 'requires_explicit_selection', reason: 'Selected portal membership erasure clears challenge personal payload and revokes completion; bot configuration is preserved.' },
        { source: 'telegram_bindings', status: 'requires_explicit_selection', reason: 'Explicit portal membership or messenger identity selection controls its local binding; staff email never selects a Telegram identity and bot configuration is preserved.' },
        { source: 'tasks/support_tickets/support_ticket_messages', status: 'requires_explicit_selection', reason: 'current_text/v1 permits allowlisted fields and Unicode spans under native access; role names require stored subject role IDs, staff-only support remains restricted.' },
        { source: 'user_saved_views', status: 'requires_explicit_selection', reason: 'current_text/v1 deletes the selected subject-owned private view and filters; shared views and another owner are preserved.' },
        { source: 'draft_attachments', status: 'requires_explicit_selection', reason: 'Candidate discovery for unissued RFQ, quotation and intake-message attachments; selected files use attachments store. Metadata-only deletion never claims byte removal.' },
        { source: 'unattributed_text', status: 'unassessed', reason: 'Arbitrary text, JSON and mentions by other people are not searched.' },
        { source: 'external_stores_and_backups', status: 'external_store', reason: 'External files and backups are outside this assessment.' },
      ],
      supportedSelections: [
        ...Object.entries(IDENTITY_FIELDS).map(([family, fields]) => ({ kind: 'staff_contact/v1', family, fields, effects: family === 'auth_users' ? ['field-redaction', 'identity-erasure'] : ['field-redaction'], discovery: 'explicit_id' as const, execution: 'requires_preview_and_confirmation' as const })),
        ...Object.entries(CURRENT_TEXT_FIELDS).map(([family, fields]) => ({ kind: 'current_text/v1', family, fields, effects: family === 'user_saved_views' ? ['private-view-deletion'] : ['field-redaction'], discovery: 'explicit_id' as const, execution: 'requires_preview_and_confirmation' as const })),
        { kind: 'portal_subject/v1', family: 'portal_users/portal_user_tenants', fields: [], effects: ['selected-membership', 'exclusive-identity'], discovery: 'explicit_id', execution: 'requires_preview_and_confirmation' },
        { kind: 'messenger_subject/v1', family: 'messenger_user_links', fields: [], effects: ['identity-erasure'], discovery: 'explicit_id', execution: 'requires_preview_and_confirmation' },
        { kind: 'messenger_subject/v1', family: 'crm_company_channels', fields: ['label'], effects: ['field-redaction', 'identity-erasure'], discovery: 'explicit_id', execution: 'requires_preview_and_confirmation' },
        ...['attachments', 'crm_activity_attachments', 'wiki_documents'].map(family => ({ kind: 'local_files/v2', family, fields: ['selected_file_and_metadata'], effects: ['deleted', 'metadata_deleted', 'preserved', 'pending'], discovery: 'explicit_id' as const, execution: 'requires_preview_and_confirmation' as const })),
      ],
      limitations: ['Informational live reads, not a consistent execution snapshot or deletion authorization.',
        'Owner policy preserves financial, issued, legal and audit evidence. Each mutable record still requires explicit subject/field selection.',
        'No candidate matches does not establish absence of personal data. Contacts erased by this job remain discoverable through exact email-erasure evidence. Unlinked content is unassessed.',
        'Existing completed job status covers requested legacy scopes only. Financial and issued evidence is preserved.'] };
  }
}

