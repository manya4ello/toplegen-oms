import { ConflictException, HttpException, Injectable } from '@nestjs/common';
import type {
  EmailConnectorOwnership,
  EmailConnectorProvider,
} from '@prisma/client';
import { TenantContextService } from '../common/tenant-context.service';
import { InboxService } from '../inbox/inbox.service';
import { InboundEmailContentSafetyService } from '../inbox/inbound-email-content-safety.service';
import type { IncomingEmailEnvelope } from './email.types';
import type { EmailSyncMode } from './email-connector-provider.interface';

export interface EmailInboundSyncCaptureInput {
  tenantId: string;
  provider: EmailConnectorProvider;
  connectorId: string;
  ownership: EmailConnectorOwnership;
  personalOwnerUserId: string | null;
  mode: EmailSyncMode;
  cutoffAt: Date;
  message: IncomingEmailEnvelope;
  /** Coordinator-supplied lease/generation fence checked before every write. */
  assertCurrent: () => Promise<void>;
}

export interface EmailInboundSyncSink {
  capture(
    input: EmailInboundSyncCaptureInput,
  ): Promise<'captured' | 'controlled_failure' | 'skipped_outside_window'>;
}

@Injectable()
export class EmailInboundSyncSinkService implements EmailInboundSyncSink {
  constructor(
    private readonly inbox: InboxService,
    private readonly safety: InboundEmailContentSafetyService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async capture(
    input: EmailInboundSyncCaptureInput,
  ): Promise<'captured' | 'controlled_failure' | 'skipped_outside_window'> {
    const receivedAt = requireReceivedAt(input.message.receivedAt);
    if (
      (input.mode === 'live' && receivedAt < input.cutoffAt.getTime()) ||
      (input.mode === 'history' && receivedAt >= input.cutoffAt.getTime())
    ) {
      await input.assertCurrent();
      return 'skipped_outside_window';
    }
    const verdict = await withInboundStage('EMAIL_INBOUND_SAFETY_FAILED', () =>
      this.safety.inspect(input.message),
    );
    const provider = inboxProvider(input.provider);
    if (verdict.status === 'quarantined') {
      if (verdict.providerMessageId === null) {
        throw new ConflictException({
          code: 'EMAIL_PROVIDER_ID_INVALID',
          message: 'Provider message identity is required for durable intake',
        });
      }
      const providerMessageId = verdict.providerMessageId;
      await withInboundStage('EMAIL_INBOUND_QUARANTINE_PERSIST_FAILED', () =>
        this.tenantContext.run(input.tenantId, async () => {
          await input.assertCurrent();
          await this.inbox.failObservedEmail({
            provider,
            connectorId: input.connectorId,
            providerMessageId,
            sourceRunId: input.message.sourceRunId,
            sourceOccurredAt: input.message.receivedAt,
            reasonCode: 'message_quarantined',
            failureCode: verdict.code,
          });
        }),
      );
      return 'controlled_failure';
    }

    const ownerUserId =
      input.ownership === 'PERSONAL'
        ? requirePersonalOwner(input.personalOwnerUserId)
        : undefined;
    await withInboundStage('EMAIL_INBOUND_CAPTURE_PERSIST_FAILED', () =>
      this.tenantContext.run(input.tenantId, async () => {
        await input.assertCurrent();
        await this.inbox.createThreadFromEmail(
          {
            ...verdict.message,
            provider,
            connectorId: input.connectorId,
          },
          ownerUserId,
        );
      }),
    );
    return 'captured';
  }
}

function requireReceivedAt(value: string): number {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) {
    throw new ConflictException({
      code: 'EMAIL_RECEIVED_AT_INVALID',
      message: 'Provider message timestamp is invalid',
    });
  }
  return timestamp;
}

async function withInboundStage<T>(
  code: string,
  operation: () => T | Promise<T>,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof HttpException) throw error;
    throw new ConflictException({
      code,
      message: 'Inbound email could not be stored at this stage',
    });
  }
}

function requirePersonalOwner(value: string | null): string {
  const normalized = value?.trim();
  if (!normalized || normalized.length > 255 || hasAsciiControl(normalized)) {
    throw new Error('Personal email connector owner is invalid');
  }
  return normalized;
}

function hasAsciiControl(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code <= 31 || code === 127;
  });
}

function inboxProvider(
  provider: EmailConnectorProvider,
): 'gmail' | 'microsoft' | 'imap' {
  if (provider === 'GOOGLE') return 'gmail';
  if (provider === 'MICROSOFT') return 'microsoft';
  return 'imap';
}
