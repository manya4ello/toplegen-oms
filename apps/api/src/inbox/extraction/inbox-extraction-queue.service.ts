import { randomUUID } from 'node:crypto';
import { AuthService } from '../../auth/auth.service';
import { AuditService } from '../../users/audit.service';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { TenantContextService } from '../../common/tenant-context.service';
import { EmailConnectorAccessService } from '../../email/email-connector-access.service';
import type { AuthUser } from '../../auth/auth.types';
import {
  UUID,
  type MessageRef,
  EXTRACTION_PERMISSIONS,
  admitExtraction,
  automationEnabled,
  lockAutomationPolicy,
} from './inbox-extraction-admission';

export function parseBulk(body: unknown): MessageRef[] {
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.keys(body).length !== 1 ||
    !('messages' in body) ||
    !Array.isArray(body.messages) ||
    !body.messages.length ||
    body.messages.length > 10
  ) {
    throw new BadRequestException('Supply 1 to 10 explicit message references');
  }
  const seen = new Set<string>();
  return body.messages.map((entry: unknown) => {
    if (
      !entry ||
      typeof entry !== 'object' ||
      Object.keys(entry).length !== 2 ||
      !('threadId' in entry) ||
      !('messageId' in entry) ||
      typeof entry.threadId !== 'string' ||
      !UUID.test(entry.threadId) ||
      typeof entry.messageId !== 'string' ||
      !UUID.test(entry.messageId)
    ) {
      throw new BadRequestException('Invalid thread or message reference');
    }
    const messageId = entry.messageId.toLowerCase();
    if (seen.has(messageId))
      throw new BadRequestException('Duplicate message reference');
    seen.add(messageId);
    return { threadId: entry.threadId.toLowerCase(), messageId };
  });
}

@Injectable()
export class InboxExtractionQueueService {
  constructor(
    private readonly db: PrismaService,
    private readonly context: TenantContextService,
    private readonly access: EmailConnectorAccessService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
  ) {}

  async enqueueBulk(actor: AuthUser, body: unknown) {
    const refs = parseBulk(body);
    this.checkActor(actor);
    if (!EXTRACTION_PERMISSIONS.every((p) => actor.permissions.includes(p)))
      throw new ForbiddenException();
    if (!automationEnabled())
      return { messages: refs.map((ref) => ({ ...ref, status: 'disabled' })) };
    return this.db.$transaction(async (tx) => {
      // Fence every requested mailbox before taking the policy lock or inserting.
      // Sort once so two overlapping batches acquire parent locks in the same order.
      for (const threadId of [
        ...new Set(refs.map((ref) => ref.threadId)),
      ].sort()) {
        await this.access.requireThreadCapability(actor, threadId, 'read', tx);
      }
      const messages = [];
      for (const ref of refs) {
        const status = await admitExtraction(
          tx,
          actor.tenantId,
          ref,
          'bulk',
          actor.id,
        );
        messages.push({ ...ref, status });
      }
      return { messages };
    });
  }

  async receipt(actor: AuthUser, threadId: string, messageId: string) {
    this.checkActor(actor);
    if (!UUID.test(threadId) || !UUID.test(messageId))
      throw new NotFoundException();
    await this.access.requireThreadCapability(actor, threadId, 'read');
    const receipt = await this.db.emailExtractionAutomationTask.findFirst({
      where: { tenantId: actor.tenantId, threadId, messageId },
      select: {
        mode: true,
        status: true,
        createdAt: true,
        reservedTokens: true,
        leaseUntil: true,
      },
    });
    if (!receipt) throw new NotFoundException();
    return receipt;
  }

  async policy(actor: AuthUser) {
    this.checkAdmin(actor);
    const policy = await this.db.emailExtractionAutomationPolicy.findUnique({
      where: { tenantId: actor.tenantId },
    });
    return { installationEnabled: automationEnabled(), policy };
  }

