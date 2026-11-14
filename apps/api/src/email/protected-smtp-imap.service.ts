import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  EmailConnectorHealth,
  EmailConnectorLifecycle,
  EmailConnectorOwnership,
  EmailConnectorProvider,
  EmailSmtpSecurityMode,
} from '@prisma/client';
import Imap from 'node-imap';
import { createTransport } from 'nodemailer';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { EmailConnectorAccessService } from './email-connector-access.service';
import { EmailCredentialVaultService } from './email-credential-vault.service';
import { readExternalEmailRestoreGeneration } from './email-installation-security.service';
import {
  MailServerNetworkPolicyError,
  MailServerNetworkPolicyService,
  canonicalizeMailServerHostname,
  type ApprovedMailServerEndpoint,
} from './mail-server-network-policy.service';
import {
  SMTP_IMAP_CREDENTIAL_PURPOSE,
  SMTP_IMAP_CREDENTIAL_TYPE,
  type SmtpImapCredentialBundle,
} from './smtp-imap-connector.adapter';

export const MAIL_SERVER_CONNECTION_PROBER = Symbol(
  'MAIL_SERVER_CONNECTION_PROBER',
);

const EMAIL_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u;
const PROBE_TIMEOUT_MS = 15_000;

export interface ProtectedSmtpImapConfig {
  connectorId?: string;
  ownership?: 'PERSONAL' | 'ORGANIZATION';
  smtpHost: string;
  smtpPort: number;
  smtpSecurityMode?: 'IMPLICIT_TLS' | 'STARTTLS_REQUIRED';
  smtpUser: string;
  smtpPass: string;
  imapHost: string;
  imapPort: number;
  imapSecurityMode?: 'IMPLICIT_TLS';
  /** Deprecated input accepted only when true; plaintext IMAP is rejected. */
  imapSsl?: boolean;
  imapUser: string;
  imapPass: string;
  fromName: string;
  fromEmail: string;
}

export interface MailServerProbeInput {
  endpoint: ApprovedMailServerEndpoint;
  username: string;
  password: string;
  securityMode: EmailSmtpSecurityMode;
}

export interface MailServerConnectionProber {
  probeSmtp(input: MailServerProbeInput): Promise<void>;
  probeImap(input: MailServerProbeInput): Promise<void>;
}

export interface ProtectedMailTestResult {
  ok: boolean;
  smtp: { ok: boolean; code?: string };
  imap: { ok: boolean; code?: string };
}

@Injectable()
export class DefaultMailServerConnectionProber implements MailServerConnectionProber {
  async probeSmtp(input: MailServerProbeInput): Promise<void> {
    const implicit = input.securityMode === EmailSmtpSecurityMode.IMPLICIT_TLS;
    const transport = createTransport({
      host: input.endpoint.pinnedAddress,
      port: input.endpoint.port,
      secure: implicit,
      requireTLS: !implicit,
      ignoreTLS: false,
      auth: { user: input.username, pass: input.password },
      connectionTimeout: PROBE_TIMEOUT_MS,
      greetingTimeout: PROBE_TIMEOUT_MS,
      socketTimeout: PROBE_TIMEOUT_MS,
      tls: {
        servername: input.endpoint.tlsServername,
        minVersion: 'TLSv1.2',
        rejectUnauthorized: true,
      },
    });
    try {
      await transport.verify();
    } catch {
      throw new MailServerProbeError('SMTP_CONNECTION_REJECTED');
    } finally {
      transport.close();
    }
  }

