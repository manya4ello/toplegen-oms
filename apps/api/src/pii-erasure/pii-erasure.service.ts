import { Injectable, NotFoundException, BadRequestException, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PiiErasureJournalService } from './pii-erasure-journal.service';
import type { ErasureInstruction } from './pii-journal-instructions';
import { AuthService } from '../auth/auth.service';
import { lockAuthUserActorFence } from '../auth/auth-user-fence';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { lockCompanyContacts } from '../companies/contact-erasure-lock';
import type { AuthUser } from '../auth/auth.types';
import type {
  CreateErasureJobDto,
  ErasureJobDto,
  ErasureScope,
} from './pii-erasure.types';

const ALL_SCOPES: ErasureScope[] = [
  'auth_user',
  'crm_contacts',
  'audit_actor',
  'email_logs',
];

// BUG-158: residual PII NOT yet auto-erased — documented so the gap is explicit
// rather than silently "compliant". These models hold the subject's name/email/
// free-text but are not cleanly keyed by the subject's email/user id, so blind
// matching risks over-erasing a different person:
//   - SalesRfq / SalesQuotation: requester company/contact name snapshots
//   - SalesIntakeMessage: sender/body text (linked via thread, not email)
//   - CrmActivity: free-text body (linked via company, not the contact)
//   - AiInteractionLog: prompt/response content
//   - attachment files on disk
// Handling these needs per-model targeting (and a retention/legal-basis decision)
// and is tracked as follow-up; do not claim full Art.17 erasure until covered.