  async configure(actor: AuthUser, input: unknown) {
    this.checkAdmin(actor);
    if (!automationEnabled())
      throw new ForbiddenException('Installation automation is disabled');
    const keys = [
      'expectedEnabledSince',
      'actorId',
      'connectorId',
      'dailyTokenLimit',
      'automatic',
      'bulk',
    ] as const;
    if (
      !input ||
      typeof input !== 'object' ||
      Array.isArray(input) ||
      Object.keys(input).length !== keys.length ||
      !keys.every((k) => Object.hasOwn(input, k))
    )
      throw new BadRequestException('Invalid policy fields');
    const v = input as Record<(typeof keys)[number], unknown>;
    if (
      typeof v.actorId !== 'string' ||
      !UUID.test(v.actorId) ||
      typeof v.connectorId !== 'string' ||
      !UUID.test(v.connectorId) ||
      typeof v.dailyTokenLimit !== 'number' ||
      !Number.isSafeInteger(v.dailyTokenLimit) ||
      v.dailyTokenLimit < 1 ||
      v.dailyTokenLimit > 10_000_000 ||
      typeof v.automatic !== 'boolean' ||
      typeof v.bulk !== 'boolean' ||
      (!v.automatic && !v.bulk) ||
      (v.expectedEnabledSince !== null &&
        typeof v.expectedEnabledSince !== 'string')
    )
      throw new BadRequestException('Invalid policy values');
    const values = {
      actorId: v.actorId.toLowerCase(),
      connectorId: v.connectorId.toLowerCase(),
      dailyTokenLimit: v.dailyTokenLimit,
      automatic: v.automatic,
      bulk: v.bulk,
    };
    const tenantId = actor.tenantId;
    const result = await this.db.$transaction(async (tx) => {
      // Serializes the absent-row case with pause and concurrent first configuration.
      await this.configurationLock(tx, tenantId);
      const previous = await lockAutomationPolicy(tx, tenantId);
      if (
        (previous?.enabledSince.toISOString() ?? null) !==
        v.expectedEnabledSince
      )
        throw new ConflictException('Automation policy changed');
      const connector = await tx.emailConnector.findFirst({
        where: { id: values.connectorId, tenantId, ownership: 'ORGANIZATION' },
        include: { grants: true },
      });
      const user = await tx.authUser.findFirst({
        where: {
          tenantId,
          id: values.actorId,
          isActive: true,
          principalType: 'human',
        },
      });
      if (!connector || !user)
        throw new BadRequestException(
          'Active operator and organization mailbox required',
        );
      const delegated = this.auth.identityActorFromRecord(user);
      if (
        !EXTRACTION_PERMISSIONS.every((p) => delegated.permissions.includes(p))
      )
        throw new BadRequestException('Operator lacks extraction permissions');
      this.access.assertConnectorCapability(actor, connector, 'read', true);
      this.access.assertConnectorCapability(delegated, connector, 'read', true);
      const enabledSince = await this.nextRevision(tx, previous?.enabledSince);
      const policy = await tx.emailExtractionAutomationPolicy.upsert({
        where: { tenantId },
        create: { tenantId, ...values, enabledSince },
        update: { ...values, enabledSince },
      });
      const cancelled = await this.cancelPending(tx, tenantId);
      const event = await this.audit.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'inbox.extraction_automation_configured',
          entityType: 'email_extraction_automation',
          detail: { ...values, cancelled },
        },
        randomUUID(),
        tx,
      );
      return { event, policy };
    });
    this.audit.rememberEvent(result.event);
    return result.policy;
  }

  async pause(actor: AuthUser) {
    this.checkAdmin(actor);
    const result = await this.db.$transaction(async (tx) => {
      await this.configurationLock(tx, actor.tenantId);
      const previous = await lockAutomationPolicy(tx, actor.tenantId);
      if (!previous) return { cancelled: 0, event: null };
      await tx.emailExtractionAutomationPolicy.update({
        where: { tenantId: actor.tenantId },
        data: {
          automatic: false,
          bulk: false,
          enabledSince: await this.nextRevision(tx, previous.enabledSince),
        },
      });
      const cancelled = await this.cancelPending(tx, actor.tenantId);
      const event = await this.audit.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'inbox.extraction_automation_paused',
          entityType: 'email_extraction_automation',
          detail: { cancelled },
        },
        randomUUID(),
        tx,
      );
      return { cancelled, event };
    });
    if (result.event) this.audit.rememberEvent(result.event);
    return { cancelled: result.cancelled };
  }

  private async configurationLock(
    tx: Prisma.TransactionClient,
    tenantId: string,
  ) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['inbox-extraction-automation', tenantId])},0))`;
  }

  private async nextRevision(tx: Prisma.TransactionClient, previous?: Date) {
    const [row] = await tx.$queryRaw<
      Array<{ revision: Date }>
    >`SELECT greatest(clock_timestamp(),
      ${previous ?? new Date(0)}::timestamptz + interval '1 millisecond')::timestamp(3) AS revision`;
    return row!.revision;
  }

  private async cancelPending(tx: Prisma.TransactionClient, tenantId: string) {
    const result = await tx.emailExtractionAutomationTask.updateMany({
      where: { tenantId, status: { in: ['queued', 'running'] } },
      data: { status: 'cancelled', leaseUntil: null },
    });
    return result.count;
  }

  private checkAdmin(actor: AuthUser) {
    this.checkActor(actor);
    if (!actor.permissions.includes('settings.manage'))
      throw new ForbiddenException();
  }

  private checkActor(actor: AuthUser) {
    if (
      actor.tenantId !== this.context.getTenantId() ||
      (actor.principalType && actor.principalType !== 'human')
    )
      throw new ForbiddenException();
  }
}
