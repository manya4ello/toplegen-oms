import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import {
  EmailConnectorLifecycle,
  EmailConnectorOwnership,
  EmailConnectorProvider,
  EmailOAuthCapability,
  EmailOAuthAuthorizationStatus,
  EmailOAuthReturnContext,
  Prisma,
} from '@prisma/client';
import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { AuthService } from '../../auth/auth.service';
import { lockAuthUserActorFence } from '../../auth/auth-user-fence';
import type {
  AuthUser,
  PermissionCode,
  SessionBoundAuthUser,
} from '../../auth/auth.types';
import type { RequestAuthContext } from '../../common/request-context.service';
import { PrismaService } from '../../database/prisma.service';
import {
  EMAIL_CREDENTIAL_KEYRING_PROVIDER,
  credentialSetKey,
  type EmailCredentialKeyringProvider,
} from '../email-credential-vault.service';
import {
  decryptEmailCredential,
  encryptEmailCredential,
  type EmailCredentialKeyring,
} from '../email-credential-envelope';
import { EmailConnectionService } from '../email-connection.service';
import { readExternalEmailRestoreGeneration } from '../email-installation-security.service';
import { EmailOAuthConfigService } from './email-oauth-config.service';
import {
  EMAIL_OAUTH_PROVIDER_CLIENTS,
  type EmailOAuthCallbackInput,
  type EmailOAuthInitiateInput,
  type EmailOAuthProviderClient,
  type EmailOAuthProviderCredential,
  type EmailOAuthProviderName,
  type EmailOAuthProviderProfile,
  type EmailOAuthVerifiedCandidate,
} from './email-oauth.types';

const AUTHORIZATION_TTL_MS = 15 * 60 * 1000;
const EXCHANGE_LEASE_MS = 90 * 1000;
const PROVIDER_TIMEOUT_MS = 30 * 1000;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_VALUE_PATTERN = /^[^\u0000-\u001f\u007f]+$/;
const ACTIVE_RECONNECT_LIFECYCLES: readonly EmailConnectorLifecycle[] = [
  EmailConnectorLifecycle.STAGED,
  EmailConnectorLifecycle.REAUTH_REQUIRED,
  EmailConnectorLifecycle.ACTIVE,
  EmailConnectorLifecycle.DEGRADED,
  EmailConnectorLifecycle.DISCONNECTED,
];

interface ClaimedAuthorization {
  id: string;
  tenantId: string;
  actorUserId: string;
  authorizationEpoch: number;
  provider: EmailConnectorProvider;
  ownership: EmailConnectorOwnership;
  requestedCapability: EmailOAuthCapability;
  requestedMailboxAddress: string | null;
  targetConnectorId: string | null;
  targetCredentialGeneration: number;
  targetLifecycleGeneration: number;
  targetRestoreGeneration: bigint;
  returnContext: EmailOAuthReturnContext;
  issuer: string;
  clientId: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  callbackUrl: string;
  pkceEnvelope: string;
  nonceHash: string;
  leaseToken: string;
  leaseEpoch: bigint;
}

interface EmailOAuthNormalizedIntent {
  providerName: EmailOAuthProviderName;
  provider: EmailConnectorProvider;
  ownership: EmailConnectorOwnership;
  requestedCapability: EmailOAuthCapability;
  returnContext: EmailOAuthReturnContext;
  requestedMailboxAddress: string | null;
  targetConnectorId: string | null;
}

