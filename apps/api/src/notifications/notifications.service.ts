import { BadRequestException, Inject, Injectable, Logger, OnModuleInit, forwardRef } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { AuthService } from '../auth/auth.service';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { OutboundEmailGatewayService } from '../email/outbound-email-gateway.service';
import type { OutboundEmailIdentity } from '../email/outbound-email.types';
import { MessengerService } from '../messenger/messenger.service';
import type { AuthUser } from '../auth/auth.types';
import type { ManagedUserSummary } from '../users/users.types';
import type { CreateAlertInput } from '../alerts/alerts.types';
import type {
  Channel,
  CreateRuleInput,
  NotificationRuleRecord,
  TriggerCategory,
} from './notifications.types';

const DEFAULT_RULES: Omit<NotificationRuleRecord, 'id'>[] = [
  {
    name: 'RFQ no response → responsible user',
    triggerCategory: 'rfq_no_response',
    delayMinutes: 0,
    recipientType: 'responsible_user',
    recipientValue: null,
    channels: ['in_app', 'telegram'],
    senderIdentityId: null,
    senderActorUserId: null,
    isActive: true,
  },
  {
    name: 'Low margin → commercial director',
    triggerCategory: 'low_margin',
    delayMinutes: 0,
    recipientType: 'role',
    recipientValue: 'commercial_director',
    channels: ['in_app'],
    senderIdentityId: null,
    senderActorUserId: null,
    isActive: true,
  },
  {
    name: 'Overdue payment in → sales manager',
    triggerCategory: 'overdue_payment_in',
    delayMinutes: 0,
    recipientType: 'role',
    recipientValue: 'sales_manager',
    channels: ['in_app', 'telegram'],
    senderIdentityId: null,
    senderActorUserId: null,
    isActive: true,
  },
  {
    name: 'Overdue payment out → purchaser',
    triggerCategory: 'overdue_payment_out',
    delayMinutes: 0,
    recipientType: 'role',
    recipientValue: 'purchaser',
    channels: ['in_app', 'telegram'],
    senderIdentityId: null,
    senderActorUserId: null,
    isActive: true,
  },
  {
    // FEAT-024: accountant is notified when a supplier confirms a PO → new payable to process
    name: 'New payable (supplier confirmed) → accountant',
    triggerCategory: 'new_payable',
    delayMinutes: 0,
    recipientType: 'role',
    recipientValue: 'accountant',
    channels: ['in_app', 'telegram'],
    senderIdentityId: null,
    senderActorUserId: null,
    isActive: true,
  },
  {
    name: 'Shipment delay → responsible user',
    triggerCategory: 'shipment_delay',
    delayMinutes: 0,
    recipientType: 'responsible_user',
    recipientValue: null,
    channels: ['in_app', 'telegram'],
    senderIdentityId: null,
    senderActorUserId: null,
    isActive: true,
  },
  {
    name: 'Trial overdue → responsible user',
    triggerCategory: 'trial_overdue',
    delayMinutes: 0,
    recipientType: 'responsible_user',
    recipientValue: null,
    channels: ['in_app', 'telegram'],
    senderIdentityId: null,
    senderActorUserId: null,
    isActive: true,
  },
  {
    name: 'Claim overdue → responsible user',
    triggerCategory: 'claim_overdue',
    delayMinutes: 0,
    recipientType: 'responsible_user',
    recipientValue: null,
    channels: ['in_app', 'telegram'],
    senderIdentityId: null,
    senderActorUserId: null,
    isActive: true,
  },
];

const ADMIN_IN_APP_RULES = [
  { triggerCategory: 'service_token_expiry_30', name: 'Service token expires in 30 days → administrator' },
  { triggerCategory: 'service_token_expiry_7', name: 'Service token expires in 7 days → administrator' },
  { triggerCategory: 'integration_sync', name: 'iCount sync needs attention → administrator' },
] as const;

@Injectable()
export class NotificationsService implements OnModuleInit {
  private readonly logger = new Logger(NotificationsService.name);
  private rules: NotificationRuleRecord[] = [];
  private cachedTenantId: string | null = null;

  constructor(
    private readonly prismaService: PrismaService,
    private readonly authService: AuthService,
    private readonly tenantContext: TenantContextService,
    private readonly requestContext: RequestContextService,
    private readonly outboundEmail: OutboundEmailGatewayService,
    @Inject(forwardRef(() => MessengerService))
    private readonly messengerService: MessengerService,
  ) {}

