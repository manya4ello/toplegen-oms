import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  EmailConnectorAliasKind,
  EmailConnectorOwnership,
  EmailConnectorProvider,
  Prisma,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type {
  AuthUser,
  PermissionCode,
  SessionBoundAuthUser,
} from '../auth/auth.types';
import { lockAuthUserActorFence } from '../auth/auth-user-fence';
import type {
  UserOffboardingMutation,
  UserOffboardingPort,
} from '../auth/user-offboarding.port';
import { RequestContextService } from '../common/request-context.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import {
  EmailConnectorAccessService,
  type EmailConnectorCapability,
} from './email-connector-access.service';
import { EmailProviderRevocationService } from './email-provider-revocation.service';

export type { EmailConnectorCapability } from './email-connector-access.service';

export interface CreateEmailConnectorInput {
  provider: EmailConnectorProvider;
  providerTenantId: string;
  providerMailboxId: string;
  canonicalEmail: string;
  verifiedAliases?: string[];
  ownership: EmailConnectorOwnership;
  /** Ignored for PERSONAL: the authenticated actor is always the owner. */
  personalOwnerUserId?: string;
}

export interface EmailConnectorGrantInput {
  subject:
    | { userId: string; roleCode?: never }
    | { roleCode: string; userId?: never };
  canRead: boolean;
  canSend: boolean;
  canManage: boolean;
  isActive?: boolean;
  expectedVersion?: number;
}

