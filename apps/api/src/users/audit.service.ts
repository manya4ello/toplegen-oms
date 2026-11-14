import { randomUUID } from 'node:crypto';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { RequestContextService } from '../common/request-context.service';
import { TenantContextService } from '../common/tenant-context.service';
import { AuditEventItem, AuditEventRecordInput } from './users.types';

@Injectable()
export class AuditService implements OnModuleInit {
  private readonly logger = new Logger(AuditService.name);
  private events: AuditEventItem[] = [];
  private cachedTenantId: string | null = null;
  private cacheGeneration = 0;

  constructor(
    private readonly prismaService: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly requestContext: RequestContextService,
  ) {}

  async onModuleInit(): Promise<void> {
    const isConnected = await this.prismaService.connectIfConfigured();

    if (!isConnected) {
      return;
    }

    await this.ensureCache();
  }

  private async ensureCache(): Promise<{ events: AuditEventItem[]; generation: number }> {
    const tid = this.tenantContext.getTenantId();
    for (;;) {
      const generation = this.cacheGeneration;
      if (!this.prismaService.connectionEnabled || tid === this.cachedTenantId) {
        return { events: this.events.filter(event => event.tenantId === tid), generation };
      }
      const events = await this.loadFromPrisma();
      if (generation !== this.cacheGeneration) continue;
      this.events = events;
      this.cachedTenantId = tid;
      return { events, generation };
    }
  }

  private async currentEvents(): Promise<AuditEventItem[]> {
    for (;;) {
      const snapshot = await this.ensureCache();
      if (snapshot.generation === this.cacheGeneration) return snapshot.events;
    }
  }

  async listEvents(limit = 100): Promise<AuditEventItem[]> {
    return (await this.currentEvents()).slice(0, limit);
  }

  /** Reload durable events after a caller-owned business transaction commits. */
  invalidateCache(): void {
    this.cacheGeneration += 1;
    this.cachedTenantId = null;
    this.events = [];
  }

  async listEntityEvents(
    entityType: string,
    entityId: string,
  ): Promise<AuditEventItem[]> {
    return (await this.currentEvents()).filter(
      (event) => event.entityType === entityType && event.entityId === entityId,
    );
  }

  async recordEvent(input: AuditEventRecordInput): Promise<AuditEventItem> {
    const event = this.buildEvent(input, randomUUID());

    if (this.prismaService.connectionEnabled) {
      try {
        await this.prismaService.authAuditEvent.create({
          data: {
            id: event.id,
            tenantId: event.tenantId,
            actorUserId: event.actorUserId,
            actorLogin: event.actorLogin,
            action: event.action,
            entityType: event.entityType,
            entityId: event.entityId,
            entityLabel: event.entityLabel,
            detailJson: (event.detail ??
              Prisma.JsonNull) as Prisma.InputJsonValue,
            createdAt: new Date(event.createdAt),
          },
        });
      } catch (err) {
        // Log but do not throw — audit persistence failures must never crash the application.
        this.logger.error(
          `Failed to persist audit event (action=${event.action}, entityId=${event.entityId}): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    this.rememberEvent(event);
    return event;
  }

  async recordEventDurably(
    input: AuditEventRecordInput,
    eventId: string,
    client: Prisma.TransactionClient | PrismaService,
  ): Promise<AuditEventItem> {
    const event = this.buildEvent(input, eventId);
    const row = await client.authAuditEvent.upsert({
      where: { id: eventId },
      update: {},
      create: {
        id: event.id,
        tenantId: event.tenantId,
        actorUserId: event.actorUserId,
        actorLogin: event.actorLogin,
        action: event.action,
        entityType: event.entityType,
        entityId: event.entityId,
        entityLabel: event.entityLabel,
        detailJson: (event.detail ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        createdAt: new Date(event.createdAt),
      },
    });
    return {
      id: row.id,
      tenantId: row.tenantId,
      actorUserId: row.actorUserId,
      actorLogin: row.actorLogin,
      action: row.action,
      entityType: row.entityType,
      entityId: row.entityId,
      entityLabel: row.entityLabel,
      detail: (row.detailJson as Record<string, unknown> | null) ?? null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  rememberEvent(event: AuditEventItem): void {
    // A caller may publish a snapshot captured before a concurrent erasure.
    // In database-backed mode only a fresh durable read is authoritative.
    if (this.prismaService.connectionEnabled) {
      this.invalidateCache();
      return;
    }
    this.cacheGeneration += 1;
    if (this.cachedTenantId !== null && this.cachedTenantId !== event.tenantId) {
      this.cachedTenantId = null;
      this.events = [];
    }
    this.events = [
      event,
      ...this.events.filter((item) => item.id !== event.id),
    ];
  }

  private buildEvent(input: AuditEventRecordInput, id: string): AuditEventItem {
    const tenantId = this.tenantContext.getTenantId();
    const requestContext = this.requestContext.get();
    const detail = this.withRequestContext(
      input.detail ?? null,
      requestContext,
    );
    return {
      id,
      tenantId,
      actorUserId: input.actorUserId ?? null,
      actorLogin: input.actorLogin ?? null,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      entityLabel: input.entityLabel ?? null,
      detail,
      createdAt: new Date().toISOString(),
    };
  }

  private withRequestContext(
    detail: Record<string, unknown> | null,
    context: ReturnType<RequestContextService['get']>,
  ): Record<string, unknown> | null {
    if (!context?.requestId && !context?.auth) {
      return detail;
    }

    const authDetail = context.auth
      ? context.auth.source === 'api_token'
        ? {
            authSource: context.auth.source,
            apiTokenId: context.auth.tokenId ?? null,
            apiTokenName: context.auth.tokenName ?? null,
            apiTokenPrefix: context.auth.tokenPrefix ?? null,
          }
        : { authSource: context.auth.source }
      : {};

    return {
      ...(detail ?? {}),
      ...(context?.requestId ? { requestId: context.requestId } : {}),
      ...authDetail,
    };
  }

  private async loadFromPrisma(): Promise<AuditEventItem[]> {
    const events = await this.prismaService.authAuditEvent.findMany({
      where: { tenantId: this.tenantContext.getTenantId() },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });

    return events.map((event) => ({
      id: event.id,
      tenantId: event.tenantId,
      actorUserId: event.actorUserId,
      actorLogin: event.actorLogin,
      action: event.action,
      entityType: event.entityType,
      entityId: event.entityId,
      entityLabel: event.entityLabel,
      detail: (event.detailJson as Record<string, unknown> | null) ?? null,
      createdAt: event.createdAt.toISOString(),
    }));
  }
}
