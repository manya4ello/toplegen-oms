import { lockAuthUserActorFence } from '../auth/auth-user-fence';
import { lockMessengerRoute } from './messenger-erasure-fence';
import { TelegramBindingService } from './telegram-binding.service';
import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Injectable,
  Logger,
  OnModuleInit,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { InboxService } from '../inbox/inbox.service';
import { TenantContextService } from '../common/tenant-context.service';
import type { AuthUser } from '../auth/auth.types';
import type {
  IMessengerAdapter,
  IncomingMessengerMessage,
} from './messenger.interface';
import { TelegramAdapter } from './telegram.adapter';
import {
  buildMessengerHelp,
  buildMessengerAmbiguous,
  buildMessengerPortalOneWay,
  buildMessengerStart,
  buildMessengerStatusMessages,
  buildMessengerUnlinked,
  resolveMessengerLocale,
  type MessengerLocale,
} from './messenger.i18n';
import { CaptureService } from '../capture/capture.service';
import {
  decryptCredentials,
  encryptCredentials,
} from '../integrations/config/credentials.util';

export interface MessengerConnectionRecord {
  id: string;
  tenantId: string;
  platform: string;
  botToken: string | null;
  webhookUrl: string | null;
  isActive: boolean;
}

export interface PublicMessengerConnectionRecord {
  id: string;
  platform: string;
  webhookUrl: string | null;
  isActive: boolean;
  credentialConfigured: boolean;
}

export interface MessengerUserLinkRecord {
  id: string;
  tenantId: string;
  platform: string;
  platformUserId: string;
  displayName: string | null;
  systemUserId: string | null;
  isActive: boolean;
}

@Injectable()
export class MessengerService implements OnModuleInit {
  private readonly logger = new Logger(MessengerService.name);
  private adapters = new Map<string, IMessengerAdapter>();
  private connections: MessengerConnectionRecord[] = [];
  private userLinks: MessengerUserLinkRecord[] = [];
  private userLinksEpoch = 0;

  constructor(
    private readonly prismaService: PrismaService,
    private readonly inboxService: InboxService,
    private readonly tenantContext: TenantContextService,
    @Optional() private readonly captureService?: CaptureService,
    @Optional() private readonly telegramBindings?: TelegramBindingService,
  ) {}

  async onModuleInit(): Promise<void> {
    const isConnected = await this.prismaService.connectIfConfigured();

    const envToken = process.env.TELEGRAM_BOT_TOKEN;

    if (!isConnected) {
      // No DB — fall back to env token only
      const adapter = new TelegramAdapter(envToken);
      this.adapters.set('telegram', adapter);
      if (envToken) {
        await this.maybeSetWebhook(adapter);
      }
      return;
    }

    this.connections = await this.loadConnections();
    this.userLinks = await this.loadUserLinks();
    // Restore every existing bound tenant connector; no new binding is created at boot.
    if (this.telegramBindings) for (const connection of this.connections) {
      if (connection.platform !== 'telegram' || !connection.isActive || !connection.botToken) continue;
      try { await this.telegramBindings.register(connection.tenantId, connection.botToken, false); }
      catch { this.logger.warn('Telegram portal binding unavailable after restart'); }
    }

    // Prefer DB-persisted token (set via API) over env var so restarts restore the configured connection
    const activeTelegram = this.connections.find(
      (c) => c.platform === 'telegram' && c.isActive,
    );
    const telegramToken = activeTelegram?.botToken ?? envToken;
    const telegramAdapter = new TelegramAdapter(
      telegramToken,
      activeTelegram?.id ?? 'telegram:env',
    );
    this.adapters.set('telegram', telegramAdapter);

    if (telegramToken) {
      const registeredWebhookUrl = await this.maybeSetWebhook(telegramAdapter, false, activeTelegram?.tenantId, telegramToken);
      if (
        registeredWebhookUrl &&
        activeTelegram &&
        activeTelegram.webhookUrl !== registeredWebhookUrl
      ) {
        await this.prismaService.messengerConnection.update({
          where: { id: activeTelegram.id },
          data: { webhookUrl: registeredWebhookUrl },
        });
        activeTelegram.webhookUrl = registeredWebhookUrl;
      }
    }
  }