@Injectable()
export class EmailOAuthService {
  private readonly clients: ReadonlyMap<
    EmailOAuthProviderName,
    EmailOAuthProviderClient
  >;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly connections: EmailConnectionService,
    private readonly config: EmailOAuthConfigService,
    @Inject(EMAIL_CREDENTIAL_KEYRING_PROVIDER)
    private readonly keyringProvider: EmailCredentialKeyringProvider,
    @Inject(EMAIL_OAUTH_PROVIDER_CLIENTS)
    clients: readonly EmailOAuthProviderClient[],
  ) {
    this.clients = new Map(clients.map((client) => [client.provider, client]));
  }

  async initiate(
    input: EmailOAuthInitiateInput,
    actor: AuthUser,
    authContext?: RequestAuthContext,
  ) {
    this.requireDurableStorage();
    const sessionActor = requireSessionActor(actor, authContext);
    const currentActor = await this.auth.revalidateSessionActor(sessionActor);
    const intent = normalizeIntent(input);
    this.requireIntentPermission(currentActor, intent.ownership);
    this.requireProviderClient(intent.providerName);
    const profile = this.config.getProfile(
      intent.providerName,
      capabilityName(intent.requestedCapability),
      ownershipName(intent.ownership),
    );
    const keyring = this.keyringProvider.getKeyring();

    const target = intent.targetConnectorId
      ? await this.connections.requireCapability(
          currentActor,
          intent.targetConnectorId,
          'manage',
        )
      : null;
    if (target) {
      if (
        target.provider !== intent.provider ||
        target.ownership !== intent.ownership ||
        !ACTIVE_RECONNECT_LIFECYCLES.includes(target.lifecycle)
      ) {
        throw invalidIntent();
      }
    }
    const requestedMailboxAddress = resolveRequestedMailbox(intent, target);

    const authorizationId = randomUUID();
    const state = randomSecret();
    const correlation = randomSecret();
    const pkceVerifier = randomSecret();
    const nonce = randomSecret();
    const stateHash = hashSecret(state);
    const expiresAt = new Date(Date.now() + AUTHORIZATION_TTL_MS);
    const pkceContext = oauthSecretContext(
      currentActor.tenantId,
      authorizationId,
      profile.provider,
      'pkce_verifier',
    );
    const pkceEnvelope = encryptEmailCredential(
      pkceVerifier,
      pkceContext,
      keyring,
    );

    await this.prisma.$transaction(async (transaction) => {
      await transaction.emailOAuthAuthorization.create({
        data: {
          id: authorizationId,
          tenantId: currentActor.tenantId,
          actorUserId: currentActor.id,
          sessionIdHash: hashSecret(sessionActor.sessionId),
          authorizationEpoch: sessionActor.authorizationEpoch,
          provider: profile.provider,
          ownership: intent.ownership,
          requestedCapability: intent.requestedCapability,
          requestedMailboxAddress,
          targetConnectorId: target?.id ?? null,
          targetCredentialGeneration: target?.credentialGeneration ?? 0,
          targetLifecycleGeneration: target?.lifecycleGeneration ?? 0,
          targetRestoreGeneration:
            target?.restoreGeneration ?? readExternalEmailRestoreGeneration(),
          stateHash,
          correlationHash: hashSecret(correlation),
          callbackUrl: profile.callbackUrl,
          returnContext: intent.returnContext,
          issuer: profile.issuer,
          clientId: profile.clientId,
          authorizationEndpoint: profile.authorizationEndpoint,
          tokenEndpoint: profile.tokenEndpoint,
          pkceEnvelope,
          pkceKeyId: keyring.currentKeyId,
          nonceHash: hashSecret(nonce),
          expiresAt,
        },
      });
      await transaction.authAuditEvent.create({
        data: {
          tenantId: currentActor.tenantId,
          actorUserId: currentActor.id,
          actorLogin: currentActor.login,
          action: 'email.oauth.initiated',
          entityType: 'email_oauth_authorization',
          entityId: authorizationId,
          detailJson: {
            provider: intent.providerName,
            ownership: intent.ownership,
            returnContext: intent.returnContext,
            requestedCapability: capabilityName(intent.requestedCapability),
            requestedMailboxAddress,
            reconnect: Boolean(target),
          },
        },
      });
    });

    return {
      authorizationUrl: buildAuthorizationUrl(
        profile,
        state,
        pkceChallenge(pkceVerifier),
        nonce,
      ),
      correlation,
      correlationCookieName: correlationCookieName(stateHash),
      callbackPath: new URL(profile.callbackUrl).pathname,
      expiresAt: expiresAt.toISOString(),
    };
  }

  providerAvailability() {
    return this.config.availability();
  }

  async listPending(actor: AuthUser) {
    this.requireDurableStorage();
    return this.prisma.emailOAuthAuthorization.findMany({
      where: {
        tenantId: actor.tenantId,
        actorUserId: actor.id,
        status: {
          in: [
            EmailOAuthAuthorizationStatus.PENDING,
            EmailOAuthAuthorizationStatus.EXCHANGING,
          ],
        },
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        provider: true,
        ownership: true,
        returnContext: true,
        requestedCapability: true,
        targetConnectorId: true,
        status: true,
        expiresAt: true,
      },
    });
  }

  async cancelPending(actor: AuthUser, authorizationId: string) {
    this.requireDurableStorage();
    if (!UUID_PATTERN.test(authorizationId)) throw invalidIntent();
    const now = new Date();
    const cancelled = await this.prisma.emailOAuthAuthorization.updateMany({
      where: {
        tenantId: actor.tenantId,
        id: authorizationId,
        actorUserId: actor.id,
        status: EmailOAuthAuthorizationStatus.PENDING,
        expiresAt: { gt: now },
      },
      data: {
        status: EmailOAuthAuthorizationStatus.DENIED,
        failureCode: 'EMAIL_OAUTH_CANCELLED',
        correlationHash: null,
        pkceEnvelope: null,
        pkceKeyId: null,
        nonceHash: null,
        completedAt: now,
      },
    });
    if (cancelled.count !== 1) {
      throw new ConflictException({
        code: 'EMAIL_OAUTH_CANCEL_CONFLICT',
        message: 'Mailbox authorization is no longer pending',
      });
    }
    return { cancelled: true };
  }

  async complete(
    providerName: EmailOAuthProviderName,
    input: EmailOAuthCallbackInput,
    actor: AuthUser,
    authContext?: RequestAuthContext,
  ) {
    this.requireDurableStorage();
    const sessionActor = requireSessionActor(actor, authContext);
    await this.auth.revalidateSessionActor(sessionActor);
    const claimed = await this.claimAuthorization(
      providerName,
      input,
      sessionActor,
    );

    if (input.error) {
      const denied = input.error === 'access_denied';
      await this.terminalizeClaim(
        claimed,
        denied
          ? EmailOAuthAuthorizationStatus.DENIED
          : EmailOAuthAuthorizationStatus.FAILED,
        denied ? 'EMAIL_OAUTH_CONSENT_DENIED' : 'EMAIL_OAUTH_PROVIDER_ERROR',
      );
      return callbackResult(
        denied ? 'denied' : 'failed',
        providerName,
        claimed.returnContext,
      );
    }

    const code = input.code;
    if (!isSafeOpaqueValue(code, 16_384)) {
      await this.terminalizeClaim(
        claimed,
        EmailOAuthAuthorizationStatus.FAILED,
        'EMAIL_OAUTH_CODE_MISSING',
      );
      return callbackResult('failed', providerName, claimed.returnContext);
    }

    let candidate: EmailOAuthVerifiedCandidate | null = null;
    try {
      const profile = this.config.getProfile(
        providerName,
        capabilityName(claimed.requestedCapability),
        ownershipName(claimed.ownership),
      );
      this.assertStoredProfile(claimed, profile);
      const client = this.requireProviderClient(providerName);
      const pkceVerifier = decryptEmailCredential<string>(
        claimed.pkceEnvelope,
        oauthSecretContext(
          claimed.tenantId,
          claimed.id,
          claimed.provider,
          'pkce_verifier',
        ),
        this.keyringProvider.getKeyring(),
      );
      if (!isSafeOpaqueValue(pkceVerifier, 512)) {
        throw new Error('invalid verifier');
      }

      candidate = await withProviderTimeout(
        (signal) =>
          client.exchangeAndVerify({
            code,
            pkceVerifier,
            expectedNonceHash: claimed.nonceHash,
            profile,
            targetMailbox: claimed.requestedMailboxAddress,
            signal,
          }),
        PROVIDER_TIMEOUT_MS,
      );
      const verified = validateCandidate(candidate, claimed, profile);
      const connectorId = await this.activateCandidate(claimed, verified);
      return {
        ...callbackResult('connected', providerName, claimed.returnContext),
        connectorId,
      };
    } catch (error) {
      const activationMismatch = isWrongAccountException(error);
      await Promise.all([
        candidate
          ? this.revokeCandidateBestEffort(providerName, candidate)
          : Promise.resolve(),
        this.terminalizeClaim(
          claimed,
          EmailOAuthAuthorizationStatus.FAILED,
          activationMismatch
            ? 'EMAIL_OAUTH_ACTIVATION_CONFLICT'
            : 'EMAIL_OAUTH_EXCHANGE_OR_ACTIVATION_FAILED',
        ),
      ]);
      return callbackResult(
        activationMismatch ? 'wrong_account' : 'failed',
        providerName,
        claimed.returnContext,
      );
    }
  }

  @Cron('*/5 * * * *')
  async cleanupExpired(): Promise<number> {
    if (!this.prisma.connectionEnabled) return 0;
    const now = new Date();
    const expired = await this.prisma.emailOAuthAuthorization.updateMany({
      where: {
        status: {
          in: [
            EmailOAuthAuthorizationStatus.PENDING,
            EmailOAuthAuthorizationStatus.EXCHANGING,
          ],
        },
        expiresAt: { lte: now },
      },
      data: expiredAuthorizationData(now),
    });
    return expired.count;
  }

  private async claimAuthorization(
    providerName: EmailOAuthProviderName,
    input: EmailOAuthCallbackInput,
    actor: SessionBoundAuthUser,
  ): Promise<ClaimedAuthorization> {
    if (
      !isSafeOpaqueValue(input.state, 512) ||
      !isSafeOpaqueValue(input.correlation, 512)
    ) {
      throw invalidTransaction();
    }
    const provider = providerEnum(providerName);
    const stateHash = hashSecret(input.state);
    const correlationHash = hashSecret(input.correlation);
    const sessionIdHash = hashSecret(actor.sessionId);
    const existing = await this.prisma.emailOAuthAuthorization.findUnique({
      where: { stateHash },
    });
    if (!existing) throw invalidTransaction();
    if (
      existing.status !== EmailOAuthAuthorizationStatus.PENDING &&
      existing.status !== EmailOAuthAuthorizationStatus.EXCHANGING
    ) {
      throw alreadyUsed();
    }
    const now = new Date();
    if (existing.expiresAt <= now) {
      await this.prisma.emailOAuthAuthorization.updateMany({
        where: {
          id: existing.id,
          status: {
            in: [
              EmailOAuthAuthorizationStatus.PENDING,
              EmailOAuthAuthorizationStatus.EXCHANGING,
            ],
          },
          expiresAt: { lte: now },
        },
        data: expiredAuthorizationData(now),
      });
      throw expiredTransaction();
    }
    if (
      existing.tenantId !== actor.tenantId ||
      existing.actorUserId !== actor.id ||
      existing.authorizationEpoch !== actor.authorizationEpoch ||
      existing.provider !== provider ||
      !safeHashEquals(existing.sessionIdHash, sessionIdHash) ||
      !existing.correlationHash ||
      !safeHashEquals(existing.correlationHash, correlationHash)
    ) {
      throw invalidTransaction();
    }

    const leaseToken = randomUUID();
    const claimed = await this.prisma.emailOAuthAuthorization.updateMany({
      where: {
        id: existing.id,
        tenantId: actor.tenantId,
        actorUserId: actor.id,
        authorizationEpoch: actor.authorizationEpoch,
        provider,
        sessionIdHash,
        correlationHash,
        expiresAt: { gt: now },
        OR: [
          { status: EmailOAuthAuthorizationStatus.PENDING },
          {
            status: EmailOAuthAuthorizationStatus.EXCHANGING,
            leaseExpiresAt: { lte: now },
          },
        ],
      },
      data: {
        status: EmailOAuthAuthorizationStatus.EXCHANGING,
        leaseToken,
        leaseEpoch: { increment: BigInt(1) },
        leaseExpiresAt: new Date(now.getTime() + EXCHANGE_LEASE_MS),
        claimedAt: now,
      },
    });
    if (claimed.count !== 1) throw authorizationInProgress();
    const row = await this.prisma.emailOAuthAuthorization.findUnique({
      where: { id: existing.id },
    });
    if (
      !row ||
      row.leaseToken !== leaseToken ||
      !row.pkceEnvelope ||
      !row.pkceKeyId ||
      !row.nonceHash
    ) {
      throw authorizationInProgress();
    }
    return {
      id: row.id,
      tenantId: row.tenantId,
      actorUserId: row.actorUserId,
      authorizationEpoch: row.authorizationEpoch,
      provider: row.provider,
      ownership: row.ownership,
      requestedCapability: row.requestedCapability,
      requestedMailboxAddress: row.requestedMailboxAddress,
      targetConnectorId: row.targetConnectorId,
      targetCredentialGeneration: row.targetCredentialGeneration,
      targetLifecycleGeneration: row.targetLifecycleGeneration,
      targetRestoreGeneration: row.targetRestoreGeneration,
      returnContext: row.returnContext,
      issuer: row.issuer,
      clientId: row.clientId,
      authorizationEndpoint: row.authorizationEndpoint,
      tokenEndpoint: row.tokenEndpoint,
      callbackUrl: row.callbackUrl,
      pkceEnvelope: row.pkceEnvelope,
      nonceHash: row.nonceHash,
      leaseToken,
      leaseEpoch: row.leaseEpoch,
    };
  }

  private async activateCandidate(
    authorization: ClaimedAuthorization,
    candidate: EmailOAuthVerifiedCandidate,
  ): Promise<string> {
    const connectorId = authorization.targetConnectorId ?? randomUUID();
    const generation = authorization.targetConnectorId
      ? authorization.targetCredentialGeneration + 1
      : 1;
    const keyring = this.keyringProvider.getKeyring();
    const credentials = encryptCandidateCredentials(
      candidate.credentials,
      authorization.tenantId,
      connectorId,
      authorization.provider,
      generation,
      keyring,
    );
    return this.prisma.$transaction(async (transaction) => {
      const dbActor = await requireCurrentPermission(
        transaction,
        authorization,
      );
      const now = new Date();
      const terminalClaim =
        await transaction.emailOAuthAuthorization.updateMany({
          where: {
            id: authorization.id,
            tenantId: authorization.tenantId,
            actorUserId: authorization.actorUserId,
            authorizationEpoch: authorization.authorizationEpoch,
            status: EmailOAuthAuthorizationStatus.EXCHANGING,
            leaseToken: authorization.leaseToken,
            leaseEpoch: authorization.leaseEpoch,
            leaseExpiresAt: { gt: now },
            expiresAt: { gt: now },
          },
          data: {
            status: EmailOAuthAuthorizationStatus.COMPLETED,
            providerSubject: candidate.providerSubject,
            providerTenantId: candidate.providerTenantId,
            providerMailboxId: candidate.providerMailboxId,
            correlationHash: null,
            pkceEnvelope: null,
            pkceKeyId: null,
            nonceHash: null,
            leaseToken: null,
            leaseExpiresAt: null,
            failureCode: null,
            completedAt: now,
          },
        });
      if (terminalClaim.count !== 1) throw activationConflict();

      if (authorization.targetConnectorId) {
        const target = await transaction.emailConnector.findFirst({
          where: {
            tenantId: authorization.tenantId,
            id: authorization.targetConnectorId,
          },
        });
        const targetStateChanged =
          !target ||
          target.provider !== authorization.provider ||
          target.ownership !== authorization.ownership ||
          target.credentialGeneration !==
            authorization.targetCredentialGeneration ||
          target.lifecycleGeneration !==
            authorization.targetLifecycleGeneration ||
          target.restoreGeneration !== authorization.targetRestoreGeneration ||
          !ACTIVE_RECONNECT_LIFECYCLES.includes(target.lifecycle) ||
          (target.ownership === EmailConnectorOwnership.PERSONAL &&
            target.personalOwnerUserId !== authorization.actorUserId);
        if (targetStateChanged) throw activationConflict();
        const targetMailboxChanged =
          target.providerTenantId !== candidate.providerTenantId ||
          target.providerMailboxId !== candidate.providerMailboxId ||
          (target.providerSubject.length > 0 &&
            !(
              target.provider === EmailConnectorProvider.MICROSOFT &&
              target.ownership === EmailConnectorOwnership.ORGANIZATION
            ) &&
            target.providerSubject !== candidate.providerSubject);
        if (targetMailboxChanged) throw wrongAccountConflict();
        const updated = await transaction.emailConnector.updateMany({
          where: {
            tenantId: authorization.tenantId,
            id: target.id,
            credentialGeneration: authorization.targetCredentialGeneration,
            lifecycleGeneration: authorization.targetLifecycleGeneration,
            restoreGeneration: authorization.targetRestoreGeneration,
            lifecycle: { in: [...ACTIVE_RECONNECT_LIFECYCLES] },
          },
          data: {
            providerSubject: candidate.providerSubject,
            canonicalEmail: candidate.canonicalEmail,
            verifiedAliases: [...(candidate.verifiedAliases ?? [])],
            oauthCapability: authorization.requestedCapability,
            authorizedByUserId: dbActor.id,
            authorizedByLogin: dbActor.login,
            lifecycle: EmailConnectorLifecycle.ACTIVE,
            readHealth: 'UNKNOWN',
            sendHealth: 'UNKNOWN',
            readHealthCode: null,
            sendHealthCode: null,
            disconnectedAt: null,
            credentialGeneration: generation,
            lifecycleGeneration: { increment: 1 },
          },
        });
        if (updated.count !== 1) throw activationConflict();
      } else {
        await transaction.emailConnector.create({
          data: {
            id: connectorId,
            tenantId: authorization.tenantId,
            provider: authorization.provider,
            providerTenantId: candidate.providerTenantId,
            providerSubject: candidate.providerSubject,
            providerMailboxId: candidate.providerMailboxId,
            canonicalEmail: candidate.canonicalEmail,
            verifiedAliases: [...(candidate.verifiedAliases ?? [])],
            oauthCapability: authorization.requestedCapability,
            ownership: authorization.ownership,
            personalOwnerUserId:
              authorization.ownership === EmailConnectorOwnership.PERSONAL
                ? authorization.actorUserId
                : null,
            authorizedByUserId: dbActor.id,
            authorizedByLogin: dbActor.login,
            lifecycle: EmailConnectorLifecycle.ACTIVE,
            credentialGeneration: generation,
            restoreGeneration: authorization.targetRestoreGeneration,
          },
        });
      }

      const retainRefreshToken =
        candidate.refreshTokenDisposition === 'retain_existing';
      let retainedRefreshCredentialId: string | null = null;
      if (retainRefreshToken) {
        if (!authorization.targetConnectorId) throw activationConflict();
        const retained = await transaction.emailConnectorCredential.findMany({
          where: {
            tenantId: authorization.tenantId,
            connectorId,
            purpose: 'refresh_token',
            generation: authorization.targetCredentialGeneration,
            retiredAt: null,
          },
          select: { id: true },
          take: 2,
        });
        if (retained.length !== 1) throw activationConflict();
        retainedRefreshCredentialId = retained[0]!.id;
        const advanced = await transaction.emailConnectorCredential.updateMany({
          where: {
            tenantId: authorization.tenantId,
            id: retainedRefreshCredentialId,
            connectorId,
            purpose: 'refresh_token',
            generation: authorization.targetCredentialGeneration,
            retiredAt: null,
          },
          data: { generation },
        });
        if (advanced.count !== 1) throw activationConflict();
      }
      await transaction.emailConnectorCredential.updateMany({
        where: {
          tenantId: authorization.tenantId,
          connectorId,
          retiredAt: null,
          ...(retainedRefreshCredentialId
            ? { id: { not: retainedRefreshCredentialId } }
            : {}),
        },
        data: { retiredAt: now },
      });
      for (const credential of credentials) {
        await transaction.emailConnectorCredential.upsert({
          where: {
            tenantId_connectorId_credentialType_purpose: {
              tenantId: authorization.tenantId,
              connectorId,
              credentialType: credential.credentialType,
              purpose: credential.purpose,
            },
          },
          create: credential,
          update: {
            envelope: credential.envelope,
            envelopeVersion: credential.envelopeVersion,
            keyId: credential.keyId,
            generation: credential.generation,
            expiresAt: credential.expiresAt,
            retiredAt: null,
          },
        });
      }
      await transaction.emailSyncCheckpoint.updateMany({
        where: { tenantId: authorization.tenantId, connectorId },
        data: {
          credentialGeneration: generation,
          connectorGeneration: { increment: 1 },
          leaseOwner: null,
          leaseToken: null,
          leaseEpoch: { increment: BigInt(1) },
          leaseExpiresAt: null,
        },
      });
      await transaction.authAuditEvent.create({
        data: {
          tenantId: authorization.tenantId,
          actorUserId: dbActor.id,
          actorLogin: dbActor.login,
          action: authorization.targetConnectorId
            ? 'email.oauth.reconnected'
            : 'email.oauth.connected',
          entityType: 'email_connector',
          entityId: connectorId,
          entityLabel: candidate.canonicalEmail,
          detailJson: {
            provider: providerName(authorization.provider),
            ownership: authorization.ownership,
            capability: capabilityName(authorization.requestedCapability),
            refreshTokenDisposition:
              candidate.refreshTokenDisposition ?? 'replace',
          },
        },
      });
      return connectorId;
    });
  }

  private async terminalizeClaim(
    authorization: ClaimedAuthorization,
    status: EmailOAuthAuthorizationStatus,
    failureCode: string,
  ): Promise<void> {
    await this.prisma.emailOAuthAuthorization.updateMany({
      where: {
        id: authorization.id,
        status: EmailOAuthAuthorizationStatus.EXCHANGING,
        leaseToken: authorization.leaseToken,
        leaseEpoch: authorization.leaseEpoch,
      },
      data: {
        status,
        failureCode,
        correlationHash: null,
        pkceEnvelope: null,
        pkceKeyId: null,
        nonceHash: null,
        leaseToken: null,
        leaseExpiresAt: null,
        completedAt: new Date(),
      },
    });
  }

  private async revokeCandidateBestEffort(
    provider: EmailOAuthProviderName,
    candidate: EmailOAuthVerifiedCandidate,
  ): Promise<void> {
    try {
      await withProviderTimeout(
        (signal) =>
          this.requireProviderClient(provider).revokeCandidate(
            candidate,
            signal,
          ),
        5_000,
      );
    } catch {
      // Candidate revocation is deliberately best-effort and never logs tokens.
    }
  }

  private assertStoredProfile(
    authorization: ClaimedAuthorization,
    profile: EmailOAuthProviderProfile,
  ): void {
    if (
      authorization.provider !== profile.provider ||
      authorization.issuer !== profile.issuer ||
      authorization.clientId !== profile.clientId ||
      authorization.authorizationEndpoint !== profile.authorizationEndpoint ||
      authorization.tokenEndpoint !== profile.tokenEndpoint ||
      authorization.callbackUrl !== profile.callbackUrl
    ) {
      throw new Error('provider profile changed');
    }
  }

  private requireProviderClient(
    provider: EmailOAuthProviderName,
  ): EmailOAuthProviderClient {
    const client = this.clients.get(provider);
    if (!client) {
      throw new ServiceUnavailableException({
        code: 'EMAIL_OAUTH_PROVIDER_NOT_AVAILABLE',
        message: 'This email provider is not available in this installation',
      });
    }
    return client;
  }

  private requireIntentPermission(
    actor: AuthUser,
    ownership: EmailConnectorOwnership,
  ): void {
    const required: PermissionCode =
      ownership === EmailConnectorOwnership.PERSONAL
        ? 'email.connections.personal.manage'
        : 'email.connections.organization.manage';
    if (!actor.permissions.includes(required)) {
      throw new ForbiddenException({
        code: 'EMAIL_OAUTH_PERMISSION_REQUIRED',
        permission: required,
        message: 'Mailbox connection permission is required',
      });
    }
  }

  private requireDurableStorage(): void {
    if (!this.prisma.connectionEnabled) {
      throw new ServiceUnavailableException({
        code: 'EMAIL_OAUTH_DURABLE_STORAGE_REQUIRED',
        message: 'Durable storage is required for mailbox authorization',
      });
    }
  }
}