  probeImap(input: MailServerProbeInput): Promise<void> {
    if (input.securityMode !== EmailSmtpSecurityMode.IMPLICIT_TLS) {
      return Promise.reject(new MailServerProbeError('IMAP_TLS_REQUIRED'));
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const imap = new Imap({
        user: input.username,
        password: input.password,
        host: input.endpoint.pinnedAddress,
        port: input.endpoint.port,
        tls: true,
        autotls: 'never',
        tlsOptions: {
          servername: input.endpoint.tlsServername,
          minVersion: 'TLSv1.2',
          rejectUnauthorized: true,
        },
        connTimeout: PROBE_TIMEOUT_MS,
        authTimeout: PROBE_TIMEOUT_MS,
        socketTimeout: PROBE_TIMEOUT_MS,
      } as unknown as Imap.Config);
      const watchdog = setTimeout(
        () => finish(new MailServerProbeError('IMAP_CONNECTION_REJECTED')),
        PROBE_TIMEOUT_MS + 1_000,
      );
      const finish = (error?: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        try {
          imap.end();
        } catch {
          // Socket may already be gone.
        }
        if (error) reject(error);
        else resolve();
      };
      imap.once('error', () =>
        finish(new MailServerProbeError('IMAP_CONNECTION_REJECTED')),
      );
      imap.once('ready', () => {
        imap.openBox('INBOX', true, (error) => {
          if (error) {
            finish(new MailServerProbeError('IMAP_CONNECTION_REJECTED'));
            return;
          }
          finish();
        });
      });
      try {
        imap.connect();
      } catch {
        finish(new MailServerProbeError('IMAP_CONNECTION_REJECTED'));
      }
    });
  }
}

class MailServerProbeError extends Error {
  constructor(readonly code: string) {
    super('Mail server connection could not be verified');
    this.name = 'MailServerProbeError';
  }
}