  private async maybeSetWebhook(
    adapter: IMessengerAdapter,
    required = false,
    tenantId?: string,
    token?: string,
  ): Promise<string | null> {
    if (tenantId && token && this.telegramBindings) {
      try {
        const bound = await this.telegramBindings.register(tenantId, token, false);
        if (bound) return bound;
      } catch {
        this.logger.warn('Bound Telegram registration unavailable');
        if (required) throw new ServiceUnavailableException('Telegram registration unavailable');
        return null; // Never overwrite a failed bound callback with the legacy callback.
      }
    }
    const webhookUrl = process.env.TELEGRAM_WEBHOOK_URL;
    const webhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
    if (!webhookUrl || !webhookSecret) {
      if (required) {
        throw new ServiceUnavailableException(
          'Telegram webhook URL and secret must be configured before connecting a bot',
        );
      }
      return null;
    }
    try {
      await adapter.setWebhook(webhookUrl, webhookSecret);
      return webhookUrl;
    } catch (err) {
      // A revoked/invalid tenant-supplied bot token surfaces here as 401
      // Unauthorized. That's the tenant's data, not our infrastructure
      // failure — log as WARN so it doesn't pollute alerting / log triage.
      this.logger.warn(
        `Failed to set Telegram webhook (likely invalid tenant bot token): ${String(err)}`,
      );
      if (required) {
        throw new BadRequestException(
          'Telegram rejected the bot token or webhook configuration',
        );
      }
      return null;
    }
  }

  async send(platform: string, channelId: string, text: string): Promise<void> {
    const adapter = this.adapters.get(platform);
    if (!adapter) {
      this.logger.warn(`No adapter for platform=${platform}`);
      throw new ServiceUnavailableException(
        `No adapter configured for platform=${platform}`,
      );
    }
    await adapter.sendMessage(channelId, text);
  }

  /**
   * Send a message to a system user via their linked messenger account.
   * Note: systemUserId is a UUID, so cross-tenant collision is not a practical risk.
   * The lookup is intentionally cross-tenant because notifications originate from
   * background jobs that may not have a tenant context set.
   */
  async sendToUser(systemUserId: string, text: string): Promise<void> {
    if (!this.prismaService.connectionEnabled) {
      const link = this.userLinks.find(l => l.systemUserId === systemUserId && l.isActive);
      if (link) await this.send(link.platform, link.platformUserId, text);
      return;
    }
    let submission: Promise<void> | undefined;
    await this.tenantContext.runUnscoped(() => this.prismaService.$transaction(async db => {
      const initial = await db.messengerUserLink.findFirst({ where: { systemUserId, isActive: true } });
      if (!initial) return;
      await lockAuthUserActorFence(db, initial.tenantId, systemUserId);
      await lockMessengerRoute(db, initial.tenantId, initial.platform, initial.platformUserId);
      const link = await db.messengerUserLink.findFirst({ where: { id: initial.id, tenantId: initial.tenantId, systemUserId, isActive: true, platformUserId: initial.platformUserId } });
      if (!link) return;
      // Initiate under the route fence; provider completion is outside the transaction.
      submission = this.send(link.platform, link.platformUserId, text);
      void submission.catch(() => undefined);
    }));
    await submission;
  }

  invalidateUserLinks(tenantId: string, ids: string[]): void {
    this.userLinksEpoch++;
    this.userLinks = this.userLinks.filter(link => link.tenantId !== tenantId || !ids.includes(link.id));
  }

