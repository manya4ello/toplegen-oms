import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  EmailConnectorHealth,
  EmailConnectorLifecycle,
  EmailConnectorOwnership,
  EmailConnectorProvider,
  type EmailConnector,
  type EmailConnectorGrant,
  type EmailSmtpImapProfile,
} from '@prisma/client';
import { createHash } from 'node:crypto';
import { createTransport } from 'nodemailer';
import {
  ALL_PERMISSION_CODES,
  type AuthUser,
  type PermissionCode,
  isHumanPrincipal,
  normalizePrincipalType,
} from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { PrismaService } from '../database/prisma.service';
import { EmailConnectorAccessService } from './email-connector-access.service';
import { EmailCredentialVaultService } from './email-credential-vault.service';
import { MailServerNetworkPolicyService } from './mail-server-network-policy.service';
import {
  SMTP_IMAP_CREDENTIAL_PURPOSE,
  SMTP_IMAP_CREDENTIAL_TYPE,
  type SmtpImapCredentialBundle,
} from './smtp-imap-connector.adapter';
import { GmailAdapter } from './gmail.adapter';
import {
  OutboundEmailGatewayError,
  type OutboundEmailIdentity,
  type OutboundEmailLookupResult,
  type OutboundEmailProvider,
  type OutboundEmailSendCommand,
  type OutboundEmailSendEvidence,
} from './outbound-email.types';