@Injectable()
export class EmailConnectionService implements UserOffboardingPort {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly access: EmailConnectorAccessService,
    @Optional()
    private readonly requestContext?: RequestContextService,
    @Optional()
    private readonly providerRevocations?: EmailProviderRevocationService,
  ) {}

  async createConnector(actor: AuthUser, input: CreateEmailConnectorInput) {
    this.requireConnectionManagement(actor, input.ownership);
    const providerTenantId = normalizeIdentity(input.providerTenantId, true);
    const providerMailboxId = normalizeIdentity(input.providerMailboxId, false);
    const canonicalEmail = normalizeEmail(input.canonicalEmail);
    const verifiedAliases = Array.from(
      new Set((input.verifiedAliases ?? []).map(normalizeEmail)),
    ).filter((value) => value !== canonicalEmail);

    try {
      const connector = await this.prisma.emailConnector.create({
        data: {
          tenantId: actor.tenantId,
          provider: input.provider,
          providerTenantId,
          providerMailboxId,
          canonicalEmail,
          verifiedAliases,
          ownership: input.ownership,
          personalOwnerUserId:
            input.ownership === EmailConnectorOwnership.PERSONAL
              ? actor.id
              : null,
          authorizedByUserId: actor.id,
          authorizedByLogin: actor.login,
        },
      });
      await this.audit.recordEvent({
        actorUserId: actor.id,
        actorLogin: actor.login,
        action: 'email.connector.created',
        entityType: 'email_connector',
        entityId: connector.id,
        entityLabel: canonicalEmail,
        detail: {
          provider: input.provider,
          ownership: input.ownership,
          personalOwnerUserId: connector.personalOwnerUserId,
        },
      });
      return connector;
    } catch (error) {
      if (isUniqueConflict(error)) {
        throw new ConflictException({
          code: 'EMAIL_CONNECTOR_IDENTITY_EXISTS',
          message: 'This provider mailbox is already connected',
        });
      }
      throw error;
    }
  }

  async listConnectors(actor: AuthUser) {
    const subject = grantSubjectWhere(actor);
    const canManageOrganization = actor.permissions.includes(
      'email.connections.organization.manage',
    );
    const visibility: Prisma.EmailConnectorWhereInput[] = [];
    if (actor.permissions.includes('email.connections.personal.manage')) {
      visibility.push({
        ownership: EmailConnectorOwnership.PERSONAL,
        personalOwnerUserId: actor.id,
      });
    }
    if (canManageOrganization) {
      visibility.push({ ownership: EmailConnectorOwnership.ORGANIZATION });
    } else if (subject.length > 0) {
      visibility.push({
        ownership: EmailConnectorOwnership.ORGANIZATION,
        grants: {
          some: {
            isActive: true,
            OR: subject,
          },
        },
      });
    }

    if (visibility.length === 0) return [];
    const connectors = await this.prisma.emailConnector.findMany({
      where: { tenantId: actor.tenantId, OR: visibility },
      orderBy: [{ ownership: 'asc' }, { canonicalEmail: 'asc' }],
      select: {
        id: true,
        provider: true,
        ownership: true,
        personalOwnerUserId: true,
        lifecycle: true,
        canonicalEmail: true,
        oauthCapability: true,
        readHealth: true,
        sendHealth: true,
        readHealthCode: true,
        sendHealthCode: true,
        credentialGeneration: true,
        lifecycleGeneration: true,
        inboundCutoffAt: true,
        historySyncState: true,
        historyRequestedAt: true,
        historyStartedAt: true,
        historyCompletedAt: true,
        historyProcessedCount: true,
        historyFailureCode: true,
        updatedAt: true,
        grants: {
          orderBy: [{ userId: 'asc' as const }, { roleCode: 'asc' as const }],
          select: {
            id: true,
            userId: true,
            roleCode: true,
            canRead: true,
            canSend: true,
            canManage: true,
            isActive: true,
            version: true,
            ...(canManageOrganization
              ? {
                  user: {
                    select: {
                      displayName: true,
                      login: true,
                    },
                  },
                  role: {
                    select: {
                      displayName: true,
                    },
                  },
                }
              : {}),
          },
        },
      },
    });
    return connectors.map(({ grants, ...connector }) => {
      const actorGrants = grants.filter(
        (grant) =>
          grant.isActive &&
          (grant.userId === actor.id ||
            (grant.roleCode !== null && actor.roles.includes(grant.roleCode))),
      );
      const personal = connector.ownership === EmailConnectorOwnership.PERSONAL;
      const operational = ['ACTIVE', 'DEGRADED'].includes(connector.lifecycle);
      const effectiveCapabilities = {
        read:
          operational &&
          connector.oauthCapability !== 'SEND_ONLY' &&
          connector.readHealth !== 'BLOCKED' &&
          actor.permissions.includes('inbox.read') &&
          (personal
            ? connector.personalOwnerUserId === actor.id
            : actorGrants.some((grant) => grant.canRead)),
        send:
          operational &&
          connector.sendHealth !== 'BLOCKED' &&
          actor.permissions.includes('email.send') &&
          (personal
            ? connector.personalOwnerUserId === actor.id
            : actorGrants.some((grant) => grant.canSend)),
        manage: personal
          ? connector.personalOwnerUserId === actor.id &&
            actor.permissions.includes('email.connections.personal.manage')
          : canManageOrganization ||
            actorGrants.some((grant) => grant.canManage),
      };
      return {
        ...connector,
        effectiveCapabilities,
        ...(canManageOrganization ? { grants } : {}),
      };
    });
  }

  async requestHistorySync(actor: AuthUser, connectorId: string) {
    const id = normalizeIdentity(connectorId, false);
    const connector = await this.access.requireConnectorCapability(
      actor,
      id,
      'manage',
    );
    if (
      !['ACTIVE', 'DEGRADED'].includes(connector.lifecycle) ||
      connector.oauthCapability === 'SEND_ONLY' ||
      connector.readHealth === 'BLOCKED'
    ) {
      throw new ConflictException({
        code: 'EMAIL_CONNECTOR_READ_NOT_READY',
        message: 'The mailbox is not ready for history processing',
      });
    }
    if (
      connector.historySyncState === 'QUEUED' ||
      connector.historySyncState === 'RUNNING' ||
      connector.historySyncState === 'COMPLETED'
    ) {
      return {
        requested: false,
        historySyncState: connector.historySyncState,
      };
    }

    const requestedAt = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      const queued = await tx.emailConnector.updateMany({
        where: {
          tenantId: actor.tenantId,
          id,
          historySyncState: { in: ['NOT_REQUESTED', 'FAILED'] },
        },
        data: {
          historySyncState: 'QUEUED',
          historyRequestedAt: requestedAt,
          historyRequestedByUserId: actor.id,
          historyStartedAt: null,
          historyCompletedAt: null,
          historyFailureCode: null,
        },
      });
      if (queued.count !== 1) {
        const current = await tx.emailConnector.findFirst({
          where: { tenantId: actor.tenantId, id },
          select: { historySyncState: true },
        });
        if (!current) throw new NotFoundException('Email connector not found');
        return {
          requested: false as const,
          historySyncState: current.historySyncState,
          auditEvent: null,
        };
      }
      const auditEvent = await this.audit.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'email.connector.history_requested',
          entityType: 'email_connector',
          entityId: connector.id,
          entityLabel: connector.canonicalEmail,
          detail: {
            inboundCutoffAt: connector.inboundCutoffAt.toISOString(),
            previousState: connector.historySyncState,
          },
        },
        randomUUID(),
        tx,
      );
      return {
        requested: true as const,
        historySyncState: 'QUEUED' as const,
        auditEvent,
      };
    });
    if (result.auditEvent) this.audit.rememberEvent(result.auditEvent);
    return {
      requested: result.requested,
      historySyncState: result.historySyncState,
    };
  }

  async disconnectConnector(
    actor: AuthUser,
    connectorId: string,
  ): Promise<{
    disconnected: boolean;
    providerRevocationRequired: boolean;
    lifecycle: 'DISCONNECTED' | 'REVOCATION_PENDING' | 'MANUAL_ACTION_REQUIRED';
  }> {
    const id = normalizeIdentity(connectorId, false);
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      const currentPermissions = await this.requireCurrentActorAuthorization(
        tx,
        actor,
      );
      const connector = await tx.emailConnector.findFirst({
        where: { tenantId: actor.tenantId, id },
        include: { grants: true },
      });
      if (!connector) throw new NotFoundException('Email connector not found');
      this.requireCurrentPermission(
        currentPermissions,
        connector.ownership === EmailConnectorOwnership.PERSONAL
          ? 'email.connections.personal.manage'
          : 'email.connections.organization.manage',
      );
      if (
        connector.ownership === EmailConnectorOwnership.PERSONAL &&
        connector.personalOwnerUserId !== actor.id
      ) {
        throw new NotFoundException('Email connector not found');
      }
      if (connector.lifecycle === 'DISCONNECTED') {
        return {
          disconnected: false,
          providerRevocationRequired:
            connector.provider !== EmailConnectorProvider.SMTP_IMAP,
          lifecycle: 'DISCONNECTED' as const,
          connector,
          auditEvent: null,
        };
      }
      const providerRevocationRequired =
        connector.provider !== EmailConnectorProvider.SMTP_IMAP;
      const preparedRevocation =
        connector.provider === EmailConnectorProvider.GOOGLE &&
        this.providerRevocations
          ? await this.providerRevocations.prepareGoogleDisconnect(
              tx,
              connector,
              now,
            )
          : null;
      const lifecycle = preparedRevocation
        ? preparedRevocation.lifecycle
        : providerRevocationRequired
          ? ('MANUAL_ACTION_REQUIRED' as const)
          : ('DISCONNECTED' as const);
      const disconnected = preparedRevocation
        ? { count: preparedRevocation.count }
        : await tx.emailConnector.updateMany({
            where: {
              tenantId: actor.tenantId,
              id,
              lifecycleGeneration: connector.lifecycleGeneration,
            },
            data: {
              lifecycle,
              readHealth: 'BLOCKED',
              sendHealth: 'BLOCKED',
              readHealthCode: 'EMAIL_CONNECTOR_DISCONNECTED',
              sendHealthCode: 'EMAIL_CONNECTOR_DISCONNECTED',
              disconnectedAt: now,
              credentialGeneration: { increment: 1 },
              lifecycleGeneration: { increment: 1 },
              revocationAttemptCount: 0,
              revocationNextAttemptAt: null,
              revocationExpiresAt: null,
              revocationFailureCode: providerRevocationRequired
                ? 'PROVIDER_REVOCATION_MANUAL'
                : null,
            },
          });
      if (disconnected.count !== 1) throw grantConflict();
      if (!preparedRevocation) {
        await tx.emailConnectorCredential.updateMany({
          where: {
            tenantId: actor.tenantId,
            connectorId: id,
            retiredAt: null,
          },
          data: {
            envelope: '',
            keyId: 'erased',
            retiredAt: now,
            generation: { increment: 1 },
          },
        });
      }
      await tx.emailConnectorGrant.updateMany({
        where: { tenantId: actor.tenantId, connectorId: id, isActive: true },
        data: { isActive: false, version: { increment: 1 } },
      });
      if (!preparedRevocation) {
        await tx.emailSyncCheckpoint.updateMany({
          where: { tenantId: actor.tenantId, connectorId: id },
          data: {
            credentialGeneration: { increment: 1 },
            connectorGeneration: { increment: 1 },
            leaseOwner: null,
            leaseToken: null,
            leaseEpoch: { increment: BigInt(1) },
            leaseExpiresAt: null,
          },
        });
      }
      const auditEvent = await this.audit.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'email.connector.disconnected',
          entityType: 'email_connector',
          entityId: connector.id,
          entityLabel: connector.canonicalEmail,
          detail: {
            ownership: connector.ownership,
            provider: connector.provider,
            providerRevocationRequired,
          },
        },
        randomUUID(),
        tx,
      );
      return {
        disconnected: true,
        providerRevocationRequired,
        lifecycle,
        connector,
        auditEvent,
      };
    });
    if (result.auditEvent) this.audit.rememberEvent(result.auditEvent);
    return {
      disconnected: result.disconnected,
      providerRevocationRequired: result.providerRevocationRequired,
      lifecycle: result.lifecycle,
    };
  }

  async acknowledgeProviderRevocation(
    actor: AuthUser,
    connectorId: string,
  ): Promise<{ acknowledged: boolean; lifecycle: 'DISCONNECTED' }> {
    const id = normalizeIdentity(connectorId, false);
    const result = await this.prisma.$transaction(async (tx) => {
      const currentPermissions = await this.requireCurrentActorAuthorization(
        tx,
        actor,
      );
      const connector = await tx.emailConnector.findFirst({
        where: { tenantId: actor.tenantId, id },
      });
      if (!connector) throw new NotFoundException('Email connector not found');
      this.requireCurrentPermission(
        currentPermissions,
        connector.ownership === EmailConnectorOwnership.PERSONAL
          ? 'email.connections.personal.manage'
          : 'email.connections.organization.manage',
      );
      if (
        connector.ownership === EmailConnectorOwnership.PERSONAL &&
        connector.personalOwnerUserId !== actor.id
      ) {
        throw new NotFoundException('Email connector not found');
      }
      if (connector.lifecycle === 'DISCONNECTED') {
        return { acknowledged: false, connector, auditEvent: null };
      }
      if (connector.lifecycle !== 'MANUAL_ACTION_REQUIRED') {
        throw new ConflictException({
          code: 'EMAIL_CONNECTOR_REVOCATION_ACK_INVALID',
          message: 'Provider revocation acknowledgement is not expected',
        });
      }
      const updated = await tx.emailConnector.updateMany({
        where: {
          tenantId: actor.tenantId,
          id,
          lifecycle: 'MANUAL_ACTION_REQUIRED',
          lifecycleGeneration: connector.lifecycleGeneration,
        },
        data: {
          lifecycle: 'DISCONNECTED',
          lifecycleGeneration: { increment: 1 },
        },
      });
      if (updated.count !== 1) throw grantConflict();
      const auditEvent = await this.audit.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'email.connector.provider_revocation_acknowledged',
          entityType: 'email_connector',
          entityId: connector.id,
          entityLabel: connector.canonicalEmail,
          detail: { provider: connector.provider },
        },
        randomUUID(),
        tx,
      );
      return { acknowledged: true, connector, auditEvent };
    });
    if (result.auditEvent) this.audit.rememberEvent(result.auditEvent);
    return { acknowledged: result.acknowledged, lifecycle: 'DISCONNECTED' };
  }

  async requireCapability(
    actor: AuthUser,
    connectorId: string,
    capability: EmailConnectorCapability,
  ) {
    return this.access.requireConnectorCapability(
      actor,
      connectorId,
      capability,
    );
  }

  async resolveAlias(
    actor: AuthUser,
    aliasValue: string,
    capability: EmailConnectorCapability,
  ) {
    return this.access.requireAliasCapability(
      actor,
      normalizeAlias(aliasValue),
      capability,
    );
  }

  async stageAlias(
    actor: AuthUser,
    connectorId: string,
    kind: EmailConnectorAliasKind,
    aliasValue: string,
  ) {
    this.requirePermission(actor, 'email.connections.organization.manage');
    const connector = await this.prisma.emailConnector.findFirst({
      where: { tenantId: actor.tenantId, id: connectorId },
    });
    if (!connector) throw new NotFoundException('Email connector not found');
    try {
      const alias = await this.prisma.emailConnectorAlias.create({
        data: {
          tenantId: actor.tenantId,
          connectorId,
          kind,
          aliasValue: normalizeAlias(aliasValue),
        },
      });
      await this.audit.recordEvent({
        actorUserId: actor.id,
        actorLogin: actor.login,
        action: 'email.connector.alias_staged',
        entityType: 'email_connector',
        entityId: connectorId,
        entityLabel: connector.canonicalEmail,
        detail: { kind, aliasValue: alias.aliasValue },
      });
      return alias;
    } catch (error) {
      if (isUniqueConflict(error)) {
        throw new ConflictException({
          code: 'EMAIL_CONNECTOR_ALIAS_EXISTS',
          message: 'This legacy email identity is already assigned',
        });
      }
      throw error;
    }
  }

  async setGrant(
    actor: AuthUser,
    connectorId: string,
    input: EmailConnectorGrantInput,
  ) {
    const isActive = input.isActive ?? true;
    if (isActive && !input.canRead && !input.canSend && !input.canManage) {
      throw new BadRequestException({
        code: 'EMAIL_CONNECTOR_GRANT_EMPTY',
        message: 'An active grant must include at least one capability',
      });
    }
    const subject = normalizeGrantSubject(input.subject);
    const outcome = await this.prisma.$transaction(async (tx) => {
      const currentPermissions = await this.requireCurrentActorAuthorization(
        tx,
        actor,
      );
      this.requireCurrentPermission(
        currentPermissions,
        'email.connections.organization.manage',
      );
      const connector = await tx.emailConnector.findFirst({
        where: {
          tenantId: actor.tenantId,
          id: connectorId,
          ownership: EmailConnectorOwnership.ORGANIZATION,
        },
      });
      if (!connector)
        throw new NotFoundException('Organization connector not found');

      await this.requireGrantSubject(tx, actor.tenantId, subject);
      const existing = await tx.emailConnectorGrant.findFirst({
        where: { tenantId: actor.tenantId, connectorId, ...subject },
      });
      let grant;
      if (!existing) {
        if (
          input.expectedVersion !== undefined &&
          input.expectedVersion !== 0
        ) {
          throw grantConflict();
        }
        grant = await tx.emailConnectorGrant.create({
          data: {
            tenantId: actor.tenantId,
            connectorId,
            ...subject,
            canRead: input.canRead,
            canSend: input.canSend,
            canManage: input.canManage,
            isActive,
            grantedByUserId: actor.id,
          },
        });
      } else {
        if (input.expectedVersion !== existing.version) throw grantConflict();
        const result = await tx.emailConnectorGrant.updateMany({
          where: {
            tenantId: actor.tenantId,
            id: existing.id,
            version: input.expectedVersion,
          },
          data: {
            canRead: input.canRead,
            canSend: input.canSend,
            canManage: input.canManage,
            isActive,
            grantedByUserId: actor.id,
            version: { increment: 1 },
          },
        });
        if (result.count !== 1) throw grantConflict();
        const updated = await tx.emailConnectorGrant.findFirst({
          where: { tenantId: actor.tenantId, id: existing.id },
        });
        if (!updated) throw grantConflict();
        grant = updated;
      }
      const auditEvent = await this.recordGrantAuditDurably(
        tx,
        actor,
        connector,
        grant,
      );
      return { grant, auditEvent };
    });
    this.audit.rememberEvent(outcome.auditEvent);
    return outcome.grant;
  }

  async disableConnectionsForUser(
    actor: AuthUser,
    userId: string,
    mutation?: UserOffboardingMutation,
  ): Promise<{ personalConnectors: number; revokedGrants: number }> {
    this.requirePermission(actor, 'users.manage');
    this.requirePermission(actor, 'email.connections.organization.manage');
    return this.performUserOffboarding(actor, userId, mutation);
  }

  async offboardAuthorizedUser(
    actor: AuthUser,
    userId: string,
    mutation?: UserOffboardingMutation,
  ): Promise<{ personalConnectors: number; revokedGrants: number }> {
    this.requirePermission(actor, 'users.manage');
    return this.performUserOffboarding(actor, userId, mutation);
  }

  private async performUserOffboarding(
    actor: AuthUser,
    userId: string,
    mutation?: UserOffboardingMutation,
  ): Promise<{ personalConnectors: number; revokedGrants: number }> {
    const targetUserId = normalizeIdentity(userId, false);

    if (this.prisma.connectionEnabled === false) {
      const result = { personalConnectors: 0, revokedGrants: 0 };
      await this.recordUserOffboardingAudit(actor, targetUserId, result);
      return result;
    }

    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      await lockAuthUserActorFence(tx, actor.tenantId, targetUserId);
      await mutation?.(tx);
      const personal = await tx.emailConnector.findMany({
        where: {
          tenantId: actor.tenantId,
          personalOwnerUserId: targetUserId,
          ownership: EmailConnectorOwnership.PERSONAL,
        },
        select: { id: true, canonicalEmail: true },
      });
      const connectorIds = personal.map((connector) => connector.id);
      const disabled = await tx.emailConnector.updateMany({
        where: {
          tenantId: actor.tenantId,
          personalOwnerUserId: targetUserId,
          ownership: EmailConnectorOwnership.PERSONAL,
        },
        data: {
          lifecycle: 'REVOCATION_PENDING',
          readHealth: 'BLOCKED',
          sendHealth: 'BLOCKED',
          readHealthCode: 'OWNER_OFFBOARDED',
          sendHealthCode: 'OWNER_OFFBOARDED',
          credentialGeneration: { increment: 1 },
          lifecycleGeneration: { increment: 1 },
        },
      });
      const grants = await tx.emailConnectorGrant.updateMany({
        where: {
          tenantId: actor.tenantId,
          userId: targetUserId,
          isActive: true,
        },
        data: { isActive: false, version: { increment: 1 } },
      });
      if (connectorIds.length > 0) {
        await tx.emailConnectorCredential.updateMany({
          where: {
            tenantId: actor.tenantId,
            connectorId: { in: connectorIds },
            retiredAt: null,
          },
          data: { retiredAt: now },
        });
        await tx.emailSyncCheckpoint.updateMany({
          where: {
            tenantId: actor.tenantId,
            connectorId: { in: connectorIds },
          },
          data: {
            credentialGeneration: { increment: 1 },
            connectorGeneration: { increment: 1 },
            leaseOwner: null,
            leaseToken: null,
            leaseEpoch: { increment: BigInt(1) },
            leaseExpiresAt: null,
          },
        });
      }
      const offboardingResult = {
        personalConnectors: disabled.count,
        revokedGrants: grants.count,
      };
      return offboardingResult;
    });
    await this.recordUserOffboardingAudit(actor, targetUserId, result);
    return result;
  }

  private async recordUserOffboardingAudit(
    actor: AuthUser,
    targetUserId: string,
    result: { personalConnectors: number; revokedGrants: number },
  ): Promise<void> {
    await this.audit.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'email.connector.user_offboarded',
      entityType: 'auth_user',
      entityId: targetUserId,
      entityLabel: null,
      detail: result,
    });
  }

  private async recordGrantAuditDurably(
    transaction: Prisma.TransactionClient,
    actor: AuthUser,
    connector: { id: string; canonicalEmail: string },
    grant: {
      userId: string | null;
      roleCode: string | null;
      canRead: boolean;
      canSend: boolean;
      canManage: boolean;
      isActive: boolean;
      version: number;
    },
  ) {
    return this.audit.recordEventDurably(
      {
        actorUserId: actor.id,
        actorLogin: actor.login,
        action: 'email.connector.grant_changed',
        entityType: 'email_connector',
        entityId: connector.id,
        entityLabel: connector.canonicalEmail,
        detail: {
          subjectType: grant.userId ? 'user' : 'role',
          subjectId: grant.userId ?? grant.roleCode,
          canRead: grant.canRead,
          canSend: grant.canSend,
          canManage: grant.canManage,
          isActive: grant.isActive,
          version: grant.version,
        },
      },
      randomUUID(),
      transaction,
    );
  }

  private async requireGrantSubject(
    transaction: Prisma.TransactionClient,
    tenantId: string,
    subject: { userId: string | null; roleCode: string | null },
  ): Promise<void> {
    const exists = subject.userId
      ? await transaction.authUser.findFirst({
          where: { tenantId, id: subject.userId, isActive: true },
          select: { id: true },
        })
      : await transaction.authRole.findFirst({
          where: { tenantId, code: subject.roleCode! },
          select: { code: true },
        });
    if (!exists) {
      throw new BadRequestException({
        code: 'EMAIL_CONNECTOR_GRANT_SUBJECT_INVALID',
        message: 'Grant user or role is not available',
      });
    }
  }

  private async requireCurrentActorAuthorization(
    transaction: Prisma.TransactionClient,
    actor: AuthUser,
  ): Promise<Set<PermissionCode>> {
    const actorLocked = await lockAuthUserActorFence(
      transaction,
      actor.tenantId,
      actor.id,
    );
    if (!actorLocked) throw actorAuthorizationChanged();

    const current = await transaction.authUser.findFirst({
      where: { tenantId: actor.tenantId, id: actor.id },
      select: {
        isActive: true,
        principalType: true,
        authorizationEpoch: true,
        rolesJson: true,
      },
    });
    if (!current?.isActive || current.principalType !== 'human') {
      throw actorAuthorizationChanged();
    }

    const requestAuth = this.requestContext?.get()?.auth;
    if (requestAuth?.actorUserId && requestAuth.actorUserId !== actor.id) {
      throw actorAuthorizationChanged();
    }
    const sessionActor = actor as Partial<SessionBoundAuthUser>;
    const expectedEpoch =
      requestAuth?.source === 'session'
        ? requestAuth.authorizationEpoch
        : Number.isInteger(sessionActor.authorizationEpoch)
          ? sessionActor.authorizationEpoch!
          : null;
    if (
      expectedEpoch !== null &&
      current.authorizationEpoch !== expectedEpoch
    ) {
      throw actorAuthorizationChanged();
    }

    const roleCodes = readStringArray(current.rolesJson);
    if (roleCodes.length === 0) return new Set<PermissionCode>();
    const roles = await transaction.authRole.findMany({
      where: { tenantId: actor.tenantId, code: { in: roleCodes } },
      select: { permissionsJson: true },
    });
    return new Set(
      roles.flatMap((role) => readStringArray(role.permissionsJson)),
    ) as Set<PermissionCode>;
  }

  private requireCurrentPermission(
    permissions: ReadonlySet<PermissionCode>,
    permission: PermissionCode,
  ): void {
    if (!permissions.has(permission)) {
      throw new ForbiddenException({
        code: 'EMAIL_CONNECTOR_PERMISSION_REQUIRED',
        permission,
        message: `Permission ${permission} is required`,
      });
    }
  }

  private requireConnectionManagement(
    actor: AuthUser,
    ownership: EmailConnectorOwnership,
  ): void {
    this.requirePermission(
      actor,
      ownership === EmailConnectorOwnership.PERSONAL
        ? 'email.connections.personal.manage'
        : 'email.connections.organization.manage',
    );
  }

  private requirePermission(actor: AuthUser, permission: PermissionCode): void {
    if (!actor.permissions.includes(permission)) {
      throw new ForbiddenException({
        code: 'EMAIL_CONNECTOR_PERMISSION_REQUIRED',
        permission,
        message: `Permission ${permission} is required`,
      });
    }
  }
}