  /** Resolve the sender link so downstream writes run in the correct tenant. */
  private async findSenderLink(
    platform: string,
    platformUserId: string,
    tenantId?: string,
  ): Promise<MessengerUserLinkRecord | 'ambiguous' | null> {
    // The shared bot has no tenant in its webhook. Never infer one from cache
    // ordering: the same Telegram account may be linked in multiple tenants.
    if (!tenantId) {
      const links = this.prismaService.connectionEnabled
        ? await this.tenantContext.runUnscoped(() =>
            this.prismaService.messengerUserLink.findMany({
              where: { platform, platformUserId, isActive: true },
              take: 2,
            }),
          )
        : this.userLinks.filter(
            (link) =>
              link.platform === platform &&
              link.platformUserId === platformUserId &&
              link.isActive,
          );
      if (links.length > 1) return 'ambiguous';
      return links[0] ?? null;
    }

    // Fast path: in-memory cache
    const cached = this.userLinks.find(
      (l) =>
        l.platform === platform &&
        l.platformUserId === platformUserId &&
        l.isActive &&
        (!tenantId || l.tenantId === tenantId),
    );
    if (cached && !this.prismaService.connectionEnabled) return cached;

    // Slow path: DB lookup (handles restarts, stale cache, multi-instance)
    if (!this.prismaService.connectionEnabled) return null;
    const link = await this.prismaService.messengerUserLink.findFirst({
      where: {
        platform,
        platformUserId,
        isActive: true,
        ...(tenantId ? { tenantId } : {}),
      },
    });
    if (link) {
      // Connected routing always reads DB; do not republish an earlier snapshot.

      return {
        id: link.id,
        tenantId: link.tenantId,
        platform: link.platform,
        platformUserId: link.platformUserId,
        displayName: link.displayName,
        systemUserId: link.systemUserId,
        isActive: link.isActive,
      };
    }
    return null;
  }

  async processIncomingWebhook(
    platform: string,
    payload: unknown,
    authenticated?: { tenantId: string; connectorId: string; bindingId: string; generation: number; adapter: IMessengerAdapter },
  ): Promise<{
    disposition: 'accepted' | 'rejected' | 'ignored';
    durable: boolean;
    reason?: string;
  }> {
    // Ensure adapter is initialized (reload from DB if needed)
    let adapter = authenticated?.adapter ?? this.adapters.get(platform);
    if (authenticated) {
      const current = await this.telegramBindings?.current(authenticated.tenantId);
      if (!current || current.binding.id !== authenticated.bindingId || current.binding.generation !== authenticated.generation || current.connectorId !== authenticated.connectorId || platform !== 'telegram') {
        return { disposition: 'rejected', durable: false, reason: 'connector_binding_changed' };
      }
      adapter = current.adapter;
    }
    if (!adapter && this.prismaService.connectionEnabled) {
      this.connections = await this.loadConnections();
      const conn = this.connections.find(
        (c) => c.platform === platform && c.isActive,
      );
      if (conn?.botToken) {
        adapter = new TelegramAdapter(conn.botToken, conn.id);
        this.adapters.set(platform, adapter);
        await this.maybeSetWebhook(adapter, false, conn.tenantId, conn.botToken);
      }
    }
    if (!adapter) {
      this.logger.warn(`No adapter for platform=${platform}`);
      throw new ServiceUnavailableException(
        `No adapter configured for platform=${platform}`,
      );
    }

    const replyAdapter = adapter;
    const msg = await replyAdapter.processWebhookUpdate(payload);
    // Portal start payloads are consumed only by the independently authenticated binding controller.
    if (msg?.command === 'start' && msg.commandArgs?.startsWith('portal_')) return { disposition: 'ignored', durable: false, reason: 'portal_binding_required' };

    if (!msg) {
      return {
        disposition: 'ignored',
        durable: false,
        reason: 'unsupported_update',
      };
    }

    if (authenticated && (msg.connectorId !== authenticated.connectorId || msg.platform !== platform)) return { disposition: 'rejected', durable: false, reason: 'connector_binding_mismatch' };
    const reply = (text: string) => replyAdapter.sendMessage(msg.channelId, text);
    // Safety filter: only linked users receive data or go to inbox
    const connector = this.connections.find(
      (connection) => connection.id === msg.connectorId && connection.isActive,
    );
    const connectorTenantId = authenticated?.tenantId ?? connector?.tenantId;
    const senderLink = await this.findSenderLink(
      msg.platform,
      msg.channelId,
      connectorTenantId,
    );

    if (senderLink === 'ambiguous') {
      const locale = resolveMessengerLocale(msg.senderLanguageCode, 'en');
      await reply(buildMessengerAmbiguous(locale),
      );
      return {
        disposition: 'rejected',
        durable: false,
        reason: 'sender_link_ambiguous',
      };
    }

    if (!senderLink) {
      const portalLocale = await this.findPortalRecipientLocale(msg);
      if (portalLocale) {
        await reply(buildMessengerPortalOneWay(portalLocale),
        );
        const reason = 'portal_notifications_are_one_way';
        const durable = await this.recordTerminalRejection(msg, reason, connectorTenantId);
        return { disposition: 'rejected', durable, reason };
      }

      const locale = await this.resolveLocale(msg, null, connectorTenantId);
      await reply(buildMessengerUnlinked(locale),
      );
      const durable = await this.recordTerminalRejection(
        msg,
        'sender_not_linked',
        connectorTenantId,
      );
      return { disposition: 'rejected', durable, reason: 'sender_not_linked' };
    }

    if (msg.isCommand) {
      await this.tenantContext.run(senderLink.tenantId, () =>
        this.handleCommand(msg, senderLink, replyAdapter, connectorTenantId),
      );
    } else {
      await this.tenantContext.run(senderLink.tenantId, () =>
        this.inboxService.createFromMessenger(msg),
      );
    }
    return { disposition: 'accepted', durable: true };
  }

