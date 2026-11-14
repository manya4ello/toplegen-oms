import { createHash } from 'node:crypto';
import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { stableStringify } from '../common/idempotency.service';
import {
  OutboundEmailGatewayError,
  type OutboundEmailIdentity,
} from '../email/outbound-email.types';
import { QuotationDeliveryService } from './quotation-delivery.service';
import type {
  CreateQuotationDeliveryRequest,
  QuotationDeliveryResult,
} from './quotation-delivery.types';

const tenantId = '11111111-1111-4111-8111-111111111111';
const quotationId = '22222222-2222-4222-8222-222222222222';
const documentId = '33333333-3333-4333-8333-333333333333';
const actor: AuthUser = {
  id: '44444444-4444-4444-8444-444444444444',
  tenantId,
  login: 'sender@example.test',
  displayName: 'Quotation Sender',
  roles: ['sales_manager'],
  permissions: ['quotation.manage', 'email.send'],
};
const identity: OutboundEmailIdentity = {
  id: 'smtp:55555555-5555-4555-8555-555555555555',
  provider: 'smtp',
  connectionId: '55555555-5555-4555-8555-555555555555',
  actorUserId: actor.id,
  ownership: 'personal',
  fromEmail: actor.login,
  displayName: actor.displayName,
  version: '2026-07-14T00:00:00.000Z',
  fingerprint: 'a'.repeat(64),
  authorizationVersion: 'auth-v1',
  authorizationFingerprint: 'b'.repeat(64),
  ready: true,
  reason: null,
};
const pdf = Buffer.from('%PDF-1.7 durable quotation %%EOF');
const request: CreateQuotationDeliveryRequest = {
  revisionId: 'revision-1',
  revisionNo: 1,
  generatedDocumentId: documentId,
  recipientCandidateId: 'contact:66666666-6666-4666-8666-666666666666',
  senderIdentityId: identity.id,
  language: 'en',
  subject: 'Approved quotation',
  bodyText: 'Please find the approved quotation attached.',
};

function result(status: QuotationDeliveryResult['status']): QuotationDeliveryResult {
  return {
    deliveryId: '77777777-7777-4777-8777-777777777777',
    quotationId,
    revisionId: request.revisionId,
    revisionNo: request.revisionNo,
    generatedDocumentId: documentId,
    quotationStatus: status === 'sent' ? 'sent' : 'approved',
    deliveryState: status,
    status,
    recipientEmail: 'customer@example.test',
    senderFromEmail: actor.login,
    providerMessageId: status === 'sent' ? 'provider-message' : null,
    rfcMessageId: '<quotation-unit@toplegen.local>',
    sentAt: status === 'sent' ? '2026-07-14T01:00:00.000Z' : null,
    replayed: false,
  };
}