function requireSessionActor(
  actor: AuthUser,
  authContext?: RequestAuthContext,
): SessionBoundAuthUser {
  const fallback = actor as Partial<SessionBoundAuthUser>;
  const sessionId =
    authContext?.source === 'session'
      ? authContext.sessionId
      : fallback.sessionId;
  const authorizationEpoch =
    authContext?.source === 'session'
      ? authContext.authorizationEpoch
      : fallback.authorizationEpoch;
  if (
    !sessionId ||
    !Number.isInteger(authorizationEpoch) ||
    (authorizationEpoch ?? -1) < 0
  ) {
    throw new UnauthorizedException('Browser session required');
  }
  return { ...actor, sessionId, authorizationEpoch: authorizationEpoch! };
}

function expiredAuthorizationData(now: Date) {
  return {
    status: EmailOAuthAuthorizationStatus.EXPIRED,
    failureCode: 'EMAIL_OAUTH_EXPIRED',
    correlationHash: null,
    pkceEnvelope: null,
    pkceKeyId: null,
    nonceHash: null,
    leaseToken: null,
    leaseExpiresAt: null,
    completedAt: now,
  };
}

function normalizeIntent(
  input: EmailOAuthInitiateInput,
): EmailOAuthNormalizedIntent {
  const provider = providerEnum(input?.provider);
  const ownershipByName = {
    personal: EmailConnectorOwnership.PERSONAL,
    organization: EmailConnectorOwnership.ORGANIZATION,
  } as const;
  const returnContextByName = {
    'personal-settings': EmailOAuthReturnContext.PERSONAL_SETTINGS,
    'organization-setup': EmailOAuthReturnContext.ORGANIZATION_SETUP,
    'organization-settings': EmailOAuthReturnContext.ORGANIZATION_SETTINGS,
  } as const;
  const ownership = ownershipByName[input?.ownership] ?? null;
  const returnContext = returnContextByName[input?.returnContext] ?? null;
  const requestedCapability = capabilityEnum(input?.capability ?? 'read_send');
  const targetConnectorId = input?.targetConnectorId?.trim() || null;
  const requestedMailboxAddress = normalizeRequestedMailbox(
    input?.targetMailbox,
  );
  if (
    !ownership ||
    !returnContext ||
    (ownership === EmailConnectorOwnership.PERSONAL &&
      returnContext !== EmailOAuthReturnContext.PERSONAL_SETTINGS) ||
    (ownership === EmailConnectorOwnership.ORGANIZATION &&
      returnContext === EmailOAuthReturnContext.PERSONAL_SETTINGS) ||
    (targetConnectorId !== null && !UUID_PATTERN.test(targetConnectorId))
  ) {
    throw invalidIntent();
  }
  return {
    providerName: input.provider,
    provider,
    ownership,
    requestedCapability,
    returnContext,
    requestedMailboxAddress,
    targetConnectorId,
  };
}