  private async findPortalRecipientLocale(
    msg: IncomingMessengerMessage,
  ): Promise<MessengerLocale | null> {
    if (
      msg.connectorId !== 'telegram:env' ||
      !this.prismaService.connectionEnabled
    ) {
      return null;
    }
    const portalUsers = await this.tenantContext.runUnscoped(() =>
      this.prismaService.portalUserTenant.findMany({
        where: { telegramChatId: msg.channelId, status: 'active' },
        select: { lang: true },
      }),
    );
    if (portalUsers.length === 0) return null;

    const locales = new Set(portalUsers.map((portalUser) => portalUser.lang));
    const locale =
      locales.size === 1 ? portalUsers[0]!.lang : msg.senderLanguageCode;
    return resolveMessengerLocale(locale, 'en');
  }

  private async recordTerminalRejection(
    msg: IncomingMessengerMessage,
    reason: string,
    authenticatedTenantId?: string,
  ): Promise<boolean> {
    if (!this.prismaService.connectionEnabled || !this.captureService)
      return false;
    const tenantId = authenticatedTenantId ?? this.connections.find(
      (connection) => connection.id === msg.connectorId,
    )?.tenantId;
    if (!tenantId) return false;
    return this.tenantContext.run(tenantId, async () => {
      const result = await this.captureService!.receive(
        {
          sourceType: 'messenger',
          sourceChannel: `${msg.platform}:${msg.connectorId}`,
          deduplicationKey: `${msg.connectorId}:${msg.externalUpdateId}`,
          requestFingerprint: JSON.stringify({
            connectorId: msg.connectorId,
            updateId: msg.externalUpdateId,
            messageId: msg.externalMessageId,
            channelId: msg.channelId,
            reason,
          }),
          externalRef: msg.externalUpdateId,
          sourceOccurredAt: msg.receivedAt,
        },
        {
          actorType: 'system',
          actorName: 'Messenger safety filter',
          actorRoleCode: 'security',
        },
      );
      if (result.requiresProcessing) {
        await this.captureService!.classify(
          result.capture.id,
          {
            actionability: 'non_actionable',
            status: 'not_required',
            intentCode: reason,
            method: 'messenger-safety-filter',
            version: 'v1',
          },
          {
            actorType: 'system',
            actorName: 'Messenger safety filter',
            actorRoleCode: 'security',
          },
        );
      }
      return true;
    });
  }

