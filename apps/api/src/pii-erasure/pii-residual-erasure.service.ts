import { isMinimized, retainedSelection, assertRetainedConfirmation } from './pii-retained-receipt';
import { PiiErasureJournalService } from './pii-erasure-journal.service';
import { readErasureSubject } from './pii-journal-subject';
import { residualFieldNullable } from './pii-residual-erasure.types';
import { fieldInstruction, type ErasureInstruction } from './pii-journal-instructions';
import { PiiMessengerErasureService } from './pii-messenger-erasure.service';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { PiiPortalErasureService } from './pii-portal-erasure.service';
import { PiiIdentityErasureService } from './pii-identity-erasure.service';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { candidatePage, candidateQuery } from './pii-subject-candidates';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { AuditService } from '../users/audit.service';
import { CompaniesService } from '../companies/companies.service';
import { EmailConnectorAccessService } from '../email/email-connector-access.service';
import { RfqsService } from '../rfqs/rfqs.service';
import { InboxService } from '../inbox/inbox.service';
import { QuotationsService } from '../quotations/quotations.service';
import { AuthService } from '../auth/auth.service';
import { lockAuthUserActorFence } from '../auth/auth-user-fence';
import { CURRENT_TEXT_KIND, CURRENT_TEXT_POLICY, CURRENT_TEXT_FIELDS, isCurrentTextSelection, parseCurrentTextSelection, identityDigest, type CurrentTextTarget, type CurrentTextFamily } from './pii-residual-erasure.types';
import type { AuthUser, PermissionCode } from '../auth/auth.types';
import { isHumanPrincipal } from '../auth/auth.types';
import { isMessengerSelection, isPortalSelection, isIdentitySelection, parseResidualSelection, redactResidualValue, residualDigest, RESIDUAL_FIELDS, RESIDUAL_POLICY, UUID,
  type ResidualFamily, type ResidualTarget } from './pii-residual-erasure.types';

type Db = Prisma.TransactionClient;
type SourceRow = Record<string, unknown>;
interface Subject { userId: string | null; email: string; jobId: string; contacts?: { id: string; companyId: string }[] }
interface Loaded { row: SourceRow; digest: string; reason: string | null; threadId?: string }
type Target = ResidualTarget | CurrentTextTarget;
interface TargetResult { family: CurrentTextFamily; id: string; fields: string[]; outcome: 'selected' | 'erased' | 'preserved'; reason?: string }
const NULLABLE = new Set(['requesterContactName', 'notes', 'nextAction', 'senderLogin', 'preparerLogin', 'editorLogin', 'approverLogin', 'senderText', 'subject', 'latestMessagePreview', 'body']);
const READ_PERMISSIONS: Record<CurrentTextFamily, PermissionCode> = { sales_rfqs: 'rfq.read', sales_intake_messages: 'inbox.read', sales_intake_threads: 'inbox.read', crm_activities: 'companies.read', ai_interaction_logs: 'compliance.manage', sales_quotations: 'quotation.read', tasks: 'tasks.read', support_tickets: 'dashboard.read', support_ticket_messages: 'dashboard.read', user_saved_views: 'compliance.manage' };
const WRITE_PERMISSIONS: Record<CurrentTextFamily, PermissionCode> = { ...READ_PERMISSIONS, sales_rfqs: 'rfq.write', sales_intake_messages: 'inbox.write', sales_intake_threads: 'inbox.write', crm_activities: 'companies.write', sales_quotations: 'quotation.manage', tasks: 'tasks.write' };
const text = (row: SourceRow, key: string): string | null => typeof row[key] === 'string' ? row[key] as string : null;
const json = (value: unknown) => value as Prisma.InputJsonValue;

@Injectable()
export class PiiResidualErasureService {
  constructor(private readonly prisma: PrismaService, private readonly context: TenantContextService,
    private readonly requestContext: RequestContextService, private readonly audit: AuditService,
    private readonly access: EmailConnectorAccessService, private readonly rfqs: RfqsService, private readonly inbox: InboxService,
    @Optional() private readonly identity?: PiiIdentityErasureService,
    @Optional() private readonly portal?: PiiPortalErasureService,
    @Optional() private readonly messenger?: PiiMessengerErasureService,
    @Optional() private readonly quotations?: QuotationsService,
    @Optional() private readonly authService?: AuthService,
    @Optional() private readonly journal?: PiiErasureJournalService) {}

  private async currentActor(db: Db, actor: AuthUser) {
    this.actor(actor);
    const session = this.requestContext.get()?.auth;
    if (session?.source !== 'session' || session.actorUserId !== actor.id) throw new ForbiddenException('Human compliance session required');
    if (!this.authService || !await lockAuthUserActorFence(db, actor.tenantId, actor.id)) throw new ForbiddenException('Current actor unavailable');
    const saved = await db.authUser.findFirstOrThrow({ where: { id: actor.id, tenantId: actor.tenantId } });
    if (!saved.isActive || saved.principalType !== 'human' || saved.authorizationEpoch !== session.authorizationEpoch) throw new ForbiddenException('Session security state changed');
    const current = this.authService.identityActorFromRecord(saved); this.actor(current); return current;
  }