@Injectable()
export class PiiErasureService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Optional() private readonly auth?: AuthService,
    @Optional() private readonly journal?: PiiErasureJournalService,
  ) {}

  async createJob(
    tenantId: string,
    dto: CreateErasureJobDto,
    actor: AuthUser,
  ): Promise<ErasureJobDto> {
    this.validateScopes(dto.erasureScope);
    // BUG-157: callers (e.g. DSAR auto-completion) often pass only the email.
    // Resolve the target auth user from (tenantId, email) now, otherwise the
    // auth_user/audit_actor scopes silently skip at execution and the job still
    // reports "completed" — a false GDPR Art.17 compliance signal.
    const targetUserId =
      dto.targetUserId ?? (await this.resolveUserId(tenantId, dto.targetEmail));

    const record = await this.prisma.dataErasureJob.create({
      data: {
        tenantId,
        dsarId: dto.dsarId ?? null,
        targetUserId,
        targetEmail: dto.targetEmail,
        status: 'pending',
        erasureScope: dto.erasureScope ?? ALL_SCOPES,
        requestedBy: actor.login,
      },
    });

    await this.audit.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'pii_erasure.job_created',
      entityType: 'DataErasureJob',
      entityId: record.id,
      entityLabel: dto.targetEmail,
    });

    return this.toDto(record);
  }

  async listJobs(tenantId: string): Promise<ErasureJobDto[]> {
    const records = await this.prisma.dataErasureJob.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
    });

    return records.map((r) => this.toDto(r));
  }

  async getJob(tenantId: string, id: string): Promise<ErasureJobDto> {
    const record = await this.prisma.dataErasureJob.findFirst({
      where: { id, tenantId },
    });

    if (!record) {
      throw new NotFoundException(`DataErasureJob ${id} not found`);
    }

    return this.toDto(record);
  }

  async executeJob(
    tenantId: string,
    id: string,
    actor: AuthUser,
  ): Promise<ErasureJobDto> {
    // Atomic compare-and-swap: only transition pending → in_progress in a single statement.
    // This eliminates the TOCTOU race between reading status and updating it.
    const grabbed = await this.prisma.dataErasureJob.updateMany({
      where: { id, tenantId, status: 'pending' },
      data: { status: 'in_progress' },
    });

    if (grabbed.count === 0) {
      // Either not found for this tenant, or already in a non-pending state.
      const existing = await this.prisma.dataErasureJob.findFirst({ where: { id, tenantId } });
      if (!existing) {
        throw new NotFoundException(`DataErasureJob ${id} not found`);
      }
      throw new BadRequestException(
        `Job ${id} cannot be executed: current status is '${existing.status}'`,
      );
    }

    // Load the full record now that we own it.
    const record = await this.prisma.dataErasureJob.findFirst({ where: { id, tenantId } });
    if (!record) throw new NotFoundException(`DataErasureJob ${id} not found`);

    const scopes =
      record.erasureScope.length > 0
        ? (record.erasureScope as ErasureScope[])
        : ALL_SCOPES;

    // BUG-157: re-resolve targetUserId for legacy jobs created before the
    // creation-time lookup, so auth_user/audit_actor don't silently skip.
    let targetUserId = record.targetUserId;
    if (!targetUserId && (scopes.includes('auth_user') || scopes.includes('audit_actor'))) {
      targetUserId = await this.resolveUserId(tenantId, record.targetEmail);
      if (targetUserId) {
        await this.prisma.dataErasureJob.update({
          where: { id },
          data: { targetUserId },
        });
      }
    }

    try {
      this.validateScopes(scopes);
      // --- auth_user ---
      if (scopes.includes('auth_user') && targetUserId) {
        // tenantId scoped: throws P2025 if userId doesn't belong to this tenant
        await this.prisma.$transaction(async tx => {
        if (!(await lockAuthUserActorFence(tx, tenantId, targetUserId!))) throw new NotFoundException('Erasure target not found');
        const journalId = await this.journal?.begin(tx, tenantId, id, id, [{ kind: 'legacy_staff', id: targetUserId! }], 'legacy-staff');
        await tx.authUser.update({
          where: { id: targetUserId!, tenantId },
          data: {
            email: `deleted-${targetUserId}@erased.invalid`,
            displayName: '[Deleted User]',
            passwordHash: null,
            avatarUrl: null,
            inviteToken: null,
            isActive: false,
            authorizationEpoch: { increment: 1 },
            pendingEmail: null,
            pendingEmailTokenHash: null,
            pendingEmailExpiresAt: null,
            pendingEmailRequestId: null,
          },
        });

        await tx.passwordResetToken.updateMany({ where: { userType: 'auth_user', userId: targetUserId!, OR: [{ recoveryTenantId: tenantId }, { recoveryTenantId: null }] }, data: { usedAt: new Date(), recoveryConsumedAt: new Date() } });
        const operations = await tx.authIdentityOperation.findMany({ where: { tenantId, targetUserId: targetUserId! }, select: { id: true } });
        for (const operation of operations) await tx.authIdentityOperation.update({ where: { id: operation.id }, data: { keyHash: randomUUID(), requestHash: randomUUID(), status: 'erased', deliveryStatus: 'suppressed' } });
        await tx.piiAnonymizationLog.create({
          data: {
            tenantId,
            erasureJobId: id,
            entityTable: 'auth_users',
            entityId: targetUserId!,
            // isActive is a functional flag, not PII — excluded from erasure log
            fieldsErased: ['email', 'displayName', 'passwordHash', 'avatarUrl', 'inviteToken', 'pendingEmail', 'pendingEmailTokenHash', 'pendingEmailExpiresAt', 'pendingEmailRequestId'],
          },
        });
        await this.journal?.committed(tx, journalId ?? null);
        });
        await this.auth?.refreshIdentityCache(tenantId, targetUserId);
      }

      // --- crm_contacts ---
      if (scopes.includes('crm_contacts')) {
        const contacts = await this.prisma.crmContact.findMany({
          where: { email: record.targetEmail, company: { tenantId } },
          select: { id: true, companyId: true },
        });
        if (contacts.length) await this.prisma.$transaction(async tx => {
          for (const companyId of [...new Set(contacts.map(contact => contact.companyId))].sort()) {
            await lockCompanyContacts(tx, tenantId, companyId);
          }
          // Update exactly the originally selected stable IDs, not a new email match.
          const selected = await tx.crmContact.findMany({
            where: { OR: contacts.map(contact => ({ id: contact.id, companyId: contact.companyId })), company: { tenantId } },
            select: { id: true },
          });
          if (selected.length) {
            const instructions: ErasureInstruction[] = selected.flatMap(contact => ['fullName', 'email', 'phone', 'mobile', 'fullNameLatin'].map(field => ({ kind: 'field' as const, table: 'crm_contacts', id: contact.id, field, value: field === 'fullName' ? '[Erased]' as const : null })));
            const journalId = await this.journal?.begin(tx, tenantId, id, id, instructions, 'legacy-contacts');
            const written = await tx.crmContact.updateMany({
              where: { id: { in: selected.map(contact => contact.id) }, company: { tenantId } },
              data: { fullName: '[Erased]', email: null, phone: null, mobile: null, fullNameLatin: null },
            });
            if (written.count !== selected.length) throw new BadRequestException('Selected contacts changed during erasure');
            await tx.piiAnonymizationLog.createMany({ data: selected.map(contact => ({
              tenantId, erasureJobId: id, entityTable: 'crm_contacts', entityId: contact.id,
              fieldsErased: ['fullName', 'email', 'phone', 'mobile', 'fullNameLatin'],
            })) });
            await this.journal?.committed(tx, journalId ?? null);
          }
        });
      }

      // --- audit_actor ---
      if (scopes.includes('audit_actor')) {
        // Events where the subject was the ACTOR → redact actorLogin.
        if (targetUserId) {
          const auditEvents = await this.prisma.authAuditEvent.findMany({
            where: { actorUserId: targetUserId, tenantId },
            select: { id: true },
          });

          if (auditEvents.length > 0) await this.prisma.$transaction(async tx => {
            await tx.$queryRaw`SELECT id FROM auth_audit_events WHERE "tenantId" = ${tenantId} AND "actorUserId" = ${targetUserId}::uuid FOR UPDATE`;
            const current = await tx.authAuditEvent.findMany({ where: { tenantId, actorUserId: targetUserId }, select: { id: true } });
            if (current.length !== auditEvents.length || current.some(e => !auditEvents.some(old => old.id === e.id))) throw new BadRequestException('Audit selection changed');
            const journalId = await this.journal?.begin(tx, tenantId, id, id, auditEvents.map(e => ({ kind: 'field', table: 'auth_audit_events', id: e.id, field: 'actorLogin', value: '[erased]' })), 'legacy-audit-actor');
            await tx.authAuditEvent.updateMany({
              where: { id: { in: auditEvents.map(e => e.id) }, tenantId },
              data: { actorLogin: '[erased]' },
            });
            this.audit.invalidateCache();

            await tx.piiAnonymizationLog.createMany({
              data: auditEvents.map((e) => ({
                tenantId,
                erasureJobId: id,
                entityTable: 'auth_audit_events',
                entityId: e.id,
                fieldsErased: ['actorLogin'],
              })),
            });
            await this.journal?.committed(tx, journalId ?? null);
          });
        }

        // BUG-160(б): the subject's email also leaks via entityLabel on events
        // where they were the SUBJECT (e.g. "user invited: x@e.com"), regardless
        // of actor. Redact those by exact-email match. (detailJson is free-form
        // and not safely redactable by schema — left as documented residual.)
        const labelled = await this.prisma.authAuditEvent.findMany({
          where: { entityLabel: record.targetEmail, tenantId },
          select: { id: true },
        });
        if (labelled.length > 0) await this.prisma.$transaction(async tx => {
          await tx.$queryRaw`SELECT id FROM auth_audit_events WHERE "tenantId" = ${tenantId} AND "entityLabel" = ${record.targetEmail} FOR UPDATE`;
          const current = await tx.authAuditEvent.findMany({ where: { tenantId, entityLabel: record.targetEmail }, select: { id: true } });
          if (current.length !== labelled.length || current.some(e => !labelled.some(old => old.id === e.id))) throw new BadRequestException('Audit selection changed');
          const journalId = await this.journal?.begin(tx, tenantId, id, id, labelled.map(e => ({ kind: 'field', table: 'auth_audit_events', id: e.id, field: 'entityLabel', value: '[erased]' })), 'legacy-audit-label');
          await tx.authAuditEvent.updateMany({
            where: { id: { in: labelled.map(e => e.id) }, tenantId },
            data: { entityLabel: '[erased]' },
          });
          this.audit.invalidateCache();
          await tx.piiAnonymizationLog.createMany({
            data: labelled.map((e) => ({
              tenantId,
              erasureJobId: id,
              entityTable: 'auth_audit_events',
              entityId: e.id,
              fieldsErased: ['entityLabel'],
            })),
          });
          await this.journal?.committed(tx, journalId ?? null);
        });
      }

      // --- email_logs (BUG-158) ---
      if (scopes.includes('email_logs')) {
        // Sent-email log is keyed by the subject's email on either side. Redact
        // the matching address + the body preview; the counterparty address on
        // the other side is a different party and is left intact.
        const matched = await this.prisma.emailSentLog.findMany({
          where: {
            tenantId,
            OR: [{ toEmail: record.targetEmail }, { fromEmail: record.targetEmail }],
          },
          select: { id: true, toEmail: true, fromEmail: true },
        });
        if (matched.length > 0) await this.prisma.$transaction(async tx => {
          await tx.$queryRaw`SELECT id FROM email_sent_log WHERE "tenantId" = ${tenantId} AND ("toEmail" = ${record.targetEmail} OR "fromEmail" = ${record.targetEmail}) FOR UPDATE`;
          const current = await tx.emailSentLog.findMany({ where: { tenantId, OR: [{ toEmail: record.targetEmail }, { fromEmail: record.targetEmail }] }, select: { id: true, toEmail: true, fromEmail: true } });
          if (current.length !== matched.length || current.some(e => !matched.some(old => old.id === e.id && old.toEmail === e.toEmail && old.fromEmail === e.fromEmail))) throw new BadRequestException('Email selection changed');
          const instructions: ErasureInstruction[] = matched.flatMap(m => [
            ...(m.toEmail === record.targetEmail ? [{ kind: 'field' as const, table: 'email_sent_log', id: m.id, field: 'toEmail', value: '[erased]' as const }] : []),
            ...(m.fromEmail === record.targetEmail ? [{ kind: 'field' as const, table: 'email_sent_log', id: m.id, field: 'fromEmail', value: '[erased]' as const }, { kind: 'field' as const, table: 'email_sent_log', id: m.id, field: 'actorName', value: '[erased]' as const }] : []),
            { kind: 'field' as const, table: 'email_sent_log', id: m.id, field: 'bodyPreview', value: null },
          ]);
          const journalId = await this.journal?.begin(tx, tenantId, id, id, instructions, 'legacy-email');
          await tx.emailSentLog.updateMany({
            where: { tenantId, id: { in: matched.filter(m => m.toEmail === record.targetEmail).map(m => m.id) } },
            data: { toEmail: '[erased]', bodyPreview: null },
          });
          await tx.emailSentLog.updateMany({
            where: { tenantId, id: { in: matched.filter(m => m.fromEmail === record.targetEmail).map(m => m.id) } },
            data: { fromEmail: '[erased]', bodyPreview: null, actorName: '[erased]' },
          });
          await tx.piiAnonymizationLog.createMany({
            data: matched.map((m) => ({
              tenantId,
              erasureJobId: id,
              entityTable: 'email_sent_log',
              entityId: m.id,
              fieldsErased: [...(m.toEmail === record.targetEmail ? ['toEmail'] : []), ...(m.fromEmail === record.targetEmail ? ['fromEmail', 'actorName'] : []), 'bodyPreview'],
            })),
          });
          await this.journal?.committed(tx, journalId ?? null);
        });
      }

      // BUG-157: refuse to report success if an auth user for this subject is
      // still present (e.g. the lookup missed it) — fall through to the catch and
      // mark the job 'failed' instead of falsely 'completed'.
      if (scopes.includes('auth_user')) {
        const stillPresent = await this.prisma.authUser.findFirst({
          where: { tenantId, email: record.targetEmail },
          select: { id: true },
        });
        if (stillPresent) {
          throw new Error(
            `Erasure incomplete: auth user ${stillPresent.id} was not erased`,
          );
        }
      }

      // Mark completed
      const completed = await this.prisma.$transaction(async tx => {
        const journalId = await this.journal?.begin(tx, tenantId, id, id, [], 'legacy-complete');
        const result = await tx.dataErasureJob.update({ where: { id }, data: { status: 'completed', completedAt: new Date() } });
        await this.journal?.committed(tx, journalId ?? null); return result;
      });
      await this.journal?.publish(tenantId, id);

      await this.audit.recordEvent({
        actorUserId: actor.id,
        actorLogin: actor.id === targetUserId || actor.login === record.targetEmail ? '[erased]' : actor.login,
        action: 'pii_erasure.job_executed',
        entityType: 'DataErasureJob',
        entityId: id,
        entityLabel: id,
      });

      return this.toDto(completed);
    } catch (error: unknown) {
      const rawMessage = error instanceof Error ? error.message : String(error);
      const message = record.targetEmail ? rawMessage.split(record.targetEmail).join('[erased]') : rawMessage;

      // External publication can fail after the completion transaction committed.
      // Preserve that proven outcome so same-ID reconciliation can acknowledge it.
      const failed = await this.prisma.dataErasureJob.updateMany({
        where: { id, tenantId, status: { not: 'completed' } },
        data: { status: 'failed', errorJson: { message } },
      });

      await this.audit.recordEvent({
        actorUserId: actor.id,
        actorLogin: actor.id === targetUserId || actor.login === record.targetEmail ? '[erased]' : actor.login,
        action: failed.count ? 'pii_erasure.job_failed' : 'pii_erasure.job_publication_pending',
        entityType: 'DataErasureJob',
        entityId: id,
        entityLabel: id,
        detail: { message },
      });

      throw error;
    } finally {
      // Legacy jobs may commit an earlier scope before a later scope fails.
      if (scopes.includes('audit_actor')) this.audit.invalidateCache();
    }
  }

  /** Resolve the tenant-scoped auth user id for an email, or null (BUG-157). */
  private validateScopes(scopes: unknown): void {
    if (scopes === undefined) return;
    if (!Array.isArray(scopes) || scopes.some(scope => !ALL_SCOPES.includes(scope as ErasureScope))) {
      throw new BadRequestException('Unsupported erasure scope');
    }
  }

  private async resolveUserId(
    tenantId: string,
    email: string,
  ): Promise<string | null> {
    const user = await this.prisma.authUser.findFirst({
      where: { tenantId, email },
      select: { id: true },
    });
    return user?.id ?? null;
  }

  private toDto(record: {
    id: string;
    tenantId: string;
    dsarId: string | null;
    targetUserId: string | null;
    targetEmail: string;
    status: string;
    erasureScope: string[];
    completedAt: Date | null;
    errorJson: unknown;
    requestedBy: string;
    createdAt: Date;
    updatedAt: Date;
  }): ErasureJobDto {
    return {
      id: record.id,
      tenantId: record.tenantId,
      dsarId: record.dsarId ?? undefined,
      targetUserId: record.targetUserId ?? undefined,
      targetEmail: record.targetEmail,
      status: record.status as ErasureJobDto['status'],
      erasureScope: record.erasureScope as ErasureScope[],
      completedAt: record.completedAt?.toISOString(),
      errorJson: record.errorJson ?? undefined,
      requestedBy: record.requestedBy,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }
}