  private async resolveLocale(
    msg: IncomingMessengerMessage,
    senderLink: MessengerUserLinkRecord | null,
    connectorTenantId?: string,
  ): Promise<MessengerLocale> {
    if (connectorTenantId) {
      if (!this.prismaService.connectionEnabled) {
        return resolveMessengerLocale(msg.senderLanguageCode, 'en');
      }
      const tenant = await this.tenantContext.run(connectorTenantId, () =>
        this.prismaService.tenant.findUnique({
          where: { id: connectorTenantId },
          select: { defaultLocale: true },
        }),
      );
      return resolveMessengerLocale(
        tenant?.defaultLocale ?? msg.senderLanguageCode,
        'en',
      );
    }

    const systemUserId = senderLink?.systemUserId;
    if (senderLink && systemUserId && this.prismaService.connectionEnabled) {
      const user = await this.tenantContext.run(senderLink.tenantId, () =>
        this.prismaService.authUser.findFirst({
          where: { id: systemUserId, tenantId: senderLink.tenantId },
          select: { languageCode: true },
        }),
      );
      return resolveMessengerLocale(
        user?.languageCode,
        resolveMessengerLocale(msg.senderLanguageCode, 'ru'),
      );
    }

    return resolveMessengerLocale(msg.senderLanguageCode, 'ru');
  }

  private async handleCommand(
    msg: IncomingMessengerMessage,
    senderLink: MessengerUserLinkRecord,
    replyAdapter: IMessengerAdapter,
    connectorTenantId?: string,
  ): Promise<void> {
    const reply = (text: string) => replyAdapter.sendMessage(msg.channelId, text);
    const locale = await this.resolveLocale(msg, senderLink, connectorTenantId);
    const copy = buildMessengerStatusMessages(locale);

    if (msg.command === 'start') {
      await reply(buildMessengerStart(locale));
      return;
    }

    if (msg.command === 'help') {
      await reply(buildMessengerHelp(locale));
      return;
    }

    if (msg.command === 'status') {
      const orderNo = msg.commandArgs?.trim();
      if (!orderNo) {
        await reply(copy.numberRequired);
        return;
      }

      if (this.prismaService.connectionEnabled) {
        const senderTenantId = senderLink.tenantId;
        if (
          !senderTenantId ||
          (connectorTenantId && senderTenantId !== connectorTenantId)
        ) {
          await reply(`${copy.notFound} ${orderNo}`,
          );
          return;
        }

        const order = await this.prismaService.salesOrder.findFirst({
          where: { orderNo, tenantId: senderTenantId },
          select: { orderNo: true, status: true, nextAction: true },
        });

        if (order) {
          const replyText = `${copy.orderHeading} ${order.orderNo}\n${copy.statusLabel} ${order.status}\n${copy.nextActionLabel} ${order.nextAction}`;
          await reply(replyText);
          return;
        }

        const rfq = await this.prismaService.salesRfq.findFirst({
          where: { rfqNo: orderNo, tenantId: senderTenantId },
          select: { rfqNo: true, status: true, nextAction: true },
        });

        if (rfq) {
          const replyText = `${copy.rfqHeading} ${rfq.rfqNo}\n${copy.statusLabel} ${rfq.status}\n${copy.nextActionLabel} ${rfq.nextAction ?? copy.noNextAction}`;
          await reply(replyText);
          return;
        }
      }

      await reply(`${copy.notFound} ${orderNo}`,
      );
    } else {
      await reply(buildMessengerHelp(locale));
    }
  }

  async linkUser(
    platform: string,
    platformUserId: string,
    systemUserId: string,
    actor: AuthUser,
  ): Promise<void> {
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId && actor.tenantId !== tenantId) {
      throw new BadRequestException(
        'Actor tenant does not match the active tenant',
      );
    }
    if (platform !== 'telegram') {
      throw new BadRequestException('Only Telegram user links are supported');
    }
    const normalizedPlatformUserId = platformUserId?.trim();
    if (
      !normalizedPlatformUserId ||
      !/^[1-9]\d{0,19}$/.test(normalizedPlatformUserId)
    ) {
      throw new BadRequestException('A valid Telegram user id is required');
    }
    if (!isUuid(systemUserId)) {
      throw new BadRequestException('A valid system user id is required');
    }
    const id = randomUUID();