  private actor(actor: AuthUser) {
    const auth = this.requestContext.get()?.auth;
    if (auth?.source !== 'session' || auth.actorUserId !== actor.id || !isHumanPrincipal(actor.principalType)
      || !actor.tenantId || this.context.getTenantId() !== actor.tenantId || !actor.permissions.includes('compliance.manage')) {
      throw new ForbiddenException('Human compliance session required');
    }
  }
  private id(id: string) { if (!UUID.test(id)) throw new BadRequestException('Invalid record ID'); }

  async authorizeFiles(jobId: string, actor: AuthUser, db: Prisma.TransactionClient = this.prisma) {
    this.actor(actor);
    if (!actor.permissions.includes('companies.read') || !actor.permissions.includes('companies.write')) throw new ForbiddenException('Company read and write permissions required');
    return this.subject(db, actor.tenantId, jobId);
  }

  /** Versioned file adapters use the same live actor and native evidence rules as current text. */
  async authorizeLocalFiles(jobId: string, actor: AuthUser, db: Db) {
    const current = await this.currentActor(db, actor);
    return { actor: current, subject: await this.subject(db, current.tenantId, jobId) };
  }

  async localFileParent(db: Db, actor: AuthUser, family: 'sales_rfqs' | 'sales_quotations' | 'sales_intake_messages', id: string, lock: boolean) {
    if (family === 'sales_intake_messages') await this.access.requireMessageCapability(actor, id, 'manage', db);
    return this.load(db, actor, { userId: null, email: '', jobId: '' }, {
      family, id, effect: 'field-redaction', subjectConfirmed: true, notEvidence: true, fields: [],
    }, lock, true);
  }

  private async subject(db: Db, tenantId: string, jobId: string): Promise<Subject> {
    this.id(jobId);
    const job = await db.dataErasureJob.findFirst({ where: { id: jobId, tenantId } });
    if (!job) throw new NotFoundException('Erasure job not found');
    if (job.status === 'in_progress') throw new ConflictException('Legacy erasure is running');
    const stable = readErasureSubject(job.subjectReceiptJson);
    if (job.payloadClearedAt) {
      if (!stable || !job.replayJournalAckAt) throw new BadRequestException('Stable subject evidence unavailable');
      return { jobId, userId: stable.userId, email: '', contacts: stable.contacts };
    }
    const user = await db.authUser.findFirst({ where: { tenantId, ...(job.targetUserId ? { id: job.targetUserId } : { email: job.targetEmail }) } });
    if (job.targetUserId && !user) throw new BadRequestException('Subject identity requires verification');
    if (user && user.email !== job.targetEmail && !await db.piiAnonymizationLog.findFirst({ where: {
      tenantId, erasureJobId: jobId, entityTable: 'auth_users', entityId: user.id, fieldsErased: { has: 'email' },
    } })) throw new BadRequestException('Subject identity requires verification');
    return { jobId, userId: user?.id ?? null, email: job.targetEmail };
  }

  private async contact(db: Db, actor: AuthUser, subject: Subject, id: string | undefined) {
    if (!id) throw new BadRequestException('Explicit confirmed contact required');
    const contact = await db.crmContact.findFirst({ where: { id, company: { tenantId: actor.tenantId } }, include: { company: true } });
    if (!contact || !CompaniesService.isVisibleTo(contact.company, actor)) throw new NotFoundException('Contact not found');
    if (!subject.contacts?.some(c => c.id === contact.id && c.companyId === contact.companyId) && !(subject.email && contact.email === subject.email) && !await db.piiAnonymizationLog.findFirst({ where: {
      tenantId: actor.tenantId, erasureJobId: subject.jobId, entityTable: 'crm_contacts', entityId: id, fieldsErased: { has: 'email' },
    } })) throw new BadRequestException('Contact is not linked to this subject');
    return contact;
  }

