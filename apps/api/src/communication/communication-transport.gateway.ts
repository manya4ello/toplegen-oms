import { BadRequestException, Injectable } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { OutboundEmailGatewayService } from '../email/outbound-email-gateway.service';
import { OutboundEmailGatewayError } from '../email/outbound-email.types';
import { TelegramAdapter } from '../messenger/telegram.adapter';
import { decryptCredentials } from '../integrations/config/credentials.util';
import type {
  CommunicationTransportEvidence,
  PreparedCommunicationTransport,
} from './communication.types';

const EMAIL_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const TELEGRAM_RECIPIENT_PATTERN = /^(?:-?\d+|@[A-Za-z0-9_]{5,32})$/;

export class CommunicationTransportError extends Error {
  constructor(
    readonly kind: 'before_submission' | 'outcome_unknown',
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'CommunicationTransportError';
  }
}

@Injectable()
export class CommunicationTransportGateway {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly outboundEmail: OutboundEmailGatewayService,
  ) {}

  async listEmailIdentities(actor: AuthUser) {
    const identities = await this.outboundEmail.listIdentities(actor);
    return identities.map((identity) => ({
      id: identity.id,
      provider: identity.provider,
      fromEmail: identity.fromEmail,
      displayName: identity.displayName,
      ownership: identity.ownership,
      ready: identity.ready,
      reason: identity.reason,
    }));
  }

  async prepare(input: {
    channel: 'email' | 'telegram' | 'whatsapp';
    recipient: string;
    senderIdentityId?: string;
    actor: AuthUser;
  }): Promise<PreparedCommunicationTransport> {
    const recipient = input.recipient.trim();
    if (input.channel === 'email') {
      if (!EMAIL_PATTERN.test(recipient) || /[\r\n]/.test(recipient)) {
        throw beforeSubmission('COMMUNICATION_EMAIL_RECIPIENT_INVALID', 'Recipient email is invalid');
      }
      if (!input.senderIdentityId) {
        throw beforeSubmission('COMMUNICATION_EMAIL_IDENTITY_REQUIRED', 'senderIdentityId is required for email');
      }
      const identity = await this.outboundEmail.resolveIdentity(input.senderIdentityId, input.actor);
      return {
        channel: 'email',
        connectorId: identity.connectionId,
        recipient,
        senderIdentityId: identity.id,
        emailIdentity: identity,
      };
    }
    if (input.channel === 'telegram') {
      if (!TELEGRAM_RECIPIENT_PATTERN.test(recipient)) {
        throw beforeSubmission('COMMUNICATION_TELEGRAM_RECIPIENT_INVALID', 'Telegram recipient is invalid');
      }
      const tenantId = this.tenantContext.getTenantId();
      const connection = await this.prisma.messengerConnection.findFirst({
        where: { tenantId, platform: 'telegram', isActive: true },
      });
      const botToken = decryptBotToken(connection?.botToken ?? null);
      if (!connection || !botToken) {
        throw beforeSubmission('COMMUNICATION_TELEGRAM_NOT_CONFIGURED', 'Telegram transport is not configured');
      }
      return {
        channel: 'telegram',
        connectorId: connection.id,
        recipient,
        senderIdentityId: `telegram:${connection.id}:${connection.updatedAt.toISOString()}`,
      };
    }
    throw beforeSubmission(
      'COMMUNICATION_TRANSPORT_UNSUPPORTED',
      'WhatsApp transport is not configured; prior history remains available',
    );
  }

  async send(input: {
    prepared: PreparedCommunicationTransport;
    actor: AuthUser;
    subject: string;
    bodyText: string;
    rfcMessageId: string;
  }): Promise<CommunicationTransportEvidence> {
    if (input.prepared.channel === 'email') {
      try {
        const evidence = await this.outboundEmail.send(
          {
            identityId: input.prepared.senderIdentityId,
            expectedIdentity: input.prepared.emailIdentity!,
            to: input.prepared.recipient,
            subject: input.subject,
            bodyText: input.bodyText,
            rfcMessageId: input.rfcMessageId,
          },
          input.actor,
        );
        return {
          provider: evidence.provider,
          connectorId: evidence.identityId.split(':')[1] ?? null,
          senderIdentityId: evidence.identityId,
          providerMessageId: evidence.providerMessageId,
          acceptedAt: evidence.acceptedAt,
        };
      } catch (error) {
        if (error instanceof OutboundEmailGatewayError) {
          throw new CommunicationTransportError(error.phase, error.code, error.message);
        }
        throw new CommunicationTransportError('outcome_unknown', 'COMMUNICATION_EMAIL_OUTCOME_UNKNOWN', safeMessage(error));
      }
    }

    const connectorId = input.prepared.connectorId;
    const tenantId = this.tenantContext.getTenantId();
    const connection = connectorId
      ? await this.prisma.messengerConnection.findFirst({
          where: { id: connectorId, tenantId, platform: 'telegram', isActive: true },
        })
      : null;
    const botToken = decryptBotToken(connection?.botToken ?? null);
    if (!connection || !botToken) {
      throw beforeSubmission('COMMUNICATION_TELEGRAM_IDENTITY_CHANGED', 'Telegram identity changed before send');
    }
    const expectedIdentity = `telegram:${connection.id}:${connection.updatedAt.toISOString()}`;
    if (expectedIdentity !== input.prepared.senderIdentityId) {
      throw beforeSubmission('COMMUNICATION_TELEGRAM_IDENTITY_CHANGED', 'Telegram identity changed before send');
    }
    try {
      await new TelegramAdapter(botToken, connection.id).sendMessage(
        input.prepared.recipient,
        input.bodyText,
      );
      return {
        provider: 'telegram',
        connectorId: connection.id,
        senderIdentityId: expectedIdentity,
        providerMessageId: null,
        acceptedAt: new Date().toISOString(),
      };
    } catch (error) {
      throw new CommunicationTransportError(
        'outcome_unknown',
        'COMMUNICATION_TELEGRAM_OUTCOME_UNKNOWN',
        safeMessage(error),
      );
    }
  }
}

function beforeSubmission(code: string, message: string): CommunicationTransportError {
  return new CommunicationTransportError('before_submission', code, message);
}

function safeMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/[\r\n]+/g, ' ').slice(0, 500);
}

export function assertCommunicationDatabase(prisma: PrismaService): void {
  if (!prisma.connectionEnabled) {
    throw new BadRequestException('Persistent database is required for operational communication');
  }
}

function decryptBotToken(stored: string | null): string | null {
  if (!stored) return null;
  try {
    return decryptCredentials<{ botToken?: string }>(stored).botToken?.trim() || null;
  } catch {
    return null;
  }
}
