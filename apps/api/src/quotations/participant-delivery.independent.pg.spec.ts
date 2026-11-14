// pg-contract-database: feat131_u2_review_20261016 (owned; a per-run suffix is allowed)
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
  process.env.FEAT131_PG_TESTS === 'true' && testPostgresUrl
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
    if (testPostgresUrl !== process.env.DATABASE_URL || !/\/feat131_u2_review_20261016(?:_[a-z0-9_]+)?$/.test(testPostgresUrl ?? '')) throw Error('owned synthetic DB required');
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
          quantity: 1,
          uom: 'pcs',
          costPrice: 'USD 80.00',
          unitPrice: 'USD 100.00',
          lineTotal: 'USD 100.00',
          marginBand: 'watch',
          marginPct: 20,
        },
      ],
    };
    const dealerId = randomUUID();
    await prisma.crmCompany.create({data:{id:dealerId,tenantId,legalName:'Synthetic dealer',displayName:'Synthetic dealer'}});
    const dealerRole={companyId:dealerId,name:'Synthetic dealer'}, customerRole={companyId,name:`Customer ${suffix}`};
    revision.participants={schemaVersion:1,scheme:'customer_quote_dealer_order',dealer:dealerRole,endCustomer:customerRole,quoteRecipient:customerRole,buyerPayer:dealerRole,shipTo:customerRole,pricingParty:dealerRole};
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
        requesterCompanyId: dealerId,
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
        requesterCompanyId: dealerId,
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

  it('native delivery reserves and sends the exact revision recipient instead of header dealer, replay sends once', async()=>{
    const data=await fixture();
    send.mockImplementation(async(command:{rfcMessageId:string;attachments:Array<{content:Uint8Array}>})=>{
      const reserved=await prisma.salesQuotationDelivery.findFirstOrThrow({where:{tenantId,quotationId:data.quotationId,status:'sending'}});
      expect(reserved.recipientEmail).toBe(`buyer-${data.quotationId.slice(0,8)}@customer.test`);
      expect(Buffer.from(command.attachments[0]!.content)).toEqual(data.pdf);
      return acceptedEvidence(command.rfcMessageId);
    });
    const key=`participant-${randomUUID()}`;
    const result=await service.createDelivery(data.quotationId,data.request,actor,key);
    expect(result.status).toBe('sent');
    await service.createDelivery(data.quotationId,data.request,actor,key);
    expect(send).toHaveBeenCalledTimes(1);
    const row=await prisma.salesQuotation.findUniqueOrThrow({where:{id:data.quotationId}});
    expect(row.requesterCompanyId).not.toBe(data.companyId);
    expect(row.status).toBe('sent');
  });
});