  async onModuleInit(): Promise<void> {
    const isConnected = await this.prismaService.connectIfConfigured();

    if (!isConnected) {
      this.rules = DEFAULT_RULES.map((r) => ({ ...r, id: randomUUID() }));
      return;
    }

    await this.seedIfNeeded();
    await this.ensureAdminInAppRules();
    this.rules = await this.loadFromPrisma();
  }

  /** Add new system rules to existing installations without undoing an admin's opt-out. */
  private async ensureAdminInAppRules(): Promise<void> {
    const tenantId = this.tenantContext.getTenantId();
    for (const rule of ADMIN_IN_APP_RULES) {
      const digest = createHash('sha256').update(`toplegen-admin-rule:${tenantId}:${rule.triggerCategory}`).digest('hex');
      const id = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-a${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
      await this.prismaService.notificationRule.upsert({ where: { id }, update: {}, create: {
        id, tenantId, name: rule.name, triggerCategory: rule.triggerCategory, delayMinutes: 0,
        recipientType: 'role', recipientValue: 'system_admin', channels: ['in_app'], isActive: true,
      } });
    }
  }

  private async seedIfNeeded(): Promise<void> {
    const count = await this.prismaService.notificationRule.count();

    if (count > 0) {
      return;
    }

    const tenantId = this.tenantContext.getTenantId();
    for (const rule of DEFAULT_RULES) {
      const id = randomUUID();
      await this.prismaService.notificationRule.upsert({
        where: { id },
        update: {},
        create: {
          id,
          tenantId,
          name: rule.name,
          triggerCategory: rule.triggerCategory,
          delayMinutes: rule.delayMinutes,
          recipientType: rule.recipientType,
          recipientValue: rule.recipientValue,
          channels: rule.channels,
          senderIdentityId: rule.senderIdentityId,
          senderActorUserId: rule.senderActorUserId,
          isActive: rule.isActive,
        },
      });
    }
  }

  private async loadFromPrisma(): Promise<NotificationRuleRecord[]> {
    const rows = await this.prismaService.notificationRule.findMany({
      where: { tenantId: this.tenantContext.getTenantId() },
      orderBy: { createdAt: 'asc' },
    });

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      triggerCategory: r.triggerCategory as TriggerCategory,
      delayMinutes: r.delayMinutes,
      recipientType: r.recipientType as NotificationRuleRecord['recipientType'],
      recipientValue: r.recipientValue,
      channels: (r.channels as string[]) as Channel[],
      senderIdentityId: r.senderIdentityId,
      senderActorUserId: r.senderActorUserId,
      isActive: r.isActive,
    }));
  }

  async dispatch(alert: CreateAlertInput, alertId: string): Promise<void> {
    await this.ensureCache();
    const matchingRules = this.rules.filter(
      (r) => r.isActive && r.triggerCategory === alert.category,
    );

    if (matchingRules.length === 0) {
      return;
    }

    for (const rule of matchingRules) {
      try {
        await this.dispatchRule(rule, alert, alertId);
      } catch (err) {
        this.logger.error(
          `Failed dispatching rule ${rule.id} for alert ${alertId}: ${String(err)}`,
        );
      }
    }
  }

  private async dispatchRule(
    rule: NotificationRuleRecord,
    alert: CreateAlertInput,
    alertId: string,
  ): Promise<void> {
    const recipients = this.resolveRecipients(rule, alert);

    for (const user of recipients) {
      for (const channel of rule.channels) {
        await this.deliverToChannel(channel, user, alert, alertId, rule.id);
      }
    }
  }

  private resolveRecipients(
    rule: NotificationRuleRecord,
    alert: CreateAlertInput,
  ): ManagedUserSummary[] {
    const allUsers = this.authService.listUsers(this.tenantContext.getTenantId());

    if (rule.recipientType === 'responsible_user') {
      if (!alert.responsibleUserId) {
        return [];
      }
      const user = allUsers.find((u) => u.id === alert.responsibleUserId && u.isActive);
      return user ? [user] : [];
    }

    if (rule.recipientType === 'role') {
      if (!rule.recipientValue) {
        return [];
      }
      return allUsers.filter(
        (u) => u.isActive && u.roles.includes(rule.recipientValue!),
      );
    }

    if (rule.recipientType === 'specific_user') {
      if (!rule.recipientValue) {
        return [];
      }
      const user = allUsers.find((u) => u.id === rule.recipientValue && u.isActive);
      return user ? [user] : [];
    }

    return [];
  }

  private async deliverToChannel(
    channel: Channel,
    user: ManagedUserSummary,
    alert: CreateAlertInput,
    alertId: string,
    ruleId: string,
  ): Promise<void> {
    let status: 'sent' | 'failed' | 'skipped' = 'skipped';
    let errorNote: string | undefined;

    try {
      if (channel === 'in_app') {
        // Alert is already created in SysAlert — that is the in-app notification
        status = 'sent';
      } else if (channel === 'email') {
        if (!user.email) {
          status = 'skipped';
        } else {
          const recipientEmail = user.email;
          try {
            const sender = await this.notificationSender(ruleId);
            await this.requestContext.run(
              {
                requestId:
                  this.requestContext.getRequestId() ?? randomUUID(),
              },
              () =>
                this.outboundEmail.send(
                  {
                    identityId: sender.identity.id,
                    expectedIdentity: expectedIdentity(sender.identity),
                    to: recipientEmail,
                    subject: alert.title,
                    bodyText: `${alert.title}\n\n${alert.detail}\n\n${alert.entityLabel}`,
                    rfcMessageId: `<notification-${alertId}-${user.id}-${randomUUID()}@toplegen.local>`,
                  },
                  sender.actor,
                ),
            );
            status = 'sent';
          } catch (err) {
            status = 'failed';
            errorNote = String(err);
          }
        }
      } else if (channel === 'telegram') {
        const hasLink = this.messengerService
          .getUserLinks()
          .some((l) => l.systemUserId === user.id && l.platform === 'telegram');
        if (!hasLink) {
          status = 'skipped';
        } else {
          const text = `⚠️ АЛЕРТ: ${alert.title}\n${alert.detail}\nОбъект: ${alert.entityLabel}`;
          try {
            await this.messengerService.sendToUser(user.id, text);
            status = 'sent';
          } catch (err) {
            status = 'failed';
            errorNote = String(err);
          }
        }
      }
    } catch (err) {
      status = 'failed';
      errorNote = String(err);
    }

    await this.writeLog(alertId, ruleId, channel, user.id, status, errorNote);
  }

  private async notificationSender(ruleId: string): Promise<{
    actor: AuthUser;
    identity: OutboundEmailIdentity;
  }> {
    const rule = this.rules.find((item) => item.id === ruleId);
    if (!rule?.senderIdentityId || !rule.senderActorUserId) {
      throw new Error('EMAIL_SENDER_REQUIRED');
    }
    const actor = this.authService
      .listUsers(this.tenantContext.getTenantId())
      .find((item) => item.id === rule.senderActorUserId && item.isActive);
    if (!actor) throw new Error('EMAIL_SENDER_ACTOR_INACTIVE');
    return {
      actor,
      identity: await this.outboundEmail.resolveIdentity(
        rule.senderIdentityId,
        actor,
      ),
    };
  }

  private async writeLog(
    alertId: string,
    ruleId: string,
    channel: Channel,
    recipientId: string,
    status: 'sent' | 'failed' | 'skipped',
    errorNote?: string,
  ): Promise<void> {
    if (!this.prismaService.connectionEnabled) {
      return;
    }

    try {
      await this.prismaService.notificationLog.create({
        data: {
          id: randomUUID(),
          tenantId: this.tenantContext.getTenantId(),
          alertId,
          ruleId,
          channel,
          recipientId,
          status,
          errorNote: errorNote ?? null,
        },
      });
    } catch (err) {
      this.logger.warn(`Failed to write notification log: ${String(err)}`);
    }
  }

  private async ensureCache(): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;
    const tid = this.tenantContext.getTenantId();
    if (tid !== this.cachedTenantId) {
      this.rules = await this.loadFromPrisma();
      this.cachedTenantId = tid;
    }
  }

  async getRules(): Promise<NotificationRuleRecord[]> {
    await this.ensureCache();
    return this.rules;
  }

  async createRule(input: CreateRuleInput, actor: AuthUser): Promise<NotificationRuleRecord> {
    const sender = await this.resolveConfiguredSender(input.channels, input.senderIdentityId, actor);
    const id = randomUUID();
    const rule: NotificationRuleRecord = {
      id,
      name: input.name,
      triggerCategory: input.triggerCategory,
      delayMinutes: input.delayMinutes ?? 0,
      recipientType: input.recipientType,
      recipientValue: input.recipientValue ?? null,
      channels: input.channels,
      senderIdentityId: sender?.id ?? null,
      senderActorUserId: sender ? actor.id : null,
      isActive: true,
    };

    if (this.prismaService.connectionEnabled) {
      await this.prismaService.notificationRule.create({
        data: {
          id,
          tenantId: this.tenantContext.getTenantId(),
          name: rule.name,
          triggerCategory: rule.triggerCategory,
          delayMinutes: rule.delayMinutes,
          recipientType: rule.recipientType,
          recipientValue: rule.recipientValue,
          channels: rule.channels,
          senderIdentityId: rule.senderIdentityId,
          senderActorUserId: rule.senderActorUserId,
          isActive: rule.isActive,
        },
      });
    }
    this.rules.push(rule);

    return rule;
  }

  async updateRule(
    id: string,
    input: Partial<CreateRuleInput>,
    actor: AuthUser,
  ): Promise<NotificationRuleRecord> {
    const rule = this.rules.find((r) => r.id === id);

    if (!rule) {
      throw new Error(`Notification rule not found: ${id}`);
    }

    if (input.name !== undefined) rule.name = input.name;
    if (input.triggerCategory !== undefined) rule.triggerCategory = input.triggerCategory;
    if (input.delayMinutes !== undefined) rule.delayMinutes = input.delayMinutes;
    if (input.recipientType !== undefined) rule.recipientType = input.recipientType;
    if (input.recipientValue !== undefined) rule.recipientValue = input.recipientValue ?? null;
    const nextChannels = input.channels ?? rule.channels;
    const nextSenderId = input.senderIdentityId === undefined
      ? rule.senderIdentityId
      : input.senderIdentityId;
    const sender = await this.resolveConfiguredSender(nextChannels, nextSenderId, actor);
    rule.channels = nextChannels;
    rule.senderIdentityId = sender?.id ?? null;
    rule.senderActorUserId = sender ? actor.id : null;

    if (this.prismaService.connectionEnabled) {
      const tenantId = this.tenantContext.getTenantId();
      await this.prismaService.notificationRule.updateMany({
        where: { id, tenantId },
        data: {
          name: rule.name,
          triggerCategory: rule.triggerCategory,
          delayMinutes: rule.delayMinutes,
          recipientType: rule.recipientType,
          recipientValue: rule.recipientValue,
          channels: rule.channels,
          senderIdentityId: rule.senderIdentityId,
          senderActorUserId: rule.senderActorUserId,
        },
      });
    }

    return rule;
  }

  private async resolveConfiguredSender(
    channels: Channel[],
    senderIdentityId: string | null | undefined,
    actor: AuthUser,
  ): Promise<OutboundEmailIdentity | null> {
    if (!channels.includes('email')) return null;
    if (!senderIdentityId) {
      throw new BadRequestException('Email rules require an explicit organization sender');
    }
    const identity = await this.outboundEmail.resolveIdentity(senderIdentityId, actor);
    if (!identity.ready || identity.ownership !== 'organization') {
      throw new BadRequestException('Notification email requires a ready organization sender');
    }
    return identity;
  }

  async deactivateRule(id: string, _actor: AuthUser): Promise<void> {
    const rule = this.rules.find((r) => r.id === id);

    if (!rule) {
      throw new Error(`Notification rule not found: ${id}`);
    }

    rule.isActive = false;

    if (this.prismaService.connectionEnabled) {
      const tenantId = this.tenantContext.getTenantId();
      await this.prismaService.notificationRule.updateMany({
        where: { id, tenantId },
        data: { isActive: false },
      });
    }
  }
}

function expectedIdentity(identity: OutboundEmailIdentity) {
  return {
    provider: identity.provider,
    connectionId: identity.connectionId,
    fromEmail: identity.fromEmail,
    displayName: identity.displayName,
    version: identity.version,
    fingerprint: identity.fingerprint,
    ownership: identity.ownership,
    authorizationVersion: identity.authorizationVersion,
    authorizationFingerprint: identity.authorizationFingerprint,
  };
}