function grantSubjectWhere(
  actor: AuthUser,
): Prisma.EmailConnectorGrantWhereInput[] {
  return [
    { userId: actor.id },
    ...(actor.roles.length > 0 ? [{ roleCode: { in: actor.roles } }] : []),
  ];
}

function normalizeGrantSubject(subject: EmailConnectorGrantInput['subject']): {
  userId: string | null;
  roleCode: string | null;
} {
  const userId =
    typeof subject.userId === 'string'
      ? normalizeIdentity(subject.userId, false)
      : null;
  const roleCode =
    typeof subject.roleCode === 'string'
      ? normalizeIdentity(subject.roleCode, false)
      : null;
  if ((userId === null) === (roleCode === null)) {
    throw new BadRequestException(
      'A grant must target exactly one user or role',
    );
  }
  return { userId, roleCode };
}

function normalizeEmail(value: string): string {
  const normalized = normalizeIdentity(value, true);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    throw new BadRequestException('A valid mailbox email is required');
  }
  return normalized;
}

function normalizeAlias(value: string): string {
  return normalizeIdentity(value, false);
}

function normalizeIdentity(value: string, lowerCase: boolean): string {
  if (typeof value !== 'string')
    throw new BadRequestException('Mailbox identity is required');
  const normalized = value.trim();
  if (
    !normalized ||
    normalized.length > 512 ||
    /[\u0000-\u001f\u007f]/.test(normalized)
  ) {
    throw new BadRequestException('Mailbox identity is invalid');
  }
  return lowerCase ? normalized.toLowerCase() : normalized;
}

function grantConflict(): ConflictException {
  return new ConflictException({
    code: 'EMAIL_CONNECTOR_GRANT_VERSION_CONFLICT',
    message: 'The mailbox grant changed; reload it before saving',
  });
}

function actorAuthorizationChanged(): ForbiddenException {
  return new ForbiddenException({
    code: 'EMAIL_CONNECTOR_ACTOR_AUTHORIZATION_CHANGED',
    message: 'The actor authorization changed; refresh and try again',
  });
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

function isUniqueConflict(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}