@Injectable()
export class ProtectedSmtpImapService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly vault: EmailCredentialVaultService,
    private readonly connectorAccess: EmailConnectorAccessService,
    private readonly networkPolicy: MailServerNetworkPolicyService,
    private readonly audit: AuditService,
    @Inject(MAIL_SERVER_CONNECTION_PROBER)
    private readonly prober: MailServerConnectionProber,
  ) {}

  async testConnection(
    raw: ProtectedSmtpImapConfig,
  ): Promise<ProtectedMailTestResult> {
    requireSmtpImapEnabled();
    let config: NormalizedConfig;
    try {
      config = normalizeConfig(raw);
    } catch (error) {
      const code = stableConfigErrorCode(error);
      return {
        ok: false,
        smtp: { ok: false, code },
        imap: { ok: false, code },
      };
    }
    const [smtp, imap] = await Promise.all([
      this.probeOne('smtp', config),
      this.probeOne('imap', config),
    ]);
    return { ok: smtp.ok && imap.ok, smtp, imap };
  }

  async configureConnection(
    raw: ProtectedSmtpImapConfig,
    tenantId: string,
    actor: AuthUser,
  ): Promise<{ connectorId: string }> {
    requireSmtpImapEnabled();
    assertActorTenant(actor, tenantId);
    const config = normalizeConfig(raw);
    requireOwnershipPermission(actor, config.ownership);
    const existing = await this.resolveExistingConnector(
      tenantId,
      actor,
      config,
    );
    if (existing && existing.provider !== EmailConnectorProvider.SMTP_IMAP) {
      throw new NotFoundException('Email connector not found');
    }
    if (existing && existing.ownership !== config.ownership) {
      throw new ConflictException({
        code: 'SMTP_IMAP_OWNERSHIP_IMMUTABLE',
        message: 'Mailbox ownership cannot be changed during reconfiguration',
      });
    }
    if (
      existing &&
      existing.canonicalEmail.trim().toLowerCase() !== config.fromEmail
    ) {
      throw new ConflictException({
        code: 'SMTP_IMAP_MAILBOX_IDENTITY_IMMUTABLE',
        message:
          'The existing mailbox identity cannot be changed during reconfiguration',
      });
    }
    if (
      existing &&
      !isLegacySmtpImapPlaceholder(existing) &&
      (existing.providerTenantId !== endpointIdentity(config) ||
        existing.providerSubject !== config.imapUser ||
        existing.providerMailboxId !== config.fromEmail)
    ) {
      throw new ConflictException({
        code: 'SMTP_IMAP_NATIVE_IDENTITY_IMMUTABLE',
        message:
          'A different server or authenticated mailbox requires a new connector',
      });
    }
    const [smtp, imap] = await Promise.all([
      this.probeOne('smtp', config),
      this.probeOne('imap', config),
    ]);
    const verdict: ProtectedMailTestResult = {
      ok: smtp.ok && imap.ok,
      smtp,
      imap,
    };
    if (!verdict.ok) {
      throw new BadRequestException({
        code: 'SMTP_IMAP_VERIFICATION_FAILED',
        message: 'SMTP and IMAP must both verify before activation',
        smtp: verdict.smtp,
        imap: verdict.imap,
      });
    }

    const staged = existing
      ? await this.stageExisting(existing, config, actor)
      : await this.stageNew(tenantId, config, actor);
    const credential: SmtpImapCredentialBundle = {
      version: 1,
      smtpPassword: config.smtpPass,
      imapPassword: config.imapPass,
    };
    await this.vault.writeCredential({
      tenantId,
      connectorId: staged.id,
      credentialType: SMTP_IMAP_CREDENTIAL_TYPE,
      purpose: SMTP_IMAP_CREDENTIAL_PURPOSE,
      expectedConnectorGeneration: staged.credentialGeneration,
      expectedRestoreGeneration: staged.restoreGeneration,
      value: credential,
    });
    const activated = await this.prisma.emailConnector.updateMany({
      where: {
        tenantId,
        id: staged.id,
        provider: EmailConnectorProvider.SMTP_IMAP,
        lifecycle: EmailConnectorLifecycle.STAGED,
        credentialGeneration: staged.credentialGeneration + 1,
        lifecycleGeneration: staged.lifecycleGeneration,
        restoreGeneration: staged.restoreGeneration,
      },
      data: {
        lifecycle: EmailConnectorLifecycle.ACTIVE,
        ...(existing ? {} : { inboundCutoffAt: new Date() }),
        readHealth: EmailConnectorHealth.HEALTHY,
        sendHealth: EmailConnectorHealth.HEALTHY,
        readHealthCode: null,
        sendHealthCode: null,
        disconnectedAt: null,
      },
    });
    if (activated.count !== 1) {
      throw new ConflictException({
        code: 'SMTP_IMAP_ACTIVATION_CONFLICT',
        message: 'Mailbox configuration changed; reconnect before retrying',
      });
    }
    await this.audit.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'email.connector.smtp_imap_configured',
      entityType: 'email_connector',
      entityId: staged.id,
      entityLabel: config.fromEmail,
      detail: {
        ownership: config.ownership,
        smtpHost: config.smtpHost,
        smtpPort: config.smtpPort,
        smtpSecurityMode: config.smtpSecurityMode,
        imapHost: config.imapHost,
        imapPort: config.imapPort,
        imapSecurityMode: config.imapSecurityMode,
      },
    });
    return { connectorId: staged.id };
  }

  async getConnection(tenantId: string, actor: AuthUser, connectorId?: string) {
    assertActorTenant(actor, tenantId);
    const connector = connectorId
      ? await this.connectorAccess.requireConnectorCapability(
          actor,
          connectorId,
          'manage',
        )
      : await this.prisma.emailConnector.findFirst({
          where: {
            tenantId,
            provider: EmailConnectorProvider.SMTP_IMAP,
            ownership: EmailConnectorOwnership.PERSONAL,
            personalOwnerUserId: actor.id,
          },
          include: { smtpImapProfile: true, grants: true },
          orderBy: { createdAt: 'desc' },
        });
    if (!connector || connector.provider !== EmailConnectorProvider.SMTP_IMAP) {
      return null;
    }
    const profile = await this.prisma.emailSmtpImapProfile.findFirst({
      where: { tenantId, connectorId: connector.id },
    });
    if (!profile) return null;
    return {
      connectorId: connector.id,
      ownership: connector.ownership,
      lifecycle: connector.lifecycle,
      smtpHost: profile.smtpHost,
      smtpPort: profile.smtpPort,
      smtpSecurityMode: profile.smtpSecurityMode,
      smtpUser: profile.smtpUser,
      smtpPass: '***',
      imapHost: profile.imapHost,
      imapPort: profile.imapPort,
      imapSecurityMode: profile.imapSecurityMode,
      imapSsl: true,
      imapUser: profile.imapUser,
      imapPass: '***',
      fromName: profile.fromName,
      fromEmail: profile.fromEmail,
      isActive: connector.lifecycle === EmailConnectorLifecycle.ACTIVE,
      lastImapOkAt: profile.lastReadOkAt?.toISOString() ?? null,
      lastImapErrorAt: profile.lastReadErrorAt?.toISOString() ?? null,
      lastImapError: profile.lastReadErrorCode,
      consecutiveImapErrors: profile.consecutiveReadErrors,
      imapPollPaused: profile.readPollPaused,
      state: smtpImapHealthState(
        profile.lastReadOkAt,
        profile.lastReadErrorAt,
        profile.readPollPaused,
      ),
    };
  }

  async disconnect(
    tenantId: string,
    actor: AuthUser,
    connectorId: string,
  ): Promise<{ disconnected: boolean }> {
    assertActorTenant(actor, tenantId);
    const connector = await this.connectorAccess.requireConnectorCapability(
      actor,
      connectorId,
      'manage',
    );
    if (connector.provider !== EmailConnectorProvider.SMTP_IMAP) {
      throw new NotFoundException('Email connector not found');
    }
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      const disconnected = await tx.emailConnector.updateMany({
        where: {
          tenantId,
          id: connector.id,
          provider: EmailConnectorProvider.SMTP_IMAP,
          credentialGeneration: connector.credentialGeneration,
          lifecycleGeneration: connector.lifecycleGeneration,
          restoreGeneration: connector.restoreGeneration,
          lifecycle: { not: EmailConnectorLifecycle.DISCONNECTED },
        },
        data: {
          lifecycle: EmailConnectorLifecycle.DISCONNECTED,
          readHealth: EmailConnectorHealth.BLOCKED,
          sendHealth: EmailConnectorHealth.BLOCKED,
          readHealthCode: 'SMTP_IMAP_DISCONNECTED',
          sendHealthCode: 'SMTP_IMAP_DISCONNECTED',
          disconnectedAt: now,
          credentialGeneration: { increment: 1 },
          lifecycleGeneration: { increment: 1 },
        },
      });
      if (disconnected.count !== 1) return { disconnected: false };
      await tx.emailConnectorCredential.deleteMany({
        where: { tenantId, connectorId: connector.id },
      });
      await tx.emailSyncCheckpoint.updateMany({
        where: { tenantId, connectorId: connector.id },
        data: {
          leaseOwner: null,
          leaseToken: null,
          leaseExpiresAt: null,
          leaseEpoch: { increment: BigInt(1) },
        },
      });
      return { disconnected: true };
    });
    if (result.disconnected) {
      await this.audit.recordEvent({
        actorUserId: actor.id,
        actorLogin: actor.login,
        action: 'email.connector.smtp_imap_disconnected',
        entityType: 'email_connector',
        entityId: connector.id,
        entityLabel: connector.canonicalEmail,
        detail: { ownership: connector.ownership },
      });
    }
    return result;
  }

  private async probeOne(
    side: 'smtp' | 'imap',
    config: NormalizedConfig,
  ): Promise<{ ok: boolean; code?: string }> {
    try {
      if (side === 'smtp') {
        const endpoint = await this.networkPolicy.resolveForConnection({
          hostname: config.smtpHost,
          port: config.smtpPort,
          purpose:
            config.smtpSecurityMode === EmailSmtpSecurityMode.IMPLICIT_TLS
              ? 'smtp_implicit_tls'
              : 'smtp_starttls',
        });
        await this.prober.probeSmtp({
          endpoint,
          username: config.smtpUser,
          password: config.smtpPass,
          securityMode: config.smtpSecurityMode,
        });
      } else {
        const endpoint = await this.networkPolicy.resolveForConnection({
          hostname: config.imapHost,
          port: config.imapPort,
          purpose: 'imap_implicit_tls',
        });
        await this.prober.probeImap({
          endpoint,
          username: config.imapUser,
          password: config.imapPass,
          securityMode: EmailSmtpSecurityMode.IMPLICIT_TLS,
        });
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, code: stableProbeErrorCode(side, error) };
    }
  }

  private async resolveExistingConnector(
    tenantId: string,
    actor: AuthUser,
    config: NormalizedConfig,
  ): Promise<Awaited<
    ReturnType<EmailConnectorAccessService['requireConnectorCapability']>
  > | null> {
    let connectorId = config.connectorId;
    if (!connectorId && config.ownership === EmailConnectorOwnership.PERSONAL) {
      const personal = await this.prisma.emailConnector.findFirst({
        where: {
          tenantId,
          provider: EmailConnectorProvider.SMTP_IMAP,
          ownership: EmailConnectorOwnership.PERSONAL,
          personalOwnerUserId: actor.id,
        },
        select: { id: true },
        orderBy: { createdAt: 'desc' },
      });
      connectorId = personal?.id;
    }
    return connectorId
      ? this.connectorAccess.requireConnectorCapability(
          actor,
          connectorId,
          'manage',
        )
      : null;
  }

  private stageNew(
    tenantId: string,
    config: NormalizedConfig,
    actor: AuthUser,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const connector = await tx.emailConnector.create({
        data: {
          tenantId,
          provider: EmailConnectorProvider.SMTP_IMAP,
          providerTenantId: endpointIdentity(config),
          providerSubject: config.imapUser,
          providerMailboxId: config.fromEmail,
          canonicalEmail: config.fromEmail,
          verifiedAliases: [config.fromEmail],
          ownership: config.ownership,
          personalOwnerUserId:
            config.ownership === EmailConnectorOwnership.PERSONAL
              ? actor.id
              : null,
          authorizedByUserId: actor.id,
          authorizedByLogin: actor.login,
          lifecycle: EmailConnectorLifecycle.STAGED,
          readHealth: EmailConnectorHealth.BLOCKED,
          sendHealth: EmailConnectorHealth.BLOCKED,
          readHealthCode: 'SMTP_IMAP_ACTIVATION_PENDING',
          sendHealthCode: 'SMTP_IMAP_ACTIVATION_PENDING',
          restoreGeneration: readExternalEmailRestoreGeneration(),
        },
      });
      await tx.emailSmtpImapProfile.create({
        data: profileData(tenantId, connector.id, config),
      });
      if (config.ownership === EmailConnectorOwnership.ORGANIZATION) {
        await tx.emailConnectorGrant.create({
          data: {
            tenantId,
            connectorId: connector.id,
            userId: actor.id,
            canRead: true,
            canSend: true,
            canManage: true,
            grantedByUserId: actor.id,
          },
        });
      }
      return connector;
    });
  }

  private async stageExisting(
    connector: Awaited<
      ReturnType<EmailConnectorAccessService['requireConnectorCapability']>
    >,
    config: NormalizedConfig,
    actor: AuthUser,
  ) {
    const legacyPlaceholder = isLegacySmtpImapPlaceholder(connector);
    return this.prisma.$transaction(async (tx) => {
      const staged = await tx.emailConnector.updateMany({
        where: {
          tenantId: connector.tenantId,
          id: connector.id,
          provider: EmailConnectorProvider.SMTP_IMAP,
          credentialGeneration: connector.credentialGeneration,
          lifecycleGeneration: connector.lifecycleGeneration,
          restoreGeneration: connector.restoreGeneration,
        },
        data: {
          ...(legacyPlaceholder
            ? {
                providerTenantId: endpointIdentity(config),
                providerSubject: config.imapUser,
                providerMailboxId: config.fromEmail,
              }
            : {}),
          canonicalEmail: config.fromEmail,
          verifiedAliases: [config.fromEmail],
          authorizedByUserId: actor.id,
          authorizedByLogin: actor.login,
          lifecycle: EmailConnectorLifecycle.STAGED,
          readHealth: EmailConnectorHealth.BLOCKED,
          sendHealth: EmailConnectorHealth.BLOCKED,
          readHealthCode: 'SMTP_IMAP_ACTIVATION_PENDING',
          sendHealthCode: 'SMTP_IMAP_ACTIVATION_PENDING',
          lifecycleGeneration: { increment: 1 },
        },
      });
      if (staged.count !== 1) {
        throw new ConflictException({
          code: 'SMTP_IMAP_RECONFIGURE_CONFLICT',
          message: 'Mailbox configuration changed; reconnect before retrying',
        });
      }
      await tx.emailSmtpImapProfile.upsert({
        where: {
          tenantId_connectorId: {
            tenantId: connector.tenantId,
            connectorId: connector.id,
          },
        },
        create: profileData(connector.tenantId, connector.id, config),
        update: {
          ...profileData(connector.tenantId, connector.id, config),
          consecutiveReadErrors: 0,
          readPollPaused: false,
          lastReadErrorCode: null,
          lastVerifiedAt: new Date(),
        },
      });
      return {
        ...connector,
        lifecycleGeneration: connector.lifecycleGeneration + 1,
      };
    });
  }
}