function resolveRequestedMailbox(
  intent: EmailOAuthNormalizedIntent,
  target: { canonicalEmail: string; verifiedAliases: string[] } | null,
): string | null {
  if (intent.provider !== EmailConnectorProvider.MICROSOFT) {
    if (intent.requestedMailboxAddress !== null) throw invalidIntent();
    return null;
  }
  if (intent.ownership === EmailConnectorOwnership.PERSONAL) {
    if (intent.requestedMailboxAddress !== null) throw invalidIntent();
    return null;
  }
  const requested =
    intent.requestedMailboxAddress ??
    (target ? normalizeEmail(target.canonicalEmail) : null);
  if (!requested) throw invalidIntent();
  if (target) {
    const allowed = new Set([
      normalizeEmail(target.canonicalEmail),
      ...target.verifiedAliases.map(normalizeEmail),
    ]);
    if (!allowed.has(requested)) throw invalidIntent();
  }
  return requested;
}

function providerEnum(provider: unknown): EmailConnectorProvider {
  if (provider === 'google') return EmailConnectorProvider.GOOGLE;
  if (provider === 'microsoft') return EmailConnectorProvider.MICROSOFT;
  throw invalidIntent();
}

function providerName(
  provider: EmailConnectorProvider,
): EmailOAuthProviderName {
  if (provider === EmailConnectorProvider.GOOGLE) return 'google';
  if (provider === EmailConnectorProvider.MICROSOFT) return 'microsoft';
  throw invalidIntent();
}

