/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
import { DEFAULT_ROLE_CATALOG } from '../auth/auth.seed';
import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import {
  OutboundEmailGatewayError,
  type OutboundEmailIdentity,
} from '../email/outbound-email.types';
import { SupplierInquiryDeliveryService } from './supplier-inquiry-delivery.service';
import { ProcurementController } from './procurement.controller';
import { REQUIRED_PERMISSIONS_KEY } from '../auth/permissions.decorator';
import { renderSupplierInquiryTemplate } from './supplier-inquiry-template';

describe('SupplierInquiryDeliveryService contract', () => {
  const service = new SupplierInquiryDeliveryService(
    { connectionEnabled: true } as never,
    { getTenantId: () => '11111111-1111-4111-8111-111111111111' } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );

  it('normalizes the approved optimistic/idempotent POST wire contract', () => {
    const normalized = (
      service as unknown as {
        normalizeCreateRequest(value: unknown): Record<string, unknown>;
      }
    ).normalizeCreateRequest({
      expectedVersion: '2026-07-12T00:00:00.000Z',
      recipientCandidateId: 'contact:abc',
      senderIdentityId: 'gmail:def',
      language: 'en',
      note: '  Please quote.  ',
      retryOfDeliveryId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      confirmDuplicateRisk: true,
    });
    expect(normalized).toMatchObject({
      expectedVersion: '2026-07-12T00:00:00.000Z',
      recipientCandidateId: 'contact:abc',
      senderIdentityId: 'gmail:def',
      language: 'en',
      note: 'Please quote.',
      retryOfDeliveryId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      confirmDuplicateRisk: true,
    });
  });

  it('rejects the obsolete recipientId/userNote shape', () => {
    expect(() =>
      (
        service as unknown as {
          normalizeCreateRequest(value: unknown): unknown;
        }
      ).normalizeCreateRequest({
        expectedVersion: '2026-07-12T00:00:00.000Z',
        recipientId: 'contact:abc',
        senderIdentityId: 'gmail:def',
        language: 'en',
        userNote: 'old',
      }),
    ).toThrow('recipientCandidateId is required');
  });

  it('deduplicates supplier recipients and recommends explicit inquiry channels', () => {
    const recipients = (
      service as unknown as {
        recipientCandidates(value: unknown): Array<Record<string, unknown>>;
      }
    ).recipientCandidates({
      supplierCompany: {
        channels: [
          {
            id: 'channel-1',
            platform: 'email',
            externalId: 'rfq@supplier.test',
            label: 'RFQ',
            capabilities: ['supplier_inquiry'],
          },
        ],
        contacts: [
          {
            id: 'contact-1',
            fullName: 'Buyer',
            email: 'rfq@supplier.test',
            isPrimary: true,
          },
        ],
      },
    });
    expect(recipients).toHaveLength(1);
    expect(recipients[0]).toMatchObject({
      id: 'channel:channel-1',
      email: 'rfq@supplier.test',
      isRecommended: true,
    });
  });

  it.each(['en', 'ru', 'he'] as const)(
    'renders immutable safe %s content with all lines and INQ marker',
    (language) => {
      const rendered = renderSupplierInquiryTemplate({
        language,
        inquiryNo: 'INQ-2026-1',
        sourceReferenceNo: 'RFQ-2026-1',
        supplierName: 'Supplier',
        senderCompanyName: 'Delta <script>alert(1)</script>',
        deadlineAt: new Date('2026-08-01T00:00:00.000Z'),
        userNote: '<img src=x onerror=alert(1)>',
        lines: [
          {
            lineNo: 1,
            requestedText: 'Tool <b>unsafe</b>',
            quantity: 5,
            uom: 'pcs',
            requestedDueDate: null,
            supplierProductCode: 'SUP-1',
          },
        ],
      });
      expect(rendered.subject).toContain('[ref:INQ-2026-1]');
      expect(rendered.bodyText).toContain('Tool <b>unsafe</b>');
      expect(rendered.bodyHtml).toContain('Tool &lt;b&gt;unsafe&lt;/b&gt;');
      expect(rendered.bodyHtml).not.toContain('<script>');
      if (language === 'he') expect(rendered.bodyHtml).toContain('dir="rtl"');
    },
  );

  it('grants the default purchaser the existing email.send boundary', () => {
    const purchaser = DEFAULT_ROLE_CATALOG.find(
      (role) => role.code === 'purchaser',
    );
    expect(purchaser?.permissions).toContain('email.send');
  });

  it('keeps delivery context controller permission read-only', () => {
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        ProcurementController.prototype.getSupplierInquiryDeliveryContext,
      ),
    ).toEqual(['purchase_order.read', 'companies.read']);
  });
});

