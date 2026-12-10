import { createHash, randomUUID } from 'node:crypto';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import {
  OutboundEmailGatewayError,
  type OutboundEmailIdentity,
} from '../email/outbound-email.types';
import { AuditService } from '../users/audit.service';
import { QuotationDeliveryService } from './quotation-delivery.service';
import type { CreateQuotationDeliveryRequest } from './quotation-delivery.types';
import type {
  QuotationApprovalContext,
  QuotationRevision,
} from './quotations.types';
import { quotationRevisionSnapshotHash } from './quotation-revision-snapshot';

jest.setTimeout(120_000);

const testPostgresUrl = process.env.TEST_POSTGRES_URL;
const describePostgres =
  process.env.U15_QUOTATION_DELIVERY_PG_TESTS === 'true' && testPostgresUrl
    ? describe
    : describe.skip;

describePostgres('quotation email delivery PostgreSQL contract', () => {
  const tenantId = randomUUID();
  const foreignTenantId = randomUUID();
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'quotation.sender.pg@example.test',
    displayName: 'Quotation PG Sender',
    roles: ['sales_manager'],
    permissions: [
      'quotation.read',
      'quotation.manage',
      'companies.read',
      'email.send',
    ],
  };
  const approverId = randomUUID();
  const otherActor: AuthUser = {
    ...actor,
    id: randomUUID(),
    login: 'quotation.other-manager.pg@example.test',
    displayName: 'Other Quotation Manager',
  };
  const breakGlassActor: AuthUser = {
    ...actor,
    id: randomUUID(),
    login: 'quotation.break-glass.pg@example.test',
    displayName: 'Quotation Break Glass',
    permissions: [...actor.permissions, 'settings.manage'],
  };
  const identity: OutboundEmailIdentity = {
    id: `smtp:${randomUUID()}`,
    provider: 'smtp',
    connectionId: randomUUID(),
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
  const tenantContext = { getTenantId: () => tenantId };
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalAutoConnect = process.env.DATABASE_AUTO_CONNECT;
  let prisma: PrismaService;
  let audit: AuditService;
  let service: QuotationDeliveryService;
  let connected = false;
  const send = jest.fn();
  const resolveIdentity = jest.fn();
  const findSentByMessageId = jest.fn();
  const reloadQuotation = jest.fn().mockResolvedValue(undefined);
  const reloadDocuments = jest.fn().mockResolvedValue(undefined);
  const reloadRfqs = jest.fn().mockResolvedValue(undefined);

  interface Fixture {
    quotationId: string;
    quotationNo: string;
    revision: QuotationRevision;
    approval: QuotationApprovalContext;
    companyId: string;
    contactId: string;
    documentId: string;
    pdf: Buffer;
    request: CreateQuotationDeliveryRequest;
    rfqId: string;
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = testPostgresUrl;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(tenantContext as never);
    await prisma.connectIfConfigured();
    connected = true;
    await prisma.tenant.createMany({
      data: [
        {
          id: tenantId,
          name: 'U15 Delivery PG',
          slug: `u15-delivery-${randomUUID()}`,
          trialEndsAt: new Date('2030-01-01T00:00:00.000Z'),
          isTestTenant: true,
        },
        {
          id: foreignTenantId,
          name: 'U15 Delivery Foreign PG',
          slug: `u15-delivery-foreign-${randomUUID()}`,
          trialEndsAt: new Date('2030-01-01T00:00:00.000Z'),
          isTestTenant: true,
        },
      ],
    });
    await prisma.authUser.createMany({
      data: [
        {
          id: actor.id,
          tenantId,
          login: actor.login,
          displayName: actor.displayName,
          rolesJson: actor.roles,
          permissionsJson: actor.permissions,
        },
        {
          id: approverId,
          tenantId,
          login: 'quotation.approver.pg@example.test',
          displayName: 'Quotation PG Approver',
          rolesJson: ['director'],
          permissionsJson: ['quotation.approve'],
        },
        {
          id: otherActor.id,
          tenantId,
          login: otherActor.login,
          displayName: otherActor.displayName,
          rolesJson: otherActor.roles,
          permissionsJson: otherActor.permissions,
        },
        {
          id: breakGlassActor.id,
          tenantId,
          login: breakGlassActor.login,
          displayName: breakGlassActor.displayName,
          rolesJson: breakGlassActor.roles,
          permissionsJson: breakGlassActor.permissions,
        },
      ],
    });
    audit = new AuditService(
      prisma,
      tenantContext as never,
      { get: () => undefined } as never,
    );
    const gateway = {
      listIdentities: jest.fn().mockResolvedValue([identity]),
      resolveIdentity,
      send,
      findSentByMessageId,
    };
    const rfqs = {
      persistQuotationLinkTx: jest.fn(
        async (
          tx: typeof prisma,
          rfqId: string,
          quotation: {
            id: string;
            quotationNo: string;
            status: string;
            currentRevisionNo: number;
          },
          at: string,
        ) => {
          const row = await tx.salesRfq.findFirstOrThrow({
            where: { id: rfqId, tenantId },
          });
          const linked = Array.isArray(row.linkedQuotationsJson)
            ? (row.linkedQuotationsJson as Array<Record<string, unknown>>)
            : [];
          const next = [
            quotation,
            ...linked.filter((item) => item.id !== quotation.id),
          ];
          const timeline = Array.isArray(row.timelineJson)
            ? (row.timelineJson as Array<Record<string, unknown>>)
            : [];
          await tx.salesRfq.updateMany({
            where: { id: rfqId, tenantId },
            data: {
              status: 'quoted',
              linkedQuotationsJson: next,
              timelineJson: [
                {
                  at,
                  label: `Quotation ${quotation.quotationNo} linked`,
                  actor: 'Sales Manager',
                },
                ...timeline,
              ],
            },
          });
        },
      ),
      reloadFromDb: reloadRfqs,
    };
    service = new QuotationDeliveryService(
      prisma,
      tenantContext as never,
      gateway as never,
      audit,
      rfqs as never,
      { reloadFromDb: reloadQuotation } as never,
      { reloadFromDb: reloadDocuments } as never,
    );
  });

  beforeEach(() => {
    send.mockReset();
    resolveIdentity.mockReset().mockImplementation(async (identityId: string) => {
      if (identityId !== identity.id) {
        throw new OutboundEmailGatewayError(
          'before_submission',
          'EMAIL_IDENTITY_NOT_FOUND',
          'Identity unavailable',
        );
      }
      return identity;
    });
    findSentByMessageId.mockReset().mockResolvedValue({
      status: 'unknown',
      providerMessageId: null,
    });
  });

  afterAll(async () => {
    try {
      if (!connected) return;
      await prisma.salesQuotation.updateMany({
        where: { tenantId },
        data: {
          status: 'draft',
          deliveryState: 'not_sent',
          currentDeliveryId: null,
          sentAt: null,
          sentByUserId: null,
        },
      });
      await prisma.salesQuotationDeliveryOperation.deleteMany({
        where: { tenantId },
      });
      await prisma.salesQuotationDeliveryAttempt.deleteMany({
        where: { tenantId },
      });
      await prisma.salesQuotationDelivery.deleteMany({ where: { tenantId } });
      await prisma.docGeneratedDocument.deleteMany({ where: { tenantId } });
      await prisma.authAuditEvent.deleteMany({ where: { tenantId } });
      await prisma.salesQuotation.deleteMany({ where: { tenantId } });
      await prisma.salesRfq.deleteMany({ where: { tenantId } });
      await prisma.crmContact.deleteMany({
        where: { company: { tenantId: { in: [tenantId, foreignTenantId] } } },
      });
      await prisma.crmCompanyChannel.deleteMany({
        where: { tenantId: { in: [tenantId, foreignTenantId] } },
      });
      await prisma.crmCompany.deleteMany({
        where: { tenantId: { in: [tenantId, foreignTenantId] } },
      });
      await prisma.authUser.deleteMany({ where: { tenantId } });
      // Tenant INSERT creates these rows; no FK/cascade removes them on delete.
      await prisma.emailSecurityState.deleteMany({
        where: { tenantId: { in: [tenantId, foreignTenantId] } },
      });
      await prisma.tenant.deleteMany({
        where: { id: { in: [tenantId, foreignTenantId] } },
      });
    } finally {
      if (connected) await prisma.$disconnect();
      if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = originalDatabaseUrl;
      if (originalAutoConnect === undefined) delete process.env.DATABASE_AUTO_CONNECT;
      else process.env.DATABASE_AUTO_CONNECT = originalAutoConnect;
    }
  });

  async function fixture(options: {
    approvalValid?: boolean;
    documentRevisionNo?: number;
    quantity?: number | null;
  } = {}): Promise<Fixture> {
    const quotationId = randomUUID();
    const companyId = randomUUID();
    const contactId = randomUUID();
    const channelId = randomUUID();
    const rfqId = randomUUID();
    const documentId = randomUUID();
    const suffix = quotationId.slice(0, 8);
    const quotationNo = `QT-PG-${suffix}`;
    const revision: QuotationRevision = {
      revisionId: `revision-${quotationId}`,
      revisionNo: 1,
      status: options.approvalValid === false ? 'pending_approval' : 'approved',
      createdAt: '2026-07-14T08:00:00.000Z',
      sentAt: null,
      currencyCode: 'USD',
      exchangeRateAtQuote: '1.000000',
      validUntil: '2099-12-31T23:59:59.000Z',
      incoterm: 'EXW',
      paymentTerms: 'Net 30',
      subtotal: 'USD 100.00',
      totalAmount: 'USD 100.00',
      lines: [
        {
          id: `line-${quotationId}`,
          requestedText: 'Durable PG quotation line',
          productName: 'PG product',
          quantity: options.quantity === undefined ? 1 : options.quantity,
          uom: 'pcs',
          costPrice: 'USD 80.00',
          unitPrice: 'USD 100.00',
          lineTotal: 'USD 100.00',
          marginBand: 'watch',
          marginPct: 20,
        },
      ],
    };
    const revisionHash = quotationRevisionSnapshotHash(revision);
    const approval: QuotationApprovalContext = {
      revisionId: revision.revisionId,
      revisionNo: revision.revisionNo,
      revisionSnapshotHash: revisionHash,
      state: options.approvalValid === false ? 'requested' : 'approved',
      requestedBy: {
        userId: actor.id,
        login: actor.login,
        displayName: actor.displayName,
      },
      requestedAt: '2026-07-14T08:05:00.000Z',
      reasonSnapshot: 'Margin approval',
      policySnapshot: {
        approvalRequired: true,
        approvalReason: 'Margin approval',
        currencyCode: 'USD',
        totalAmount: revision.totalAmount,
        watchLinesCount: 1,
        thinLinesCount: 0,
      },
      ...(options.approvalValid === false
        ? {}
        : {
            decidedBy: {
              userId: approverId,
              login: 'quotation.approver.pg@example.test',
              displayName: 'Quotation PG Approver',
            },
            decidedAt: '2026-07-14T08:10:00.000Z',
            decisionReason: 'Approved',
          }),
    };
    const pdf = Buffer.from(`%PDF-1.7 ${quotationId} durable artifact %%EOF`);
    const pdfHash = createHash('sha256').update(pdf).digest('hex');
    await prisma.crmCompany.create({
      data: {
        id: companyId,
        tenantId,
        legalName: `Customer ${suffix}`,
        displayName: `Customer ${suffix}`,
        communicationLanguage: 'en',
        contacts: {
          create: {
            id: contactId,
            fullName: 'Primary Buyer',
            email: `buyer-${suffix}@customer.test`,
            isPrimary: true,
            isActive: true,
          },
        },
        channels: {
          create: {
            id: channelId,
            tenantId,
            platform: 'email',
            externalId: `commercial-${suffix}@customer.test`,
            label: 'Commercial',
            capabilities: ['quotation'],
            isActive: true,
          },
        },
      },
    });
    await prisma.salesRfq.create({
      data: {
        id: rfqId,
        tenantId,
        rfqNo: `RFQ-PG-${suffix}`,
        requesterCompanyId: companyId,
        requesterCompanyName: `Customer ${suffix}`,
        responsibleUserName: actor.displayName,
        status: 'pricing',
        receivedAt: new Date('2026-07-14T08:00:00.000Z'),
        linkedQuotationsJson: [],
        timelineJson: [],
      },
    });
    await prisma.salesQuotation.create({
      data: {
        id: quotationId,
        tenantId,
        quotationNo,
        status: options.approvalValid === false ? 'pending_approval' : 'approved',
        currentRevisionNo: 1,
        requesterCompanyId: companyId,
        requesterCompanyName: `Customer ${suffix}`,
        responsibleUserName: actor.displayName,
        currencyCode: 'USD',
        totalAmount: revision.totalAmount,
        validUntil: revision.validUntil,
        linkedRfqId: rfqId,
        linkedRfqNo: `RFQ-PG-${suffix}`,
        approvalRequired: true,
        approvalState: options.approvalValid === false ? 'requested' : 'approved',
        approvalContextJson: approval,
        revisionsJson: [revision],
        timelineJson: [],
      },
    });
    const sourceRevisionNo = options.documentRevisionNo ?? 1;
    await prisma.docGeneratedDocument.create({
      data: {
        id: documentId,
        tenantId,
        entityType: 'quotation',
        entityId: quotationId,
        documentType: 'quotation',
        language: 'en',
        version: 1,
        title: `Quotation ${quotationNo}`,
        htmlContent: '<p>Quotation</p>',
        sendStatus: 'created',
        createdByLogin: actor.login,
        documentLanguageSource: 'user_selected',
        legalSnapshotJson: {
          generatedByUserId: actor.id,
          generatedByLogin: actor.login,
          sourceRevisionSnapshotHash: revisionHash,
        },
        sourceRevisionId:
          sourceRevisionNo === 1 ? revision.revisionId : `revision-${sourceRevisionNo}`,
        sourceRevisionNo,
        renderSnapshotJson: {
          documentType: 'quotation',
          language: 'en',
          referenceNo: quotationNo,
          revisionNo: sourceRevisionNo,
          sourceRevisionSnapshotHash: revisionHash,
        },
        pdfContent: pdf,
        artifactSha256: pdfHash,
        artifactSize: pdf.length,
      },
    });
    return {
      quotationId,
      quotationNo,
      revision,
      approval,
      companyId,
      contactId,
      documentId,
      pdf,
      rfqId,
      request: {
        revisionId: revision.revisionId,
        revisionNo: revision.revisionNo,
        generatedDocumentId: documentId,
        recipientCandidateId: `contact:${contactId}`,
        senderIdentityId: identity.id,
        language: 'en',
        subject: `Approved quotation ${quotationNo}`,
        bodyText: 'Please find the approved quotation attached.',
      },
    };
  }

  function acceptedEvidence(rfcMessageId: string) {
    return {
      provider: identity.provider,
      identityId: identity.id,
      fromEmail: identity.fromEmail,
      rfcMessageId,
      providerMessageId: `provider-${randomUUID()}`,
      acceptedAt: new Date().toISOString(),
    };
  }

  it('persists reservation before provider, sends the exact PDF, then atomically finalizes domain/audit/RFQ state', async () => {
    const data = await fixture();
    send.mockImplementation(async (command: {
      rfcMessageId: string;
      attachments: Array<{ content: Uint8Array; sha256: string }>;
    }) => {
      const during = await prisma.salesQuotation.findFirstOrThrow({
        where: { id: data.quotationId, tenantId },
      });
      const reserved = await prisma.salesQuotationDelivery.findFirst({
        where: { tenantId, quotationId: data.quotationId, status: 'sending' },
        include: { attempts: true, operations: true },
      });
      const document = await prisma.docGeneratedDocument.findFirstOrThrow({
        where: { id: data.documentId, tenantId },
      });
      expect(during).toMatchObject({
        status: 'approved',
        deliveryState: 'sending',
        sentAt: null,
      });
      expect(document).toMatchObject({ sendStatus: 'created', sentAt: null });
      expect(reserved).toMatchObject({
        revisionId: data.revision.revisionId,
        documentId: data.documentId,
        recipientEmail: `buyer-${data.quotationId.slice(0, 8)}@customer.test`,
      });
      expect(reserved?.attempts).toHaveLength(1);
      expect(reserved?.operations).toHaveLength(1);
      expect(Buffer.from(command.attachments[0]!.content)).toEqual(data.pdf);
      expect(command.attachments[0]!.sha256).toBe(
        createHash('sha256').update(data.pdf).digest('hex'),
      );
      return acceptedEvidence(command.rfcMessageId);
    });

    const result = await service.createDelivery(
      data.quotationId,
      data.request,
      actor,
      `happy-${randomUUID()}`,
    );

    expect(result).toMatchObject({
      status: 'sent',
      quotationStatus: 'sent',
      generatedDocumentId: data.documentId,
      sentAt: expect.any(String),
    });
    const quotation = await prisma.salesQuotation.findFirstOrThrow({
      where: { id: data.quotationId, tenantId },
    });
    const document = await prisma.docGeneratedDocument.findFirstOrThrow({
      where: { id: data.documentId, tenantId },
    });
    const rfq = await prisma.salesRfq.findFirstOrThrow({
      where: { id: data.rfqId, tenantId },
    });
    expect(quotation).toMatchObject({
      status: 'sent',
      deliveryState: 'sent',
      sentAt: expect.any(Date),
      sentByUserId: actor.id,
    });
    expect(document).toMatchObject({ sendStatus: 'sent', sentAt: expect.any(Date) });
    expect((quotation.revisionsJson as unknown as QuotationRevision[])[0]).toMatchObject({
      status: 'sent',
      sentAt: expect.any(String),
    });
    expect(rfq.status).toBe('quoted');
    expect(rfq.linkedQuotationsJson).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: data.quotationId, status: 'sent' }),
      ]),
    );
    const auditRow = await prisma.authAuditEvent.findFirstOrThrow({
      where: {
        tenantId,
        entityId: data.quotationId,
        action: 'quotation.delivered',
      },
    });
    expect(auditRow.detailJson).toMatchObject({
      generatedDocumentId: data.documentId,
      preparerUserId: actor.id,
      editorUserId: actor.id,
      approverUserId: approverId,
      senderUserId: actor.id,
      recipientSourceType: 'contact',
      payloadHash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
  });

  it('replays the same request without a second provider call, rejects key drift, and collapses different-key races', async () => {
    const replayFixture = await fixture();
    send.mockImplementation(async (command: { rfcMessageId: string }) =>
      acceptedEvidence(command.rfcMessageId),
    );
    const key = `replay-${randomUUID()}`;
    const first = await service.createDelivery(
      replayFixture.quotationId,
      replayFixture.request,
      actor,
      key,
    );
    resolveIdentity.mockRejectedValue(
      new OutboundEmailGatewayError(
        'before_submission',
        'EMAIL_IDENTITY_NOT_FOUND',
        'Identity was disabled after the completed send',
      ),
    );
    const replay = await service.createDelivery(
      replayFixture.quotationId,
      replayFixture.request,
      actor,
      key,
    );
    expect(replay).toEqual({ ...first, replayed: true });
    expect(send).toHaveBeenCalledTimes(1);
    expect(resolveIdentity).toHaveBeenCalledTimes(1);
    await expect(
      service.createDelivery(
        replayFixture.quotationId,
        { ...replayFixture.request, subject: 'Changed request' },
        actor,
        key,
      ),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'IDEMPOTENCY_KEY_CONFLICT' }) });

    resolveIdentity.mockReset().mockImplementation(async (identityId: string) => {
      if (identityId !== identity.id) {
        throw new OutboundEmailGatewayError(
          'before_submission',
          'EMAIL_IDENTITY_NOT_FOUND',
          'Identity unavailable',
        );
      }
      return identity;
    });
    send.mockReset();
    const raceFixture = await fixture();
    let release!: () => void;
    const providerStarted = new Promise<void>((resolve) => {
      release = resolve;
    });
    let continueProvider!: () => void;
    const providerContinue = new Promise<void>((resolve) => {
      continueProvider = resolve;
    });
    send.mockImplementation(async (command: { rfcMessageId: string }) => {
      release();
      await providerContinue;
      return acceptedEvidence(command.rfcMessageId);
    });
    const firstRace = service.createDelivery(
      raceFixture.quotationId,
      raceFixture.request,
      actor,
      `race-a-${randomUUID()}`,
    );
    await providerStarted;
    const secondRace = service.createDelivery(
      raceFixture.quotationId,
      raceFixture.request,
      actor,
      `race-b-${randomUUID()}`,
    );
    await expect(secondRace).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DELIVERY_ALREADY_ACTIVE' }),
    });
    continueProvider();
    await expect(firstRace).resolves.toMatchObject({ status: 'sent' });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does not reserve or send an otherwise approved artifact for an unresolved quantity', async () => {
    const unresolved = await fixture({ quantity: null });
    const context = await service.getContext(unresolved.quotationId, actor);
    expect(context.blockers).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'QUOTATION_QUANTITY_REQUIRED' }),
    ]));
    await expect(service.createDelivery(unresolved.quotationId, unresolved.request, actor,
      `unknown-quantity-${randomUUID()}`)).rejects.toMatchObject({
      response: { code: 'QUOTATION_QUANTITY_REQUIRED', lineIds: [unresolved.revision.lines[0]!.id] },
    });
    expect(send).not.toHaveBeenCalled();
    expect(await prisma.salesQuotationDelivery.count({ where: { tenantId, quotationId: unresolved.quotationId } })).toBe(0);
    expect(await prisma.docGeneratedDocument.findFirstOrThrow({ where: { id: unresolved.documentId, tenantId } }))
      .toMatchObject({ sendStatus: 'created', sentAt: null });
  });

  it('rejects invalid approval, stale PDF content, foreign recipient, and unavailable identity before provider submission', async () => {
    const unapproved = await fixture({ approvalValid: false });
    await expect(
      service.createDelivery(
        unapproved.quotationId,
        unapproved.request,
        actor,
        `unapproved-${randomUUID()}`,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'CURRENT_REVISION_APPROVAL_REQUIRED' }),
    });

    const staleDocument = await fixture({ documentRevisionNo: 2 });
    await expect(
      service.createDelivery(
        staleDocument.quotationId,
        staleDocument.request,
        actor,
        `stale-doc-${randomUUID()}`,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'CURRENT_REVISION_PDF_REQUIRED' }),
    });

    // The dangerous stale-artifact case keeps the same revision id/no: a
    // layout-only edit changes the immutable revision hash, then gets approved,
    // while the previously rendered PDF still carries the old source hash.
    const staleSameRevision = await fixture();
    const editedRevision: QuotationRevision = {
      ...staleSameRevision.revision,
      layoutRows: [
        {
          id: randomUUID(),
          type: 'section',
          text: 'Layout added after the PDF was generated',
        },
        {
          type: 'product',
          lineId: staleSameRevision.revision.lines[0].id,
        },
      ],
    };
    const editedRevisionHash = quotationRevisionSnapshotHash(editedRevision);
    expect(editedRevisionHash).not.toBe(
      staleSameRevision.approval.revisionSnapshotHash,
    );
    await prisma.salesQuotation.update({
      where: { id: staleSameRevision.quotationId },
      data: {
        revisionsJson: [editedRevision],
        approvalContextJson: {
          ...staleSameRevision.approval,
          revisionSnapshotHash: editedRevisionHash,
        },
      },
    });
    await expect(
      service.createDelivery(
        staleSameRevision.quotationId,
        staleSameRevision.request,
        actor,
        `stale-same-revision-hash-${randomUUID()}`,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'CURRENT_REVISION_PDF_REQUIRED' }),
    });

    const foreignCompanyId = randomUUID();
    const foreignContactId = randomUUID();
    await prisma.crmCompany.create({
      data: {
        id: foreignCompanyId,
        tenantId: foreignTenantId,
        legalName: 'Foreign customer',
        displayName: 'Foreign customer',
        contacts: {
          create: {
            id: foreignContactId,
            fullName: 'Foreign contact',
            email: 'foreign@customer.test',
          },
        },
      },
    });
    const normal = await fixture();
    await expect(
      service.createDelivery(
        normal.quotationId,
        {
          ...normal.request,
          recipientCandidateId: `contact:${foreignContactId}`,
        },
        actor,
        `foreign-recipient-${randomUUID()}`,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'RECIPIENT_NOT_AVAILABLE' }),
    });
    await expect(
      service.createDelivery(
        normal.quotationId,
        { ...normal.request, senderIdentityId: `smtp:${randomUUID()}` },
        actor,
        `foreign-identity-${randomUUID()}`,
      ),
    ).rejects.toMatchObject({ code: 'EMAIL_IDENTITY_NOT_FOUND' });
    await expect(
      service.createDelivery(
        normal.quotationId,
        normal.request,
        { ...actor, tenantId: foreignTenantId },
        `foreign-actor-${randomUUID()}`,
      ),
    ).rejects.toThrow(/tenant/i);
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps domain and artifact unsent on pre-submit/unknown failures and resolves both outcomes explicitly', async () => {
    const failed = await fixture();
    send.mockRejectedValueOnce(
      new OutboundEmailGatewayError(
        'before_submission',
        'EMAIL_IDENTITY_CHANGED',
        'Identity changed',
      ),
    );
    await expect(
      service.createDelivery(
        failed.quotationId,
        failed.request,
        actor,
        `before-${randomUUID()}`,
      ),
    ).resolves.toMatchObject({ status: 'failed_before_send', sentAt: null });
    expect(
      await prisma.salesQuotation.findFirstOrThrow({
        where: { id: failed.quotationId, tenantId },
      }),
    ).toMatchObject({ status: 'approved', sentAt: null });
    expect(
      await prisma.docGeneratedDocument.findFirstOrThrow({
        where: { id: failed.documentId, tenantId },
      }),
    ).toMatchObject({ sendStatus: 'created', sentAt: null });

    const unknown = await fixture();
    send.mockRejectedValueOnce(
      new OutboundEmailGatewayError(
        'outcome_unknown',
        'SMTP_SEND_OUTCOME_UNKNOWN',
        'Socket reset',
      ),
    );
    const unknownResult = await service.createDelivery(
      unknown.quotationId,
      unknown.request,
      actor,
      `unknown-${randomUUID()}`,
    );
    expect(unknownResult).toMatchObject({ status: 'outcome_unknown', sentAt: null });
    await expect(
      service.createDelivery(
        unknown.quotationId,
        unknown.request,
        actor,
        `blind-resend-${randomUUID()}`,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DELIVERY_OUTCOME_UNKNOWN' }),
    });
    const resolvedNotDelivered = await service.resolveUnknown(
      unknownResult.deliveryId,
      {
        decision: 'confirmed_not_delivered',
        evidenceNote: 'SMTP log confirms rejection before relay acceptance.',
      },
      actor,
      `resolve-not-${randomUUID()}`,
    );
    expect(resolvedNotDelivered).toMatchObject({
      status: 'confirmed_not_delivered',
      sentAt: null,
    });

    findSentByMessageId.mockClear();
    const delivered = await fixture();
    send.mockRejectedValueOnce(
      new OutboundEmailGatewayError(
        'outcome_unknown',
        'SMTP_SEND_OUTCOME_UNKNOWN',
        'Socket reset',
      ),
    );
    const deliveredUnknown = await service.createDelivery(
      delivered.quotationId,
      delivered.request,
      actor,
      `unknown-delivered-${randomUUID()}`,
    );
    findSentByMessageId.mockResolvedValueOnce({
      status: 'confirmed_delivered',
      providerMessageId: 'gmail-sent-evidence',
    });
    const resolveKey = `resolve-delivered-${randomUUID()}`;
    const resolveRequest = {
      decision: 'confirmed_delivered' as const,
      evidenceNote: 'Provider sent-folder lookup matched the stable Message-ID.',
    };
    const resolvedDelivered = await service.resolveUnknown(
      deliveredUnknown.deliveryId,
      resolveRequest,
      actor,
      resolveKey,
    );
    expect(resolvedDelivered).toMatchObject({
      status: 'confirmed_delivered',
      quotationStatus: 'sent',
      sentAt: expect.any(String),
    });
    expect(
      await prisma.docGeneratedDocument.findFirstOrThrow({
        where: { id: delivered.documentId, tenantId },
      }),
    ).toMatchObject({ sendStatus: 'sent', sentAt: expect.any(Date) });
    expect(findSentByMessageId).toHaveBeenCalledTimes(1);
    findSentByMessageId.mockResolvedValue({
      status: 'confirmed_not_delivered',
      providerMessageId: null,
    });
    await expect(
      service.resolveUnknown(
        deliveredUnknown.deliveryId,
        resolveRequest,
        actor,
        resolveKey,
      ),
    ).resolves.toEqual({ ...resolvedDelivered, replayed: true });
    await expect(
      service.resolveUnknown(
        deliveredUnknown.deliveryId,
        { ...resolveRequest, evidenceNote: 'Changed operator evidence.' },
        actor,
        resolveKey,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'IDEMPOTENCY_KEY_CONFLICT' }),
    });
    expect(findSentByMessageId).toHaveBeenCalledTimes(1);
  });

  it('allows only the recorded sender or settings.manage break-glass to resolve unknown delivery and preserves sender authorship', async () => {
    const data = await fixture();
    send.mockRejectedValueOnce(
      new OutboundEmailGatewayError(
        'outcome_unknown',
        'SMTP_SEND_OUTCOME_UNKNOWN',
        'Socket reset',
      ),
    );
    const unknown = await service.createDelivery(
      data.quotationId,
      data.request,
      actor,
      `break-glass-unknown-${randomUUID()}`,
    );

    expect((await service.getContext(data.quotationId, actor)).actions).toMatchObject({
      canLookupProvider: true,
      canResolveUnknown: true,
    });
    expect(
      (await service.getContext(data.quotationId, otherActor)).actions,
    ).toMatchObject({ canLookupProvider: false, canResolveUnknown: false });
    expect(
      (await service.getContext(data.quotationId, breakGlassActor)).actions,
    ).toMatchObject({ canLookupProvider: false, canResolveUnknown: true });
    await expect(
      service.resolveUnknown(
        unknown.deliveryId,
        {
          decision: 'confirmed_delivered',
          evidenceNote: 'Unauthorized manager manual decision.',
        },
        otherActor,
        `other-resolve-${randomUUID()}`,
      ),
    ).rejects.toThrow(/recorded sender|break-glass/i);

    const resolved = await service.resolveUnknown(
      unknown.deliveryId,
      {
        decision: 'confirmed_delivered',
        evidenceNote: 'Break-glass review of the external delivery evidence.',
      },
      breakGlassActor,
      `break-glass-resolve-${randomUUID()}`,
    );
    expect(resolved).toMatchObject({ status: 'confirmed_delivered' });
    expect(findSentByMessageId).not.toHaveBeenCalled();
    const quotation = await prisma.salesQuotation.findFirstOrThrow({
      where: { id: data.quotationId, tenantId },
    });
    expect(quotation.sentByUserId).toBe(actor.id);
    expect(
      (quotation.timelineJson as Array<{ actor: string }>)[0]?.actor,
    ).toBe(actor.login);
    const delivery = await prisma.salesQuotationDelivery.findFirstOrThrow({
      where: { id: unknown.deliveryId, tenantId },
    });
    expect(delivery).toMatchObject({
      senderUserId: actor.id,
      senderLogin: actor.login,
      resolvedByUserId: breakGlassActor.id,
      resolvedByLogin: breakGlassActor.login,
    });
  });

  it('recovers a failed post-provider finalizer as unknown and replays without resending', async () => {
    const data = await fixture();
    send.mockImplementation(async (command: { rfcMessageId: string }) =>
      acceptedEvidence(command.rfcMessageId),
    );
    const originalRecord = audit.recordEventDurably.bind(audit);
    const auditSpy = jest
      .spyOn(audit, 'recordEventDurably')
      .mockRejectedValueOnce(new Error('injected finalizer failure'))
      .mockImplementation(originalRecord);
    const key = `finalizer-${randomUUID()}`;
    await expect(
      service.createDelivery(data.quotationId, data.request, actor, key),
    ).rejects.toBeInstanceOf(Error);
    const quotation = await prisma.salesQuotation.findFirstOrThrow({
      where: { id: data.quotationId, tenantId },
    });
    const document = await prisma.docGeneratedDocument.findFirstOrThrow({
      where: { id: data.documentId, tenantId },
    });
    expect(quotation).toMatchObject({
      status: 'approved',
      deliveryState: 'outcome_unknown',
      sentAt: null,
    });
    expect(document).toMatchObject({ sendStatus: 'created', sentAt: null });
    const replay = await service.createDelivery(
      data.quotationId,
      data.request,
      actor,
      key,
    );
    expect(replay).toMatchObject({ status: 'outcome_unknown', replayed: true });
    expect(send).toHaveBeenCalledTimes(1);
    auditSpy.mockRestore();
  });

  it('enforces immutable reservation snapshots and attempt lease invariants in PostgreSQL', async () => {
    const data = await fixture();
    send.mockRejectedValueOnce(
      new OutboundEmailGatewayError(
        'outcome_unknown',
        'SMTP_SEND_OUTCOME_UNKNOWN',
        'Socket reset',
      ),
    );
    const delivery = await service.createDelivery(
      data.quotationId,
      data.request,
      actor,
      `invariants-${randomUUID()}`,
    );
    await expect(
      prisma.$executeRawUnsafe(
        'UPDATE "sales_quotation_deliveries" SET "payloadHash" = $1 WHERE "id" = $2::uuid',
        'b'.repeat(64),
        delivery.deliveryId,
      ),
    ).rejects.toThrow(/immutable/i);
    await expect(
      prisma.$executeRawUnsafe(
        'UPDATE "sales_quotation_deliveries" SET "senderLogin" = $1 WHERE "id" = $2::uuid',
        'tampered-sender@example.test',
        delivery.deliveryId,
      ),
    ).rejects.toThrow(/immutable/i);
    const attempt = await prisma.salesQuotationDeliveryAttempt.findFirstOrThrow({
      where: { tenantId, deliveryId: delivery.deliveryId },
    });
    await expect(
      prisma.$executeRawUnsafe(
        'UPDATE "sales_quotation_delivery_attempts" SET "status" = $1, "leaseToken" = $2::uuid, "leaseUntil" = NOW() WHERE "id" = $3::uuid',
        'sent',
        randomUUID(),
        attempt.id,
      ),
    ).rejects.toThrow();
  });
});