interface NormalizedConfig {
  connectorId?: string;
  ownership: EmailConnectorOwnership;
  smtpHost: string;
  smtpPort: number;
  smtpSecurityMode: EmailSmtpSecurityMode;
  smtpUser: string;
  smtpPass: string;
  imapHost: string;
  imapPort: number;
  imapSecurityMode: EmailSmtpSecurityMode;
  imapUser: string;
  imapPass: string;
  fromName: string;
  fromEmail: string;
}

function requireSmtpImapEnabled(): void {
  if (process.env.EMAIL_SMTP_IMAP_ENABLED === 'true') return;
  throw new ServiceUnavailableException({
    code: 'EMAIL_SMTP_IMAP_PROVIDER_NOT_CONFIGURED',
    message: 'SMTP/IMAP is not enabled for this installation',
  });
}

function normalizeConfig(raw: ProtectedSmtpImapConfig): NormalizedConfig {
  if (!raw || typeof raw !== 'object') throw new Error('CONFIG_INVALID');
  const ownership = raw.ownership
    ? EmailConnectorOwnership[raw.ownership]
    : EmailConnectorOwnership.PERSONAL;
  if (!ownership) throw new Error('OWNERSHIP_INVALID');
  const smtpSecurityMode = raw.smtpSecurityMode
    ? EmailSmtpSecurityMode[raw.smtpSecurityMode]
    : raw.smtpPort === 465
      ? EmailSmtpSecurityMode.IMPLICIT_TLS
      : EmailSmtpSecurityMode.STARTTLS_REQUIRED;
  if (!smtpSecurityMode) throw new Error('SMTP_SECURITY_INVALID');
  if (
    raw.imapSsl === false ||
    (raw.imapSecurityMode && raw.imapSecurityMode !== 'IMPLICIT_TLS')
  ) {
    throw new Error('IMAP_TLS_REQUIRED');
  }
  const smtpHost = canonicalHostname(raw.smtpHost, 'SMTP_HOST_INVALID');
  const imapHost = canonicalHostname(raw.imapHost, 'IMAP_HOST_INVALID');
  const smtpUser = boundedText(
    raw.smtpUser,
    512,
    'SMTP_USER_INVALID',
  ).toLowerCase();
  const imapUser = boundedText(
    raw.imapUser,
    512,
    'IMAP_USER_INVALID',
  ).toLowerCase();
  const smtpPass = password(raw.smtpPass, 'SMTP_PASSWORD_INVALID');
  const imapPass = password(raw.imapPass, 'IMAP_PASSWORD_INVALID');
  const fromEmail = raw.fromEmail?.trim().toLowerCase();
  if (!fromEmail || !EMAIL_PATTERN.test(fromEmail) || fromEmail.length > 320) {
    throw new Error('FROM_EMAIL_INVALID');
  }
  for (const login of [smtpUser, imapUser]) {
    if (!EMAIL_PATTERN.test(login) || login !== fromEmail) {
      throw new Error('FROM_EMAIL_MISMATCH');
    }
  }
  return {
    ...(raw.connectorId
      ? {
          connectorId: boundedText(raw.connectorId, 64, 'CONNECTOR_ID_INVALID'),
        }
      : {}),
    ownership,
    smtpHost,
    smtpPort: port(raw.smtpPort, 'SMTP_PORT_INVALID'),
    smtpSecurityMode,
    smtpUser,
    smtpPass,
    imapHost,
    imapPort: port(raw.imapPort, 'IMAP_PORT_INVALID'),
    imapSecurityMode: EmailSmtpSecurityMode.IMPLICIT_TLS,
    imapUser,
    imapPass,
    fromName: boundedOptionalText(raw.fromName, 512, 'FROM_NAME_INVALID'),
    fromEmail,
  };
}