function capabilityEnum(value: unknown): EmailOAuthCapability {
  if (value === 'send_only') return EmailOAuthCapability.SEND_ONLY;
  if (value === 'read_send') return EmailOAuthCapability.READ_SEND;
  throw invalidIntent();
}

function capabilityName(
  value: EmailOAuthCapability,
): 'send_only' | 'read_send' {
  return value === EmailOAuthCapability.SEND_ONLY ? 'send_only' : 'read_send';
}

function ownershipName(
  value: EmailConnectorOwnership,
): 'personal' | 'organization' {
  return value === EmailConnectorOwnership.PERSONAL
    ? 'personal'
    : 'organization';
}

function buildAuthorizationUrl(
  profile: EmailOAuthProviderProfile,
  state: string,
  codeChallenge: string,
  nonce: string,
): string {
  const url = new URL(profile.authorizationEndpoint);
  url.searchParams.set('client_id', profile.clientId);
  url.searchParams.set('redirect_uri', profile.callbackUrl);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', profile.scopes.join(' '));
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('nonce', nonce);
  if (profile.name === 'google') {
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent');
  } else {
    url.searchParams.set('response_mode', 'query');
    url.searchParams.set('prompt', 'select_account');
  }
  return url.toString();
}

function validateCandidate(
  candidate: EmailOAuthVerifiedCandidate,
  authorization: ClaimedAuthorization,
  profile: EmailOAuthProviderProfile,
): EmailOAuthVerifiedCandidate {
  const canonicalEmail = normalizeEmail(candidate.canonicalEmail);
  const verifiedAliases = Array.from(
    new Set((candidate.verifiedAliases ?? []).map(normalizeEmail)),
  ).filter((alias) => alias !== canonicalEmail);
  const grantedScopes = new Set(candidate.grantedScopes ?? []);
  const hasRequiredScopes = profile.scopes.every((scope) =>
    grantedScopes.has(scope),
  );
  const refreshCredentials = candidate.credentials.filter(
    (credential) => credential.purpose === 'refresh_token',
  );
  const refreshDisposition = candidate.refreshTokenDisposition ?? 'replace';
  const retainExisting =
    candidate.refreshTokenDisposition === 'retain_existing';
  const refreshDispositionIsValid = retainExisting
    ? authorization.provider === EmailConnectorProvider.GOOGLE &&
      authorization.targetConnectorId !== null &&
      refreshCredentials.length === 0
    : refreshCredentials.length === 1;
  const candidateAddresses = new Set([canonicalEmail, ...verifiedAliases]);
  const microsoftMailboxIntentIsValid =
    authorization.provider !== EmailConnectorProvider.MICROSOFT ||
    (authorization.ownership === EmailConnectorOwnership.ORGANIZATION
      ? authorization.requestedMailboxAddress !== null &&
        candidateAddresses.has(authorization.requestedMailboxAddress)
      : authorization.requestedMailboxAddress === null);
  if (!microsoftMailboxIntentIsValid) throw wrongAccountConflict();
  if (
    candidate.issuer !== authorization.issuer ||
    candidate.clientId !== authorization.clientId ||
    candidate.issuer !== profile.issuer ||
    candidate.clientId !== profile.clientId ||
    !safeHashEquals(hashSecret(candidate.nonce), authorization.nonceHash) ||
    !isSafeIdentity(candidate.providerSubject) ||
    !isSafeIdentity(candidate.providerMailboxId) ||
    !isSafeIdentity(candidate.providerTenantId, true) ||
    (profile.provider === EmailConnectorProvider.MICROSOFT &&
      candidate.providerTenantId !== profile.providerTenantId) ||
    candidate.capability !== profile.requestedCapability ||
    profile.requestedCapability !==
      capabilityName(authorization.requestedCapability) ||
    !hasRequiredScopes ||
    !candidate.refreshCapable ||
    !['replace', 'retain_existing'].includes(refreshDisposition) ||
    !refreshDispositionIsValid
  ) {
    throw new Error('invalid verified mailbox');
  }
  return {
    ...candidate,
    canonicalEmail,
    verifiedAliases,
    grantedScopes: [...grantedScopes],
    refreshTokenDisposition: retainExisting ? 'retain_existing' : 'replace',
  };
}