describe('SupplierInquiryDeliveryService deterministic workflow', () => {
  const tenantId = '11111111-1111-4111-8111-111111111111';
  const actor: AuthUser = {
    id: '22222222-2222-4222-8222-222222222222',
    tenantId,
    login: 'buyer@example.test',
    displayName: 'Buyer',
    version: '2026-07-12T00:00:00.000Z',
    fingerprint: 'unit-fingerprint',
    roles: ['purchaser'],
    permissions: [
      'inbox.write',
      'purchase_order.write',
      'email.send',
      'tasks.write',
    ],
  };
  const identity: OutboundEmailIdentity = {
    id: 'gmail:33333333-3333-4333-8333-333333333333',
    provider: 'gmail',
    connectionId: '33333333-3333-4333-8333-333333333333',
    actorUserId: actor.id,
    ownership: 'personal',
    fromEmail: 'buyer@delta.test',
    displayName: 'Buyer',
    version: '2026-07-12T00:00:00.000Z',
    fingerprint: 'unit-fingerprint',
    authorizationVersion: 'auth-v1',
    authorizationFingerprint: 'b'.repeat(64),
    ready: true,
    reason: null,
  };

  function harness(options?: {
    actorTenantId?: string;
    gatewayError?: OutboundEmailGatewayError;
    finalAuditFailsOnce?: boolean;
    taskFailsOnce?: boolean;
    statusAfterProvider?: string;
    senderError?: Error;
    salesOrderSource?: boolean;
  }) {
    const inquiryId = '44444444-4444-4444-8444-444444444444';
    const supplierId = '55555555-5555-4555-8555-555555555555';
    const rfqId = '66666666-6666-4666-8666-666666666666';
    const channelId = '77777777-7777-4777-8777-777777777777';
    const updatedAt = new Date('2026-07-12T00:00:00.000Z');
    const inquiry: Record<string, any> = {
      id: inquiryId,
      tenantId,
      inquiryNo: 'INQ-2026-TEST',
      status: 'draft',
      deliveryState: 'not_sent',
      currentDeliveryId: null,
      supplierCompanyId: supplierId,
      supplierCompanyName: 'Supplier',
      sourceRfqId: options?.salesOrderSource ? null : rfqId,
      updatedAt,
      notes: null,
      linesCount: 1,
      supplierCompany: {
        id: supplierId,
        displayName: 'Supplier',
        communicationLanguage: 'en',
        channels: [
          {
            id: channelId,
            platform: 'email',
            externalId: 'rfq@supplier.test',
            label: 'RFQ',
            capabilities: ['supplier_inquiry'],
            isActive: true,
          },
        ],
        contacts: [],
      },
      sourceRfq: options?.salesOrderSource
        ? null
        : { id: rfqId, rfqNo: 'RFQ-2026-TEST' },
      demandGroup: {
        deadlineAt: new Date('2026-08-01T00:00:00.000Z'),
        sourceSalesOrderId: options?.salesOrderSource
          ? '99999999-9999-4999-8999-999999999999'
          : null,
        sourceSalesOrderNoSnapshot: options?.salesOrderSource
          ? 'SO-2026-TEST'
          : null,
      },
      lines: [
        {
          id: '88888888-8888-4888-8888-888888888888',
          lineNo: 1,
          requestedText: 'Tool',
          quantity: 5,
          uom: 'pcs',
          requestedDueDate: null,
          supplierProductCode: 'SUP-1',
        },
      ],
      sentAt: null,
    };
    let operation: Record<string, any> | null = null;
    let delivery: Record<string, any> | null = null;
    let attempt: Record<string, any> | null = null;
    const executeRaw = jest.fn().mockResolvedValue(1);
    const db: Record<string, any> = {
      connectionEnabled: true,
      $executeRaw: executeRaw,
      tenant: {
        findUnique: jest.fn().mockResolvedValue({ name: 'Delta' }),
      },
      procSupplierInquiry: {
        findFirst: jest.fn().mockImplementation(async () => inquiry),
        update: jest.fn().mockImplementation(async ({ data }) => {
          Object.assign(inquiry, data, {
            updatedAt: new Date('2026-07-12T00:01:00.000Z'),
          });
          return inquiry;
        }),
      },
      procSupplierInquiryDeliveryOperation: {
        findUnique: jest.fn().mockImplementation(async ({ where }) => {
          const requested =
            where.tenantId_supplierInquiryId_kind_operationKeyHash;
          if (
            operation &&
            operation.kind === requested.kind &&
            operation.operationKeyHash === requested.operationKeyHash
          ) {
            return { ...operation, delivery, supplierInquiry: inquiry };
          }
          return null;
        }),
        create: jest.fn().mockImplementation(async ({ data }) => {
          operation = { ...data, responseJson: null };
          return operation;
        }),
        update: jest.fn().mockImplementation(async ({ data }) => {
          Object.assign(operation!, data);
          return operation;
        }),
        findFirstOrThrow: jest.fn().mockImplementation(async () => {
          if (!operation) throw new Error('operation missing');
          return operation;
        }),
      },
      procSupplierInquiryDelivery: {
        findFirst: jest.fn().mockImplementation(async ({ where }) => {
          if (!delivery) return null;
          if (where?.id && where.id !== delivery.id) return null;
          if (where?.status && where.status !== delivery.status) return null;
          return delivery;
        }),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockImplementation(async ({ data }) => {
          attempt = {
            ...data.attempts.create,
            deliveryId: data.id,
            providerMessageId: null,
          };
          delivery = {
            ...data,
            attempts: [attempt],
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          return delivery;
        }),
        update: jest.fn().mockImplementation(async ({ data }) => {
          Object.assign(delivery!, data);
          return delivery;
        }),
        findFirstOrThrow: jest.fn().mockImplementation(async () => {
          if (!delivery) throw new Error('delivery missing');
          return {
            ...delivery,
            supplierInquiry: inquiry,
            attempts: attempt ? [attempt] : [],
          };
        }),
      },
      procSupplierInquiryDeliveryAttempt: {
        update: jest.fn().mockImplementation(async ({ data }) => {
          Object.assign(attempt!, data);
          return attempt;
        }),
      },
      procSupplierResponse: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      task: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
    };
    db.$transaction = jest
      .fn()
      .mockImplementation(async (callback) => callback(db));
    const send = jest.fn().mockImplementation(async (command) => {
      if (options?.statusAfterProvider)
        inquiry.status = options.statusAfterProvider;
      if (options?.gatewayError) throw options.gatewayError;
      return {
        provider: 'gmail',
        identityId: identity.id,
        fromEmail: identity.fromEmail,
        rfcMessageId: command.rfcMessageId,
        providerMessageId: 'gmail-message-1',
        acceptedAt: '2026-07-12T00:00:30.000Z',
      };
    });
    const gateway = {
      listIdentities: jest.fn().mockResolvedValue([identity]),
      resolveIdentity: options?.senderError
        ? jest.fn().mockRejectedValue(options.senderError)
        : jest.fn().mockResolvedValue(identity),
      send,
    };
    const transition = jest.fn().mockResolvedValue({ task: {}, audits: [] });
    if (options?.taskFailsOnce) {
      transition.mockRejectedValueOnce(new Error('task failure'));
    }
    const tasks = {
      ensureCaptureTask: jest.fn().mockResolvedValue({ id: randomUUID() }),
      transitionControlledSourceTask: transition,
      resolveControlledSourceTask: jest.fn().mockResolvedValue({
        task: {},
        audits: [],
      }),
    };
    const recordEventDurably = jest.fn().mockResolvedValue({
      id: randomUUID(),
      tenantId,
    });
    if (options?.finalAuditFailsOnce) {
      recordEventDurably.mockRejectedValueOnce(new Error('audit failure'));
    }
    const audit = { recordEventDurably, rememberEvent: jest.fn() };
    const procurement = {
      reloadFromDb: jest.fn().mockResolvedValue(undefined),
    };
    const service = new SupplierInquiryDeliveryService(
      db as never,
      { getTenantId: () => tenantId } as never,
      gateway as never,
      tasks as never,
      audit as never,
      procurement as never,
    );
    const request = {
      expectedVersion: updatedAt.toISOString(),
      recipientCandidateId: `channel:${channelId}`,
      senderIdentityId: identity.id,
      language: 'en' as const,
      note: 'Please quote.',
    };
    return {
      service,
      actor: { ...actor, tenantId: options?.actorTenantId ?? tenantId },
      inquiry,
      request,
      send,
      gateway,
      tasks,
      audit,
      procurement,
      db,
      state: () => ({ operation, delivery, attempt }),
    };
  }

  it('replays the same key exactly and never calls the provider twice', async () => {
    const h = harness();
    const first = await h.service.createDelivery(
      h.inquiry.id,
      h.request,
      h.actor,
      'same-key',
    );
    const replay = await h.service.createDelivery(
      h.inquiry.id,
      h.request,
      h.actor,
      'same-key',
    );
    expect(replay).toMatchObject({
      deliveryId: first.deliveryId,
      replayed: true,
    });
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('GET context is read-only and actions reflect actor mutation permissions', async () => {
    const h = harness();
    const readOnlyActor = {
      ...h.actor,
      permissions: ['purchase_order.read', 'companies.read'],
    };
    const context = await h.service.getContext(
      h.inquiry.id,
      readOnlyActor,
      'en',
    );
    expect(context.actions).toEqual({
      canSend: false,
      canResolveUnknown: false,
    });
    expect((h.service as any).prisma.$transaction).not.toHaveBeenCalled();
    expect(context.latestResponse).toBeNull();
    expect(h.db.procSupplierResponse.findFirst).not.toHaveBeenCalled();
    expect(h.tasks.ensureCaptureTask).not.toHaveBeenCalled();
    expect(h.audit.recordEventDurably).not.toHaveBeenCalled();
  });

  it('loads and renders an inquiry sourced directly from a confirmed sales order', async () => {
    const h = harness({ salesOrderSource: true });

    const context = await h.service.getContext(h.inquiry.id, h.actor, 'en');

    expect(context.inquiry).toMatchObject({
      sourceType: 'sales_order',
      sourceRfqId: null,
      sourceRfqNo: null,
      sourceSalesOrderId: '99999999-9999-4999-8999-999999999999',
      sourceSalesOrderNo: 'SO-2026-TEST',
      sourceReferenceNo: 'SO-2026-TEST',
    });
    expect(context.preview.subject).toContain('SO-2026-TEST');
    expect(context.blockers).toEqual([]);
  });

  it('recovers the latest persisted manual response and reviewed revision for a clean browser', async () => {
    const h = harness();
    const responseId = '99999999-9999-4999-8999-999999999999';
    const revisionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const offerId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    h.db.procSupplierResponse.findFirst.mockResolvedValue({
      id: responseId,
      tenantId,
      supplierInquiryId: h.inquiry.id,
      sourceKind: 'manual_entry',
      sourceChannel: 'whatsapp',
      sourceExternalId: 'wa-42',
      sourceOccurredAt: new Date('2026-07-12T09:30:00.000Z'),
      evidenceManifestHash: 'immutable-manifest',
      attestationNote: 'Recorded from the supplier WhatsApp account.',
      senderSnapshot: 'Supplier sales desk',
      bodyTextSnapshot: 'USD 12 per piece, delivery in 7 days.',
      parseStatus: 'parsed',
      parseFailure: null,
      sourceThreadId: null,
      sourceMessageId: null,
      createdAt: new Date('2026-07-12T09:31:00.000Z'),
      supplierInquiry: {
        id: h.inquiry.id,
        demandGroupId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      },
      evidenceArtifacts: [],
      revisions: [
        {
          id: revisionId,
          tenantId,
          responseId,
          version: 2,
          kind: 'manual_correction',
          status: 'reviewed',
          supersedesRevisionId: null,
          supplierReference: 'SUP-42',
          currencyCode: 'USD',
          validUntil: null,
          leadTimeDays: 7,
          paymentTerms: null,
          incoterm: null,
          notes: null,
          createdAt: new Date('2026-07-12T09:35:00.000Z'),
          lines: [
            {
              id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
              inquiryLineId: h.inquiry.lines[0].id,
              lineNo: 1,
              disposition: 'quoted',
              descriptionSnapshot: 'Tool',
              supplierProductCode: 'SUP-1',
              quotedQty: { toString: () => '5' },
              uom: 'pcs',
              unitPrice: { toString: () => '12' },
              currencyCode: 'USD',
              leadTimeDays: 7,
              moq: null,
              qtyMultiple: null,
              validUntil: null,
              alternativeProductId: null,
              supplierNote: null,
            },
          ],
          reviewedOffer: {
            id: offerId,
            offerNo: 'OFF-42',
            status: 'reviewed',
            supplierInquiryId: h.inquiry.id,
          },
        },
      ],
    });
    h.db.task.findFirst.mockResolvedValue({ id: 'task-42' });

    const context = await h.service.getContext(h.inquiry.id, h.actor, 'en');

    expect(context.latestResponse).toEqual(
      expect.objectContaining({
        kind: 'manual',
        draft: expect.objectContaining({
          sourceChannel: 'whatsapp',
          senderSnapshot: 'Supplier sales desk',
          responseText: 'USD 12 per piece, delivery in 7 days.',
        }),
        capture: expect.objectContaining({
          responseId,
          taskId: 'task-42',
          revision: expect.objectContaining({ id: revisionId, version: 2 }),
          reviewed: expect.objectContaining({
            offer: expect.objectContaining({ id: offerId }),
          }),
        }),
      }),
    );
    expect(h.db.procSupplierResponse.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tenantId,
          supplierInquiryId: h.inquiry.id,
          sourceKind: { in: ['manual_entry', 'manual_upload'] },
        }),
      }),
    );
  });

  it('recovers uploaded evidence and its parser state for a clean browser', async () => {
    const h = harness();
    const responseId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    h.db.procSupplierResponse.findFirst.mockResolvedValue({
      id: responseId,
      tenantId,
      supplierInquiryId: h.inquiry.id,
      sourceKind: 'manual_upload',
      sourceChannel: 'file',
      sourceExternalId: 'upload-42',
      sourceOccurredAt: new Date('2026-07-12T09:30:00.000Z'),
      evidenceManifestHash: 'upload-manifest',
      attestationNote: 'Uploaded from the supplier mailbox.',
      senderSnapshot: 'Supplier sales desk',
      bodyTextSnapshot: '',
      parseStatus: 'failed',
      parseFailure: 'OCR provider unavailable',
      sourceThreadId: null,
      sourceMessageId: null,
      createdAt: new Date('2026-07-12T09:31:00.000Z'),
      supplierInquiry: {
        id: h.inquiry.id,
        demandGroupId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      },
      evidenceArtifacts: [
        {
          fileNameSnapshot: 'offer.pdf',
          byteSize: 2048,
          declaredMimeType: 'application/pdf',
          detectedMimeType: 'application/pdf',
          capturedAt: new Date('2026-07-12T09:31:00.000Z'),
        },
      ],
      revisions: [],
    });
    h.db.task.findFirst.mockResolvedValue({ id: 'upload-task-42' });

    const context = await h.service.getContext(h.inquiry.id, h.actor, 'en');

    expect(context.latestResponse).toEqual(
      expect.objectContaining({
        kind: 'uploaded',
        draft: expect.objectContaining({
          files: [
            expect.objectContaining({
              name: 'offer.pdf',
              size: 2048,
              type: 'application/pdf',
            }),
          ],
        }),
        capture: expect.objectContaining({
          responseId,
          taskId: 'upload-task-42',
          fileCount: 1,
          parse: expect.objectContaining({
            parseStatus: 'failed',
            parseFailure: 'OCR provider unavailable',
            latestRevision: null,
          }),
        }),
      }),
    );
  });

  it('rejects a changed request under the same key before provider call', async () => {
    const h = harness();
    await h.service.createDelivery(
      h.inquiry.id,
      h.request,
      h.actor,
      'same-key',
    );
    await expect(
      h.service.createDelivery(
        h.inquiry.id,
        { ...h.request, note: 'Changed' },
        h.actor,
        'same-key',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('denies cross-tenant actors before resolving sender or recipient', async () => {
    const h = harness({
      actorTenantId: '99999999-9999-4999-8999-999999999999',
    });
    await expect(
      h.service.createDelivery(h.inquiry.id, h.request, h.actor, 'key'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.gateway.resolveIdentity).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
  });

  it('rejects a foreign recipient candidate before provider call', async () => {
    const h = harness();
    await expect(
      h.service.createDelivery(
        h.inquiry.id,
        { ...h.request, recipientCandidateId: `contact:${randomUUID()}` },
        h.actor,
        'key',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(h.send).not.toHaveBeenCalled();
  });

  it('rejects a foreign sender identity before provider call', async () => {
    const h = harness({
      senderError: new ForbiddenException('Foreign identity'),
    });
    await expect(
      h.service.createDelivery(h.inquiry.id, h.request, h.actor, 'key'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.send).not.toHaveBeenCalled();
  });

  it('persists a preflight failure and opens controlled work', async () => {
    const h = harness({
      gatewayError: new OutboundEmailGatewayError(
        'before_submission',
        'TOKEN_REFRESH_FAILED',
        'Token refresh failed',
      ),
    });
    const result = await h.service.createDelivery(
      h.inquiry.id,
      h.request,
      h.actor,
      'key',
    );
    expect(result.status).toBe('failed_before_send');
    expect(h.inquiry.deliveryState).toBe('failed_before_send');
    expect(h.tasks.ensureCaptureTask).toHaveBeenCalledTimes(1);
    expect(h.tasks.transitionControlledSourceTask).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'open' }),
      h.actor,
      expect.anything(),
    );
  });

  it('requires current delivery lineage for every non-initial send', async () => {
    const h = harness({
      gatewayError: new OutboundEmailGatewayError(
        'before_submission',
        'TOKEN_REFRESH_FAILED',
        'Token refresh failed',
      ),
    });
    await h.service.createDelivery(h.inquiry.id, h.request, h.actor, 'first');
    const currentVersion = h.inquiry.updatedAt.toISOString();
    await expect(
      h.service.createDelivery(
        h.inquiry.id,
        { ...h.request, expectedVersion: currentVersion },
        h.actor,
        'second',
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'DELIVERY_RETRY_LINEAGE_REQUIRED',
      }),
    });
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('keeps post-submission exceptions unknown and same-key replay does not resend', async () => {
    const h = harness({
      gatewayError: new OutboundEmailGatewayError(
        'outcome_unknown',
        'NETWORK_TIMEOUT',
        'Network timeout',
      ),
    });
    const first = await h.service.createDelivery(
      h.inquiry.id,
      h.request,
      h.actor,
      'key',
    );
    const replay = await h.service.createDelivery(
      h.inquiry.id,
      h.request,
      h.actor,
      'key',
    );
    expect(first.status).toBe('outcome_unknown');
    expect(replay.replayed).toBe(true);
    expect(h.inquiry.status).toBe('draft');
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('atomically records sent state, waiting Task, durable audit and cache reload', async () => {
    const h = harness();
    const result = await h.service.createDelivery(
      h.inquiry.id,
      h.request,
      h.actor,
      'key',
    );
    expect(result).toMatchObject({ status: 'sent', inquiryStatus: 'sent' });
    expect(h.state().attempt).toMatchObject({
      status: 'sent',
      providerMessageId: 'gmail-message-1',
    });
    expect(h.tasks.transitionControlledSourceTask).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'waiting',
        waitingPartyType: 'supplier',
      }),
      h.actor,
      expect.anything(),
    );
    expect(h.audit.recordEventDurably).toHaveBeenCalled();
    expect(h.procurement.reloadFromDb).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['audit', { finalAuditFailsOnce: true }],
    ['task', { taskFailsOnce: true }],
  ] as const)(
    '%s finalizer failure never calls provider twice and becomes recoverable unknown',
    async (_label, options) => {
      const h = harness(options);
      await expect(
        h.service.createDelivery(h.inquiry.id, h.request, h.actor, 'key'),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(h.send).toHaveBeenCalledTimes(1);
      expect(h.inquiry.deliveryState).toBe('outcome_unknown');
      expect(h.state().delivery).toMatchObject({ status: 'outcome_unknown' });
    },
  );

  it.each(['answered', 'partially_answered'])(
    'does not downgrade a concurrent %s response to sent',
    async (status) => {
      const h = harness({ statusAfterProvider: status });
      const result = await h.service.createDelivery(
        h.inquiry.id,
        h.request,
        h.actor,
        'key',
      );
      expect(result.inquiryStatus).toBe(status);
      expect(h.inquiry.status).toBe(status);
      expect(result.status).toBe('sent');
      expect(h.tasks.resolveControlledSourceTask).toHaveBeenCalledWith(
        expect.objectContaining({
          sourceId: h.inquiry.id,
          resolution: 'supplier_response_already_present',
        }),
        h.actor,
        expect.anything(),
      );
    },
  );

  it.each(['confirmed_delivered', 'confirmed_not_delivered'] as const)(
    'requires evidence and resolves unknown as %s without another provider call',
    async (decision) => {
      const h = harness({
        gatewayError: new OutboundEmailGatewayError(
          'outcome_unknown',
          'TIMEOUT',
          'Unknown',
        ),
      });
      const unknown = await h.service.createDelivery(
        h.inquiry.id,
        h.request,
        h.actor,
        'send-key',
      );
      await expect(
        h.service.resolveUnknown(
          unknown.deliveryId,
          { decision, evidenceNote: '' },
          h.actor,
          'resolve-empty',
        ),
      ).rejects.toThrow('evidenceNote is required');
      const resolved = await h.service.resolveUnknown(
        unknown.deliveryId,
        { decision, evidenceNote: 'Verified with supplier and provider logs.' },
        h.actor,
        `resolve-${decision}`,
      );
      expect(resolved.status).toBe(decision);
      expect(h.send).toHaveBeenCalledTimes(1);
      expect(h.inquiry.deliveryState).toBe(decision);
      expect(h.state().delivery?.activeSlot).toBe(
        decision === 'confirmed_delivered' ? 'initial' : null,
      );
    },
  );

  it('keeps reviewed-response work done and rejects contradictory not-delivered resolution', async () => {
    const h = harness({
      gatewayError: new OutboundEmailGatewayError(
        'outcome_unknown',
        'TIMEOUT',
        'Unknown',
      ),
    });
    const unknown = await h.service.createDelivery(
      h.inquiry.id,
      h.request,
      h.actor,
      'reviewed-send',
    );
    h.inquiry.status = 'answered';
    const auditCalls = h.audit.recordEventDurably.mock.calls.length;
    await expect(
      h.service.resolveUnknown(
        unknown.deliveryId,
        {
          decision: 'confirmed_not_delivered',
          evidenceNote: 'Contradictory manual claim.',
        },
        h.actor,
        'reviewed-not-delivered',
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'DELIVERY_RESOLUTION_CONTRADICTS_RESPONSE',
      }),
    });
    expect(h.inquiry.deliveryState).toBe('outcome_unknown');
    expect(h.audit.recordEventDurably).toHaveBeenCalledTimes(auditCalls);
    const delivered = await h.service.resolveUnknown(
      unknown.deliveryId,
      {
        decision: 'confirmed_delivered',
        evidenceNote: 'Reviewed response is durable evidence.',
      },
      h.actor,
      'reviewed-delivered',
    );
    expect(delivered.inquiryStatus).toBe('answered');
    expect(h.tasks.resolveControlledSourceTask).toHaveBeenCalledWith(
      expect.objectContaining({ sourceId: h.inquiry.id }),
      h.actor,
      expect.anything(),
    );
  });
});