  private async load(db: Db, actor: AuthUser, subject: Subject, target: Target, lock: boolean, current = false): Promise<Loaded> {
    if (!actor.permissions.includes(READ_PERMISSIONS[target.family]) || !actor.permissions.includes(WRITE_PERMISSIONS[target.family])) throw new ForbiddenException('Record permission required');
    let row: SourceRow | null = null, reason: string | null = null, threadId: string | undefined;
    // The table comes only from a closed server-owned enum, never a request SQL identifier.
    const recordId = Prisma.sql`${target.id}::uuid`;
    if (lock && target.family === 'sales_rfqs') await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`sourcing-rfq:${actor.tenantId}:${target.id}`}, 0))`;
    if (lock && target.family === 'sales_quotations') await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`quotation-delivery:${actor.tenantId}:${target.id}`}))`;
    if (lock && target.family !== 'sales_intake_messages' && target.family !== 'support_ticket_messages') await db.$queryRaw(Prisma.sql`SELECT id FROM ${Prisma.raw(target.family)} WHERE id = ${recordId} AND "tenantId" = ${actor.tenantId} FOR UPDATE`);
    switch (target.family) {
      case 'sales_rfqs': {
        const saved = await db.salesRfq.findFirst({ where: { id: target.id, tenantId: actor.tenantId }, include: {
          requesterCompany: true, sourcingOperations: { select: { id: true }, take: 1 }, sourcingDemandGroups: { select: { id: true }, take: 1 }, supplierInquiries: { select: { id: true }, take: 1 },
        } });
        if (!saved || !saved.requesterCompany || !CompaniesService.isVisibleTo(saved.requesterCompany, actor)) throw new NotFoundException('RFQ not found');
        if (!current) {
          const contact = await this.contact(db, actor, subject, target.contactId);
          if (saved.requesterContactId !== contact.id) throw new BadRequestException('RFQ contact changed');
        } else if (target.fields.some(f => f.field === 'requesterContactName')) {
          if (!target.contactId || !saved.requesterCompanyId || saved.requesterContactId !== target.contactId) reason = 'role_not_subject';
          else {
            const contact = await db.crmContact.findFirst({ where: { id: target.contactId, companyId: saved.requesterCompanyId } });
            if (!contact) reason = 'role_not_subject';
          }
        }
        const linked = await db.salesQuotation.findFirst({ where: { tenantId: actor.tenantId, linkedRfqId: saved.id }, select: { id: true } });
        const document = await db.docGeneratedDocument.findFirst({ where: { tenantId: actor.tenantId, entityType: 'rfq', entityId: saved.id }, select: { id: true } });
        const legacyDemand = await db.procDemandGroup.findFirst({ where: { tenantId: actor.tenantId, sourceRfqIdsJson: { array_contains: [saved.id] } }, select: { id: true } });
        if (saved.status !== 'new' || linked || document || legacyDemand || saved.sourcingOperations.length || saved.sourcingDemandGroups.length || saved.supplierInquiries.length || (Array.isArray(saved.linkedQuotationsJson) && saved.linkedQuotationsJson.length)) reason = 'operational_or_document_evidence';
        row = saved as unknown as SourceRow;
        break;
      }
      case 'sales_intake_threads':
      case 'sales_intake_messages': {
        const message = target.family === 'sales_intake_messages'
          ? await db.salesIntakeMessage.findFirst({ where: { id: target.id, thread: { tenantId: actor.tenantId } } }) : null;
        threadId = message?.threadId ?? (target.family === 'sales_intake_threads' ? target.id : undefined);
        if (!threadId) throw new NotFoundException('Message not found');
        if (lock) {
          await db.$queryRaw`SELECT id FROM sales_intake_threads WHERE id = ${threadId}::uuid AND "tenantId" = ${actor.tenantId} FOR UPDATE`;
          // Eligibility depends on every child, not just the selected message. Approval
          // must serialize before this re-read or observe the committed redaction.
          await db.$queryRaw`SELECT id FROM sales_intake_messages WHERE "threadId" = ${threadId}::uuid ORDER BY id FOR UPDATE`;
        }
        await this.access.requireThreadCapability(actor, threadId, 'read', db);
        const thread = await db.salesIntakeThread.findFirst({ where: { id: threadId, tenantId: actor.tenantId }, include: {
          messages: true, rfqs: { select: { id: true }, take: 1 }, supplierResponses: { select: { id: true }, take: 1 }, communicationLinks: { select: { id: true }, take: 1 },
        } });
        if (!thread) throw new NotFoundException('Thread not found');
        const current = message ? thread.messages.find(value => value.id === message.id) : null;
        const eligible = (value: typeof thread.messages[number]) => value.direction === 'draft' && ['draft', 'approval_required'].includes(value.state) && !value.approvedAt && !value.sentAt && !value.providerMessageId && !value.externalMessageId;
        if (thread.linkedRfqId || thread.linkedEntityId || thread.rfqs.length || thread.supplierResponses.length || thread.communicationLinks.length
          || thread.messages.some(value => !eligible(value))) reason = 'provider_or_operational_evidence';
        if (current) {
          if (!eligible(current) || await db.communicationMessageLink.findFirst({ where: { messageId: current.id }, select: { id: true } })
            || await db.communicationDeliveryAttempt.findFirst({ where: { messageId: current.id }, select: { id: true } })) reason = 'provider_or_operational_evidence';
          for (const field of target.fields) if (field.field.endsWith('Login')) {
            const role = field.field.replace('Login', 'UserId') as 'senderUserId' | 'preparerUserId' | 'editorUserId' | 'approverUserId';
            if (!subject.userId || current[role] !== subject.userId) reason = 'role_not_subject';
          }
          row = { ...current, parentVersion: thread.updatedAt, parentPiiRevision: thread.piiRevision };
        } else if (message) throw new NotFoundException('Message not found');
        else row = thread as unknown as SourceRow;
        break;
      }
      case 'crm_activities': {
        const saved = await db.crmActivity.findFirst({ where: { id: target.id, tenantId: actor.tenantId }, include: { company: true } });
        if (!saved || !CompaniesService.isVisibleTo(saved.company, actor)) throw new NotFoundException('Activity not found');
        if (current && saved.createdBy !== (actor.displayName || actor.login) && !actor.roles.includes('system_admin')) throw new ForbiddenException('Only the author can edit this activity');
        row = saved as unknown as SourceRow;
        break;
      }
      case 'ai_interaction_logs': {
        const saved = await db.aiInteractionLog.findFirst({ where: { id: target.id, tenantId: actor.tenantId } });
        if (!saved) throw new NotFoundException('Interaction not found');
        if ((!subject.userId || saved.userId !== subject.userId) && (!current || target.fields.some(f => f.wholeField))) reason = 'interaction_not_subject';
        row = saved as unknown as SourceRow;
        break;
      }
      case 'sales_quotations': {
        const saved = await db.salesQuotation.findFirst({ where: { id: target.id, tenantId: actor.tenantId } });
        const company = saved?.requesterCompanyId ? await db.crmCompany.findFirst({ where: { id: saved.requesterCompanyId, tenantId: actor.tenantId } }) : null;
        if (!saved || (company && !CompaniesService.isVisibleTo(company, actor))) throw new NotFoundException('Quotation not found');
        const delivery = await db.salesQuotationDelivery.findFirst({ where: { tenantId: actor.tenantId, quotationId: saved.id }, select: { id: true } });
        const document = await db.docGeneratedDocument.findFirst({ where: { tenantId: actor.tenantId, entityType: 'quotation', entityId: saved.id }, select: { id: true } });
        const linkedDocument = await db.docLinkedDocument.findFirst({ where: { tenantId: actor.tenantId, entityType: 'quotation', entityId: saved.id }, select: { id: true } });
        const revisions = Array.isArray(saved.revisionsJson) ? saved.revisionsJson as Array<Record<string, unknown>> : [];
        if (saved.status !== 'draft' || saved.documentStatusLegal !== 'draft' || saved.documentIssuedAt || saved.documentSentAt || saved.documentAcceptedAt
          || saved.sentAt || saved.currentDeliveryId || saved.deliveryState !== 'not_sent' || delivery || document || linkedDocument || saved.acceptedRevisionJson || saved.linkedSalesOrderJson
          || !revisions.length || revisions.some(r => !r || typeof r !== 'object' || r.status !== 'draft' || r.sentAt || r.acceptedAt)) reason = 'operational_or_document_evidence';
        row = saved as unknown as SourceRow; break;
      }
      case 'tasks': {
        const saved = await db.task.findFirst({ where: { id: target.id, tenantId: actor.tenantId } });
        if (!saved || (!actor.permissions.includes('tasks.oversee') && ![saved.assigneeId, saved.creatorId, saved.executorId].includes(actor.id))) throw new NotFoundException('Task not found');
        row = saved as unknown as SourceRow; break;
      }
      case 'support_tickets': {
        const saved = await db.supportTicket.findFirst({ where: { id: target.id, tenantId: actor.tenantId } });
        if (!saved) throw new NotFoundException('Ticket not found');
        row = saved as unknown as SourceRow; break;
      }
      case 'support_ticket_messages': {
        if (lock) await db.$queryRaw`SELECT m.id FROM support_ticket_messages m JOIN support_tickets t ON t.id=m."ticketId" WHERE m.id=${target.id}::uuid AND t."tenantId"=${actor.tenantId} AND NOT m."isInternal" FOR UPDATE OF m`;
        const saved = await db.supportTicketMessage.findFirst({ where: { id: target.id, isInternal: false, ticket: { tenantId: actor.tenantId } } });
        if (!saved) throw new NotFoundException('Message not found');
        row = saved as unknown as SourceRow; break;
      }
      case 'user_saved_views': {
        const saved = await db.userSavedView.findFirst({ where: { id: target.id, tenantId: actor.tenantId } });
        // Native private-view access is owner-only, including for compliance operators.
        if (!saved || (saved.scope === 'private' && saved.userId !== actor.id)) throw new NotFoundException('View not found');
        if (saved.scope !== 'private') reason = 'shared_view_preserved';
        else if (!subject.userId || saved.userId !== subject.userId) reason = 'owner_not_subject';
        row = saved as unknown as SourceRow; break;
      }
    }
    if (!row) throw new NotFoundException('Record not found');
    if (current) {
      const roles: Record<string, string> = { assigneeName: 'assigneeId', creatorName: 'creatorId', executorName: 'executorId', waitingPartyName: 'waitingPartyId', createdByName: 'createdById', assignedToName: 'assignedToId', authorName: 'authorId' };
      for (const field of target.fields) if (roles[field.field] && (!subject.userId || row[roles[field.field]!] !== subject.userId)) reason = 'role_not_subject';
      if (target.fields.some(f => f.field === 'waitingPartyName') && row.waitingPartyType !== 'internal') reason = 'role_not_subject';
      if (target.fields.some(f => f.field === 'createdByName') && row.createdByRole !== 'tenant') reason = 'role_not_subject';
      if (target.fields.some(f => f.field === 'authorName') && row.authorRole !== 'tenant') reason = 'role_not_subject';
    }
    return { row, reason, threadId, digest: (current ? identityDigest : residualDigest)({ row, reason }) };
  }

  async review(jobId: string, input: unknown, actor: AuthUser) {
    if (isMessengerSelection(input) && this.messenger) return this.messenger.review(jobId, input, actor);
    if (isPortalSelection(input) && this.portal) return this.portal.review(jobId, input, actor);
    if (isIdentitySelection(input) && this.identity) return this.identity.review(jobId, input, actor);
    if (isCurrentTextSelection(input)) return this.prisma.$transaction(async db => {
      actor = await this.currentActor(db, actor);
      const body = input as { kind: string; family: CurrentTextFamily; id: string; subjectConfirmed: true; contactId?: string };
      if (Object.keys(body).some(k => !['kind', 'family', 'id', 'subjectConfirmed', 'contactId'].includes(k)) || body.subjectConfirmed !== true
        || !Object.prototype.hasOwnProperty.call(CURRENT_TEXT_FIELDS, body.family) || !UUID.test(body.id)
        || (body.contactId !== undefined && !UUID.test(body.contactId))) throw new BadRequestException('Invalid current text review');
      const subject = await this.subject(db, actor.tenantId, jobId);
      const target: CurrentTextTarget = { family: body.family, id: body.id, subjectConfirmed: true, notEvidence: true, contactId: body.contactId,
        effect: body.family === 'user_saved_views' ? 'private-view-deletion' : 'field-redaction', fields: [] };
      const source = await this.load(db, actor, subject, target, false, true);
      return { kind: CURRENT_TEXT_KIND, family: body.family, id: body.id, reason: source.reason, sourceDigest: source.digest,
        fields: source.reason ? [] : CURRENT_TEXT_FIELDS[body.family].map(field => ({ field, value: text(source.row, field), sourceDigest: residualDigest(text(source.row, field)) })) };
    });
    this.actor(actor);
    const body = input as { family?: unknown; id?: unknown; contactId?: unknown } | null;
    if (!body || typeof body.family !== 'string' || !Object.prototype.hasOwnProperty.call(RESIDUAL_FIELDS, body.family) || typeof body.id !== 'string' || !UUID.test(body.id)
      || (body.contactId !== undefined && (typeof body.contactId !== 'string' || !UUID.test(body.contactId)))
      || Object.keys(body).some(key => !['family', 'id', 'contactId'].includes(key))) throw new BadRequestException('Invalid review selection');
    const target: ResidualTarget = { family: body.family as ResidualFamily, id: body.id, contactId: body.contactId as string | undefined, fields: [], subjectConfirmed: true, notEvidence: true };
    const subject = await this.subject(this.prisma, actor.tenantId, jobId);
    const source = await this.load(this.prisma, actor, subject, target, false);
    return { family: target.family, id: target.id, reason: source.reason, fields: source.reason ? [] : RESIDUAL_FIELDS[target.family].map(field => ({
      field, value: text(source.row, field), sourceDigest: residualDigest(text(source.row, field)),
    })) };
  }

  async subjectOptions(jobId: string, family: string, q: string, rfqId: string | undefined, actor: AuthUser) {
    if (typeof q !== 'string' || q.length > 250 || (rfqId && !UUID.test(rfqId))) throw new BadRequestException('Invalid subject search');
    if (rfqId && family !== 'crm_contacts') throw new BadRequestException('RFQ filter requires the contact directory');
    if (family === 'portal_users' && this.portal) return this.portal.options(jobId, q, actor);
    if (!['auth_users', 'crm_contacts'].includes(family)) throw new BadRequestException('Unknown subject directory');
    return this.prisma.$transaction(async db => {
      const current = await this.currentActor(db, actor);
      const needed: PermissionCode[] = rfqId ? ['rfq.read', 'rfq.write', 'companies.read']
        : family === 'auth_users' ? ['users.read', 'users.manage'] : ['companies.read', 'companies.write'];
      if (!needed.every(permission => current.permissions.includes(permission))) throw new ForbiddenException('Source permission required');
      const subject = await this.subject(db, current.tenantId, jobId);
      const match = { contains: q.trim(), mode: 'insensitive' as const };
      if (family === 'auth_users') {
        const rows = subject.userId ? await db.authUser.findMany({
          where: { id: subject.userId, tenantId: current.tenantId, principalType: 'human', OR: [{ displayName: match }, { login: match }] },
          select: { id: true, displayName: true, login: true },
        }) : [];
        return { items: rows.map(row => ({ value: row.id, label: row.displayName || row.login, secondary: [row.login, row.id].join(' · ') })) };
      }
      const allowed = candidateQuery('crm_contacts', current.tenantId, subject, current);
      const visibleRfq = rfqId ? Prisma.sql`AND EXISTS (SELECT 1 FROM sales_rfqs r WHERE r.id = ${rfqId}::uuid
        AND r."tenantId" = ${current.tenantId} AND r."requesterCompanyId" = c."companyId" AND r."requesterContactId" = c.id)` : Prisma.empty;
      const rows = await db.$queryRaw<Array<{ id: string; fullName: string; company: string }>>(Prisma.sql`
        SELECT c.id, c."fullName", co."displayName" AS company FROM crm_contacts c
        JOIN crm_companies co ON co.id = c."companyId" WHERE c.id IN (${allowed}) ${visibleRfq}
        AND (strpos(lower(c."fullName"), lower(${q.trim()})) > 0 OR strpos(lower(co."displayName"), lower(${q.trim()})) > 0)
        ORDER BY c."fullName", c.id LIMIT 50`);
      return { items: rows.map(row => ({ value: row.id, label: row.fullName, secondary: [row.company, row.id].join(' · ') })) };
    });
  }

  async candidates(jobId: string, familyValue: string, cursor: string | undefined, actor: AuthUser) {
    this.actor(actor);
    if (!Object.prototype.hasOwnProperty.call(RESIDUAL_FIELDS, familyValue) || (cursor !== undefined && !UUID.test(cursor))) throw new BadRequestException('Invalid candidate page');
    const family = familyValue as ResidualFamily;
    if (!actor.permissions.includes(READ_PERMISSIONS[family])) throw new ForbiddenException('Record permission required');
    const subject = await this.subject(this.prisma, actor.tenantId, jobId);
    const query = candidateQuery(family, actor.tenantId, subject, actor);
    const rows: { id: string }[] = [];
    let after = cursor;
    // Native Inbox visibility is richer than company filtering. Never expose denied IDs.
    while (rows.length < 51) {
      const batch = await this.prisma.$queryRaw<Array<{ id: string; threadId?: string }>>(candidatePage(query, after));
      if (!batch.length) break;
      const readable = family === 'sales_intake_threads' || family === 'sales_intake_messages'
        ? await this.access.filterReadableThreadIds(actor, batch.map(row => row.threadId ?? row.id)) : null;
      rows.push(...batch.filter(row => !readable || readable.has(row.threadId ?? row.id)));
      after = batch.at(-1)!.id;
      if (batch.length < 51) break;
    }
    const items = rows.slice(0, 50).map(({ id }) => ({ id }));
    return { family, items, nextCursor: rows.length > 50 ? items.at(-1)!.id : null, executable: false,
      limitations: ['Candidate association is not ownership. Confirm the exact subject and fields.', 'Unlinked content may require explicit record IDs.'] };
  }

  async preview(jobId: string, input: unknown, actor: AuthUser) {
    if (isMessengerSelection(input) && this.messenger) return this.messenger.preview(jobId, input, actor);
    if (isPortalSelection(input) && this.portal) return this.portal.preview(jobId, input, actor);
    if (isIdentitySelection(input) && this.identity) return this.identity.preview(jobId, input, actor);
    this.actor(actor);
    const current = isCurrentTextSelection(input), digest = current ? identityDigest : residualDigest, policy = current ? CURRENT_TEXT_POLICY : RESIDUAL_POLICY;
    const selection = current ? parseCurrentTextSelection(input) : parseResidualSelection(input), requestDigest = digest({ jobId, selection, policy });
    const keyHash = residualDigest(selection.idempotencyKey);
    return this.prisma.$transaction(async db => {
      if (current) actor = await this.currentActor(db, actor);
      await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${actor.tenantId}:${actor.id}:pii:${keyHash}`}, 0))`;
      const existing = await db.piiResidualOperation.findFirst({ where: { tenantId: actor.tenantId, actorUserId: actor.id, keyHash } });
      if (existing) {
        if (existing.requestDigest !== requestDigest) throw new ConflictException('Idempotency key is bound to another selection');
        if (current) await this.checkCurrentAccess(db, jobId, selection.targets, actor, existing.state === 'completed_with_exceptions', existing.resultJson);
        return this.dto(existing);
      }
      const subject = await this.subject(db, actor.tenantId, jobId);
      const sources: Record<string, string> = { subject: digest(subject) }, results: TargetResult[] = [];
      const changes: Array<{ family: CurrentTextFamily; id: string; fields: Array<{ field: string; maskedValue: string | null }> }> = [];
      for (const target of selection.targets) {
        const source = await this.load(db, actor, subject, target, false, current);
        if (target.family === 'user_saved_views' && (target as CurrentTextTarget).sourceDigest !== source.digest) throw new ConflictException('Selected source changed');
        sources[`${target.family}:${target.id}`] = source.digest;
        if (!source.reason) changes.push({ family: target.family, id: target.id, fields: target.fields.map(field => ({
          field: field.field, maskedValue: redactResidualValue(text(source.row, field.field), field, this.nullable(target, field.field)),
        })) });
        results.push({ family: target.family, id: target.id, fields: target.fields.map(field => field.field), outcome: source.reason ? 'preserved' : 'selected', ...(source.reason ? { reason: source.reason } : {}) });
      }
      const previewDigest = digest({ requestDigest, sources, results });
      const row = await db.piiResidualOperation.create({ data: { tenantId: actor.tenantId, actorUserId: actor.id, jobId, policyVersion: policy,
        keyHash, requestDigest, previewDigest, selectionJson: json(selection), sourcesJson: json(sources), resultJson: json(results), expiresAt: new Date(Date.now() + 30 * 60_000) } });
      // Masked preview is transient, never persisted in the operation or audit.
      return { ...this.dto(row), changes };
    });
  }

  async get(jobId: string, operationId: string, actor: AuthUser) {
    this.actor(actor); this.id(jobId); this.id(operationId);
    const row = await this.prisma.piiResidualOperation.findFirst({ where: { id: operationId, jobId, tenantId: actor.tenantId, actorUserId: actor.id } });
    if (!row) throw new NotFoundException('Residual operation not found');
    if (isMessengerSelection(row.selectionJson) && this.messenger) return this.messenger.get(jobId, operationId, actor);
    if (isPortalSelection(row.selectionJson) && this.portal) return this.portal.get(jobId, operationId, actor);
    if (isIdentitySelection(row.selectionJson) && this.identity) return this.identity.get(jobId, operationId, actor);
    if (isCurrentTextSelection(row.selectionJson)) await this.prisma.$transaction(async db => {
      actor = await this.currentActor(db, actor);
      await this.checkCurrentAccess(db, jobId, retainedSelection(row.selectionJson, parseCurrentTextSelection).targets, actor, row.state === 'completed_with_exceptions', row.resultJson);
    });
    if ((row.selectionJson as { kind?: string })?.kind === 'activity_files') throw new BadRequestException('Use the file operation endpoint');
    return this.dto(row);
  }

  async confirm(jobId: string, operationId: string, input: unknown, actor: AuthUser) {
    this.actor(actor); this.id(jobId); this.id(operationId);
    const body = input as { previewDigest?: unknown } | null;
    if (!body || typeof body.previewDigest !== 'string' || Object.keys(body).length !== 1) throw new BadRequestException('Exact preview required');
    // Reuse the single-instance native RFQ writer queue through commit and cache publication.
    const initial = await this.prisma.piiResidualOperation.findFirst({ where: { id: operationId, jobId, tenantId: actor.tenantId, actorUserId: actor.id } });
    if (!initial) throw new NotFoundException('Residual operation not found');
    if (isMinimized(initial.selectionJson)) { assertRetainedConfirmation(initial, body.previewDigest); return this.get(jobId, operationId, actor); }
    if (isMessengerSelection(initial.selectionJson) && this.messenger) return this.messenger.confirm(jobId, operationId, input, actor);
    if (isPortalSelection(initial.selectionJson) && this.portal) return this.portal.confirm(jobId, operationId, input, actor);
    if (isIdentitySelection(initial.selectionJson) && this.identity) return this.identity.confirm(jobId, operationId, input, actor);
    const current = isCurrentTextSelection(initial.selectionJson), digest = current ? identityDigest : residualDigest, policy = current ? CURRENT_TEXT_POLICY : RESIDUAL_POLICY;
    const initialSelection = current ? retainedSelection(initial.selectionJson, parseCurrentTextSelection) : retainedSelection(initial.selectionJson, parseResidualSelection);
    const rfqIds = initialSelection.targets.filter(target => target.family === 'sales_rfqs').map(target => target.id).sort();
    const work = async () => {
      const outcome = await this.prisma.$transaction(async db => {
        if (current) actor = await this.currentActor(db, actor);
        await db.$queryRaw`SELECT id FROM pii_residual_operations WHERE id = ${operationId}::uuid AND "tenantId" = ${actor.tenantId} FOR UPDATE`;
        await db.$queryRaw`SELECT id FROM data_erasure_jobs WHERE id = ${jobId}::uuid AND "tenantId" = ${actor.tenantId} FOR UPDATE`;
        const row = await db.piiResidualOperation.findFirstOrThrow({ where: { id: operationId, jobId, tenantId: actor.tenantId, actorUserId: actor.id } });
        if (row.previewDigest !== body.previewDigest || row.policyVersion !== policy) throw new ConflictException('Preview does not match');
        if (row.state === 'completed_with_exceptions') {
          if (current) await this.checkCurrentAccess(db, jobId, initialSelection.targets, actor, true, row.resultJson);
          return { row, changed: false };
        }
        if (row.state !== 'preview' || row.expiresAt.getTime() <= Date.now()) throw new ConflictException('Preview expired or unavailable');
        const subject = await this.subject(db, actor.tenantId, jobId);
        const selection = current ? retainedSelection(row.selectionJson, parseCurrentTextSelection) : parseResidualSelection(row.selectionJson);
        if (current && row.requestDigest !== digest({ jobId, selection, policy })) throw new ConflictException('Selection changed');
        const sources = row.sourcesJson as Record<string, string>;
        if (sources.subject !== digest(subject)) throw new ConflictException('Job subject changed; create a new preview');
        const loaded: Array<{ target: Target; source: Loaded }> = [];
        // Validate every selected source before the first effect.
        for (const target of selection.targets) {
          const source = await this.load(db, actor, subject, target, true, current);
          if (source.digest !== sources[`${target.family}:${target.id}`]) throw new ConflictException('Selected source changed; create a new preview');
          loaded.push({ target, source });
        }
        const transport = this.journal?.transport();
        const instructions: ErasureInstruction[] = transport ? loaded.filter(x => !x.source.reason).flatMap(({ target, source }) => target.family === 'user_saved_views'
          ? [{ kind: 'view' as const, id: target.id, owner: String(source.row.userId) }]
          : target.fields.map(field => fieldInstruction(transport, target.family, target.id, text(source.row, field.field), field, this.nullable(target, field.field)))) : [];
        const journalId = await this.journal?.begin(db, actor.tenantId, jobId, operationId, instructions);
        const result: TargetResult[] = [];
        for (const { target, source } of loaded) {
          if (source.reason) { result.push({ family: target.family, id: target.id, fields: target.fields.map(field => field.field), outcome: 'preserved', reason: source.reason }); continue; }
          if (target.family === 'user_saved_views') {
            await db.userSavedView.delete({ where: { id: target.id } });
            await db.piiAnonymizationLog.create({ data: { tenantId: actor.tenantId, erasureJobId: jobId, entityTable: target.family, entityId: target.id, fieldsErased: ['private_view'] } });
            result.push({ family: target.family, id: target.id, fields: ['private_view'], outcome: 'erased' }); continue;
          }
          const values: Record<string, string | null> = {};
          for (const field of target.fields) values[field.field] = redactResidualValue(text(source.row, field.field), field, this.nullable(target, field.field));
          const assignments = Object.entries(values).map(([field, value]) => Prisma.sql`${Prisma.raw(`"${field}"`)} = ${value}`);
          if (target.family === 'sales_rfqs' || target.family === 'sales_intake_threads') assignments.push(Prisma.sql`"piiRevision" = "piiRevision" + 1, "updatedAt" = NOW()`);
          if (target.family === 'sales_intake_messages') assignments.push(Prisma.sql`revision = revision + 1`);
          if (target.family === 'sales_quotations') assignments.push(Prisma.sql`"participantsVersion" = "participantsVersion" + 1, "updatedAt" = NOW()`);
          if (target.family === 'tasks' || target.family === 'support_tickets') assignments.push(Prisma.sql`"updatedAt" = GREATEST(NOW(), "updatedAt" + interval '1 millisecond')`);
          const scope = target.family === 'sales_intake_messages' ? Prisma.sql`"threadId" = ${source.threadId}::uuid`
            : target.family === 'support_ticket_messages' ? Prisma.sql`"ticketId" = ${text(source.row, 'ticketId')}::uuid` : Prisma.sql`"tenantId" = ${actor.tenantId}`;
          const recordId = Prisma.sql`${target.id}::uuid`;
          const changed = await db.$executeRaw(Prisma.sql`UPDATE ${Prisma.raw(target.family)} SET ${Prisma.join(assignments)} WHERE id = ${recordId} AND ${scope}`);
          if (changed !== 1) throw new ConflictException('Selected source disappeared');
          await db.piiAnonymizationLog.create({ data: { tenantId: actor.tenantId, erasureJobId: jobId, entityTable: target.family, entityId: target.id, fieldsErased: Object.keys(values) } });
          result.push({ family: target.family, id: target.id, fields: Object.keys(values), outcome: 'erased' });
        }
        await this.audit.recordEventDurably({ actorUserId: actor.id, actorLogin: null, action: 'pii_erasure.residual_confirmed', entityType: 'PiiResidualOperation', entityId: operationId,
          detail: { jobId, policyVersion: policy, results: result } }, randomUUID(), db);
        const completed = await db.piiResidualOperation.update({ where: { id: operationId }, data: { state: 'completed_with_exceptions', resultJson: json(result) } });
        await this.journal?.committed(db, journalId ?? null);
        return { row: completed, changed: true };
      }, { timeout: 30_000 });
      // Always invalidate on replay too: commit may have succeeded before a lost response or cache publication.
      this.audit.invalidateCache();
      if (initialSelection.targets.some(target => target.family === 'sales_intake_messages' || target.family === 'sales_intake_threads')) this.inbox.invalidateCommittedThreadCache('');
      if (rfqIds.length) await this.rfqs.reloadFromDb();
      if (initialSelection.targets.some(t => t.family === 'sales_quotations')) await this.quotations?.reloadFromDb();
      await this.journal?.publish(actor.tenantId, operationId);
      return this.dto(outcome.row);
    };
    const lock = (index: number): Promise<ReturnType<PiiResidualErasureService['dto']>> => index >= rfqIds.length ? work() : this.rfqs.withRfqWriteLock(rfqIds[index]!, () => lock(index + 1));
    return lock(0);
  }

  private nullable(target: Target, field: string) {
    return residualFieldNullable(target.family, field, 'effect' in target);
  }

  private async checkCurrentAccess(db: Db, jobId: string, targets: Target[], actor: AuthUser, completed: boolean, receiptResults: unknown = []) {
    const subject = await this.subject(db, actor.tenantId, jobId);
    for (const target of targets) {
      // Recovery only: this actor-bound completed operation itself erased the
      // native authorship label. Never reuse this exception for review/effects.
      if (completed && target.family === 'crm_activities' && target.fields.some(f => f.field === 'createdBy')
        && Array.isArray(receiptResults) && receiptResults.some(result => result?.family === target.family && result?.id === target.id
          && result?.outcome === 'erased' && Array.isArray(result.fields) && result.fields.includes('createdBy'))
        && await db.piiAnonymizationLog.findFirst({ where: { tenantId: actor.tenantId, erasureJobId: jobId, entityTable: target.family, entityId: target.id, fieldsErased: { has: 'createdBy' } } })) {
        if (!actor.permissions.includes('companies.read') || !actor.permissions.includes('companies.write')) throw new ForbiddenException('Record permission required');
        const saved = await db.crmActivity.findFirst({ where: { id: target.id, tenantId: actor.tenantId }, include: { company: true } });
        if (!saved || !CompaniesService.isVisibleTo(saved.company, actor)) throw new NotFoundException('Activity not found');
        continue;
      }
      if (completed && target.family === 'user_saved_views' && subject.userId === actor.id
        && await db.piiAnonymizationLog.findFirst({ where: { tenantId: actor.tenantId, erasureJobId: jobId, entityTable: target.family, entityId: target.id, fieldsErased: { has: 'private_view' } } })) continue;
      await this.load(db, actor, subject, target, false, true);
    }
  }

  private dto(row: { id: string; jobId: string; state: string; previewDigest: string; resultJson: unknown; expiresAt: Date; policyVersion?: string }) {
    return { operationId: row.id, jobId: row.jobId, state: row.state === 'preview' && isMinimized((row as { selectionJson?: unknown }).selectionJson) ? 'expired' : row.state, previewDigest: row.previewDigest, expiresAt: row.expiresAt.toISOString(), results: row.resultJson, payloadMinimized: isMinimized((row as { selectionJson?: unknown }).selectionJson),
      completeErasure: false, policyVersion: row.policyVersion ?? RESIDUAL_POLICY,
      limitations: ['Protected evidence and unsupported fields are retained.', 'Only explicitly selected records are covered; files require a separate operation.'] };
  }
}