function encryptCandidateCredentials(
  credentials: readonly EmailOAuthProviderCredential[],
  tenantId: string,
  connectorId: string,
  provider: EmailConnectorProvider,
  generation: number,
  keyring: EmailCredentialKeyring,
) {
  if (credentials.length === 0 || credentials.length > 16) {
    throw new Error('invalid credential set');
  }
  const seen = new Set<string>();
  return credentials.map((credential) => {
    if (
      !isSafeMetadata(credential.credentialType) ||
      !isSafeMetadata(credential.purpose)
    ) {
      throw new Error('invalid credential metadata');
    }
    const key = credentialSetKey(credential.credentialType, credential.purpose);
    if (seen.has(key)) throw new Error('duplicate credential purpose');
    seen.add(key);
    const envelope = encryptEmailCredential(
      credential.value,
      {
        tenantId,
        connectorId,
        provider,
        credentialType: credential.credentialType,
        purpose: credential.purpose,
      },
      keyring,
    );
    return {
      tenantId,
      connectorId,
      credentialType: credential.credentialType,
      purpose: credential.purpose,
      envelope,
      envelopeVersion: 1,
      keyId: keyring.currentKeyId,
      generation,
      expiresAt: credential.expiresAt ?? null,
    };
  });
}

async function requireCurrentPermission(
  transaction: Prisma.TransactionClient,
  authorization: ClaimedAuthorization,
) {
  const actorLocked = await lockAuthUserActorFence(
    transaction,
    authorization.tenantId,
    authorization.actorUserId,
  );
  if (!actorLocked) throw activationConflict();
  const user = await transaction.authUser.findFirst({
    where: {
      id: authorization.actorUserId,
      tenantId: authorization.tenantId,
      isActive: true,
      principalType: 'human',
      authorizationEpoch: authorization.authorizationEpoch,
    },
  });
  if (!user) throw activationConflict();
  const roleCodes = readStringArray(user.rolesJson);
  const roles = await transaction.authRole.findMany({
    where: { tenantId: authorization.tenantId, code: { in: roleCodes } },
    select: { permissionsJson: true },
  });
  const permissions = new Set(
    roles.flatMap((role) => readStringArray(role.permissionsJson)),
  );
  const required =
    authorization.ownership === EmailConnectorOwnership.PERSONAL
      ? 'email.connections.personal.manage'
      : 'email.connections.organization.manage';
  if (!permissions.has(required)) throw activationConflict();
  return user;
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

function oauthSecretContext(
  tenantId: string,
  authorizationId: string,
  provider: EmailConnectorProvider,
  purpose: string,
) {
  return {
    tenantId,
    connectorId: authorizationId,
    provider,
    credentialType: 'oauth_authorization',
    purpose,
  };
}

function callbackResult(
  status: 'connected' | 'denied' | 'failed' | 'wrong_account',
  provider: EmailOAuthProviderName,
  returnContext: EmailOAuthReturnContext,
) {
  return { status, provider, returnContext };
}

function isWrongAccountException(error: unknown): boolean {
  if (!(error instanceof ConflictException)) return false;
  const response = error.getResponse();
  return (
    typeof response === 'object' &&
    response !== null &&
    'reason' in response &&
    (response as { reason?: unknown }).reason === 'wrong_account'
  );
}

function randomSecret(): string {
  return randomBytes(32).toString('base64url');
}

function hashSecret(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

function correlationCookieName(stateHash: string): string {
  return `toplegen_email_oauth_${stateHash.slice(0, 24)}`;
}

function safeHashEquals(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, 'utf8');
  const rightBytes = Buffer.from(right, 'utf8');
  return (
    leftBytes.length === rightBytes.length &&
    timingSafeEqual(leftBytes, rightBytes)
  );
}

function normalizeEmail(value: string): string {
  const normalized = value?.trim().toLowerCase();
  if (
    !normalized ||
    normalized.length > 320 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)
  ) {
    throw new Error('invalid mailbox email');
  }
  return normalized;
}