function profileData(
  tenantId: string,
  connectorId: string,
  config: NormalizedConfig,
) {
  return {
    tenantId,
    connectorId,
    provider: EmailConnectorProvider.SMTP_IMAP,
    smtpHost: config.smtpHost,
    smtpPort: config.smtpPort,
    smtpSecurityMode: config.smtpSecurityMode,
    smtpUser: config.smtpUser,
    imapHost: config.imapHost,
    imapPort: config.imapPort,
    imapSecurityMode: config.imapSecurityMode,
    imapUser: config.imapUser,
    fromName: config.fromName,
    fromEmail: config.fromEmail,
    lastVerifiedAt: new Date(),
  };
}

function endpointIdentity(config: NormalizedConfig): string {
  return `smtp:${config.smtpHost}:${config.smtpPort}|imap:${config.imapHost}:${config.imapPort}`;
}

function isLegacySmtpImapPlaceholder(connector: {
  providerTenantId: string;
  providerMailboxId: string;
}): boolean {
  return (
    connector.providerTenantId === 'legacy' &&
    connector.providerMailboxId.startsWith('legacy:smtp_imap:')
  );
}

function canonicalHostname(value: unknown, code: string): string {
  try {
    return canonicalizeMailServerHostname(value);
  } catch {
    throw new Error(code);
  }
}