describe('QuotationDeliveryService provider orchestration', () => {
  function harness() {
    const operations = {
      findUnique: jest.fn().mockResolvedValue(null),
    };
    const prisma = {
      connectionEnabled: true,
      salesQuotationDeliveryOperation: operations,
    };
    const outbound = {
      resolveIdentity: jest.fn().mockResolvedValue(identity),
      send: jest.fn().mockResolvedValue({
        provider: identity.provider,
        identityId: identity.id,
        fromEmail: identity.fromEmail,
        rfcMessageId: '<quotation-unit@toplegen.local>',
        providerMessageId: 'provider-message',
        acceptedAt: '2026-07-14T01:00:00.000Z',
      }),
    };
    const service = new QuotationDeliveryService(
      prisma as never,
      { getTenantId: () => tenantId } as never,
      outbound as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const internal = service as unknown as {
      recoverExpiredSending: jest.Mock;
      reserveDelivery: jest.Mock;
      finalizeSent: jest.Mock;
      finalizeFailure: jest.Mock;
    };
    internal.recoverExpiredSending = jest.fn().mockResolvedValue(undefined);
    internal.reserveDelivery = jest.fn().mockResolvedValue({
      deliveryId: '77777777-7777-4777-8777-777777777777',
      attemptId: '88888888-8888-4888-8888-888888888888',
      quotationId,
      quotationNo: 'QT-2026-0001',
      revisionId: request.revisionId,
      revisionNo: request.revisionNo,
      documentId,
      documentSha256: createHash('sha256').update(pdf).digest('hex'),
      attachmentFileName: 'QT-2026-0001-R1-en.pdf',
      attachmentBytes: pdf,
      identity,
      recipient: {
        id: request.recipientCandidateId,
        sourceType: 'contact',
        sourceId: '66666666-6666-4666-8666-666666666666',
        email: 'customer@example.test',
        displayName: 'Customer',
        isRecommended: true,
      },
      subject: request.subject,
      bodyText: request.bodyText,
      rfcMessageId: '<quotation-unit@toplegen.local>',
      replay: null,
    });
    internal.finalizeSent = jest.fn().mockResolvedValue(result('sent'));
    internal.finalizeFailure = jest
      .fn()
      .mockImplementation(
        async (
          _reserved: unknown,
          _actor: AuthUser,
          status: 'failed_before_send' | 'outcome_unknown',
        ) => result(status),
      );
    return { service, internal, outbound, operations };
  }

  it('replays a completed send before resolving an identity that was later disabled', async () => {
    const { service, internal, outbound, operations } = harness();
    const completed = result('sent');
    operations.findUnique.mockResolvedValue({
      status: 'completed',
      requestHash: createHash('sha256')
        .update(
          stableStringify({
            quotationId,
            actorUserId: actor.id,
            ...request,
            bodyHtml: null,
          }),
        )
        .digest('hex'),
      responseJson: completed,
    });
    outbound.resolveIdentity.mockRejectedValue(new Error('identity disabled'));

    await expect(
      service.createDelivery(quotationId, request, actor, 'send-replay-key'),
    ).resolves.toEqual({ ...completed, replayed: true });
    await expect(
      service.createDelivery(
        quotationId,
        { ...request, subject: 'Changed request' },
        actor,
        'send-replay-key',
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'IDEMPOTENCY_KEY_CONFLICT' }),
    });
    expect(outbound.resolveIdentity).not.toHaveBeenCalled();
    expect(internal.recoverExpiredSending).not.toHaveBeenCalled();
  });

  it('attaches the exact immutable PDF and advances only after provider evidence', async () => {
    const { service, internal, outbound } = harness();

    await expect(
      service.createDelivery(quotationId, request, actor, 'send-key-1'),
    ).resolves.toMatchObject({ status: 'sent' });

    expect(outbound.send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'customer@example.test',
        attachments: [
          expect.objectContaining({
            fileName: 'QT-2026-0001-R1-en.pdf',
            content: pdf,
            sha256: createHash('sha256').update(pdf).digest('hex'),
          }),
        ],
      }),
      actor,
    );
    expect(internal.finalizeSent).toHaveBeenCalledTimes(1);
    expect(internal.finalizeFailure).not.toHaveBeenCalled();
  });

  it('rejects stale or legacy PDFs and accepts only matching legal/render revision hashes', () => {
    const { service } = harness();
    const currentHash = 'b'.repeat(64);
    const base = {
      pdfContent: pdf,
      artifactSha256: createHash('sha256').update(pdf).digest('hex'),
      artifactSize: pdf.length,
      sourceRevisionId: request.revisionId,
      sourceRevisionNo: request.revisionNo,
      language: 'en',
      sendStatus: 'created',
    };
    const validArtifact = (
      service as unknown as {
        validArtifact: (
          document: Record<string, unknown>,
          approvalSelected: boolean,
          currentRevisionHash: string,
        ) => boolean;
      }
    ).validArtifact.bind(service);

    expect(
      validArtifact(
        {
          ...base,
          legalSnapshotJson: null,
          renderSnapshotJson: null,
        },
        true,
        currentHash,
      ),
    ).toBe(false);
    expect(
      validArtifact(
        {
          ...base,
          legalSnapshotJson: { sourceRevisionSnapshotHash: 'a'.repeat(64) },
          renderSnapshotJson: { sourceRevisionSnapshotHash: 'a'.repeat(64) },
        },
        true,
        currentHash,
      ),
    ).toBe(false);
    expect(
      validArtifact(
        {
          ...base,
          legalSnapshotJson: { sourceRevisionSnapshotHash: currentHash },
          renderSnapshotJson: { sourceRevisionSnapshotHash: currentHash },
        },
        true,
        currentHash,
      ),
    ).toBe(true);
  });

  it('keeps the quotation unsent on a before-submission provider failure', async () => {
    const { service, internal, outbound } = harness();
    outbound.send.mockRejectedValue(
      new OutboundEmailGatewayError(
        'before_submission',
        'EMAIL_IDENTITY_CHANGED',
        'Identity changed',
      ),
    );

    await expect(
      service.createDelivery(quotationId, request, actor, 'send-key-2'),
    ).resolves.toMatchObject({
      status: 'failed_before_send',
      quotationStatus: 'approved',
      sentAt: null,
    });
    expect(internal.finalizeFailure).toHaveBeenCalledWith(
      expect.anything(),
      actor,
      'failed_before_send',
      'EMAIL_IDENTITY_CHANGED',
      'Identity changed',
    );
    expect(internal.finalizeSent).not.toHaveBeenCalled();
  });

  it('records an ambiguous network outcome and never claims sent', async () => {
    const { service, internal, outbound } = harness();
    outbound.send.mockRejectedValue(
      new OutboundEmailGatewayError(
        'outcome_unknown',
        'SMTP_SEND_OUTCOME_UNKNOWN',
        'Socket reset',
      ),
    );

    await expect(
      service.createDelivery(quotationId, request, actor, 'send-key-3'),
    ).resolves.toMatchObject({ status: 'outcome_unknown', sentAt: null });
    expect(internal.finalizeFailure).toHaveBeenCalledWith(
      expect.anything(),
      actor,
      'outcome_unknown',
      'SMTP_SEND_OUTCOME_UNKNOWN',
      'Socket reset',
    );
  });

  it('turns a post-provider finalizer failure into unknown and blocks blind success', async () => {
    const { service, internal } = harness();
    internal.finalizeSent.mockRejectedValue(new Error('database commit failed'));

    await expect(
      service.createDelivery(quotationId, request, actor, 'send-key-4'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(internal.finalizeFailure).toHaveBeenCalledWith(
      expect.anything(),
      actor,
      'outcome_unknown',
      'POST_PROVIDER_FINALIZATION_FAILED',
      'database commit failed',
    );
  });

  it('rejects cross-tenant and under-privileged actors before reservation or provider use', async () => {
    const { service, internal, outbound } = harness();

    await expect(
      service.createDelivery(
        quotationId,
        request,
        { ...actor, tenantId: '99999999-9999-4999-8999-999999999999' },
        'send-key-5',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.createDelivery(
        quotationId,
        request,
        { ...actor, permissions: ['quotation.manage'] },
        'send-key-6',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(internal.reserveDelivery).not.toHaveBeenCalled();
    expect(outbound.resolveIdentity).not.toHaveBeenCalled();
  });
});
