import { ConflictException, ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AiClientFactory } from '../ai/ai-client.factory';
import { AuthService } from '../auth/auth.service';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { EmailConnectorAccessService } from '../email/email-connector-access.service';
import { AuditService } from '../users/audit.service';
import { CommunicationService } from './communication.service';
import { CommunicationPolicyService } from './communication-policy.service';
import { DRAFT_ENTITY_PERMISSIONS, loadEmailDraftContext, parseEmailDraftInput, type EmailDraftInput } from './email-draft-context';
import { generateEmailDraft } from './email-draft-generator';
import { stableStringify } from '../common/idempotency.service';

const tables = { rfq: 'sales_rfqs', quotation: 'sales_quotations', sales_order: 'sales_orders', supplier_inquiry: 'proc_supplier_inquiries', claim: 'claims' } as const;
@Injectable()
export class EmailDraftService {
  constructor(private readonly db: PrismaService, private readonly context: TenantContextService, private readonly auth: AuthService,
    private readonly factory: AiClientFactory, private readonly communication: CommunicationService, private readonly policies: CommunicationPolicyService,
    private readonly access: EmailConnectorAccessService, private readonly audit: AuditService) {}

  private async actor(db: Prisma.TransactionClient, original: AuthUser, input: EmailDraftInput) {
    const row = await db.authUser.findFirst({ where: { id: original.id, tenantId: original.tenantId, isActive: true, principalType: 'human' } });
    if (!row || original.tenantId !== this.context.getTenantId()) throw new ForbiddenException('Draft actor unavailable');
    const current = this.auth.identityActorFromRecord(row);
    // Preserve PAT/OAuth effective-grant restrictions from the authenticated request.
    current.permissions = current.permissions.filter(permission => original.permissions.includes(permission));
    for (const permission of ['ai.use', 'inbox.write', 'communication.send', DRAFT_ENTITY_PERMISSIONS[input.entityType]] as const) if (!current.permissions.includes(permission)) throw new ForbiddenException('Draft permission required');
    return current;
  }
  private async thread(db: Prisma.TransactionClient, actor: AuthUser, input: EmailDraftInput, fenced = false) {
    if (!input.threadId) return null;
    await this.access.requireThreadCapabilities(actor, input.threadId, ['read', 'send'], fenced ? db : undefined);
    const row = await db.salesIntakeThread.findFirst({ where: { id: input.threadId, tenantId: actor.tenantId }, select: { subject: true, riskLevel: true, linkedEntityType: true, linkedEntityId: true, externalThreadRef: true, messages: { where: { direction: { in: ['incoming', 'outgoing'] } }, orderBy: { receivedAt: 'desc' }, take: 6, select: { id: true, bodyText: true, direction: true } } } });
    if (!row || row.linkedEntityType !== input.entityType || row.linkedEntityId !== input.entityId || row.externalThreadRef?.toLowerCase() !== input.recipient.toLowerCase()) throw new ForbiddenException('Thread does not match entity and recipient');
    return row;
  }
  async generate(body: unknown, original: AuthUser) {
    if (!this.db.connectionEnabled) throw new ServiceUnavailableException('Database required for AI drafts');
    const input = parseEmailDraftInput(body);
    const actor = await this.actor(this.db, original, input);
    const before = await loadEmailDraftContext(this.db, actor, input);
    const thread = await this.thread(this.db, actor, input);
    const risk = thread?.riskLevel ?? 'normal';
    if (!['normal','attention','urgent'].includes(risk)) throw new ForbiddenException('Unsupported communication risk');
    const policy = await this.policies.resolve(actor, 'email', 'reply', risk as 'normal' | 'attention' | 'urgent');
    if (policy.autonomyMode === 'read_only') throw new ForbiddenException('Communication policy is read-only');
    if (!(await this.communication.listEmailIdentities(actor)).some(identity => identity.id === input.senderIdentityId && identity.ready)) throw new ForbiddenException('Sender identity unavailable');
    const messages = thread?.messages.slice(0, 5).reverse() ?? [];
    const contextTruncated = before.contextTruncated || !!thread && ((thread.subject ?? '').length > 300 || thread.messages.length > 5 || messages.some(m => m.bodyText.length > 1200));
    const context = [before.text, thread ? JSON.stringify({ subject: (thread.subject ?? '').slice(0,300), messages: messages.map(m => ({ direction: m.direction, text: m.bodyText.slice(0,1200) })) }) : '', `Context truncated: ${contextTruncated}`].join('\n');
    // No provider await occurs inside the short persistence transaction.
    const generated = await generateEmailDraft(this.factory, context, input);
    const saved = await this.db.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM auth_users WHERE id = ${actor.id}::uuid AND "tenantId" = ${actor.tenantId} FOR UPDATE`);
      const current = await this.actor(tx, original, input);
      await tx.$queryRaw(Prisma.sql`SELECT id FROM ${Prisma.raw(tables[input.entityType])} WHERE id = ${input.entityId}::uuid AND "tenantId" = ${actor.tenantId} FOR UPDATE`);
      const after = await loadEmailDraftContext(tx, current, input);
      if (after.fingerprint !== before.fingerprint) throw new ConflictException('Draft source changed; review and generate again');
      const currentThread = await this.thread(tx, current, input, true);
      if (stableStringify(currentThread) !== stableStringify(thread)) throw new ConflictException('Conversation changed; review and generate again');
      if (!(await this.communication.listEmailIdentities(current)).some(identity => identity.id === input.senderIdentityId && identity.ready)) throw new ForbiddenException('Sender identity changed');
      const draft = await this.communication.prepareAiEmailDraft({ recipient: input.recipient, subject: generated.subject, text: generated.body, senderIdentityId: input.senderIdentityId, entityType: input.entityType, entityId: input.entityId, entityRef: before.ref }, current, tx, input.threadId, risk as 'normal' | 'attention' | 'urgent');
      await tx.aiInteractionLog.create({ data: { tenantId: actor.tenantId!, userId: actor.id, source: 'email_draft', lang: input.lang, sourceType: input.entityType,
        question: JSON.stringify({ intent: input.intent, tone: input.tone, persona: input.persona, contextTruncated }),
        answer: JSON.stringify({ model: generated.model, estimatedCostUsd: generated.estimatedCostUsd, inputTokens: generated.inputTokens, outputTokens: generated.outputTokens }).slice(0,1000),
        tokensUsed: generated.inputTokens !== null && generated.outputTokens !== null ? generated.inputTokens + generated.outputTokens : null, durationMs: generated.durationMs } });
      return draft;
    }, { timeout: 15000 });
    this.audit.invalidateCache();
    return { ...saved, body: generated.body, contextTruncated, source: { entityType: input.entityType, entityId: input.entityId, fingerprint: before.fingerprint, ...(input.revisionId ? { revisionId: input.revisionId, revisionNo: input.revisionNo, revisionSnapshotHash: input.revisionSnapshotHash } : {}) }, model: generated.model, inputTokens: generated.inputTokens, outputTokens: generated.outputTokens, estimatedCostUsd: generated.estimatedCostUsd };
  }
}