function smtpImapHealthState(
  okAt: Date | null,
  errorAt: Date | null,
  paused: boolean,
): 'untested' | 'ok' | 'imap-failing' | 'paused' {
  if (paused) return 'paused';
  if (!okAt && !errorAt) return 'untested';
  if (okAt && (!errorAt || okAt >= errorAt)) return 'ok';
  return 'imap-failing';
}

function stableProbeErrorCode(side: 'smtp' | 'imap', error: unknown): string {
  if (error instanceof MailServerNetworkPolicyError) return error.code;
  if (error instanceof MailServerProbeError) return error.code;
  return side === 'smtp'
    ? 'SMTP_CONNECTION_REJECTED'
    : 'IMAP_CONNECTION_REJECTED';
}

function stableConfigErrorCode(error: unknown): string {
  return error instanceof Error && /^[A-Z0-9_]{3,128}$/u.test(error.message)
    ? error.message
    : 'SMTP_IMAP_CONFIG_INVALID';
}

function assertActorTenant(actor: AuthUser, tenantId: string): void {
  if (actor.tenantId !== tenantId) {
    throw new ForbiddenException('Actor tenant does not match active tenant');
  }
}

function requireOwnershipPermission(
  actor: AuthUser,
  ownership: EmailConnectorOwnership,
): void {
  const permission =
    ownership === EmailConnectorOwnership.PERSONAL
      ? 'email.connections.personal.manage'
      : 'email.connections.organization.manage';
  if (!actor.permissions.includes(permission)) {
    throw new ForbiddenException({
      code: 'SMTP_IMAP_PERMISSION_REQUIRED',
      permission,
      message: 'Mailbox connection permission is required',
    });
  }
}

function boundedText(value: unknown, max: number, code: string): string {
  if (typeof value !== 'string') throw new Error(code);
  const normalized = value.trim();
  if (!normalized || normalized.length > max || hasControl(normalized)) {
    throw new Error(code);
  }
  return normalized;
}

function boundedOptionalText(
  value: unknown,
  max: number,
  code: string,
): string {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || value.length > max || hasControl(value)) {
    throw new Error(code);
  }
  return value.trim();
}

function password(value: unknown, code: string): string {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 4096 ||
    value.includes('\0')
  ) {
    throw new Error(code);
  }
  return value;
}

function port(value: unknown, code: string): number {
  if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > 65535) {
    throw new Error(code);
  }
  return Number(value);
}

function hasControl(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code <= 31 || code === 127;
  });
}