function normalizeRequestedMailbox(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw invalidIntent();
  try {
    return normalizeEmail(value);
  } catch {
    throw invalidIntent();
  }
}

function isSafeIdentity(value: unknown, allowEmpty = false): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 512 &&
    (allowEmpty || value.length > 0) &&
    (value.length === 0 || SAFE_VALUE_PATTERN.test(value)) &&
    value.trim() === value
  );
}

function isSafeMetadata(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 128 &&
    /^[A-Za-z0-9._-]+$/.test(value)
  );
}

function isSafeOpaqueValue(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    SAFE_VALUE_PATTERN.test(value)
  );
}

async function withProviderTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      operation(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('provider timeout'));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    controller.abort();
  }
}

function invalidIntent(): BadRequestException {
  return new BadRequestException({
    code: 'EMAIL_OAUTH_INTENT_INVALID',
    message: 'Mailbox connection request is invalid',
  });
}

function invalidTransaction(): BadRequestException {
  return new BadRequestException({
    code: 'EMAIL_OAUTH_TRANSACTION_INVALID',
    message: 'Mailbox authorization could not be verified',
  });
}

function expiredTransaction(): GoneException {
  return new GoneException({
    code: 'EMAIL_OAUTH_EXPIRED',
    message: 'Mailbox authorization expired; start again',
  });
}

function alreadyUsed(): ConflictException {
  return new ConflictException({
    code: 'EMAIL_OAUTH_ALREADY_USED',
    message: 'Mailbox authorization has already finished',
  });
}

function authorizationInProgress(): ConflictException {
  return new ConflictException({
    code: 'EMAIL_OAUTH_IN_PROGRESS',
    message: 'Mailbox authorization is already being completed',
  });
}

function activationConflict(): ConflictException {
  return new ConflictException({
    code: 'EMAIL_OAUTH_ACTIVATION_CONFLICT',
    message: 'Mailbox authorization state changed; start again',
  });
}

function wrongAccountConflict(): ConflictException {
  return new ConflictException({
    code: 'EMAIL_OAUTH_ACTIVATION_CONFLICT',
    reason: 'wrong_account',
    message: 'The authorized mailbox does not match the requested mailbox',
  });
}