const IDENTITY_PATTERN =
  /^(gmail|google|microsoft|smtp):([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;
const EMAIL_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const MICROSOFT_TENANT_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MESSAGE_ID_PATTERN = /^<[^<>\r\n@\s]+@[^<>\r\n@\s]+>$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const MAX_RECIPIENT_LENGTH = 320;
const MAX_SUBJECT_LENGTH = 300;
const MAX_BODY_LENGTH = 200_000;
const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 50 * 1024 * 1024;
const MICROSOFT_SENT_SETTLEMENT_DELAYS_MS = [500, 1_500] as const;

type GoogleConnectorWithGrants = EmailConnector & {
  grants: EmailConnectorGrant[];
};

type RegistryConnectorWithGrants = EmailConnector & {
  grants: EmailConnectorGrant[];
  smtpImapProfile?: EmailSmtpImapProfile | null;
};

interface GoogleConnectorIdentityRecord {
  provider: 'google';
  identity: OutboundEmailIdentity;
  tenantId: string;
  connectorId: string;
  providerTenantId: string;
  providerSubject: string;
  providerMailboxId: string;
  credentialGeneration: number;
  lifecycleGeneration: number;
  restoreGeneration: bigint;
}

interface MicrosoftConnectorIdentityRecord {
  provider: 'microsoft';
  identity: OutboundEmailIdentity;
  ownership: EmailConnectorOwnership;
  tenantId: string;
  connectorId: string;
  providerTenantId: string;
  providerSubject: string;
  providerMailboxId: string;
  credentialGeneration: number;
  lifecycleGeneration: number;
  restoreGeneration: bigint;
}

interface SmtpConnectorIdentityRecord {
  provider: 'smtp';
  source: 'registry';
  identity: OutboundEmailIdentity;
  tenantId: string;
  connectorId: string;
  credentialGeneration: number;
  lifecycleGeneration: number;
  restoreGeneration: bigint;
  profile: EmailSmtpImapProfile;
}

type ResolvedIdentityRecord =
  | GoogleConnectorIdentityRecord
  | MicrosoftConnectorIdentityRecord
  | SmtpConnectorIdentityRecord;

interface MicrosoftGraphOutboundClientOptions {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  wait?: (milliseconds: number) => Promise<void>;
}

interface MicrosoftGraphTokenResult {
  accessToken: string;
  replacementRefreshToken: string | null;
}

export class MicrosoftGraphProviderError extends Error {
  constructor(
    readonly status: number,
    readonly providerCode: string,
    readonly retryAfter: string | null,
  ) {
    super(`Microsoft Graph request failed (${status} ${providerCode})`);
    this.name = 'MicrosoftGraphProviderError';
  }
}

/**
 * Stateless, connector-scoped Graph transport. It deliberately retries only
 * idempotent Sent Items lookup; sendMail is submitted exactly once.
 */
export class MicrosoftGraphOutboundClient {
  private readonly wait: (milliseconds: number) => Promise<void>;

  constructor(private readonly options: MicrosoftGraphOutboundClientOptions) {
    this.wait = options.wait ?? defaultWait;
  }

  async refreshAccessToken(): Promise<MicrosoftGraphTokenResult> {
    const body = new URLSearchParams({
      client_id: this.options.clientId,
      client_secret: this.options.clientSecret,
      grant_type: 'refresh_token',
      refresh_token: this.options.refreshToken,
    });
    const response = await fetch(
      `https://login.microsoftonline.com/${encodeURIComponent(this.options.tenantId)}/oauth2/v2.0/token`,
      {
        method: 'POST',
        redirect: 'error',
        headers: {
          accept: 'application/json',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body,
        signal: AbortSignal.timeout(15_000),
      },
    );
    const payload = await readBoundedJson(response);
    if (!response.ok) throw graphProviderError(response, payload);
    const accessToken = stringField(payload, 'access_token');
    if (!accessToken) {
      throw new MicrosoftGraphProviderError(
        response.status,
        'invalid_token_response',
        null,
      );
    }
    const candidateRefreshToken = stringField(payload, 'refresh_token');
    if (!candidateRefreshToken) {
      throw new MicrosoftGraphProviderError(
        response.status,
        'invalid_token_response',
        null,
      );
    }
    return {
      accessToken,
      replacementRefreshToken:
        candidateRefreshToken &&
        candidateRefreshToken !== this.options.refreshToken
          ? candidateRefreshToken
          : null,
    };
  }

  async sendMail(
    accessToken: string,
    targetMailboxId: string,
    mimeBase64: string,
  ): Promise<{ messageId: null }> {
    const response = await fetch(graphSendMailUrl(targetMailboxId), {
      method: 'POST',
      redirect: 'error',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${accessToken}`,
        'content-type': 'text/plain',
      },
      body: mimeBase64,
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status !== 202) {
      throw graphProviderError(response, await readBoundedJson(response));
    }
    return { messageId: null };
  }

  async findSentByMessageId(
    accessToken: string,
    targetMailboxId: string,
    rfcMessageId: string,
  ): Promise<{ messageId: string } | null> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await fetch(
        graphSentLookupUrl(targetMailboxId, rfcMessageId),
        {
          method: 'GET',
          redirect: 'error',
          headers: {
            accept: 'application/json',
            authorization: `Bearer ${accessToken}`,
          },
          signal: AbortSignal.timeout(15_000),
        },
      );
      const payload = await readBoundedJson(response);
      if (response.ok) {
        const result = graphLookupResult(payload);
        if (result) return result;
        const settlementDelay = MICROSOFT_SENT_SETTLEMENT_DELAYS_MS[attempt];
        if (settlementDelay === undefined) return null;
        await this.wait(settlementDelay);
        continue;
      }
      const error = graphProviderError(response, payload);
      const delay = boundedRetryAfter(error.retryAfter);
      if (error.status !== 429 || delay === null || attempt === 2) throw error;
      await this.wait(delay);
    }
    return null;
  }
}

@Injectable()
export class OutboundEmailGatewayService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly connectorAccess: EmailConnectorAccessService,
    private readonly credentialVault: EmailCredentialVaultService,
    @Optional()
    private readonly mailNetworkPolicy?: MailServerNetworkPolicyService,
    @Optional()
    private readonly requestContext?: RequestContextService,
  ) {}

  async listIdentities(actor: AuthUser): Promise<OutboundEmailIdentity[]> {
    const tenantId = this.assertActorTenant(actor);
    this.assertDatabase();
    const registryConnectorRows =
      !isHumanPrincipal(actor.principalType)
        ? []
        : await this.prisma.emailConnector.findMany({
            where: {
              tenantId,
              provider: {
                in: [
                  EmailConnectorProvider.GOOGLE,
                  EmailConnectorProvider.MICROSOFT,
                  EmailConnectorProvider.SMTP_IMAP,
                ],
              },
            },
            include: { grants: true, smtpImapProfile: true },
            orderBy: { createdAt: 'asc' },
          });

    const registryIdentities = (
      registryConnectorRows as RegistryConnectorWithGrants[]
    ).flatMap((connector) => {
      try {
        this.connectorAccess.assertConnectorCapability(
          actor,
          connector,
          'send',
          true,
        );
        return [
          connector.provider === EmailConnectorProvider.GOOGLE
            ? buildGoogleConnectorIdentity(
                connector,
                actor,
                this.authorizationPrincipalVersion(actor),
                this.googleConnectorReadinessReason(),
              )
            : connector.provider === EmailConnectorProvider.MICROSOFT
              ? buildMicrosoftConnectorIdentity(
                  connector,
                  actor,
                  this.authorizationPrincipalVersion(actor),
                  this.microsoftConnectorReadinessReason(connector),
                )
              : buildSmtpConnectorIdentity(
                  connector,
                  actor,
                  this.authorizationPrincipalVersion(actor),
                  this.smtpConnectorReadinessReason(connector),
                ),
        ];
      } catch (error) {
        if (
          error instanceof ForbiddenException ||
          error instanceof NotFoundException
        ) {
          return [];
        }
        throw error;
      }
    });

    // The forward-only U25 boundary advertises only registry identities.
    // Historical rows remain preserved for evidence and immutable alias
    // lookup, but no runtime path may read their credential columns.
    return registryIdentities;
  }

  async resolveIdentity(
    identityId: string,
    actor: AuthUser,
  ): Promise<OutboundEmailIdentity> {
    return (await this.loadIdentity(identityId, actor)).identity;
  }

  async send(
    command: OutboundEmailSendCommand,
    actor: AuthUser,
  ): Promise<OutboundEmailSendEvidence> {
    this.assertSendCommand(command);
    let currentActor = await this.revalidateActorAuthorization(actor);
    const resolved = await this.loadIdentity(command.identityId, currentActor);
    this.assertExpectedIdentity(command.expectedIdentity, resolved.identity);

    if (resolved.provider === 'google') {
      const refreshToken = await this.readGoogleRefreshCredential(resolved);
      currentActor = await this.reauthorizeCommand(command, currentActor);
      const adapter = this.googleConnectorAdapter(refreshToken);
      await this.refreshGoogleConnectorBeforeSubmission(adapter);
      currentActor = await this.reauthorizeCommand(command, currentActor);
      await this.reauthorizeGoogleConnector(resolved, currentActor);
      try {
        const result = await adapter.sendEmail(
          command.to,
          command.subject,
          command.bodyHtml ?? htmlFromText(command.bodyText),
          {
            bodyText: command.bodyText,
            messageId: command.rfcMessageId,
            attachments: command.attachments?.map((attachment) => ({
              filename: attachment.fileName,
              contentBase64: Buffer.from(attachment.content).toString('base64'),
              mimeType: attachment.mimeType,
            })),
          },
        );
        await this.markGoogleSendHealth(
          resolved,
          EmailConnectorHealth.HEALTHY,
          null,
        );
        return this.evidence(
          resolved,
          command.rfcMessageId,
          result.messageId || null,
        );
      } catch (error) {
        try {
          await this.markGoogleSendHealth(
            resolved,
            EmailConnectorHealth.DEGRADED,
            'GMAIL_SEND_OUTCOME_UNKNOWN',
          );
        } catch {
          // Preserve the ambiguous provider outcome.
        }
        // Once Gmail submission starts, an exception is ambiguous. The owning
        // workflow must use evidence lookup and must never blindly resend.
        throw unknownSubmissionError('GMAIL_SEND_OUTCOME_UNKNOWN', error);
      }
    }

    if (resolved.provider === 'microsoft') {
      const refreshToken = await this.readMicrosoftRefreshCredential(resolved);
      currentActor = await this.reauthorizeCommand(command, currentActor);
      const client = this.microsoftConnectorClient(resolved, refreshToken);
      const accessToken = await this.refreshMicrosoftBeforeSubmission(
        resolved,
        client,
      );
      currentActor = await this.revalidateActorAuthorization(currentActor);
      await this.reauthorizeMicrosoftConnector(resolved, currentActor);
      const mimeBase64 = graphMimeMessage(resolved.identity, command);
      let result: { messageId: null };
      try {
        result = await client.sendMail(
          accessToken,
          resolved.providerMailboxId,
          mimeBase64,
        );
      } catch (error) {
        return await this.handleMicrosoftSendFailure(resolved, error);
      }
      await this.markMicrosoftSendHealth(
        resolved,
        EmailConnectorHealth.HEALTHY,
        null,
      );
      return this.evidence(resolved, command.rfcMessageId, result.messageId);
    }

    const transporter = await this.protectedSmtpTransport(
      resolved,
      await this.reauthorizeCommand(command, currentActor),
    );
    try {
      await this.reauthorizeCommand(command, currentActor);
      const result = await transporter.sendMail({
        from: resolved.identity.displayName
          ? `"${escapeHeaderName(resolved.identity.displayName)}" <${resolved.identity.fromEmail}>`
          : resolved.identity.fromEmail,
        to: command.to,
        subject: command.subject,
        text: command.bodyText,
        ...(command.bodyHtml ? { html: command.bodyHtml } : {}),
        ...(command.attachments?.length
          ? {
              attachments: command.attachments.map((attachment) => ({
                filename: attachment.fileName,
                content: Buffer.from(attachment.content),
                contentType: attachment.mimeType,
              })),
            }
          : {}),
        messageId: command.rfcMessageId,
      });
      await this.markSmtpSendHealth(
        resolved,
        EmailConnectorHealth.HEALTHY,
        null,
      );
      return this.evidence(
        resolved,
        command.rfcMessageId,
        result.messageId || null,
      );
    } catch {
      try {
        await this.markSmtpSendHealth(
          resolved,
          EmailConnectorHealth.DEGRADED,
          'SMTP_SEND_OUTCOME_UNKNOWN',
        );
      } catch {
        // Preserve the ambiguous provider outcome.
      }
      // SMTP does not provide an authoritative query API here. Any exception
      // after sendMail starts is conservatively ambiguous and must not trigger
      // an automatic resend.
      throw new OutboundEmailGatewayError(
        'outcome_unknown',
        'SMTP_SEND_OUTCOME_UNKNOWN',
        'SMTP submission outcome is unknown; do not retry automatically',
      );
    }
  }

  async findSentByMessageId(
    identityId: string,
    rfcMessageId: string,
    actor: AuthUser,
  ): Promise<OutboundEmailLookupResult> {
    this.assertMessageId(rfcMessageId);
    const resolved = await this.loadIdentity(identityId, actor);
    if (resolved.provider === 'smtp') {
      return { status: 'unknown', providerMessageId: null };
    }

    if (resolved.provider === 'google') {
      try {
        const refreshToken = await this.readGoogleRefreshCredential(resolved);
        await this.reauthorizeGoogleConnector(resolved, actor);
        const adapter = this.googleConnectorAdapter(refreshToken);
        await this.refreshGoogleConnectorBeforeSubmission(adapter);
        await this.reauthorizeGoogleConnector(resolved, actor);
        const result = await adapter.findSentByMessageId(rfcMessageId);
        return result
          ? {
              status: 'confirmed_delivered',
              providerMessageId: result.messageId,
            }
          : { status: 'confirmed_not_delivered', providerMessageId: null };
      } catch {
        return { status: 'unknown', providerMessageId: null };
      }
    }

    if (resolved.provider === 'microsoft') {
      try {
        const refreshToken =
          await this.readMicrosoftRefreshCredential(resolved);
        await this.reauthorizeMicrosoftConnector(resolved, actor);
        const client = this.microsoftConnectorClient(resolved, refreshToken);
        const accessToken = await this.refreshMicrosoftBeforeSubmission(
          resolved,
          client,
        );
        await this.reauthorizeMicrosoftConnector(resolved, actor);
        const result = await client.findSentByMessageId(
          accessToken,
          resolved.providerMailboxId,
          rfcMessageId,
        );
        return result
          ? {
              status: 'confirmed_delivered',
              providerMessageId: result.messageId,
            }
          : { status: 'unknown', providerMessageId: null };
      } catch {
        return { status: 'unknown', providerMessageId: null };
      }
    }

    return { status: 'unknown', providerMessageId: null };
  }

  private async loadIdentity(
    identityId: string,
    actor: AuthUser,
  ): Promise<ResolvedIdentityRecord> {
    const tenantId = this.assertActorTenant(actor);
    this.assertDatabase();
    const parsed = parseIdentityId(identityId);
    if (parsed.namespace === 'google') {
      this.assertHumanActor(actor);
      const connector = await this.requireGoogleConnectorCapability(
        actor,
        parsed.connectionId,
      );
      const reason = this.googleConnectorReadinessReason();
      if (reason) throw beforeSubmission('EMAIL_IDENTITY_NOT_READY', reason);
      return {
        provider: 'google',
        identity: buildGoogleConnectorIdentity(
          connector,
          actor,
          this.authorizationPrincipalVersion(actor),
          null,
        ),
        tenantId,
        connectorId: connector.id,
        providerTenantId: connector.providerTenantId,
        providerSubject: connector.providerSubject,
        providerMailboxId: connector.providerMailboxId,
        credentialGeneration: connector.credentialGeneration,
        lifecycleGeneration: connector.lifecycleGeneration,
        restoreGeneration: connector.restoreGeneration,
      };
    }

    if (parsed.namespace === 'microsoft') {
      this.assertHumanActor(actor, 'Microsoft');
      const connector = await this.requireMicrosoftConnectorCapability(
        actor,
        parsed.connectionId,
      );
      const reason = this.microsoftConnectorReadinessReason(connector);
      if (reason) {
        if (reason.code === 'MICROSOFT_REAUTH_REQUIRED') {
          await this.markMicrosoftReauthRequired(connector);
        }
        throw beforeSubmission(reason.code, reason.message);
      }
      return {
        provider: 'microsoft',
        identity: buildMicrosoftConnectorIdentity(
          connector,
          actor,
          this.authorizationPrincipalVersion(actor),
          null,
        ),
        ownership: connector.ownership,
        tenantId,
        connectorId: connector.id,
        providerTenantId: connector.providerTenantId,
        providerSubject: connector.providerSubject,
        providerMailboxId: connector.providerMailboxId,
        credentialGeneration: connector.credentialGeneration,
        lifecycleGeneration: connector.lifecycleGeneration,
        restoreGeneration: connector.restoreGeneration,
      };
    }

    if (parsed.namespace === 'smtp') {
      this.assertHumanActor(actor, 'SMTP/IMAP');
      let registryConnector: RegistryConnectorWithGrants | null = null;
      try {
        const candidate = await this.connectorAccess.requireConnectorCapability(
          actor,
          parsed.connectionId,
          'send',
        );
        if (candidate.provider === EmailConnectorProvider.SMTP_IMAP) {
          registryConnector = candidate;
        }
      } catch (error) {
        if (error instanceof ForbiddenException) {
          throw beforeSubmission(
            'EMAIL_IDENTITY_NOT_AUTHORIZED',
            'The selected SMTP identity is unavailable for sending',
          );
        }
        if (!(error instanceof NotFoundException)) throw error;
      }
      if (registryConnector) {
        const profile = await this.prisma.emailSmtpImapProfile.findFirst({
          where: { tenantId, connectorId: registryConnector.id },
        });
        const withProfile: RegistryConnectorWithGrants = {
          ...registryConnector,
          smtpImapProfile: profile,
        };
        const reason = this.smtpConnectorReadinessReason(withProfile);
        if (reason) {
          throw beforeSubmission('EMAIL_IDENTITY_NOT_READY', reason);
        }
        return {
          provider: 'smtp',
          source: 'registry',
          identity: buildSmtpConnectorIdentity(
            withProfile,
            actor,
            this.authorizationPrincipalVersion(actor),
            null,
          ),
          tenantId,
          connectorId: withProfile.id,
          credentialGeneration: withProfile.credentialGeneration,
          lifecycleGeneration: withProfile.lifecycleGeneration,
          restoreGeneration: withProfile.restoreGeneration,
          profile: profile!,
        };
      }
    }

    if (parsed.namespace === 'gmail') {
      throw beforeSubmission(
        'EMAIL_LEGACY_REAUTH_REQUIRED',
        'This historical Gmail identity must be reconnected before use',
      );
    }

    throw beforeSubmission(
      'EMAIL_LEGACY_REAUTH_REQUIRED',
      'This historical SMTP identity must be reconnected before use',
    );
  }

  private async requireGoogleConnectorCapability(
    actor: AuthUser,
    connectorId: string,
  ): Promise<GoogleConnectorWithGrants> {
    try {
      const connector = await this.connectorAccess.requireConnectorCapability(
        actor,
        connectorId,
        'send',
      );
      if (connector.provider !== EmailConnectorProvider.GOOGLE) {
        throw new NotFoundException('Email connector not found');
      }
      return connector;
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw beforeSubmission(
          'EMAIL_IDENTITY_NOT_FOUND',
          'The selected Google identity is unavailable for this user',
        );
      }
      if (error instanceof ForbiddenException) {
        throw beforeSubmission(
          'EMAIL_IDENTITY_NOT_AUTHORIZED',
          'The selected Google identity is unavailable for sending',
        );
      }
      throw error;
    }
  }

  private async requireMicrosoftConnectorCapability(
    actor: AuthUser,
    connectorId: string,
  ): Promise<RegistryConnectorWithGrants> {
    try {
      const connector = await this.connectorAccess.requireConnectorCapability(
        actor,
        connectorId,
        'send',
      );
      if (connector.provider !== EmailConnectorProvider.MICROSOFT) {
        throw new NotFoundException('Email connector not found');
      }
      return connector;
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw beforeSubmission(
          'EMAIL_IDENTITY_NOT_FOUND',
          'The selected Microsoft identity is unavailable for this user',
        );
      }
      if (error instanceof ForbiddenException) {
        throw beforeSubmission(
          'EMAIL_IDENTITY_NOT_AUTHORIZED',
          'The selected Microsoft identity is unavailable for sending',
        );
      }
      throw error;
    }
  }

  private smtpConnectorReadinessReason(
    connector: RegistryConnectorWithGrants,
  ): string | null {
    if (process.env.EMAIL_SMTP_IMAP_ENABLED !== 'true') {
      return 'SMTP/IMAP is disabled for this installation';
    }
    const profile = connector.smtpImapProfile;
    if (!['ACTIVE', 'DEGRADED'].includes(connector.lifecycle)) {
      return 'SMTP identity is not active';
    }
    if (connector.sendHealth === EmailConnectorHealth.BLOCKED) {
      return 'SMTP identity is blocked';
    }
    if (connector.credentialGeneration < 1) {
      return 'Persistent SMTP credentials are unavailable';
    }
    if (!profile) return 'SMTP identity metadata is unavailable';
    if (!validEmail(profile.fromEmail)) {
      return 'SMTP sender address is invalid';
    }
    if (
      profile.smtpSecurityMode !== 'IMPLICIT_TLS' &&
      profile.smtpSecurityMode !== 'STARTTLS_REQUIRED'
    ) {
      return 'SMTP transport security is invalid';
    }
    return null;
  }

  private async readSmtpCredential(
    record: SmtpConnectorIdentityRecord,
  ): Promise<SmtpImapCredentialBundle> {
    try {
      const value = await this.credentialVault.readCredential<unknown>({
        tenantId: record.tenantId,
        connectorId: record.connectorId,
        provider: EmailConnectorProvider.SMTP_IMAP,
        credentialType: SMTP_IMAP_CREDENTIAL_TYPE,
        purpose: SMTP_IMAP_CREDENTIAL_PURPOSE,
        expectedCredentialGeneration: record.credentialGeneration,
        expectedRestoreGeneration: record.restoreGeneration,
      });
      if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        (value as { version?: unknown }).version !== 1 ||
        typeof (value as { smtpPassword?: unknown }).smtpPassword !==
          'string' ||
        !(value as { smtpPassword: string }).smtpPassword ||
        typeof (value as { imapPassword?: unknown }).imapPassword !==
          'string' ||
        !(value as { imapPassword: string }).imapPassword
      ) {
        throw new Error('invalid');
      }
      return value as SmtpImapCredentialBundle;
    } catch {
      throw beforeSubmission(
        'EMAIL_CREDENTIALS_INVALID',
        'Persistent SMTP credentials are unavailable',
      );
    }
  }

  private async protectedSmtpTransport(
    record: SmtpConnectorIdentityRecord,
    actor: AuthUser,
  ) {
    if (!this.mailNetworkPolicy) {
      throw beforeSubmission(
        'SMTP_NETWORK_POLICY_UNAVAILABLE',
        'SMTP network policy is unavailable',
      );
    }
    const credential = await this.readSmtpCredential(record);
    await this.reauthorizeSmtpConnector(record, actor);
    let endpoint;
    try {
      endpoint = await this.mailNetworkPolicy.resolveForConnection({
        hostname: record.profile.smtpHost,
        port: record.profile.smtpPort,
        purpose:
          record.profile.smtpSecurityMode === 'IMPLICIT_TLS'
            ? 'smtp_implicit_tls'
            : 'smtp_starttls',
      });
    } catch {
      throw beforeSubmission(
        'SMTP_NETWORK_POLICY_BLOCKED',
        'SMTP endpoint is blocked by installation network policy',
      );
    }
    await this.reauthorizeSmtpConnector(record, actor);
    const implicit = record.profile.smtpSecurityMode === 'IMPLICIT_TLS';
    return createTransport({
      host: endpoint.pinnedAddress,
      port: endpoint.port,
      secure: implicit,
      requireTLS: !implicit,
      ignoreTLS: false,
      auth: {
        user: record.profile.smtpUser,
        pass: credential.smtpPassword,
      },
      tls: {
        servername: endpoint.tlsServername,
        minVersion: 'TLSv1.2',
        rejectUnauthorized: true,
      },
    });
  }

  private async reauthorizeSmtpConnector(
    record: SmtpConnectorIdentityRecord,
    actor: AuthUser,
  ): Promise<void> {
    const connector = await this.connectorAccess.requireConnectorCapability(
      actor,
      record.connectorId,
      'send',
    );
    const profile = await this.prisma.emailSmtpImapProfile.findFirst({
      where: { tenantId: record.tenantId, connectorId: record.connectorId },
    });
    const unchanged =
      connector.provider === EmailConnectorProvider.SMTP_IMAP &&
      connector.credentialGeneration === record.credentialGeneration &&
      connector.lifecycleGeneration === record.lifecycleGeneration &&
      connector.restoreGeneration === record.restoreGeneration &&
      profile?.updatedAt.getTime() === record.profile.updatedAt.getTime() &&
      profile.smtpHost === record.profile.smtpHost &&
      profile.smtpPort === record.profile.smtpPort &&
      profile.smtpUser === record.profile.smtpUser &&
      profile.fromEmail === record.profile.fromEmail;
    if (!unchanged) {
      throw beforeSubmission(
        'EMAIL_IDENTITY_CHANGED',
        'The selected SMTP identity changed before provider access',
      );
    }
  }

  private async markSmtpSendHealth(
    record: SmtpConnectorIdentityRecord,
    health: EmailConnectorHealth,
    code: string | null,
  ): Promise<void> {
    await this.prisma.emailConnector.updateMany({
      where: {
        tenantId: record.tenantId,
        id: record.connectorId,
        provider: EmailConnectorProvider.SMTP_IMAP,
        credentialGeneration: record.credentialGeneration,
        lifecycleGeneration: record.lifecycleGeneration,
        restoreGeneration: record.restoreGeneration,
      },
      data: { sendHealth: health, sendHealthCode: code },
    });
  }

  private async readGoogleRefreshCredential(
    record: GoogleConnectorIdentityRecord,
  ): Promise<string> {
    try {
      const value = await this.credentialVault.readCredential<unknown>({
        tenantId: record.tenantId,
        connectorId: record.connectorId,
        provider: EmailConnectorProvider.GOOGLE,
        credentialType: 'oauth_token',
        purpose: 'refresh_token',
        expectedCredentialGeneration: record.credentialGeneration,
        expectedRestoreGeneration: record.restoreGeneration,
      });
      if (
        !value ||
        Array.isArray(value) ||
        typeof value !== 'object' ||
        typeof (value as { token?: unknown }).token !== 'string' ||
        !(value as { token: string }).token.trim()
      ) {
        throw new Error('empty');
      }
      return (value as { token: string }).token;
    } catch {
      throw beforeSubmission(
        'EMAIL_CREDENTIALS_INVALID',
        'Persistent Google credentials are unavailable',
      );
    }
  }

  private async markGoogleSendHealth(
    record: GoogleConnectorIdentityRecord,
    health: EmailConnectorHealth,
    code: string | null,
  ): Promise<void> {
    try {
      await this.prisma.emailConnector.updateMany({
        where: {
          tenantId: record.tenantId,
          id: record.connectorId,
          provider: EmailConnectorProvider.GOOGLE,
          credentialGeneration: record.credentialGeneration,
          lifecycleGeneration: record.lifecycleGeneration,
          restoreGeneration: record.restoreGeneration,
          lifecycle: {
            in: [
              EmailConnectorLifecycle.ACTIVE,
              EmailConnectorLifecycle.DEGRADED,
            ],
          },
        },
        data: { sendHealth: health, sendHealthCode: code },
      });
    } catch {
      // Provider evidence is primary; health metadata is best-effort and
      // generation-fenced so a later send can safely repeat the update.
    }
  }

  private async readMicrosoftRefreshCredential(
    record: MicrosoftConnectorIdentityRecord,
  ): Promise<string> {
    try {
      const value = await this.credentialVault.readCredential<unknown>({
        tenantId: record.tenantId,
        connectorId: record.connectorId,
        provider: EmailConnectorProvider.MICROSOFT,
        credentialType: 'oauth_token',
        purpose: 'refresh_token',
        expectedCredentialGeneration: record.credentialGeneration,
        expectedRestoreGeneration: record.restoreGeneration,
      });
      if (
        !value ||
        Array.isArray(value) ||
        typeof value !== 'object' ||
        typeof (value as { token?: unknown }).token !== 'string' ||
        !(value as { token: string }).token.trim()
      ) {
        throw new Error('empty');
      }
      return (value as { token: string }).token;
    } catch {
      throw beforeSubmission(
        'EMAIL_CREDENTIALS_INVALID',
        'Persistent Microsoft credentials are unavailable',
      );
    }
  }

  private async reauthorizeGoogleConnector(
    record: GoogleConnectorIdentityRecord,
    actor: AuthUser,
  ): Promise<void> {
    const current = await this.requireGoogleConnectorCapability(
      actor,
      record.connectorId,
    );
    const unchanged =
      current.provider === EmailConnectorProvider.GOOGLE &&
      current.providerTenantId === record.providerTenantId &&
      current.providerSubject === record.providerSubject &&
      current.providerMailboxId === record.providerMailboxId &&
      current.credentialGeneration === record.credentialGeneration &&
      current.lifecycleGeneration === record.lifecycleGeneration &&
      current.restoreGeneration === record.restoreGeneration;
    if (!unchanged) {
      throw beforeSubmission(
        'EMAIL_IDENTITY_CHANGED',
        'The selected Google identity changed before provider access',
      );
    }
  }

  private async reauthorizeMicrosoftConnector(
    record: MicrosoftConnectorIdentityRecord,
    actor: AuthUser,
  ): Promise<void> {
    const current = await this.requireMicrosoftConnectorCapability(
      actor,
      record.connectorId,
    );
    const unchanged =
      current.provider === EmailConnectorProvider.MICROSOFT &&
      current.providerTenantId === record.providerTenantId &&
      current.providerSubject === record.providerSubject &&
      current.providerMailboxId === record.providerMailboxId &&
      current.credentialGeneration === record.credentialGeneration &&
      current.lifecycleGeneration === record.lifecycleGeneration &&
      current.restoreGeneration === record.restoreGeneration;
    if (!unchanged) {
      throw beforeSubmission(
        'EMAIL_IDENTITY_CHANGED',
        'The selected Microsoft identity changed before provider access',
      );
    }
  }

  private googleConnectorAdapter(refreshToken: string): GmailAdapter {
    return new GmailAdapter({
      clientId: process.env.GOOGLE_CLIENT_ID!,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
      redirectUri: googleCallbackUrl(),
      refreshToken,
    });
  }

  private microsoftConnectorClient(
    record: MicrosoftConnectorIdentityRecord,
    refreshToken: string,
  ): MicrosoftGraphOutboundClient {
    return new MicrosoftGraphOutboundClient({
      tenantId: record.providerTenantId,
      clientId: process.env.MICROSOFT_CLIENT_ID!,
      clientSecret: process.env.MICROSOFT_CLIENT_SECRET!,
      refreshToken,
    });
  }

  private async refreshGoogleConnectorBeforeSubmission(
    adapter: GmailAdapter,
  ): Promise<void> {
    try {
      // Access tokens remain inside this stateless per-call adapter only.
      await adapter.refreshAccessToken();
    } catch (error) {
      throw beforeSubmission(
        'GMAIL_TOKEN_REFRESH_FAILED',
        safeErrorMessage(error),
      );
    }
  }

  private async refreshMicrosoftBeforeSubmission(
    record: MicrosoftConnectorIdentityRecord,
    client: MicrosoftGraphOutboundClient,
  ): Promise<string> {
    let refreshed: MicrosoftGraphTokenResult;
    try {
      refreshed = await client.refreshAccessToken();
    } catch (error) {
      if (isMicrosoftReauthError(error)) {
        await this.markMicrosoftReauthRequired(record);
        throw beforeSubmission(
          'MICROSOFT_REAUTH_REQUIRED',
          'The Microsoft mailbox requires authorization again',
        );
      }
      throw beforeSubmission(
        'MICROSOFT_TOKEN_REFRESH_FAILED',
        safeErrorMessage(error),
      );
    }

    if (refreshed.replacementRefreshToken) {
      try {
        await this.credentialVault.writeCredential({
          tenantId: record.tenantId,
          connectorId: record.connectorId,
          credentialType: 'oauth_token',
          purpose: 'refresh_token',
          expectedConnectorGeneration: record.credentialGeneration,
          expectedRestoreGeneration: record.restoreGeneration,
          value: { token: refreshed.replacementRefreshToken },
        });
        record.credentialGeneration += 1;
      } catch {
        throw beforeSubmission(
          'MICROSOFT_CREDENTIAL_ROTATION_FAILED',
          'The Microsoft credential changed; resolve the identity again',
        );
      }
    }
    return refreshed.accessToken;
  }

  private async handleMicrosoftSendFailure(
    record: MicrosoftConnectorIdentityRecord,
    error: unknown,
  ): Promise<never> {
    if (!(error instanceof MicrosoftGraphProviderError)) {
      // A transport/timeout exception after POST leaves no authoritative HTTP
      // response. Evidence lookup owns recovery and this call never retries.
      throw unknownSubmissionError('MICROSOFT_SEND_OUTCOME_UNKNOWN', error);
    }

    if (isMicrosoftSendReauthError(error, record.ownership)) {
      await this.markMicrosoftReauthRequired(record);
      throw beforeSubmission(
        'MICROSOFT_REAUTH_REQUIRED',
        'The Microsoft mailbox requires authorization again',
      );
    }

    if (
      record.ownership === EmailConnectorOwnership.ORGANIZATION &&
      error.status === 403
    ) {
      const code = 'MICROSOFT_SHARED_MAILBOX_PERMISSION_REQUIRED';
      await this.markMicrosoftSendHealth(
        record,
        EmailConnectorHealth.BLOCKED,
        code,
      );
      throw beforeSubmission(
        code,
        'Microsoft 365 rejected the shared mailbox send; an administrator must verify Exchange Send As or Send on Behalf permission',
      );
    }

    const code = 'MICROSOFT_SEND_PROVIDER_REJECTED';
    await this.markMicrosoftSendHealth(
      record,
      EmailConnectorHealth.DEGRADED,
      code,
    );
    throw beforeSubmission(
      code,
      `Microsoft Graph rejected the send request (${error.status} ${error.providerCode})`,
    );
  }

  private googleConnectorReadinessReason(): string | null {
    if (
      process.env.EMAIL_GOOGLE_ENABLED !== 'true' ||
      !process.env.GOOGLE_CLIENT_ID?.trim() ||
      !process.env.GOOGLE_CLIENT_SECRET?.trim() ||
      !validAppOrigin(process.env.APP_URL)
    ) {
      return 'Google OAuth client is not configured for this installation';
    }
    return null;
  }

  private microsoftConnectorReadinessReason(
    connector: Pick<EmailConnector, 'providerTenantId'>,
  ): { code: string; message: string } | null {
    const configuredTenant = process.env.MICROSOFT_TENANT_ID?.trim();
    if (
      process.env.EMAIL_MICROSOFT_ENABLED !== 'true' ||
      !process.env.MICROSOFT_CLIENT_ID?.trim() ||
      !process.env.MICROSOFT_CLIENT_SECRET?.trim() ||
      !configuredTenant ||
      !MICROSOFT_TENANT_PATTERN.test(configuredTenant) ||
      !validAppOrigin(process.env.APP_URL)
    ) {
      return {
        code: 'EMAIL_IDENTITY_NOT_READY',
        message:
          'Microsoft OAuth client is not configured for this installation',
      };
    }
    if (
      configuredTenant.toLowerCase() !==
      connector.providerTenantId.trim().toLowerCase()
    ) {
      return {
        code: 'MICROSOFT_REAUTH_REQUIRED',
        message: 'The Microsoft mailbox tenant no longer matches this install',
      };
    }
    return null;
  }

  private async markMicrosoftReauthRequired(record: {
    tenantId: string;
    connectorId?: string;
    id?: string;
    credentialGeneration: number;
    lifecycleGeneration: number;
    restoreGeneration: bigint;
  }): Promise<void> {
    const connectorId = record.connectorId ?? record.id;
    if (!connectorId) return;
    try {
      await this.prisma.emailConnector.updateMany({
        where: {
          tenantId: record.tenantId,
          id: connectorId,
          provider: EmailConnectorProvider.MICROSOFT,
          credentialGeneration: record.credentialGeneration,
          lifecycleGeneration: record.lifecycleGeneration,
          restoreGeneration: record.restoreGeneration,
          lifecycle: {
            in: [
              EmailConnectorLifecycle.ACTIVE,
              EmailConnectorLifecycle.DEGRADED,
            ],
          },
        },
        data: {
          lifecycle: EmailConnectorLifecycle.REAUTH_REQUIRED,
          lifecycleGeneration: { increment: 1 },
          readHealth: EmailConnectorHealth.BLOCKED,
          sendHealth: EmailConnectorHealth.BLOCKED,
          readHealthCode: 'MICROSOFT_REAUTH_REQUIRED',
          sendHealthCode: 'MICROSOFT_REAUTH_REQUIRED',
        },
      });
    } catch {
      // Preserve the primary authorization failure. A later health/sync pass
      // can repeat this fenced state transition.
    }
  }

  private async markMicrosoftSendHealth(
    record: MicrosoftConnectorIdentityRecord,
    health: EmailConnectorHealth,
    code: string | null,
  ): Promise<void> {
    try {
      await this.prisma.emailConnector.updateMany({
        where: {
          tenantId: record.tenantId,
          id: record.connectorId,
          provider: EmailConnectorProvider.MICROSOFT,
          credentialGeneration: record.credentialGeneration,
          lifecycleGeneration: record.lifecycleGeneration,
          restoreGeneration: record.restoreGeneration,
          lifecycle: {
            in: [
              EmailConnectorLifecycle.ACTIVE,
              EmailConnectorLifecycle.DEGRADED,
            ],
          },
        },
        data: {
          sendHealth: health,
          sendHealthCode: code,
        },
      });
    } catch {
      // Preserve the provider denial. A later health pass can repeat this
      // fenced, metadata-only transition.
    }
  }

  private assertHumanActor(actor: AuthUser, provider = 'Google'): void {
    if (!isHumanPrincipal(actor.principalType)) {
      throw beforeSubmission(
        'EMAIL_IDENTITY_NOT_FOUND',
        `The selected ${provider} identity is unavailable for this user`,
      );
    }
  }

  private assertActorTenant(actor: AuthUser): string {
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) {
      throw beforeSubmission(
        'ACTOR_TENANT_MISMATCH',
        'Actor tenant does not match the active tenant',
      );
    }
    return tenantId;
  }

  private assertDatabase(): void {
    if (!this.prisma.connectionEnabled) {
      throw beforeSubmission(
        'DATABASE_REQUIRED',
        'Persistent database connection is required for outbound email',
      );
    }
  }

  private assertSendCommand(command: OutboundEmailSendCommand): void {
    if (
      command.to.trim().length > MAX_RECIPIENT_LENGTH ||
      !validEmail(command.to)
    ) {
      throw beforeSubmission(
        'RECIPIENT_EMAIL_INVALID',
        'Recipient email address is invalid',
      );
    }
    if (
      !command.subject.trim() ||
      command.subject.length > MAX_SUBJECT_LENGTH ||
      hasHeaderInjection(command.subject)
    ) {
      throw beforeSubmission(
        'EMAIL_SUBJECT_INVALID',
        'Email subject is missing or contains invalid line breaks',
      );
    }
    if (
      !command.bodyText.trim() ||
      command.bodyText.length > MAX_BODY_LENGTH ||
      (command.bodyHtml?.length ?? 0) > MAX_BODY_LENGTH
    ) {
      throw beforeSubmission('EMAIL_BODY_REQUIRED', 'Email body is required');
    }
    this.assertAttachments(command.attachments ?? []);
    this.assertMessageId(command.rfcMessageId);
  }

  private assertAttachments(
    attachments: NonNullable<OutboundEmailSendCommand['attachments']>,
  ): void {
    if (attachments.length > MAX_ATTACHMENTS) {
      throw beforeSubmission(
        'EMAIL_ATTACHMENTS_INVALID',
        `At most ${MAX_ATTACHMENTS} attachments are allowed`,
      );
    }
    let totalBytes = 0;
    for (const attachment of attachments) {
      const bytes = Buffer.from(attachment.content);
      totalBytes += bytes.length;
      if (
        !attachment.fileName.trim() ||
        attachment.fileName.length > 240 ||
        hasHeaderInjection(attachment.fileName) ||
        /[\\/]/.test(attachment.fileName) ||
        !attachment.mimeType.trim() ||
        hasHeaderInjection(attachment.mimeType) ||
        bytes.length === 0 ||
        bytes.length > MAX_ATTACHMENT_BYTES ||
        !SHA256_PATTERN.test(attachment.sha256) ||
        createHash('sha256').update(bytes).digest('hex') !== attachment.sha256
      ) {
        throw beforeSubmission(
          'EMAIL_ATTACHMENT_INVALID',
          'Email attachment metadata, size, or digest is invalid',
        );
      }
    }
    if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
      throw beforeSubmission(
        'EMAIL_ATTACHMENTS_TOO_LARGE',
        'Combined email attachments are too large',
      );
    }
  }

  private assertExpectedIdentity(
    expected: OutboundEmailSendCommand['expectedIdentity'],
    actual: OutboundEmailIdentity,
  ): void {
    const matches =
      expected.provider === actual.provider &&
      expected.connectionId === actual.connectionId &&
      expected.fromEmail.trim().toLowerCase() ===
        actual.fromEmail.trim().toLowerCase() &&
      (expected.displayName?.trim() || null) ===
        (actual.displayName?.trim() || null) &&
      expected.version === actual.version &&
      expected.fingerprint === actual.fingerprint &&
      expected.ownership === actual.ownership &&
      expected.authorizationVersion === actual.authorizationVersion &&
      expected.authorizationFingerprint ===
        actual.authorizationFingerprint;
    if (!matches) {
      throw beforeSubmission(
        'EMAIL_IDENTITY_CHANGED',
        'The selected email identity changed after delivery reservation',
      );
    }
  }

  private authorizationPrincipalVersion(actor: AuthUser): string {
    const auth = this.requestContext?.get()?.auth;
    if (auth?.source === 'session') {
      return `session:${actor.id}:${auth.authorizationEpoch}`;
    }
    if (auth?.source === 'api_token') {
      return `api_token:${actor.id}:${auth.tokenId ?? auth.tokenPrefix ?? 'unknown'}`;
    }
    if (auth?.source === 'mcp_oauth') {
      return `mcp_oauth:${actor.id}:${auth.grantId}`;
    }
    return `actor:${actor.id}`;
  }

  private async reauthorizeCommand(
    command: OutboundEmailSendCommand,
    actor: AuthUser,
  ): Promise<AuthUser> {
    const currentActor = await this.revalidateActorAuthorization(actor);
    const currentIdentity = await this.loadIdentity(
      command.identityId,
      currentActor,
    );
    this.assertExpectedIdentity(
      command.expectedIdentity,
      currentIdentity.identity,
    );
    return currentActor;
  }

  private async revalidateActorAuthorization(actor: AuthUser): Promise<AuthUser> {
    const auth = this.requestContext?.get()?.auth;
    if (auth?.actorUserId && auth.actorUserId !== actor.id) {
      throw beforeSubmission(
        'EMAIL_ACTOR_AUTHORIZATION_CHANGED',
        'The execution principal does not match the selected sender actor',
      );
    }

    const current = await this.prisma.authUser.findFirst({
      where: { tenantId: actor.tenantId, id: actor.id },
      select: {
        id: true,
        tenantId: true,
        login: true,
        displayName: true,
        avatarUrl: true,
        position: true,
        rolesJson: true,
        permissionsJson: true,
        principalType: true,
        portalCompanyId: true,
        portalRole: true,
        isActive: true,
        authorizationEpoch: true,
      },
    });
    if (!current?.isActive || !isHumanPrincipal(current.principalType)) {
      throw beforeSubmission(
        'EMAIL_ACTOR_AUTHORIZATION_CHANGED',
        'The sender authorization changed after delivery reservation',
      );
    }
    if (
      auth?.source === 'session' &&
      current.authorizationEpoch !== auth.authorizationEpoch
    ) {
      throw beforeSubmission(
        'EMAIL_ACTOR_AUTHORIZATION_CHANGED',
        'The sender authorization changed after delivery reservation',
      );
    }
    if (auth?.source === 'api_token' && auth.tokenId) {
      const token = await this.prisma.apiToken.findFirst({
        where: {
          tenantId: actor.tenantId,
          id: auth.tokenId,
          userId: actor.id,
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
        select: { id: true },
      });
      if (!token) {
        throw beforeSubmission(
          'EMAIL_ACTOR_AUTHORIZATION_CHANGED',
          'The sender authorization changed after delivery reservation',
        );
      }
    }
    if (auth?.source === 'mcp_oauth') {
      const grant = await this.prisma.mcpOAuthGrant.findFirst({
        where: {
          tenantId: actor.tenantId,
          id: auth.grantId,
          userId: actor.id,
          revokedAt: null,
          accessExpiresAt: { gt: new Date() },
        },
        select: { id: true },
      });
      if (!grant) {
        throw beforeSubmission(
          'EMAIL_ACTOR_AUTHORIZATION_CHANGED',
          'The sender authorization changed after delivery reservation',
        );
      }
    }

    const roles = stringArray(current.rolesJson);
    const roleRows = await this.prisma.authRole.findMany({
      where: { tenantId: actor.tenantId, code: { in: roles } },
      select: { permissionsJson: true },
    });
    const knownPermissions = new Set<string>(ALL_PERMISSION_CODES);
    const permissions = Array.from(
      new Set(
        roleRows.flatMap((role) => stringArray(role.permissionsJson)),
      ),
    ).filter((permission): permission is PermissionCode =>
      knownPermissions.has(permission),
    );

    return {
      id: current.id,
      tenantId: current.tenantId,
      login: current.login,
      displayName: current.displayName,
      avatarUrl: current.avatarUrl,
      position: current.position,
      roles,
      permissions,
      principalType: normalizePrincipalType(current.principalType),
      portalCompanyId: current.portalCompanyId,
      portalRole: current.portalRole,
    };
  }

  private assertMessageId(value: string): void {
    if (!MESSAGE_ID_PATTERN.test(value)) {
      throw beforeSubmission(
        'RFC_MESSAGE_ID_INVALID',
        'RFC Message-ID must be stable and include angle brackets',
      );
    }
  }

  private evidence(
    resolved: ResolvedIdentityRecord,
    rfcMessageId: string,
    providerMessageId: string | null,
  ): OutboundEmailSendEvidence {
    return {
      provider: resolved.provider === 'google' ? 'gmail' : resolved.provider,
      identityId: resolved.identity.id,
      fromEmail: resolved.identity.fromEmail,
      rfcMessageId,
      providerMessageId,
      acceptedAt: new Date().toISOString(),
    };
  }
}

function buildGoogleConnectorIdentity(
  connector: GoogleConnectorWithGrants,
  actor: AuthUser,
  principalVersion: string,
  reason: string | null,
): OutboundEmailIdentity {
  const version = [
    connector.credentialGeneration,
    connector.lifecycleGeneration,
    connector.restoreGeneration.toString(),
    connector.updatedAt.toISOString(),
  ].join(':');
  const canonical = [
    'google',
    connector.id,
    connector.tenantId,
    connector.ownership === EmailConnectorOwnership.ORGANIZATION
      ? 'organization'
      : (connector.personalOwnerUserId ?? actor.id),
    connector.provider,
    connector.providerTenantId,
    connector.providerSubject,
    connector.providerMailboxId,
    connector.canonicalEmail.trim().toLowerCase(),
    version,
  ].join('\n');
  const authorization = connectorAuthorizationSnapshot(
    connector,
    actor,
    principalVersion,
  );
  return {
    id: `google:${connector.id}`,
    provider: 'gmail',
    connectionId: connector.id,
    actorUserId: actor.id,
    ownership:
      connector.ownership === EmailConnectorOwnership.ORGANIZATION
        ? 'organization'
        : 'personal',
    fromEmail: connector.canonicalEmail,
    displayName: null,
    version,
    fingerprint: createHash('sha256').update(canonical).digest('hex'),
    ...authorization,
    ready: reason === null,
    reason,
  };
}

function buildMicrosoftConnectorIdentity(
  connector: RegistryConnectorWithGrants,
  actor: AuthUser,
  principalVersion: string,
  reason: { code: string; message: string } | null,
): OutboundEmailIdentity {
  const version = [
    connector.credentialGeneration,
    connector.lifecycleGeneration,
    connector.restoreGeneration.toString(),
    connector.updatedAt.toISOString(),
  ].join(':');
  const reservationOwner =
    connector.ownership === 'ORGANIZATION'
      ? 'organization'
      : (connector.personalOwnerUserId ?? actor.id);
  const canonical = [
    'microsoft',
    connector.id,
    connector.tenantId,
    reservationOwner,
    connector.provider,
    connector.providerTenantId,
    connector.providerSubject,
    connector.providerMailboxId,
    connector.canonicalEmail.trim().toLowerCase(),
    version,
  ].join('\n');
  const authorization = connectorAuthorizationSnapshot(
    connector,
    actor,
    principalVersion,
  );
  return {
    id: `microsoft:${connector.id}`,
    provider: 'microsoft',
    connectionId: connector.id,
    actorUserId: actor.id,
    ownership:
      connector.ownership === EmailConnectorOwnership.ORGANIZATION
        ? 'organization'
        : 'personal',
    fromEmail: connector.canonicalEmail,
    displayName: null,
    version,
    fingerprint: createHash('sha256').update(canonical).digest('hex'),
    ...authorization,
    ready: reason === null,
    reason: reason?.message ?? null,
  };
}

function buildSmtpConnectorIdentity(
  connector: RegistryConnectorWithGrants,
  actor: AuthUser,
  principalVersion: string,
  reason: string | null,
): OutboundEmailIdentity {
  const profile = connector.smtpImapProfile;
  const version = [
    connector.credentialGeneration,
    connector.lifecycleGeneration,
    connector.restoreGeneration.toString(),
    connector.updatedAt.toISOString(),
    profile?.updatedAt.toISOString() ?? 'missing-profile',
  ].join(':');
  const reservationOwner =
    connector.ownership === EmailConnectorOwnership.ORGANIZATION
      ? 'organization'
      : (connector.personalOwnerUserId ?? actor.id);
  const canonical = [
    'smtp',
    connector.id,
    connector.tenantId,
    reservationOwner,
    connector.providerTenantId,
    connector.providerMailboxId,
    connector.canonicalEmail.trim().toLowerCase(),
    profile?.smtpHost ?? '',
    profile?.smtpPort ?? '',
    profile?.smtpSecurityMode ?? '',
    version,
  ].join('\n');
  const authorization = connectorAuthorizationSnapshot(
    connector,
    actor,
    principalVersion,
  );
  return {
    id: `smtp:${connector.id}`,
    provider: 'smtp',
    connectionId: connector.id,
    actorUserId: actor.id,
    ownership:
      connector.ownership === EmailConnectorOwnership.ORGANIZATION
        ? 'organization'
        : 'personal',
    fromEmail: connector.canonicalEmail,
    displayName: profile?.fromName || null,
    version,
    fingerprint: createHash('sha256').update(canonical).digest('hex'),
    ...authorization,
    ready: reason === null,
    reason,
  };
}

function connectorAuthorizationSnapshot(
  connector: RegistryConnectorWithGrants,
  actor: AuthUser,
  principalVersion: string,
): Pick<
  OutboundEmailIdentity,
  'authorizationVersion' | 'authorizationFingerprint'
> {
  const matchingGrants = connector.grants
    .filter(
      (grant) =>
        grant.isActive &&
        (grant.userId === actor.id ||
          (grant.roleCode !== null && actor.roles.includes(grant.roleCode))),
    )
    .map((grant) =>
      [
        grant.id,
        grant.version,
        grant.canRead ? 1 : 0,
        grant.canSend ? 1 : 0,
        grant.canManage ? 1 : 0,
      ].join(':'),
    )
    .sort();
  const authorizationVersion = [
    connector.ownership,
    principalVersion,
    actor.id,
    [...actor.roles].sort().join(','),
    [...actor.permissions].sort().join(','),
    matchingGrants.join(','),
  ].join('|');
  return {
    authorizationVersion,
    authorizationFingerprint: createHash('sha256')
      .update(authorizationVersion)
      .digest('hex'),
  };
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function parseIdentityId(value: string): {
  namespace: 'gmail' | 'google' | 'microsoft' | 'smtp';
  connectionId: string;
} {
  const match = IDENTITY_PATTERN.exec(value.trim());
  if (!match) {
    throw beforeSubmission(
      'EMAIL_IDENTITY_INVALID',
      'Email identity must use gmail:<uuid>, google:<uuid>, microsoft:<uuid>, or smtp:<uuid>',
    );
  }
  return {
    namespace: match[1]!.toLowerCase() as
      | 'gmail'
      | 'google'
      | 'microsoft'
      | 'smtp',
    connectionId: match[2]!.toLowerCase(),
  };
}

function validAppOrigin(value: string | undefined): boolean {
  try {
    if (!value?.trim()) return false;
    const url = new URL(value);
    return (
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === '/' &&
      ['http:', 'https:'].includes(url.protocol)
    );
  } catch {
    return false;
  }
}

function googleCallbackUrl(): string {
  return `${new URL(process.env.APP_URL!).origin}/api/email/oauth/callback/google`;
}

function graphSendMailUrl(targetMailboxId: string): string {
  return `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(targetMailboxId)}/sendMail`;
}

function graphSentLookupUrl(
  targetMailboxId: string,
  rfcMessageId: string,
): string {
  const url = new URL(
    `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(targetMailboxId)}/mailFolders/sentitems/messages`,
  );
  const literal = rfcMessageId.replaceAll("'", "''");
  url.searchParams.set('$filter', `internetMessageId eq '${literal}'`);
  url.searchParams.set('$select', 'id,internetMessageId');
  url.searchParams.set('$top', '2');
  return url.toString();
}

function graphMimeMessage(
  identity: OutboundEmailIdentity,
  command: OutboundEmailSendCommand,
): string {
  const messageKey = createHash('sha256')
    .update(command.rfcMessageId)
    .digest('hex')
    .slice(0, 24);
  const mixedBoundary = `toplegen_mixed_${messageKey}`;
  const alternativeBoundary = `toplegen_alt_${messageKey}`;
  const headers = [
    `From: ${mimeAddress(identity.displayName, identity.fromEmail)}`,
    `To: ${command.to}`,
    `Subject: ${encodeMimeHeader(command.subject)}`,
    `Message-ID: ${command.rfcMessageId}`,
    'MIME-Version: 1.0',
  ];
  const content = mimeBodyContent(command, alternativeBoundary);
  const attachments = command.attachments ?? [];

  if (attachments.length === 0) {
    const mime = [...headers, ...content, ''].join('\r\n');
    return Buffer.from(mime, 'utf8').toString('base64');
  }

  const lines = [
    ...headers,
    `Content-Type: multipart/mixed; boundary="${mixedBoundary}"`,
    '',
    `--${mixedBoundary}`,
    ...content,
  ];
  for (const attachment of attachments) {
    const encodedName = encodeRfc5987Filename(attachment.fileName);
    lines.push(
      `--${mixedBoundary}`,
      `Content-Type: ${safeMimeType(attachment.mimeType)}`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename*=UTF-8''${encodedName}`,
      '',
      wrapBase64(Buffer.from(attachment.content).toString('base64')),
    );
  }
  lines.push(`--${mixedBoundary}--`, '');
  return Buffer.from(lines.join('\r\n'), 'utf8').toString('base64');
}

function encodeRfc5987Filename(value: string): string {
  try {
    return encodeURIComponent(value).replace(
      /[!'()*]/g,
      (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
    );
  } catch {
    throw beforeSubmission(
      'EMAIL_ATTACHMENT_INVALID',
      'Email attachment filename is not valid Unicode',
    );
  }
}

function mimeBodyContent(
  command: OutboundEmailSendCommand,
  alternativeBoundary: string,
): string[] {
  if (!command.bodyHtml) {
    return [
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(Buffer.from(command.bodyText, 'utf8').toString('base64')),
    ];
  }
  return [
    `Content-Type: multipart/alternative; boundary="${alternativeBoundary}"`,
    '',
    `--${alternativeBoundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(Buffer.from(command.bodyText, 'utf8').toString('base64')),
    `--${alternativeBoundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(Buffer.from(command.bodyHtml, 'utf8').toString('base64')),
    `--${alternativeBoundary}--`,
  ];
}

function mimeAddress(displayName: string | null, email: string): string {
  return displayName ? `${encodeMimeHeader(displayName)} <${email}>` : email;
}

function encodeMimeHeader(value: string): string {
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

function wrapBase64(value: string): string {
  return value.match(/.{1,76}/g)?.join('\r\n') ?? '';
}

function safeMimeType(value: string): string {
  return /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i.test(value)
    ? value
    : 'application/octet-stream';
}

async function readBoundedJson(response: Response): Promise<unknown> {
  const text = await readBoundedText(response, 64 * 1024);
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

async function readBoundedText(
  response: Response,
  maxBytes: number,
): Promise<string> {
  const contentLength = response.headers.get('content-length');
  if (
    contentLength &&
    (!/^\d+$/.test(contentLength) || Number(contentLength) > maxBytes)
  ) {
    await response.body?.cancel().catch(() => undefined);
    throw new MicrosoftGraphProviderError(
      response.status,
      'response_too_large',
      response.headers.get('retry-after'),
    );
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new MicrosoftGraphProviderError(
          response.status,
          'response_too_large',
          response.headers.get('retry-after'),
        );
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString('utf8');
}

function graphProviderError(
  response: Response,
  payload: unknown,
): MicrosoftGraphProviderError {
  return new MicrosoftGraphProviderError(
    response.status,
    graphProviderCode(payload),
    response.headers.get('retry-after'),
  );
}

function graphProviderCode(payload: unknown): string {
  if (!payload || Array.isArray(payload) || typeof payload !== 'object') {
    return 'unknown_error';
  }
  const record = payload as Record<string, unknown>;
  const direct = record.error;
  const candidate =
    typeof direct === 'string'
      ? direct
      : direct && !Array.isArray(direct) && typeof direct === 'object'
        ? (direct as Record<string, unknown>).code
        : record.code;
  return typeof candidate === 'string' &&
    /^[a-z0-9_.-]{1,100}$/i.test(candidate)
    ? candidate
    : 'unknown_error';
}

function stringField(payload: unknown, key: string): string | null {
  if (!payload || Array.isArray(payload) || typeof payload !== 'object') {
    return null;
  }
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === 'string' && value.trim() ? value : null;
}

function graphLookupResult(payload: unknown): { messageId: string } | null {
  if (!payload || Array.isArray(payload) || typeof payload !== 'object') {
    throw new MicrosoftGraphProviderError(502, 'invalid_graph_response', null);
  }
  const value = (payload as Record<string, unknown>).value;
  if (!Array.isArray(value)) {
    throw new MicrosoftGraphProviderError(502, 'invalid_graph_response', null);
  }
  if (value.length === 0) return null;
  if (value.length !== 1) {
    throw new MicrosoftGraphProviderError(409, 'ambiguous_sent_evidence', null);
  }
  const id = stringField(value[0], 'id');
  if (!id) {
    throw new MicrosoftGraphProviderError(502, 'invalid_graph_response', null);
  }
  return { messageId: id };
}

function boundedRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = /^\d+$/.test(value.trim())
    ? Number(value.trim())
    : Math.ceil((Date.parse(value) - Date.now()) / 1_000);
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > 30) return null;
  return seconds * 1_000;
}

function defaultWait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function isMicrosoftReauthError(error: unknown): boolean {
  if (!(error instanceof MicrosoftGraphProviderError)) return false;
  const code = error.providerCode.toLowerCase();
  return (
    [400, 401, 403].includes(error.status) ||
    ['invalid_grant', 'interaction_required', 'consent_required'].includes(
      code,
    ) ||
    code.includes('conditionalaccess')
  );
}

function isMicrosoftSendReauthError(
  error: MicrosoftGraphProviderError,
  ownership: EmailConnectorOwnership,
): boolean {
  if (error.status === 401) return true;
  if (error.status !== 403) return false;
  const code = error.providerCode.toLowerCase();
  if (
    [
      'invalidauthenticationtoken',
      'invalid_grant',
      'interaction_required',
      'consent_required',
      'insufficient_claims',
      'authorization_requestdenied',
    ].includes(code) ||
    code.includes('conditionalaccess')
  ) {
    return true;
  }
  return (
    ownership === EmailConnectorOwnership.PERSONAL &&
    ['accessdenied', 'erroraccessdenied'].includes(code)
  );
}

function beforeSubmission(
  code: string,
  message: string,
): OutboundEmailGatewayError {
  return new OutboundEmailGatewayError('before_submission', code, message);
}

function unknownSubmissionError(
  code: string,
  error: unknown,
): OutboundEmailGatewayError {
  return new OutboundEmailGatewayError(
    'outcome_unknown',
    code,
    safeErrorMessage(error),
  );
}

function validEmail(value: string): boolean {
  return !hasHeaderInjection(value) && EMAIL_PATTERN.test(value.trim());
}

function hasHeaderInjection(value: string): boolean {
  return value.includes('\r') || value.includes('\n');
}

function escapeHeaderName(value: string): string {
  return value.replace(/["\r\n]/g, '').trim();
}

function htmlFromText(value: string): string {
  return `<pre>${value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')}</pre>`;
}

function safeErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/[\r\n]+/g, ' ').slice(0, 500);
}