    if (this.prismaService.connectionEnabled) {
      const cacheEpoch = this.userLinksEpoch;
      const upserted = await this.prismaService.$transaction(async db => {
        await lockAuthUserActorFence(db, tenantId, systemUserId);
        const marker = await lockMessengerRoute(db, tenantId, platform, normalizedPlatformUserId);
        if (await db.piiAnonymizationLog.findFirst({ where: { tenantId, entityTable: 'messenger_user_links', fieldsErased: { has: marker } } })) {
          throw new BadRequestException('Messenger routing identity was erased');
        }
        const targetUser = await db.authUser.findFirst({
          where: { id: systemUserId, tenantId, isActive: true },
          select: { id: true },
        });
        if (!targetUser) {
          throw new BadRequestException(
            'System user is not active in the current tenant',
          );
        }
        return await db.messengerUserLink.upsert({
          where: {
            tenantId_platform_platformUserId: {
              tenantId,
              platform,
              platformUserId: normalizedPlatformUserId,
            },
          },
          update: { systemUserId, isActive: true },
          create: {
            id,
            tenantId,
            platform,
            platformUserId: normalizedPlatformUserId,
            systemUserId,
            isActive: true,
          },
        });
      });
      if (cacheEpoch !== this.userLinksEpoch) return;
      const idx = this.userLinks.findIndex(
        (link) =>
          link.tenantId === tenantId &&
          link.platform === platform &&
          link.platformUserId === normalizedPlatformUserId,
      );
      if (idx >= 0) {
        this.userLinks[idx]!.systemUserId = systemUserId;
        this.userLinks[idx]!.isActive = true;
      } else {
        this.userLinks.push({
          id: upserted.id,
          tenantId,
          platform,
          platformUserId: normalizedPlatformUserId,
          displayName: null,
          systemUserId,
          isActive: true,
        });
      }
    } else {
      const existing = this.userLinks.find(
        (link) =>
          link.tenantId === tenantId &&
          link.platform === platform &&
          link.platformUserId === normalizedPlatformUserId,
      );
      if (existing) {
        existing.systemUserId = systemUserId;
        existing.isActive = true;
      } else {
        this.userLinks.push({
          id,
          tenantId,
          platform,
          platformUserId: normalizedPlatformUserId,
          displayName: null,
          systemUserId,
          isActive: true,
        });
      }
    }
  }

  getConnections(): PublicMessengerConnectionRecord[] {
    const tenantId = this.tenantContext.getTenantId();
    return this.connections
      .filter((connection) => connection.tenantId === tenantId)
      .map((connection) => ({
        id: connection.id,
        platform: connection.platform,
        webhookUrl: connection.webhookUrl,
        isActive: connection.isActive,
        credentialConfigured: Boolean(connection.botToken),
      }));
  }

  getUserLinks(): MessengerUserLinkRecord[] {
    const tenantId = this.tenantContext.getTenantId();
    return this.userLinks.filter((l) => l.tenantId === tenantId);
  }

  /** Internal: all connections (used by webhook routing across tenants). */
  getAllConnections(): MessengerConnectionRecord[] {
    return this.connections;
  }

  async configureConnection(
    platform: string,
    botToken: string,
    actor: AuthUser,
  ): Promise<{ webhookUrl: string }> {
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId && actor.tenantId !== tenantId) {
      throw new BadRequestException(
        'Actor tenant does not match the active tenant',
      );
    }
    if (platform !== 'telegram') {
      throw new BadRequestException(
        'Only the Telegram messenger transport is supported',
      );
    }
    const normalizedToken = botToken?.trim();
    if (
      !normalizedToken ||
      normalizedToken.length < 8 ||
      normalizedToken.length > 500
    ) {
      throw new BadRequestException('Telegram bot token is required');
    }
    let encryptedToken: string;
    try {
      encryptedToken = encryptCredentials({ botToken: normalizedToken });
    } catch {
      throw new ServiceUnavailableException(
        'Persistent messenger credential encryption is not configured',
      );
    }
    const pendingAdapter = new TelegramAdapter(
      normalizedToken,
      'telegram:pending',
    );
    const registeredWebhookUrl = await this.maybeSetWebhook(
      pendingAdapter,
      true,
      tenantId,
      normalizedToken,
    );
    if (!registeredWebhookUrl) {
      throw new ServiceUnavailableException(
        'Telegram webhook registration did not complete',
      );
    }
    const id = randomUUID();

    if (this.prismaService.connectionEnabled) {
      const upserted = await this.prismaService.messengerConnection.upsert({
        where: { tenantId_platform: { tenantId, platform } },
        update: {
          botToken: encryptedToken,
          webhookUrl: registeredWebhookUrl,
          isActive: true,
        },
        create: {
          id,
          tenantId,
          platform,
          botToken: encryptedToken,
          webhookUrl: registeredWebhookUrl,
          isActive: true,
        },
      });
      const idx = this.connections.findIndex(
        (connection) =>
          connection.tenantId === tenantId && connection.platform === platform,
      );
      if (idx >= 0) {
        this.connections[idx]!.isActive = true;
        this.connections[idx]!.botToken = normalizedToken;
        this.connections[idx]!.webhookUrl = registeredWebhookUrl;
      } else {
        this.connections.push({
          id: upserted.id,
          tenantId,
          platform,
          botToken: normalizedToken,
          webhookUrl: registeredWebhookUrl,
          isActive: true,
        });
      }
    } else {
      const existing = this.connections.find(
        (connection) =>
          connection.tenantId === tenantId && connection.platform === platform,
      );
      if (!existing) {
        this.connections.push({
          id,
          tenantId,
          platform,
          botToken: normalizedToken,
          webhookUrl: registeredWebhookUrl,
          isActive: true,
        });
      } else {
        existing.botToken = normalizedToken;
        existing.webhookUrl = registeredWebhookUrl;
        existing.isActive = true;
      }
    }

    const connection = this.connections.find(
      (candidate) =>
        candidate.tenantId === tenantId &&
        candidate.platform === platform &&
        candidate.isActive,
    );
    const connectorId = connection?.id ?? 'telegram:env';
    const newAdapter = new TelegramAdapter(normalizedToken, connectorId);
    this.adapters.set('telegram', newAdapter);
    return { webhookUrl: registeredWebhookUrl };
  }

  /**
   * Loads ALL connections across ALL tenants — by design.
   * Webhook routing needs the full set to match incoming platform events
   * to the correct tenant's bot token. API-facing getters (getConnections,
   * getUserLinks) filter by the request's tenantId before returning data.
   */
  private async loadConnections(): Promise<MessengerConnectionRecord[]> {
    const rows = await this.prismaService.messengerConnection.findMany();
    return rows.map((r) => ({
      id: r.id,
      tenantId: r.tenantId,
      platform: r.platform,
      botToken: this.decryptStoredBotToken(r.botToken),
      webhookUrl: r.webhookUrl,
      isActive: r.isActive,
    }));
  }

  private decryptStoredBotToken(stored: string | null): string | null {
    if (!stored) return null;
    try {
      const credentials = decryptCredentials<{ botToken?: string }>(stored);
      return credentials.botToken?.trim() || null;
    } catch {
      this.logger.error('Stored messenger credentials could not be decrypted');
      return null;
    }
  }

  /** Loads ALL user links across ALL tenants — see loadConnections() comment. */
  private async loadUserLinks(): Promise<MessengerUserLinkRecord[]> {
    const rows = await this.prismaService.messengerUserLink.findMany();
    return rows.map((r) => ({
      id: r.id,
      tenantId: r.tenantId,
      platform: r.platform,
      platformUserId: r.platformUserId,
      displayName: r.displayName,
      systemUserId: r.systemUserId,
      isActive: r.isActive,
    }));
  }
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}
