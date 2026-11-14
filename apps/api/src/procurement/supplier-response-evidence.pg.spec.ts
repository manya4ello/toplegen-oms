/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import sharp from 'sharp';
import { AttachmentsService } from '../attachments/attachments.service';
import { PrismaService } from '../database/prisma.service';
import { stableStringify } from '../common/idempotency.service';
import { AuditService } from '../users/audit.service';
import { SupplierDocumentExtractionService } from './supplier-document-extraction.service';
import { SupplierEvidenceRetentionSweepService } from './supplier-evidence-retention-sweep.service';
import { SupplierResponseEvidenceService } from './supplier-response-evidence.service';
import type { SupplierEvidenceMalwareScanner } from './supplier-evidence-malware-scanner';

jest.setTimeout(120_000);

const describePostgres =
  process.env.U14_EVIDENCE_PG_TESTS === 'true' && process.env.DATABASE_URL
    ? describe
    : describe.skip;

async function expectPgConstraint(
  promise: Promise<unknown>,
  expectedMessage: string,
  expectedSqlState = '23514',
): Promise<void> {
  let thrown: unknown;
  try {
    await promise;
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeDefined();
  const rendered = String(thrown);
  expect(rendered).toContain(expectedSqlState);
  expect(rendered).toContain(expectedMessage);
}

describePostgres('supplier response evidence PostgreSQL contract', () => {
  const tenantId = randomUUID();
  const actorUserId = randomUUID();
  const responseId = randomUUID();
  const attachmentId = randomUUID();
  const supplierCompanyId = randomUUID();
  const rfqId = randomUUID();
  const demandGroupId = randomUUID();
  const inquiryId = randomUUID();
  let uploadsDir: string;
  let filePath: string;
  const bytes = Buffer.from('SKU-1,10,PCS,USD,5\nSKU-2,4,PCS,EUR,7');
  const byteHash = createHash('sha256').update(bytes).digest('hex');
  const tenantContext = {
    getTenantId: () => tenantId,
    runUnscoped: <T>(callback: () => T) => callback(),
    run: <T>(_tenantId: string, callback: () => T) => callback(),
  };
  const originalAutoConnect = process.env.DATABASE_AUTO_CONNECT;
  const originalUploadsDir = process.env.UPLOADS_DIR;
  let prisma: PrismaService;
  let service: SupplierResponseEvidenceService;
  let attachments: AttachmentsService;
  let documentExtraction: SupplierDocumentExtractionService;
  const ocrGetConfiguration = jest.fn();
  const ocrTranscribe = jest.fn();

  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'true';
    uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'u14-evidence-pg-'));
    filePath = path.join(uploadsDir, 'quote.txt');
    process.env.UPLOADS_DIR = uploadsDir;
    fs.writeFileSync(filePath, bytes);
    prisma = new PrismaService(tenantContext as never);
    await prisma.connectIfConfigured();
    await prisma.tenant.create({
      data: {
        id: tenantId,
        name: 'U14 Evidence PG',
        slug: `u14-evidence-${tenantId}`,
        trialEndsAt: new Date('2030-01-01T00:00:00.000Z'),
        isTestTenant: true,
      },
    });
    await prisma.authUser.create({
      data: {
        id: actorUserId,
        tenantId,
        login: `evidence-${tenantId}@example.test`,
        displayName: 'Evidence PG User',
        rolesJson: ['purchaser'],
        permissionsJson: ['purchase_order.read', 'purchase_order.write'],
      },
    });
    await prisma.crmCompany.create({
      data: {
        id: supplierCompanyId,
        tenantId,
        legalName: 'Evidence Supplier',
        displayName: 'Evidence Supplier',
        roles: { create: { roleType: 'supplier' } },
      },
    });
    await prisma.salesRfq.create({
      data: {
        id: rfqId,
        tenantId,
        rfqNo: `RFQ-${tenantId}`,
        requesterCompanyName: 'Evidence Customer',
        responsibleUserName: 'Evidence PG User',
        status: 'qualified',
        receivedAt: new Date(),
      },
    });
    await prisma.procDemandGroup.create({
      data: {
        id: demandGroupId,
        tenantId,
        label: 'Evidence demand',
        deadlineAt: new Date('2026-12-01T00:00:00.000Z'),
        sourceRfqId: rfqId,
      },
    });
    await prisma.procSupplierInquiry.create({
      data: {
        id: inquiryId,
        tenantId,
        inquiryNo: `INQ-${tenantId}`,
        supplierCompanyId,
        supplierCompanyName: 'Evidence Supplier',
        sourceRfqId: rfqId,
        demandGroupId,
        linkedOrderNo: `RFQ-${tenantId}`,
        responsibleUser: 'Evidence PG User',
        status: 'draft',
        requestedAt: new Date(),
        linesCount: 1,
      },
    });
    await prisma.procSupplierResponse.create({
      data: {
        id: responseId,
        tenantId,
        supplierInquiryId: inquiryId,
        sourceKind: 'manual_upload',
        sourceAuthenticity: 'operator_uploaded',
        sourceChannel: 'manual_upload',
        sourceExternalId: `upload:${attachmentId}`,
        sourceOccurredAt: new Date(),
        sourceFingerprint: `manual-upload:${attachmentId}`,
        evidenceManifestHash: createHash('md5').update('').digest('hex'),
        attestedByUserId: actorUserId,
        attestedAt: new Date(),
        attestationNote: 'PG evidence contract fixture',
        subjectSnapshot: 'Manual supplier quote',
        senderSnapshot: 'Evidence Supplier',
        bodyTextSnapshot: 'Original file attached',
        receivedAtSnapshot: new Date(),
        contentHash: byteHash,
        createdByUserId: actorUserId,
      },
    });
    await prisma.attachment.create({
      data: {
        id: attachmentId,
        tenantId,
        entityType: 'proc_supplier_response',
        entityId: responseId,
        fileName: 'quote.txt',
        fileSize: bytes.length,
        mimeType: 'text/plain',
        uploadedBy: 'Evidence PG User',
        uploadedByUserId: actorUserId,
        storageKey: filePath,
        contentHash: byteHash,
        uploadState: 'ready',
      },
    });
    attachments = new AttachmentsService(
      prisma,
      { recordEvent: jest.fn() } as never,
      tenantContext as never,
    );
    documentExtraction = new SupplierDocumentExtractionService();
    service = new SupplierResponseEvidenceService(
      prisma,
      tenantContext as never,
      attachments,
      documentExtraction,
      {
        getConfiguration: ocrGetConfiguration,
        transcribe: ocrTranscribe,
      } as never,
      cleanMalwareScanner(),
    );
  });

  afterAll(async () => {
    try {
      if (prisma?.connectionEnabled) {
        await prisma.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(
            `SET LOCAL session_replication_role = 'replica'`,
          );
          await tx.$executeRawUnsafe(
            `DELETE FROM "proc_supplier_response_revision_lines" WHERE "revisionId" IN (SELECT "id" FROM "proc_supplier_response_revisions" WHERE "tenantId" = $1)`,
            tenantId,
          );
          await tx.$executeRawUnsafe(
            `DELETE FROM "sales_rfq_lines" WHERE "rfqId" = $1::uuid`,
            rfqId,
          );
          await tx.$executeRawUnsafe(
            `DELETE FROM "crm_company_roles" WHERE "companyId" = $1::uuid`,
            supplierCompanyId,
          );
          await tx.$executeRawUnsafe(
            `DELETE FROM "sales_intake_messages" WHERE "threadId" IN (SELECT "id" FROM "sales_intake_threads" WHERE "tenantId" = $1)`,
            tenantId,
          );
          for (const table of [
            'proc_supplier_response_evidence_operations',
            'proc_supplier_evidence_extractions',
            'proc_supplier_response_evidence_artifacts',
            'sales_intake_email_attachments',
            'attachments',
            'proc_supplier_response_revisions',
            'proc_supplier_responses',
            'sales_intake_threads',
            'proc_supplier_inquiry_lines',
            'proc_supplier_inquiries',
            'proc_demand_groups',
            'sales_rfqs',
            'crm_companies',
            'auth_users',
          ]) {
            await tx.$executeRawUnsafe(
              `DELETE FROM "${table}" WHERE "tenantId" = $1`,
              tenantId,
            );
          }
          await tx.$executeRawUnsafe(
            `DELETE FROM "tenants" WHERE "id" = $1::uuid`,
            tenantId,
          );
        });
      }
    } finally {
      if (prisma) await prisma.$disconnect();
      if (uploadsDir) fs.rmSync(uploadsDir, { recursive: true, force: true });
      process.env.DATABASE_AUTO_CONNECT = originalAutoConnect;
      process.env.UPLOADS_DIR = originalUploadsDir;
    }
  });

  async function createUnlinkedFixture(input: {
    fileName: string;
    mimeType: string;
    bytes: Buffer;
  }) {
    const fixtureResponseId = randomUUID();
    const fixtureAttachmentId = randomUUID();
    const fixtureHash = createHash('sha256').update(input.bytes).digest('hex');
    const fixturePath = path.join(
      uploadsDir,
      `${fixtureAttachmentId}-${input.fileName}`,
    );
    fs.writeFileSync(fixturePath, input.bytes);
    await prisma.procSupplierResponse.create({
      data: {
        id: fixtureResponseId,
        tenantId,
        supplierInquiryId: inquiryId,
        sourceKind: 'manual_upload',
        sourceAuthenticity: 'operator_uploaded',
        sourceChannel: 'manual_upload',
        sourceExternalId: `upload:${fixtureAttachmentId}`,
        sourceOccurredAt: new Date(),
        sourceFingerprint: `manual-upload:${fixtureAttachmentId}`,
        evidenceManifestHash: createHash('md5').update('').digest('hex'),
        attestedByUserId: actorUserId,
        attestedAt: new Date(),
        attestationNote: 'PG evidence retry fixture',
        subjectSnapshot: 'Manual supplier quote',
        senderSnapshot: 'Evidence Supplier',
        bodyTextSnapshot: 'Original file attached',
        receivedAtSnapshot: new Date(),
        contentHash: fixtureHash,
        createdByUserId: actorUserId,
      },
    });
    await prisma.attachment.create({
      data: {
        id: fixtureAttachmentId,
        tenantId,
        entityType: 'proc_supplier_response',
        entityId: fixtureResponseId,
        fileName: input.fileName,
        fileSize: input.bytes.length,
        mimeType: input.mimeType,
        uploadedBy: 'Evidence PG User',
        uploadedByUserId: actorUserId,
        storageKey: fixturePath,
        contentHash: fixtureHash,
        uploadState: 'ready',
      },
    });
    return {
      responseId: fixtureResponseId,
      attachmentId: fixtureAttachmentId,
      byteHash: fixtureHash,
      filePath: fixturePath,
    };
  }

  async function createFixture(input: {
    fileName: string;
    mimeType: string;
    bytes: Buffer;
  }) {
    const fixture = await createUnlinkedFixture(input);
    const linked = await service.linkAttachment({
      supplierInquiryId: inquiryId,
      responseId: fixture.responseId,
      attachmentId: fixture.attachmentId,
      ordinal: 1,
      kind: 'uploaded_file',
      actorUserId,
      operationKey: `capture-${fixture.attachmentId}`,
      provenance: { channel: 'manual_upload', fixture: true },
    });
    return {
      ...fixture,
      artifactId: linked.artifactId,
    };
  }

  async function createInboundEmailFixture() {
    const threadId = randomUUID();
    const messageId = randomUUID();
    const emailResponseId = randomUUID();
    const emailAttachmentId = randomUUID();
    const manifestId = randomUUID();
    const leaseToken = randomUUID();
    const emailBytes = Buffer.from('EMAIL-SKU-1,3,PCS,USD,9');
    const emailHash = createHash('sha256').update(emailBytes).digest('hex');
    const emailPath = path.join(uploadsDir, `${emailAttachmentId}-email.txt`);
    fs.writeFileSync(emailPath, emailBytes);

    await prisma.$transaction(async (tx) => {
      await tx.salesIntakeThread.create({
        data: {
          id: threadId,
          tenantId,
          sourceType: 'email',
          externalThreadRef: `gmail:${messageId}`,
          subject: 'Inbound supplier quote',
          senderText: 'Evidence Supplier',
          status: 'new',
        },
      });
      await tx.salesIntakeMessage.create({
        data: {
          id: messageId,
          threadId,
          direction: 'incoming',
          senderText: 'Evidence Supplier',
          bodyText: 'See attached quote',
          receivedAt: new Date(),
          emailAttachmentDescriptorHash: createHash('sha256')
            .update(`descriptor:${emailAttachmentId}`)
            .digest('hex'),
          emailAttachmentDescriptorCount: 1,
          emailAttachmentDeclaredTotalSize: BigInt(emailBytes.length),
          emailAttachmentDescriptorSealedAt: new Date(),
          emailAttachmentDescriptorStatus: 'accepted',
        },
      });
      await tx.attachment.create({
        data: {
          id: emailAttachmentId,
          tenantId,
          entityType: 'sales_intake_message',
          entityId: messageId,
          fileName: 'email-quote.txt',
          fileSize: emailBytes.length,
          mimeType: 'text/plain',
          uploadedBy: 'Inbound Gmail connector',
          uploadedByUserId: actorUserId,
          storageKey: emailPath,
          inboundEmailOperationKeyHash: createHash('sha256')
            .update(`email:${emailAttachmentId}`)
            .digest('hex'),
          contentHash: emailHash,
          uploadState: 'ready',
        },
      });
      await tx.salesIntakeEmailAttachment.create({
        data: {
          id: manifestId,
          tenantId,
          threadId,
          messageId,
          provider: 'gmail',
          connectorId: `gmail:${actorUserId}`,
          providerMessageId: `provider:${messageId}`,
          providerAttachmentId: `provider:${emailAttachmentId}`,
          providerPartPath: 'gmail-part:1',
          ordinal: 0,
          fileName: 'email-quote.txt',
          mimeType: 'text/plain',
          disposition: 'attachment',
          declaredSize: emailBytes.length,
          status: 'observed',
          processingLeaseToken: leaseToken,
          processingLeaseUntil: new Date(Date.now() + 60_000),
        },
      });
      await tx.salesIntakeEmailAttachment.update({
        where: { id: manifestId },
        data: {
          status: 'stored',
          attachmentId: emailAttachmentId,
          actualSize: emailBytes.length,
          contentHash: emailHash,
          processingLeaseToken: null,
          processingLeaseUntil: null,
        },
      });
      await tx.procSupplierResponse.create({
        data: {
          id: emailResponseId,
          tenantId,
          supplierInquiryId: inquiryId,
          sourceThreadId: threadId,
          sourceMessageId: messageId,
          sourceKind: 'email',
          sourceAuthenticity: 'provider_observed',
          sourceChannel: 'email',
          sourceExternalId: `provider:${messageId}`,
          sourceOccurredAt: new Date(),
          sourceFingerprint: `email:${messageId}`,
          evidenceManifestHash: createHash('md5').update('').digest('hex'),
          subjectSnapshot: 'Inbound supplier quote',
          senderSnapshot: 'Evidence Supplier',
          bodyTextSnapshot: 'See attached quote',
          receivedAtSnapshot: new Date(),
          providerMessageIdSnapshot: `provider:${messageId}`,
          contentHash: createHash('sha256')
            .update('See attached quote')
            .digest('hex'),
          createdByUserId: actorUserId,
        },
      });
    });

    return {
      threadId,
      messageId,
      responseId: emailResponseId,
      attachmentId: emailAttachmentId,
      bytes: emailBytes,
      byteHash: emailHash,
      manifestId,
    };
  }

  async function createInboundEmailSetFixture(count: number) {
    const fixtureId = randomUUID();
    const threadId = randomUUID();
    const messageId = randomUUID();
    const fixtureResponseId = randomUUID();
    const bodyText = `Inbound supplier evidence set ${fixtureId}`;
    const bodyHash = createHash('sha256').update(bodyText).digest('hex');
    const files = Array.from({ length: count }, (_, ordinal) => {
      const attachmentId = randomUUID();
      const manifestId = randomUUID();
      const buffer = Buffer.from(
        `EMAIL-SET-${fixtureId}-${ordinal},${ordinal + 1},PCS,USD,${ordinal + 2}`,
      );
      const contentHash = createHash('sha256').update(buffer).digest('hex');
      const fileName = `email-set-${ordinal + 1}.txt`;
      const storageKey = path.join(uploadsDir, `${attachmentId}-${fileName}`);
      fs.writeFileSync(storageKey, buffer);
      return {
        ordinal,
        attachmentId,
        manifestId,
        buffer,
        contentHash,
        fileName,
        storageKey,
        providerAttachmentId: `provider-attachment-${fixtureId}-${ordinal}`,
        providerPartPath: `gmail-part:${ordinal}`,
      };
    });
    const descriptorHash = createHash('sha256')
      .update(
        JSON.stringify(
          files.map((file) => ({
            ordinal: file.ordinal,
            attachmentId: file.attachmentId,
            providerPartPath: file.providerPartPath,
            size: file.buffer.length,
            hash: file.contentHash,
          })),
        ),
      )
      .digest('hex');
    await prisma.$transaction(async (tx) => {
      await tx.salesIntakeThread.create({
        data: {
          id: threadId,
          tenantId,
          sourceType: 'email',
          externalThreadRef: `gmail:${fixtureId}`,
          subject: 'Inbound supplier evidence set',
          senderText: 'Evidence Supplier',
          status: 'new',
        },
      });
      await tx.salesIntakeMessage.create({
        data: {
          id: messageId,
          threadId,
          direction: 'incoming',
          senderText: 'Evidence Supplier',
          bodyText,
          receivedAt: new Date(),
          emailAttachmentDescriptorHash: descriptorHash,
          emailAttachmentDescriptorCount: count,
          emailAttachmentDeclaredTotalSize: BigInt(
            files.reduce((sum, file) => sum + file.buffer.length, 0),
          ),
          emailAttachmentDescriptorSealedAt: new Date(),
          emailAttachmentDescriptorStatus: 'accepted',
        },
      });
      for (const file of files) {
        await tx.attachment.create({
          data: {
            id: file.attachmentId,
            tenantId,
            entityType: 'sales_intake_message',
            entityId: messageId,
            fileName: file.fileName,
            fileSize: file.buffer.length,
            mimeType: 'text/plain',
            uploadedBy: 'Inbound Gmail connector',
            uploadedByUserId: actorUserId,
            storageKey: file.storageKey,
            inboundEmailOperationKeyHash: createHash('sha256')
              .update(`email-set:${file.attachmentId}`)
              .digest('hex'),
            contentHash: file.contentHash,
            uploadState: 'ready',
          },
        });
        const leaseToken = randomUUID();
        await tx.salesIntakeEmailAttachment.create({
          data: {
            id: file.manifestId,
            tenantId,
            threadId,
            messageId,
            provider: 'gmail',
            connectorId: `gmail:${actorUserId}`,
            providerMessageId: `provider:${messageId}`,
            rfcMessageId: `<${fixtureId}@example.test>`,
            providerAttachmentId: file.providerAttachmentId,
            providerPartPath: file.providerPartPath,
            ordinal: file.ordinal,
            fileName: file.fileName,
            mimeType: 'text/plain',
            disposition: 'attachment',
            declaredSize: file.buffer.length,
            status: 'observed',
            processingLeaseToken: leaseToken,
            processingLeaseUntil: new Date(Date.now() + 60_000),
          },
        });
        await tx.salesIntakeEmailAttachment.update({
          where: { id: file.manifestId },
          data: {
            status: 'stored',
            attachmentId: file.attachmentId,
            actualSize: file.buffer.length,
            contentHash: file.contentHash,
            processingLeaseToken: null,
            processingLeaseUntil: null,
          },
        });
      }
      await tx.procSupplierResponse.create({
        data: {
          id: fixtureResponseId,
          tenantId,
          supplierInquiryId: inquiryId,
          sourceThreadId: threadId,
          sourceMessageId: messageId,
          sourceKind: 'email',
          sourceAuthenticity: 'provider_observed',
          sourceChannel: 'email',
          sourceExternalId: `provider:${messageId}`,
          sourceOccurredAt: new Date(),
          sourceFingerprint: `email-set:${messageId}`,
          subjectSnapshot: 'Inbound supplier evidence set',
          senderSnapshot: 'Evidence Supplier',
          bodyTextSnapshot: bodyText,
          receivedAtSnapshot: new Date(),
          providerMessageIdSnapshot: `provider:${messageId}`,
          contentHash: bodyHash,
          createdByUserId: actorUserId,
        },
      });
    });
    return {
      responseId: fixtureResponseId,
      threadId,
      messageId,
      descriptorHash,
      rfcMessageId: `<${fixtureId}@example.test>`,
      files,
    };
  }

  function extractFixture(
    fixture: { responseId: string; artifactId: string },
    operationKey: string,
  ) {
    return service.extractArtifact({
      supplierInquiryId: inquiryId,
      responseId: fixture.responseId,
      artifactId: fixture.artifactId,
      actorUserId,
      operationKey,
    });
  }

  async function expectOperationsSettled(artifactId: string, count: number) {
    const operations =
      await prisma.procSupplierResponseEvidenceOperation.findMany({
        where: {
          tenantId,
          artifactId,
          kind: 'extract',
        },
        select: { status: true, leaseToken: true, leaseUntil: true },
      });
    expect(operations).toHaveLength(count);
    expect(operations).toEqual(
      expect.arrayContaining(
        Array.from({ length: count }, () => ({
          status: 'completed',
          leaseToken: null,
          leaseUntil: null,
        })),
      ),
    );
  }

  beforeEach(() => {
    ocrGetConfiguration.mockReset().mockResolvedValue({
      status: 'available',
      provider: 'openai',
      model: 'tenant-model',
    });
    ocrTranscribe.mockReset();
  });

  it('atomically links the exact full email manifest set and converges identical concurrency', async () => {
    const fixture = await createInboundEmailSetFixture(2);
    const input = {
      supplierInquiryId: inquiryId,
      responseId: fixture.responseId,
      actorUserId,
      operationKey: `email-set-concurrency-${fixture.responseId}`,
    };

    const [first, second] = await Promise.all([
      service.linkInboundEmailArtifactSet(input),
      service.linkInboundEmailArtifactSet(input),
    ]);

    expect([first.replayed, second.replayed].sort()).toEqual([false, true]);
    expect(first.artifacts).toEqual(second.artifacts);
    expect(first.artifacts).toMatchObject([
      { ordinal: 0, kind: 'email_body', attachmentId: null },
      {
        ordinal: 1,
        kind: 'email_attachment',
        attachmentId: fixture.files[0]!.attachmentId,
        providerPartPath: fixture.files[0]!.providerPartPath,
      },
      {
        ordinal: 2,
        kind: 'email_attachment',
        attachmentId: fixture.files[1]!.attachmentId,
        providerPartPath: fixture.files[1]!.providerPartPath,
      },
    ]);
    const [response, artifacts, operations] = await Promise.all([
      prisma.procSupplierResponse.findUniqueOrThrow({
        where: { id: fixture.responseId },
      }),
      prisma.procSupplierResponseEvidenceArtifact.findMany({
        where: { tenantId, responseId: fixture.responseId },
        orderBy: { ordinal: 'asc' },
      }),
      prisma.procSupplierResponseEvidenceOperation.findMany({
        where: {
          tenantId,
          responseId: fixture.responseId,
          kind: 'capture',
        },
      }),
    ]);
    expect(response.evidenceManifestHash).toBe(first.evidenceManifestHash);
    expect(response.evidenceManifestHash).not.toBe(
      createHash('md5').update('').digest('hex'),
    );
    expect(artifacts).toHaveLength(3);
    expect(artifacts.slice(1)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ordinal: 1,
          capturedByUserId: null,
          captureStatus: 'ready',
          securityStatus: 'structurally_validated',
        }),
        expect.objectContaining({
          ordinal: 2,
          capturedByUserId: null,
          captureStatus: 'ready',
          securityStatus: 'structurally_validated',
        }),
      ]),
    );
    expect(operations).toHaveLength(1);
    expect(operations[0]).toMatchObject({
      status: 'completed',
      leaseToken: null,
      leaseUntil: null,
    });
  });

  it('persists and replays one deterministic body plus two native attachment parser bundle without OCR', async () => {
    const fixture = await createInboundEmailSetFixture(2);
    const first = await service.prepareEmailParserEvidence({
      supplierInquiryId: inquiryId,
      responseId: fixture.responseId,
      actorUserId,
      operationKey: `prepare-email-bundle-a-${fixture.responseId}`,
    });
    const second = await service.prepareEmailParserEvidence({
      supplierInquiryId: inquiryId,
      responseId: fixture.responseId,
      actorUserId,
      operationKey: `prepare-email-bundle-b-${fixture.responseId}`,
    });

    if (first.status !== 'ready') {
      throw new Error(
        `unexpected parser bundle outcome: ${JSON.stringify(first)}`,
      );
    }

    expect(first).toMatchObject({
      status: 'ready',
      bundle: {
        responseId: fixture.responseId,
        bundleHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        body: {
          text: expect.stringContaining('Inbound supplier evidence set'),
        },
        attachments: [
          { ordinal: 1, extractorKind: 'native_txt' },
          { ordinal: 2, extractorKind: 'native_txt' },
        ],
      },
    });
    expect(second).toMatchObject({
      status: 'ready',
      replayedExtractions: true,
      bundle: { bundleHash: (first as any).bundle.bundleHash },
    });
    expect(ocrTranscribe).not.toHaveBeenCalled();
    await expect(
      prisma.procSupplierEvidenceExtraction.count({
        where: {
          tenantId,
          artifact: { responseId: fixture.responseId },
        },
      }),
    ).resolves.toBe(2);
  });

  it('enforces parse state, lease, append-only, exact-seal and canonical-text guards in PostgreSQL', async () => {
    const fixture = await createInboundEmailSetFixture(2);
    const prepared = await service.prepareEmailParserEvidence({
      supplierInquiryId: inquiryId,
      responseId: fixture.responseId,
      actorUserId,
      operationKey: `migration81-guard-bundle-${fixture.responseId}`,
    });
    if (prepared.status !== 'ready') throw new Error('bundle must be ready');
    const bundle = prepared.bundle;
    const binding = [
      {
        ordinal: 0,
        artifactId: bundle.body.artifactId,
        artifactKind: 'email_body',
        byteHash: bundle.body.byteHash,
        extractionId: null,
        extractionInputHash: null,
        extractionResultHash: null,
        textHash: bundle.body.textHash,
        extractorKind: null,
        extractorVersion: null,
      },
      ...bundle.attachments.map((item) => ({
        ordinal: item.ordinal,
        artifactId: item.artifactId,
        artifactKind: 'email_attachment',
        byteHash: item.byteHash,
        extractionId: item.extractionId,
        extractionInputHash: item.byteHash,
        extractionResultHash: item.extractionResultHash,
        textHash: item.textHash,
        extractorKind: item.extractorKind,
        extractorVersion: item.extractorVersion,
      })),
    ];
    const parserInput = {
      untrustedEvidence: bundle,
      inquiry: { id: inquiryId, inquiryNo: `INQ-${tenantId}`, lines: [] },
    };

    const createOperation = async (label: string) => {
      const leaseToken = randomUUID();
      const operation = await prisma.procSupplierResponseOperation.create({
        data: {
          tenantId,
          actorUserId,
          kind: 'parse',
          subjectId: fixture.threadId,
          responseId: fixture.responseId,
          operationKeyHash: createHash('sha256').update(label).digest('hex'),
          requestHash: createHash('sha256')
            .update(`request:${label}`)
            .digest('hex'),
          status: 'running',
          leaseToken,
          leaseUntil: new Date(Date.now() + 60_000),
          responseJson: { responseId: fixture.responseId },
        },
      });
      return { operation, leaseToken };
    };
    const checkpoint = (
      input: typeof parserInput,
      completedAt = new Date(),
    ) => {
      const parserInputCanonical = stableStringify(input);
      const value = {
        responseId: fixture.responseId,
        evidenceManifestHash: bundle.evidenceManifestHash,
        bundleHash: bundle.bundleHash,
        parserInputHash: createHash('sha256')
          .update(parserInputCanonical)
          .digest('hex'),
        parserInputCanonical,
        parserInput: input,
        provider: 'openai',
        providerResponseId: `provider-${randomUUID()}`,
        model: 'pg-parser',
        promptVersion: 'pg-v1',
        rawOutput: '{}',
        parsed: { supplierCompanyName: 'Supplier', lines: [] },
        evidenceBinding: binding,
      };
      const canonical = stableStringify(value);
      return {
        value,
        canonical,
        completedAt,
        hash: createHash('sha256').update(canonical).digest('hex'),
      };
    };
    const seal = async (
      operationId: string,
      leaseToken: string,
      rows: typeof binding,
      input: typeof parserInput,
      completedAt = new Date(),
    ) => {
      const saved = checkpoint(input, completedAt);
      return prisma.$transaction(async (tx) => {
        await tx.procSupplierParseEvidenceBinding.createMany({
          data: rows.map((row) => ({
            tenantId,
            operationId,
            responseId: fixture.responseId,
            ...row,
          })),
        });
        const updated = await tx.procSupplierResponseOperation.updateMany({
          where: { id: operationId, status: 'running', leaseToken },
          data: {
            providerResultJson: saved.value,
            providerResultCanonicalText: saved.canonical,
            providerResultHash: saved.hash,
            providerCompletedAt: saved.completedAt,
            providerResponseId: saved.value.providerResponseId,
          },
        });
        if (updated.count !== 1) throw new Error('parse lease lost');
        await tx.$executeRawUnsafe('SET CONSTRAINTS ALL IMMEDIATE');
        return saved;
      });
    };

    await expectPgConstraint(
      prisma.procSupplierResponse.update({
        where: { id: fixture.responseId },
        data: { parseFailure: 'not allowed while pending' },
      }),
      'pending supplier response cannot have parse failure',
    );
    await expect(
      prisma.procSupplierResponse.update({
        where: { id: fixture.responseId },
        data: { parseStatus: 'parsed' },
      }),
    ).rejects.toBeDefined();
    await expect(
      prisma.procSupplierResponse.update({
        where: { id: fixture.responseId },
        data: { parseStatus: 'unknown' },
      }),
    ).rejects.toBeDefined();

    const lease = await createOperation(`lease-${fixture.responseId}`);
    await expectPgConstraint(
      prisma.procSupplierResponseOperation.update({
        where: { id: lease.operation.id },
        data: {
          leaseToken: randomUUID(),
          leaseUntil: new Date(Date.now() + 120_000),
          retryCount: { increment: 1 },
        },
      }),
      'parse lease takeover requires expiry and retry increment',
    );
    await prisma.procSupplierResponseOperation.update({
      where: { id: lease.operation.id },
      data: { leaseUntil: new Date(0) },
    });
    await expectPgConstraint(
      prisma.procSupplierResponseOperation.update({
        where: { id: lease.operation.id },
        data: { leaseUntil: new Date(Date.now() + 60_000) },
      }),
      'expired parse lease cannot be renewed by the same token',
    );
    await expect(
      seal(lease.operation.id, lease.leaseToken, binding, parserInput),
    ).rejects.toBeDefined();
    const takeoverToken = randomUUID();
    await prisma.procSupplierResponseOperation.update({
      where: { id: lease.operation.id },
      data: {
        leaseToken: takeoverToken,
        leaseUntil: new Date(Date.now() + 60_000),
        retryCount: { increment: 1 },
      },
    });
    await expect(
      prisma.procSupplierResponseOperation.updateMany({
        where: {
          id: lease.operation.id,
          status: 'running',
          leaseToken: lease.leaseToken,
        },
        data: { leaseUntil: new Date(Date.now() + 60_000) },
      }),
    ).resolves.toEqual({ count: 0 });
    await expectPgConstraint(
      prisma.procSupplierResponseOperation.delete({
        where: { id: lease.operation.id },
      }),
      'supplier response operations are append-only',
    );

    const abandoned = await createOperation(
      `abandoned-binding-${fixture.responseId}`,
    );
    await expectPgConstraint(
      prisma.$transaction(async (tx) => {
        await tx.procSupplierParseEvidenceBinding.createMany({
          data: binding.map((row) => ({
            tenantId,
            operationId: abandoned.operation.id,
            responseId: fixture.responseId,
            ...row,
          })),
        });
        await tx.$executeRawUnsafe('SET CONSTRAINTS ALL IMMEDIATE');
      }),
      'parse evidence bindings require a complete provider checkpoint',
    );
    await expect(
      prisma.procSupplierParseEvidenceBinding.count({
        where: { operationId: abandoned.operation.id },
      }),
    ).resolves.toBe(0);
    await expect(
      seal(abandoned.operation.id, abandoned.leaseToken, binding, parserInput),
    ).resolves.toBeDefined();

    const malformed = await createOperation(
      `malformed-checkpoint-${fixture.responseId}`,
    );
    const malformedSaved = checkpoint(parserInput);
    const { parsed: _parsed, ...checkpointWithoutParsed } =
      malformedSaved.value;
    void _parsed;
    const malformedCanonical = stableStringify(checkpointWithoutParsed);
    await expectPgConstraint(
      prisma.$transaction(async (tx) => {
        await tx.procSupplierParseEvidenceBinding.createMany({
          data: binding.map((row) => ({
            tenantId,
            operationId: malformed.operation.id,
            responseId: fixture.responseId,
            ...row,
          })),
        });
        await tx.procSupplierResponseOperation.update({
          where: { id: malformed.operation.id },
          data: {
            providerResultJson: checkpointWithoutParsed,
            providerResultCanonicalText: malformedCanonical,
            providerResultHash: createHash('sha256')
              .update(malformedCanonical)
              .digest('hex'),
            providerCompletedAt: new Date(),
            providerResponseId: malformedSaved.value.providerResponseId,
          },
        });
        await tx.$executeRawUnsafe('SET CONSTRAINTS ALL IMMEDIATE');
      }),
      'provider checkpoint JSON shape is incomplete or inconsistent',
    );
    await expect(
      prisma.procSupplierParseEvidenceBinding.count({
        where: { operationId: malformed.operation.id },
      }),
    ).resolves.toBe(0);
    await expect(
      seal(malformed.operation.id, malformed.leaseToken, binding, parserInput),
    ).resolves.toBeDefined();

    const valid = await createOperation(`valid-seal-${fixture.responseId}`);
    const validSaved = await seal(
      valid.operation.id,
      valid.leaseToken,
      binding,
      parserInput,
    );
    expect(validSaved).toBeDefined();
    const responseSnapshot =
      await prisma.procSupplierResponse.findUniqueOrThrow({
        where: { id: fixture.responseId },
      });
    const pendingResult = {
      id: responseSnapshot.id,
      inquiryId: responseSnapshot.supplierInquiryId,
      sourceThreadId: responseSnapshot.sourceThreadId,
      sourceMessageId: responseSnapshot.sourceMessageId,
      parseStatus: 'pending',
      parseFailure: null,
      createdAt: responseSnapshot.createdAt.toISOString(),
      latestRevision: null,
    };
    await expectPgConstraint(
      prisma.procSupplierResponseOperation.update({
        where: { id: valid.operation.id },
        data: {
          status: 'completed',
          leaseToken: null,
          leaseUntil: null,
          responseJson: pendingResult,
        },
      }),
      'completed checkpointed parse operation must be the parsed response operation',
    );

    const inProgress = await createOperation(
      `in-progress-terminal-${fixture.responseId}`,
    );
    await expect(
      prisma.procSupplierResponseOperation.update({
        where: { id: inProgress.operation.id },
        data: {
          status: 'completed',
          leaseToken: null,
          leaseUntil: null,
          responseJson: pendingResult,
        },
      }),
    ).resolves.toBeDefined();
    const expiredLeader = await createOperation(
      `expired-leader-terminal-${fixture.responseId}`,
    );
    await prisma.procSupplierResponseOperation.update({
      where: { id: expiredLeader.operation.id },
      data: { leaseUntil: new Date(0) },
    });
    await expectPgConstraint(
      prisma.procSupplierResponseOperation.update({
        where: { id: expiredLeader.operation.id },
        data: {
          status: 'completed',
          leaseToken: null,
          leaseUntil: null,
          responseJson: pendingResult,
        },
      }),
      'expired parse lease cannot finalize',
    );
    await expectPgConstraint(
      prisma.procSupplierResponseOperation.create({
        data: {
          tenantId,
          actorUserId,
          kind: 'parse',
          subjectId: fixture.threadId,
          responseId: fixture.responseId,
          operationKeyHash: createHash('sha256')
            .update(`direct-pending:${fixture.responseId}`)
            .digest('hex'),
          requestHash: createHash('sha256')
            .update(`direct-pending-request:${fixture.responseId}`)
            .digest('hex'),
          status: 'completed',
          responseJson: pendingResult,
        },
      }),
      'direct completed parse insert requires a terminal response replay',
    );
    await expectPgConstraint(
      prisma.procSupplierResponseEvidenceArtifact.update({
        where: { id: bundle.body.artifactId },
        data: { byteHash: 'f'.repeat(64) },
      }),
      'ready evidence artifact provenance is immutable',
      '55000',
    );
    const partial = await createOperation(`partial-seal-${fixture.responseId}`);
    await expectPgConstraint(
      seal(
        partial.operation.id,
        partial.leaseToken,
        binding.slice(0, 1),
        parserInput,
        new Date('2000-01-01T00:00:00.000Z'),
      ),
      'parsed supplier response evidence set is not an exact artifact bijection',
    );

    for (const [label, input, expectedMessage] of [
      [
        'missing-attachments',
        {
          ...parserInput,
          untrustedEvidence: {
            ...bundle,
            attachments: null,
          },
        },
        'canonical parser input does not match normalized evidence binding',
      ],
      [
        'reordered-attachments',
        {
          ...parserInput,
          untrustedEvidence: {
            ...bundle,
            attachments: [...bundle.attachments].reverse(),
          },
        },
        'canonical parser input does not match normalized evidence binding',
      ],
      [
        'tampered-text',
        {
          ...parserInput,
          untrustedEvidence: {
            ...bundle,
            attachments: bundle.attachments.map((item, index) =>
              index === 0 ? { ...item, text: 'TAMPERED MODEL INPUT' } : item,
            ),
          },
        },
        'canonical parser input does not match normalized evidence binding',
      ],
      [
        'tampered-subject',
        {
          ...parserInput,
          untrustedEvidence: { ...bundle, subject: 'OTHER SUBJECT' },
        },
        'supplier parser checkpoint is not bound to canonical current input',
      ],
      [
        'tampered-sender',
        {
          ...parserInput,
          untrustedEvidence: { ...bundle, senderText: 'OTHER SENDER' },
        },
        'supplier parser checkpoint is not bound to canonical current input',
      ],
      [
        'tampered-inquiry-id',
        {
          ...parserInput,
          inquiry: { ...parserInput.inquiry, id: randomUUID() },
        },
        'supplier parser checkpoint is not bound to canonical current input',
      ],
      [
        'tampered-inquiry-lines',
        {
          ...parserInput,
          inquiry: {
            ...parserInput.inquiry,
            lines: [
              {
                lineNo: 1,
                requestedText: 'UNSEALED REQUEST',
                quantity: '1',
                uom: 'pcs',
                supplierProductCode: null,
              },
            ],
          },
        },
        'canonical parser input does not match the inquiry snapshot',
      ],
    ] as const) {
      const operation = await createOperation(`${label}-${fixture.responseId}`);
      await expectPgConstraint(
        seal(
          operation.operation.id,
          operation.leaseToken,
          binding,
          input as typeof parserInput,
        ),
        expectedMessage,
      );
    }

    await prisma.procSupplierInquiry.update({
      where: { id: inquiryId },
      data: { inquiryNo: `INQ-DRIFT-${tenantId}` },
    });
    await expect(
      prisma.procSupplierResponseOperation.update({
        where: { id: valid.operation.id },
        data: { leaseUntil: new Date(Date.now() + 120_000) },
      }),
    ).resolves.toBeDefined();
    const parsedResult = { ...pendingResult, parseStatus: 'parsed' };
    await expectPgConstraint(
      prisma.$transaction(async (tx) => {
        await tx.procSupplierResponse.update({
          where: { id: fixture.responseId },
          data: {
            parseStatus: 'parsed',
            parsedOperationId: valid.operation.id,
            parseEvidenceManifestHash: validSaved.value.evidenceManifestHash,
            parseEvidenceBundleHash: validSaved.value.bundleHash,
            parseInputHash: validSaved.value.parserInputHash,
            parseProvider: validSaved.value.provider,
            parseProviderResponseId: validSaved.value.providerResponseId,
            parseModel: validSaved.value.model,
            parsePromptVersion: validSaved.value.promptVersion,
            parseInputJson: validSaved.value.parserInput,
            parseRawOutput: validSaved.value.rawOutput,
            parseResultJson: validSaved.value.parsed,
          },
        });
        await tx.procSupplierResponseOperation.update({
          where: { id: valid.operation.id },
          data: {
            status: 'completed',
            leaseToken: null,
            leaseUntil: null,
            responseJson: parsedResult,
          },
        });
        await tx.$executeRawUnsafe('SET CONSTRAINTS ALL IMMEDIATE');
      }),
      'canonical parser input does not match the inquiry snapshot',
    );
    const failedResult = {
      ...pendingResult,
      parseStatus: 'failed',
      parseFailure: 'SUPPLIER_PARSE_EVIDENCE_CHANGED',
    };
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.procSupplierResponse.update({
          where: { id: fixture.responseId },
          data: {
            parseStatus: 'failed',
            parseFailure: 'SUPPLIER_PARSE_EVIDENCE_CHANGED',
          },
        });
        await tx.procSupplierResponseOperation.update({
          where: { id: valid.operation.id },
          data: {
            status: 'stale',
            leaseToken: null,
            leaseUntil: null,
            responseJson: failedResult,
          },
        });
      }),
    ).resolves.toBeUndefined();
  });

  it('links a sealed body-only email as an idempotent no-op', async () => {
    const fixture = await createInboundEmailSetFixture(0);
    const input = {
      supplierInquiryId: inquiryId,
      responseId: fixture.responseId,
      actorUserId,
      operationKey: `email-body-only-${fixture.responseId}`,
    };

    const first = await service.linkInboundEmailArtifactSet(input);
    const replay = await service.linkInboundEmailArtifactSet(input);

    expect(first).toMatchObject({ replayed: false });
    expect(first.artifacts).toHaveLength(1);
    expect(first.artifacts[0]).toMatchObject({
      ordinal: 0,
      kind: 'email_body',
      attachmentId: null,
    });
    expect(replay).toEqual({ ...first, replayed: true });
    await expect(
      prisma.procSupplierResponseEvidenceArtifact.count({
        where: { tenantId, responseId: fixture.responseId },
      }),
    ).resolves.toBe(1);
    await expect(
      prisma.procSupplierResponseEvidenceOperation.count({
        where: { tenantId, responseId: fixture.responseId, kind: 'capture' },
      }),
    ).resolves.toBe(1);
  });

  it('rolls back the operation and first artifact when PostgreSQL rejects the second insert', async () => {
    const fixture = await createInboundEmailSetFixture(2);
    const suffix = fixture.responseId.replaceAll('-', '').slice(0, 16);
    const functionName = `u14_fail_email_set_${suffix}`;
    const triggerName = `u14_fail_email_set_${suffix}`;
    await prisma.$executeRawUnsafe(`
      CREATE FUNCTION "${functionName}"()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $$
      BEGIN
        IF NEW."responseId" = '${fixture.responseId}'::uuid
          AND NEW."ordinal" = 2 THEN
          RAISE EXCEPTION 'injected second email artifact failure'
            USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END;
      $$;
    `);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER "${triggerName}"
      BEFORE INSERT ON "proc_supplier_response_evidence_artifacts"
      FOR EACH ROW
      EXECUTE FUNCTION "${functionName}"();
    `);
    try {
      await expect(
        service.linkInboundEmailArtifactSet({
          supplierInquiryId: inquiryId,
          responseId: fixture.responseId,
          actorUserId,
          operationKey: `email-set-rollback-${fixture.responseId}`,
        }),
      ).rejects.toBeDefined();
    } finally {
      await prisma.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS "${triggerName}" ON "proc_supplier_response_evidence_artifacts"`,
      );
      await prisma.$executeRawUnsafe(
        `DROP FUNCTION IF EXISTS "${functionName}"()`,
      );
    }
    await expect(
      prisma.procSupplierResponseEvidenceArtifact.findMany({
        where: { tenantId, responseId: fixture.responseId },
        orderBy: { ordinal: 'asc' },
      }),
    ).resolves.toEqual([
      expect.objectContaining({ ordinal: 0, kind: 'email_body' }),
    ]);
    await expect(
      prisma.procSupplierResponseEvidenceOperation.count({
        where: { tenantId, responseId: fixture.responseId, kind: 'capture' },
      }),
    ).resolves.toBe(0);
  });

  it('hard-conflicts on a legally inserted partial email artifact set', async () => {
    const fixture = await createInboundEmailSetFixture(2);
    const first = fixture.files[0]!;
    await prisma.procSupplierResponseEvidenceArtifact.create({
      data: {
        tenantId,
        responseId: fixture.responseId,
        ordinal: 1,
        kind: 'email_attachment',
        attachmentId: first.attachmentId,
        providerAttachmentId: first.providerAttachmentId,
        providerPartPath: first.providerPartPath,
        fileNameSnapshot: first.fileName,
        declaredMimeType: 'text/plain',
        detectedMimeType: 'text/plain',
        byteSize: first.buffer.length,
        byteHash: first.contentHash,
        dispositionSnapshot: 'attachment',
        provenanceJson: {
          source: 'sales_intake_email_attachment',
          manifestId: first.manifestId,
          sourceThreadId: fixture.threadId,
          sourceMessageId: fixture.messageId,
          descriptorHash: fixture.descriptorHash,
          provider: 'gmail',
          connectorId: `gmail:${actorUserId}`,
          providerMessageId: `provider:${fixture.messageId}`,
          rfcMessageId: fixture.rfcMessageId,
        },
        captureStatus: 'ready',
        securityStatus: 'structurally_validated',
        ...cleanMalwareMetadata(),
        capturedByUserId: null,
      },
    });

    await expect(
      service.linkInboundEmailArtifactSet({
        supplierInquiryId: inquiryId,
        responseId: fixture.responseId,
        actorUserId,
        operationKey: `email-set-partial-${fixture.responseId}`,
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'SUPPLIER_EVIDENCE_EMAIL_SET_PARTIAL',
      }),
    });
    await expect(
      prisma.procSupplierResponseEvidenceArtifact.count({
        where: { tenantId, responseId: fixture.responseId },
      }),
    ).resolves.toBe(2);
    await expect(
      prisma.procSupplierResponseEvidenceOperation.count({
        where: { tenantId, responseId: fixture.responseId, kind: 'capture' },
      }),
    ).resolves.toBe(0);
  });

  it('accepts an immutable inbound attachment only through its exact response message manifest chain', async () => {
    const fixture = await createInboundEmailFixture();
    const readEmail = attachments.readVerifiedEvidenceBinary.bind(attachments);

    const binary = await readEmail({
      attachmentId: fixture.attachmentId,
      responseId: fixture.responseId,
      kind: 'email_attachment',
      expectedSize: fixture.bytes.length,
      expectedHash: fixture.byteHash,
    });
    expect(binary).toMatchObject({
      entityType: 'sales_intake_message',
      entityId: fixture.messageId,
      contentHash: fixture.byteHash,
    });

    const artifactData = {
      tenantId,
      responseId: fixture.responseId,
      ordinal: 1,
      kind: 'email_attachment',
      attachmentId: fixture.attachmentId,
      providerAttachmentId: `provider:${fixture.attachmentId}`,
      providerPartPath: 'gmail-part:1',
      fileNameSnapshot: 'email-quote.txt',
      declaredMimeType: 'text/plain',
      detectedMimeType: 'text/plain',
      byteSize: fixture.bytes.length,
      byteHash: fixture.byteHash,
      dispositionSnapshot: 'attachment',
      provenanceJson: {
        source: 'sales_intake_email_attachment',
        manifestId: fixture.manifestId,
      },
      captureStatus: 'ready',
      securityStatus: 'structurally_validated',
      ...cleanMalwareMetadata(),
    } as const;

    await expect(
      prisma.procSupplierResponseEvidenceArtifact.create({
        data: {
          ...artifactData,
          providerPartPath: 'gmail-part:spoofed',
        },
      }),
    ).rejects.toBeDefined();

    for (const mismatch of [
      { fileNameSnapshot: 'renamed.txt' },
      { declaredMimeType: 'application/pdf' },
      { byteSize: fixture.bytes.length + 1 },
      { byteHash: 'f'.repeat(64) },
    ]) {
      await expect(
        prisma.procSupplierResponseEvidenceArtifact.create({
          data: { ...artifactData, ...mismatch },
        }),
      ).rejects.toBeDefined();
    }

    const otherMessage = await createInboundEmailFixture();
    await expect(
      prisma.procSupplierResponseEvidenceArtifact.create({
        data: {
          ...artifactData,
          attachmentId: otherMessage.attachmentId,
          providerAttachmentId: `provider:${otherMessage.attachmentId}`,
          byteSize: otherMessage.bytes.length,
          byteHash: otherMessage.byteHash,
          provenanceJson: {
            source: 'sales_intake_email_attachment',
            manifestId: otherMessage.manifestId,
          },
        },
      }),
    ).rejects.toBeDefined();

    const artifact = await prisma.procSupplierResponseEvidenceArtifact.create({
      data: artifactData,
    });
    expect(artifact.attachmentId).toBe(fixture.attachmentId);

    await expect(
      prisma.attachment.findUnique({ where: { id: fixture.attachmentId } }),
    ).resolves.toMatchObject({
      entityType: 'sales_intake_message',
      entityId: fixture.messageId,
    });
  });

  it('guards legacy unscanned evidence until the new app promotes exact bytes exactly once', async () => {
    const legacyArtifactId = randomUUID();
    await prisma.$executeRawUnsafe(
      `INSERT INTO "proc_supplier_response_evidence_artifacts" (
        "id", "tenantId", "responseId", "ordinal", "kind", "attachmentId",
        "fileNameSnapshot", "declaredMimeType", "detectedMimeType", "byteSize",
        "byteHash", "provenanceJson", "captureStatus", "securityStatus", "capturedByUserId"
      ) VALUES (
        $1::uuid, $2, $3::uuid, 1, 'uploaded_file', $4::uuid,
        'quote.txt', 'text/plain', 'text/plain', $5, $6, $7::jsonb,
        'ready', 'structurally_validated', $8::uuid
      )`,
      legacyArtifactId,
      tenantId,
      responseId,
      attachmentId,
      bytes.length,
      byteHash,
      JSON.stringify({ channel: 'manual_upload', legacyBackfill: true }),
      actorUserId,
    );
    const legacy =
      await prisma.procSupplierResponseEvidenceArtifact.findUniqueOrThrow({
        where: { id: legacyArtifactId },
      });
    expect(legacy).toMatchObject({
      malwareScanStatus: 'not_applicable',
      malwareScanner: null,
      retentionUntil: expect.any(Date),
    });

    await expectPgConstraint(
      prisma.procSupplierEvidenceExtraction.create({
        data: {
          tenantId,
          artifactId: legacyArtifactId,
          attemptNo: 1,
          extractorKind: 'native_txt',
          extractorVersion: 'supplier-document-native-v1',
          inputHash: byteHash,
          status: 'running',
          leaseToken: randomUUID(),
          leaseUntil: new Date(Date.now() + 60_000),
        },
      }),
      'supplier evidence extraction requires malware-clean bytes',
    );

    const actor = {
      id: actorUserId,
      login: `evidence-${tenantId}@example.test`,
      displayName: 'Evidence PG User',
      roles: ['purchaser'],
      permissions: ['purchase_order.read', 'purchase_order.write'],
    };
    await expect(
      attachments.getBinary(attachmentId, actor as never),
    ).rejects.toThrow(/requires a clean malware scan/i);

    await expect(
      service.linkAttachment({
        supplierInquiryId: inquiryId,
        responseId,
        attachmentId,
        ordinal: 1,
        kind: 'uploaded_file',
        actorUserId,
        operationKey: 'pg-legacy-malware-promotion',
        provenance: { channel: 'manual_upload', legacyBackfill: true },
      }),
    ).resolves.toMatchObject({ artifactId: legacyArtifactId, replayed: true });
    const promoted =
      await prisma.procSupplierResponseEvidenceArtifact.findUniqueOrThrow({
        where: { id: legacyArtifactId },
      });
    expect(promoted).toMatchObject({
      malwareScanStatus: 'clean',
      malwareScanner: 'clamav',
      malwareScannerVersion: 'ClamAV test/1/test',
      malwareScannedAt: expect.any(Date),
      securityStatus: 'structurally_validated',
    });
    expect(promoted.retentionUntil).toEqual(legacy.retentionUntil);
    await expect(
      attachments.getBinary(attachmentId, actor as never),
    ).resolves.toMatchObject({ buffer: bytes });
    await expectPgConstraint(
      prisma.$executeRawUnsafe(
        `UPDATE "proc_supplier_response_evidence_artifacts"
         SET "malwareScannerVersion" = 'mutated'
         WHERE "id" = $1::uuid`,
        legacyArtifactId,
      ),
      'ready evidence security and retention metadata is immutable',
      '55000',
    );
  });

  it('persists no accepted artifact on scanner outage and succeeds on a clean retry', async () => {
    const fixture = await createUnlinkedFixture({
      fileName: 'scanner-retry.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('SKU-RETRY,1,PCS,USD,8'),
    });
    const unavailableService = new SupplierResponseEvidenceService(
      prisma,
      tenantContext as never,
      attachments,
      documentExtraction,
      {
        getConfiguration: ocrGetConfiguration,
        transcribe: ocrTranscribe,
      } as never,
      {
        scan: jest.fn().mockResolvedValue({
          status: 'unavailable',
          scanner: 'clamav',
          failureCode: 'MALWARE_SCANNER_UNAVAILABLE',
          failureDetail: 'connection refused',
          retryable: true,
        }),
      },
    );
    const input = {
      supplierInquiryId: inquiryId,
      responseId: fixture.responseId,
      attachmentId: fixture.attachmentId,
      ordinal: 1,
      kind: 'uploaded_file' as const,
      actorUserId,
      operationKey: `scanner-retry-${fixture.attachmentId}`,
      provenance: { channel: 'manual_upload', scannerRetry: true },
    };

    await expect(unavailableService.linkAttachment(input)).rejects.toThrow(
      /connection refused/i,
    );
    await expect(
      prisma.procSupplierResponseEvidenceArtifact.count({
        where: { tenantId, responseId: fixture.responseId },
      }),
    ).resolves.toBe(0);
    await expect(service.linkAttachment(input)).resolves.toMatchObject({
      replayed: false,
      validation: { securityStatus: 'structurally_validated' },
    });
    await expect(
      prisma.procSupplierResponseEvidenceArtifact.findFirstOrThrow({
        where: { tenantId, responseId: fixture.responseId },
      }),
    ).resolves.toMatchObject({
      malwareScanStatus: 'clean',
      malwareScanner: 'clamav',
    });
  });

  it('serializes same-key capture and converges different-key extraction attempts', async () => {
    const linkInput = {
      supplierInquiryId: inquiryId,
      responseId,
      attachmentId,
      ordinal: 1,
      kind: 'uploaded_file' as const,
      actorUserId,
      operationKey: 'pg-capture-key',
      provenance: { channel: 'manual_upload', fixture: true },
    };
    const linked = await Promise.all([
      service.linkAttachment({
        ...linkInput,
        providerAttachmentId: 'spoofed-provider-attachment',
        providerPartPath: 'gmail-part:spoofed',
        contentId: 'spoofed-content-id',
        disposition: 'inline',
      } as never),
      service.linkAttachment(linkInput),
    ]);
    expect(new Set(linked.map((result) => result.artifactId)).size).toBe(1);
    expect(
      await prisma.procSupplierResponseEvidenceArtifact.count({
        where: { tenantId, responseId },
      }),
    ).toBe(1);
    await expect(
      prisma.procSupplierResponseEvidenceArtifact.findUnique({
        where: { id: linked[0].artifactId },
        select: {
          providerAttachmentId: true,
          providerPartPath: true,
          contentIdSnapshot: true,
          dispositionSnapshot: true,
        },
      }),
    ).resolves.toEqual({
      providerAttachmentId: null,
      providerPartPath: null,
      contentIdSnapshot: null,
      dispositionSnapshot: null,
    });

    const extract = (operationKey: string) =>
      service.extractArtifact({
        supplierInquiryId: inquiryId,
        responseId,
        artifactId: linked[0].artifactId,
        actorUserId,
        operationKey,
      });
    const raced = await Promise.all([
      extract('pg-extract-a'),
      extract('pg-extract-b'),
    ]);
    const waiting = raced.find((result) => result.status === 'in_progress');
    if (waiting) {
      const retried = await extract('pg-extract-b');
      expect(retried.status).toBe('succeeded');
    }
    expect(raced.some((result) => result.status === 'succeeded')).toBe(true);
    expect(
      await prisma.procSupplierEvidenceExtraction.count({
        where: {
          tenantId,
          artifact: { responseId },
        },
      }),
    ).toBe(1);
  });

  it('replays retryable failure by key and creates attemptNo+1 only for a new key', async () => {
    const image = await sharp({
      create: { width: 20, height: 10, channels: 3, background: '#336699' },
    })
      .png()
      .toBuffer();
    const fixture = await createFixture({
      fileName: 'retry.png',
      mimeType: 'image/png',
      bytes: image,
    });
    ocrTranscribe
      .mockResolvedValueOnce({
        status: 'failed',
        failureCode: 'OCR_PROVIDER_FAILED',
        failureDetail: 'temporary timeout',
        retryable: true,
      })
      .mockResolvedValueOnce({
        status: 'succeeded',
        provider: 'openai',
        model: 'tenant-model',
        responseId: 'pg-retry-success',
        text: 'SKU-PG-RETRY 5 PCS USD 9',
      });

    const first = await extractFixture(fixture, 'pg-provider-failure');
    expect(first).toMatchObject({ status: 'failed', retryable: true });
    const replay = await extractFixture(fixture, 'pg-provider-failure');
    expect(replay).toEqual({ ...first, replayed: true });
    const retry = await extractFixture(fixture, 'pg-provider-retry');
    expect(retry).toMatchObject({
      status: 'succeeded',
      text: 'SKU-PG-RETRY 5 PCS USD 9',
    });
    expect(ocrTranscribe).toHaveBeenCalledTimes(2);
    const attempts = await prisma.procSupplierEvidenceExtraction.findMany({
      where: { tenantId, artifactId: fixture.artifactId },
      orderBy: { attemptNo: 'asc' },
      select: { attemptNo: true, status: true },
    });
    expect(attempts).toEqual([
      { attemptNo: 1, status: 'failed' },
      { attemptNo: 2, status: 'succeeded' },
    ]);
    await expectOperationsSettled(fixture.artifactId, 2);
  });

  it('fences an expired owner and converges takeover on the newer checkpoint', async () => {
    const image = await sharp({
      create: { width: 20, height: 10, channels: 3, background: '#884422' },
    })
      .webp()
      .toBuffer();
    const fixture = await createFixture({
      fileName: 'lease.webp',
      mimeType: 'image/webp',
      bytes: image,
    });
    let releaseOld!: (value: unknown) => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    ocrTranscribe.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseOld = resolve;
          markStarted();
        }),
    );
    ocrTranscribe.mockResolvedValueOnce({
      status: 'succeeded',
      provider: 'openai',
      model: 'tenant-model',
      responseId: 'pg-takeover-winner',
      text: 'WINNER SKU 7 PCS USD 3',
    });

    const oldOwner = extractFixture(fixture, 'pg-stale-owner');
    await started;
    await prisma.procSupplierEvidenceExtraction.updateMany({
      where: {
        tenantId,
        artifactId: fixture.artifactId,
        status: 'running',
      },
      data: { leaseUntil: new Date(0) },
    });
    const winner = await extractFixture(fixture, 'pg-takeover-owner');
    expect(winner).toMatchObject({
      status: 'succeeded',
      text: 'WINNER SKU 7 PCS USD 3',
    });
    releaseOld({
      status: 'failed',
      failureCode: 'OCR_PROVIDER_FAILED',
      failureDetail: 'late stale failure',
      retryable: true,
    });
    await expect(oldOwner).resolves.toMatchObject({
      status: 'succeeded',
      text: 'WINNER SKU 7 PCS USD 3',
      replayed: true,
    });
    expect(ocrTranscribe).toHaveBeenCalledTimes(2);
    const extraction =
      await prisma.procSupplierEvidenceExtraction.findFirstOrThrow({
        where: { tenantId, artifactId: fixture.artifactId },
      });
    expect(extraction).toMatchObject({
      attemptNo: 1,
      status: 'succeeded',
      failureCode: null,
      extractedTextSnapshot: 'WINNER SKU 7 PCS USD 3',
    });
    await expectOperationsSettled(fixture.artifactId, 2);
  });

  it('fences operation takeover while the old owner is paused before extraction reservation', async () => {
    const fixture = await createFixture({
      fileName: 'operation-lease.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('SKU-LEASE,3,PCS,USD,11'),
    });
    let rejectOldNative!: (reason: Error) => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let nativeCall = 0;
    const raceService = new SupplierResponseEvidenceService(
      prisma,
      tenantContext as never,
      attachments,
      {
        validateEvidence:
          documentExtraction.validateEvidence.bind(documentExtraction),
        validateEvidenceEnvelope:
          documentExtraction.validateEvidenceEnvelope.bind(documentExtraction),
        validateCleanEvidence:
          documentExtraction.validateCleanEvidence.bind(documentExtraction),
        extractNative: jest.fn(async () => {
          nativeCall += 1;
          if (nativeCall === 1) {
            markStarted();
            return new Promise((_resolve, reject) => {
              rejectOldNative = reject;
            });
          }
          return {
            status: 'succeeded',
            method: 'native_txt',
            version: 'supplier-document-native-v1',
            text: 'TAKEOVER SKU 3 PCS USD 11',
          };
        }),
      } as never,
      {
        getConfiguration: ocrGetConfiguration,
        transcribe: ocrTranscribe,
      } as never,
      cleanMalwareScanner(),
    );
    const input = {
      supplierInquiryId: inquiryId,
      responseId: fixture.responseId,
      artifactId: fixture.artifactId,
      actorUserId,
      operationKey: 'pg-operation-takeover',
    };

    const oldOwner = raceService.extractArtifact(input);
    await started;
    await prisma.procSupplierResponseEvidenceOperation.updateMany({
      where: {
        tenantId,
        artifactId: fixture.artifactId,
        kind: 'extract',
        status: 'running',
      },
      data: { leaseUntil: new Date(0) },
    });
    const winner = await raceService.extractArtifact(input);
    expect(winner).toMatchObject({
      status: 'succeeded',
      text: 'TAKEOVER SKU 3 PCS USD 11',
    });
    rejectOldNative(new Error('late stale native failure'));
    await expect(oldOwner).resolves.toMatchObject({
      status: 'succeeded',
      text: 'TAKEOVER SKU 3 PCS USD 11',
      replayed: true,
    });

    const operation =
      await prisma.procSupplierResponseEvidenceOperation.findFirstOrThrow({
        where: {
          tenantId,
          artifactId: fixture.artifactId,
          kind: 'extract',
        },
      });
    expect(operation).toMatchObject({
      status: 'completed',
      failureCode: null,
      failureDetail: null,
      leaseToken: null,
      leaseUntil: null,
    });
    expect(
      await prisma.procSupplierEvidenceExtraction.count({
        where: { tenantId, artifactId: fixture.artifactId },
      }),
    ).toBe(1);
  });

  /** A service whose native reader is under the test's control; everything else is the real thing. */
  function serviceWith(extractNative: jest.Mock, scanner: SupplierEvidenceMalwareScanner = cleanMalwareScanner(), database: PrismaService = prisma) {
    return new SupplierResponseEvidenceService(
      database,
      tenantContext as never,
      attachments,
      {
        validateEvidence: documentExtraction.validateEvidence.bind(documentExtraction),
        validateEvidenceEnvelope: documentExtraction.validateEvidenceEnvelope.bind(documentExtraction),
        validateCleanEvidence: documentExtraction.validateCleanEvidence.bind(documentExtraction),
        extractNative,
      } as never,
      { getConfiguration: ocrGetConfiguration, transcribe: ocrTranscribe } as never,
      scanner,
    );
  }
  const extractInputFor = (fixture: { responseId: string; artifactId: string }, operationKey: string) => ({
    supplierInquiryId: inquiryId, responseId: fixture.responseId, artifactId: fixture.artifactId, actorUserId, operationKey,
  });
  const extractionOperation = (artifactId: string) =>
    prisma.procSupplierResponseEvidenceOperation.findFirstOrThrow({ where: { tenantId, artifactId, kind: 'extract' } });

  it('answers a same-key retry with in_progress while the first caller still holds a live lease', async () => {
    const fixture = await createFixture({ fileName: 'live-lease.txt', mimeType: 'text/plain', bytes: Buffer.from('SKU-LIVE,3,PCS,USD,11') });
    let releaseFirst!: () => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const native = jest.fn(async () => {
      markStarted();
      await new Promise<void>((resolve) => { releaseFirst = resolve; });
      return { status: 'succeeded', method: 'native_txt', version: 'supplier-document-native-v1', text: 'LIVE SKU 3 PCS USD 11' };
    });
    const racing = serviceWith(native);
    const input = extractInputFor(fixture, 'pg-live-lease');

    const first = racing.extractArtifact(input);
    await started;
    await expect(racing.extractArtifact(input)).resolves.toMatchObject({ status: 'in_progress', replayed: true });
    expect(native).toHaveBeenCalledTimes(1);
    releaseFirst();

    await expect(first).resolves.toMatchObject({ status: 'succeeded', text: 'LIVE SKU 3 PCS USD 11' });
    expect(native).toHaveBeenCalledTimes(1);
    await expectOperationsSettled(fixture.artifactId, 1);
  });

  it('finalizes a provider checkpoint when the same key retries inside its live lease, without a second provider call', async () => {
    const image = await sharp({ create: { width: 20, height: 10, channels: 3, background: '#aa5522' } }).png().toBuffer();
    const fixture = await createFixture({ fileName: 'same-key-checkpoint.png', mimeType: 'image/png', bytes: image });
    let releaseOld!: (value: unknown) => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    ocrTranscribe.mockImplementationOnce(() => new Promise((resolve) => { releaseOld = resolve; markStarted(); }));
    const oldOwner = extractFixture(fixture, 'pg-same-key-checkpoint');
    await started;
    // The provider answered and the checkpoint was saved, but the first caller has not finished.
    const running = await prisma.procSupplierEvidenceExtraction.findFirstOrThrow({ where: { tenantId, artifactId: fixture.artifactId, status: 'running' } });
    await prisma.procSupplierEvidenceExtraction.updateMany({
      where: { id: running.id, status: 'running', leaseToken: running.leaseToken },
      data: {
        status: 'provider_succeeded', leaseToken: null, leaseUntil: null, resultIdentity: `pg-checkpoint-${running.id}`,
        resultHash: 'checkpoint-result-hash', providerCompletedAt: new Date(), extractedTextSnapshot: 'SAME KEY CHECKPOINT 2 PCS USD 6',
        extractedTextHash: 'checkpoint-text-hash', segmentMetadataJson: { providerResponseId: 'pg-same-key-checkpoint' },
        rawOutputSanitized: 'SAME KEY CHECKPOINT 2 PCS USD 6',
      },
    });

    await expect(extractFixture(fixture, 'pg-same-key-checkpoint')).resolves.toMatchObject({
      status: 'succeeded', text: 'SAME KEY CHECKPOINT 2 PCS USD 6', providerResponseId: 'pg-same-key-checkpoint',
    });
    expect(ocrTranscribe).toHaveBeenCalledTimes(1);

    releaseOld({ status: 'failed', failureCode: 'OCR_PROVIDER_FAILED', failureDetail: 'late stale failure', retryable: true });
    await oldOwner;
    expect(await extractionOperation(fixture.artifactId)).toMatchObject({ status: 'completed', leaseToken: null, leaseUntil: null });
  });

  it('does not let an owner whose operation lease has lapsed complete the operation', async () => {
    const fixture = await createFixture({ fileName: 'completion-fence.txt', mimeType: 'text/plain', bytes: Buffer.from('SKU-FENCE,3,PCS,USD,11') });
    let armed = true;
    // In the first caller's transaction, the operation lease lapses just before it closes the operation.
    const lapseLeaseBeforeCompletion = (tx: any) => new Proxy(tx, {
      get(target, property) {
        const value = Reflect.get(target, property);
        if (property !== 'procSupplierResponseEvidenceOperation') return typeof value === 'function' ? value.bind(target) : value;
        return new Proxy(value, {
          get(delegate, method) {
            const original = Reflect.get(delegate, method);
            if (method !== 'updateMany') return typeof original === 'function' ? original.bind(delegate) : original;
            return async (args: { where: Record<string, unknown>; data?: { status?: string } }) => {
              if (armed && args.data?.status === 'completed') {
                armed = false;
                await original.call(delegate, { where: { id: args.where.id }, data: { leaseUntil: new Date(0) } });
              }
              return original.call(delegate, args);
            };
          },
        });
      },
    });
    const lapsingPrisma = new Proxy(prisma, {
      get(target, property) {
        const value = Reflect.get(target, property);
        if (property === '$transaction') {
          return (work: (tx: unknown) => unknown, options: unknown) =>
            (target.$transaction as any)((tx: unknown) => work(lapseLeaseBeforeCompletion(tx)), options);
        }
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const slowOwner = serviceWith(documentExtraction.extractNative.bind(documentExtraction) as never, cleanMalwareScanner(), lapsingPrisma);

    await slowOwner.extractArtifact(extractInputFor(fixture, 'pg-completion-fence'));

    // Its lease had lapsed, so it did not close the operation ...
    expect(await extractionOperation(fixture.artifactId)).toMatchObject({ status: 'running' });
    // ... and the next request settles it from the saved extraction without extracting again.
    await expect(extractFixture(fixture, 'pg-completion-fence')).resolves.toMatchObject({
      status: 'succeeded', text: 'SKU-FENCE,3,PCS,USD,11', replayed: true,
    });
    await expectOperationsSettled(fixture.artifactId, 1);
  });

  it('replays an operation that failed before extraction, for the same key, without running it again', async () => {
    const infected = jest.fn().mockResolvedValue({ status: 'infected', scanner: 'clamav', scannerVersion: 'ClamAV test/1/test', threat: 'Win.Test.EICAR_HDB-1' });
    const native = jest.fn();
    const quarantining = serviceWith(native, { scan: infected } as unknown as SupplierEvidenceMalwareScanner);
    const unlinked = await createUnlinkedFixture({ fileName: 'infected.txt', mimeType: 'text/plain', bytes: Buffer.from('SKU-INFECTED,1,PCS,USD,1') });
    const linked = await quarantining.linkAttachment({
      supplierInquiryId: inquiryId, responseId: unlinked.responseId, attachmentId: unlinked.attachmentId, ordinal: 1,
      kind: 'uploaded_file', actorUserId, operationKey: `capture-${unlinked.attachmentId}`, provenance: { channel: 'manual_upload' },
    });
    const input = extractInputFor({ responseId: unlinked.responseId, artifactId: linked.artifactId }, 'pg-failed-replay');

    const first = await quarantining.extractArtifact(input);
    expect(first).toMatchObject({ status: 'failed', failureCode: 'EVIDENCE_ARTIFACT_NOT_EXTRACTABLE' });
    const replay = await quarantining.extractArtifact(input);

    expect(replay).toEqual({ ...first, replayed: true });
    expect(native).not.toHaveBeenCalled();
    expect(await extractionOperation(linked.artifactId)).toMatchObject({ status: 'failed', failureCode: 'EVIDENCE_ARTIFACT_NOT_EXTRACTABLE', retryCount: 0 });
  });

  it('links one email evidence set once when many identical requests arrive together', async () => {
    const fixture = await createInboundEmailSetFixture(2);
    const input = { supplierInquiryId: inquiryId, responseId: fixture.responseId, actorUserId, operationKey: `email-set-burst-${fixture.responseId}` };

    const outcomes = await Promise.all(Array.from({ length: 8 }, () => service.linkInboundEmailArtifactSet(input)));

    expect(outcomes.filter((outcome) => !outcome.replayed)).toHaveLength(1);
    expect(new Set(outcomes.map((outcome) => outcome.evidenceManifestHash)).size).toBe(1);
    expect(await prisma.procSupplierResponseEvidenceArtifact.count({ where: { tenantId, responseId: fixture.responseId } })).toBe(3);
    expect(await prisma.procSupplierResponseEvidenceOperation.count({ where: { tenantId, responseId: fixture.responseId, kind: 'capture' } })).toBe(1);
  });

  it('captures one uploaded file once when many identical requests arrive together', async () => {
    const unlinked = await createUnlinkedFixture({ fileName: 'burst.txt', mimeType: 'text/plain', bytes: Buffer.from('SKU-BURST,2,PCS,USD,4') });
    const input = {
      supplierInquiryId: inquiryId, responseId: unlinked.responseId, attachmentId: unlinked.attachmentId, ordinal: 1,
      kind: 'uploaded_file' as const, actorUserId, operationKey: `capture-burst-${unlinked.attachmentId}`, provenance: { channel: 'manual_upload' },
    };

    const outcomes = await Promise.all(Array.from({ length: 8 }, () => service.linkAttachment(input)));

    expect(outcomes.filter((outcome) => !outcome.replayed)).toHaveLength(1);
    expect(new Set(outcomes.map((outcome) => outcome.artifactId)).size).toBe(1);
    expect(await prisma.procSupplierResponseEvidenceArtifact.count({ where: { tenantId, responseId: unlinked.responseId } })).toBe(1);
    expect(await prisma.procSupplierResponseEvidenceOperation.count({ where: { tenantId, responseId: unlinked.responseId, kind: 'capture' } })).toBe(1);
  });

  it('keeps provider checkpoints immutable until the allowed succeeded transition', async () => {
    const fixture = await createFixture({
      fileName: 'checkpoint-guard.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('SKU-GUARD,1,PCS,USD,2'),
    });
    const extractionId = randomUUID();
    const leaseToken = randomUUID();
    await prisma.procSupplierEvidenceExtraction.create({
      data: {
        id: extractionId,
        tenantId,
        artifactId: fixture.artifactId,
        attemptNo: 1,
        extractorKind: 'native_txt',
        extractorVersion: 'supplier-document-native-v1',
        inputHash: fixture.byteHash,
        status: 'running',
        leaseToken,
        leaseUntil: new Date(Date.now() + 60_000),
      },
    });
    await prisma.procSupplierEvidenceExtraction.updateMany({
      where: { id: extractionId, status: 'running', leaseToken },
      data: {
        status: 'provider_succeeded',
        leaseToken: null,
        leaseUntil: null,
        resultIdentity: `guard-result-${extractionId}`,
        resultHash: 'guard-result-hash',
        providerCompletedAt: new Date(),
        extractedTextSnapshot: 'GUARDED CHECKPOINT',
        extractedTextHash: 'guarded-text-hash',
      },
    });
    const checkpoint =
      await prisma.procSupplierEvidenceExtraction.findUniqueOrThrow({
        where: { id: extractionId },
      });

    for (const forbiddenStatus of ['failed', 'needs_manual']) {
      await expect(
        prisma.$executeRawUnsafe(
          `UPDATE "proc_supplier_evidence_extractions" SET "status" = $1, "failureCode" = 'STALE_OWNER' WHERE "id" = $2::uuid`,
          forbiddenStatus,
          extractionId,
        ),
      ).rejects.toBeDefined();
      await expect(
        prisma.procSupplierEvidenceExtraction.findUniqueOrThrow({
          where: { id: extractionId },
        }),
      ).resolves.toMatchObject({
        status: 'provider_succeeded',
        resultIdentity: checkpoint.resultIdentity,
        resultHash: checkpoint.resultHash,
        extractedTextSnapshot: checkpoint.extractedTextSnapshot,
        extractedTextHash: checkpoint.extractedTextHash,
        failureCode: null,
      });
    }

    await expect(
      prisma.procSupplierEvidenceExtraction.update({
        where: { id: extractionId },
        data: { status: 'succeeded', completedAt: new Date() },
      }),
    ).resolves.toMatchObject({ status: 'succeeded' });
    await expect(
      prisma.$executeRawUnsafe(
        `UPDATE "proc_supplier_evidence_extractions" SET "status" = 'failed' WHERE "id" = $1::uuid`,
        extractionId,
      ),
    ).rejects.toBeDefined();
    await expect(
      prisma.procSupplierEvidenceExtraction.delete({
        where: { id: extractionId },
      }),
    ).rejects.toBeDefined();
    await expect(
      prisma.procSupplierEvidenceExtraction.findUniqueOrThrow({
        where: { id: extractionId },
      }),
    ).resolves.toMatchObject({
      status: 'succeeded',
      resultIdentity: checkpoint.resultIdentity,
      resultHash: checkpoint.resultHash,
      extractedTextSnapshot: checkpoint.extractedTextSnapshot,
    });
  });

  it('finalizes an existing provider checkpoint without another provider call', async () => {
    const image = await sharp({
      create: { width: 20, height: 10, channels: 3, background: '#228844' },
    })
      .jpeg()
      .toBuffer();
    const fixture = await createFixture({
      fileName: 'checkpoint.jpg',
      mimeType: 'image/jpeg',
      bytes: image,
    });
    const extractionId = randomUUID();
    const leaseToken = randomUUID();
    await prisma.procSupplierEvidenceExtraction.create({
      data: {
        id: extractionId,
        tenantId,
        artifactId: fixture.artifactId,
        attemptNo: 1,
        extractorKind: 'openai_ocr',
        provider: 'openai',
        model: 'tenant-model',
        extractorVersion: 'supplier-document-native-v1',
        inputHash: fixture.byteHash,
        status: 'running',
        leaseToken,
        leaseUntil: new Date(Date.now() + 60_000),
      },
    });
    await prisma.procSupplierEvidenceExtraction.updateMany({
      where: { id: extractionId, status: 'running', leaseToken },
      data: {
        status: 'provider_succeeded',
        leaseToken: null,
        leaseUntil: null,
        resultIdentity: `pg-checkpoint-${extractionId}`,
        resultHash: 'checkpoint-result-hash',
        providerCompletedAt: new Date(),
        extractedTextSnapshot: 'CHECKPOINT SKU 2 PCS USD 6',
        extractedTextHash: 'checkpoint-text-hash',
        segmentMetadataJson: { providerResponseId: 'pg-checkpoint-response' },
        rawOutputSanitized: 'CHECKPOINT SKU 2 PCS USD 6',
      },
    });

    await expect(
      extractFixture(fixture, 'pg-checkpoint-finalize'),
    ).resolves.toMatchObject({
      status: 'succeeded',
      text: 'CHECKPOINT SKU 2 PCS USD 6',
      providerResponseId: 'pg-checkpoint-response',
    });
    expect(ocrTranscribe).not.toHaveBeenCalled();
    await expectOperationsSettled(fixture.artifactId, 1);
  });

  it('purges only expired idle raw bytes and preserves durable evidence idempotently', async () => {
    const expired = await createUnlinkedFixture({
      fileName: 'retention-expired.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('EXPIRED-SKU,2,PCS,USD,4'),
    });
    const future = await createUnlinkedFixture({
      fileName: 'retention-future.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('FUTURE-SKU,3,PCS,USD,5'),
    });
    const active = await createUnlinkedFixture({
      fileName: 'retention-active.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('ACTIVE-SKU,4,PCS,USD,6'),
    });
    const reserved = await createUnlinkedFixture({
      fileName: 'retention-reserved.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('RESERVED-SKU,5,PCS,USD,7'),
    });
    const expiredSize = fs.statSync(expired.filePath).size;
    const capturedAt = new Date('2020-01-01T00:00:00.000Z');
    const expiredAt = new Date('2021-01-01T00:00:00.000Z');
    const futureAt = new Date('2035-01-01T00:00:00.000Z');

    async function insertRetentionArtifact(
      fixture: Awaited<ReturnType<typeof createUnlinkedFixture>>,
      retentionUntil: Date,
    ) {
      return prisma.procSupplierResponseEvidenceArtifact.create({
        data: {
          tenantId,
          responseId: fixture.responseId,
          ordinal: 1,
          kind: 'uploaded_file',
          attachmentId: fixture.attachmentId,
          fileNameSnapshot: path
            .basename(fixture.filePath)
            .replace(`${fixture.attachmentId}-`, ''),
          declaredMimeType: 'text/plain',
          detectedMimeType: 'text/plain',
          byteSize: fs.statSync(fixture.filePath).size,
          byteHash: fixture.byteHash,
          provenanceJson: { channel: 'manual_upload', retentionFixture: true },
          captureStatus: 'ready',
          securityStatus: 'structurally_validated',
          ...cleanMalwareMetadata(),
          retentionUntil,
          capturedByUserId: actorUserId,
          capturedAt,
        },
      });
    }

    const expiredArtifact = await insertRetentionArtifact(expired, expiredAt);
    const futureArtifact = await insertRetentionArtifact(future, futureAt);
    const activeArtifact = await insertRetentionArtifact(active, expiredAt);
    const reservedArtifact = await insertRetentionArtifact(reserved, expiredAt);
    await prisma.procSupplierEvidenceExtraction.create({
      data: {
        tenantId,
        artifactId: activeArtifact.id,
        attemptNo: 1,
        extractorKind: 'native_txt',
        extractorVersion: 'supplier-document-native-v1',
        inputHash: active.byteHash,
        status: 'running',
        leaseToken: randomUUID(),
        leaseUntil: new Date(Date.now() + 60_000),
      },
    });
    await prisma.procSupplierResponseEvidenceOperation.create({
      data: {
        tenantId,
        supplierInquiryId: inquiryId,
        responseId: reserved.responseId,
        artifactId: reservedArtifact.id,
        subjectType: 'artifact',
        subjectId: reservedArtifact.id,
        kind: 'extract',
        actorUserId,
        operationKeyHash: createHash('sha256')
          .update(`retention-reserved:${reservedArtifact.id}`)
          .digest('hex'),
        requestHash: createHash('sha256')
          .update(`retention-reserved-request:${reservedArtifact.id}`)
          .digest('hex'),
        status: 'running',
        leaseToken: randomUUID(),
        leaseUntil: new Date(Date.now() + 60_000),
      },
    });

    await expectPgConstraint(
      prisma.attachment.update({
        where: { id: expired.attachmentId },
        data: { storageKey: null, uploadState: 'retention_purged' },
      }),
      'attachment provenance is immutable after ready evidence is linked',
      '55000',
    );
    await expectPgConstraint(
      prisma.procSupplierResponseEvidenceArtifact.update({
        where: { id: futureArtifact.id },
        data: {
          rawBytesPurgedAt: new Date(),
          rawBytesPurgeReason: 'retention_expired',
        },
      }),
      'supplier evidence retention purge metadata is append-only',
      '55000',
    );

    const storageBefore = 10_000n;
    await prisma.tenant.update({
      where: { id: tenantId },
      data: { storageUsedBytes: storageBefore },
    });
    const audit = new AuditService(
      prisma,
      tenantContext as never,
      { get: () => null } as never,
    );
    const retention = new SupplierEvidenceRetentionSweepService(
      prisma,
      tenantContext as never,
      attachments,
      audit,
    );

    await expect(retention.sweepExpired(new Date())).resolves.toEqual({
      examined: 1,
      purged: 1,
      deferred: 0,
    });
    expect(fs.existsSync(expired.filePath)).toBe(false);
    expect(fs.existsSync(future.filePath)).toBe(true);
    expect(fs.existsSync(active.filePath)).toBe(true);
    expect(fs.existsSync(reserved.filePath)).toBe(true);
    await expect(
      prisma.procSupplierResponseEvidenceArtifact.findUniqueOrThrow({
        where: { id: expiredArtifact.id },
      }),
    ).resolves.toMatchObject({
      rawBytesPurgedAt: expect.any(Date),
      rawBytesPurgeReason: 'retention_expired',
      byteHash: expired.byteHash,
    });
    await expect(
      prisma.attachment.findUniqueOrThrow({
        where: { id: expired.attachmentId },
      }),
    ).resolves.toMatchObject({
      storageKey: null,
      uploadState: 'retention_purged',
      uploadLeaseToken: null,
      uploadLeaseUntil: null,
    });
    await expect(
      prisma.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { storageUsedBytes: true },
      }),
    ).resolves.toEqual({
      storageUsedBytes: storageBefore - BigInt(expiredSize),
    });
    await expect(
      prisma.authAuditEvent.findFirstOrThrow({
        where: {
          tenantId,
          action: 'supplier_evidence.raw_bytes_purged',
          entityId: expired.attachmentId,
        },
      }),
    ).resolves.toMatchObject({
      actorUserId: null,
      detailJson: {
        attachmentId: expired.attachmentId,
        artifactCount: 1,
        byteSize: expiredSize,
      },
    });
    await expect(
      prisma.procSupplierResponseEvidenceArtifact.findUniqueOrThrow({
        where: { id: futureArtifact.id },
      }),
    ).resolves.toMatchObject({ rawBytesPurgedAt: null });
    await expect(
      prisma.procSupplierResponseEvidenceArtifact.findUniqueOrThrow({
        where: { id: activeArtifact.id },
      }),
    ).resolves.toMatchObject({ rawBytesPurgedAt: null });
    await expect(
      prisma.procSupplierResponseEvidenceArtifact.findUniqueOrThrow({
        where: { id: reservedArtifact.id },
      }),
    ).resolves.toMatchObject({ rawBytesPurgedAt: null });

    await expectPgConstraint(
      prisma.procSupplierEvidenceExtraction.create({
        data: {
          tenantId,
          artifactId: expiredArtifact.id,
          attemptNo: 1,
          extractorKind: 'native_txt',
          extractorVersion: 'supplier-document-native-v1',
          inputHash: expired.byteHash,
          status: 'running',
          leaseToken: randomUUID(),
          leaseUntil: new Date(Date.now() + 60_000),
        },
      }),
      'supplier evidence extraction requires malware-clean bytes',
    );
    await expectPgConstraint(
      prisma.procSupplierResponseEvidenceOperation.create({
        data: {
          tenantId,
          supplierInquiryId: inquiryId,
          responseId: expired.responseId,
          artifactId: expiredArtifact.id,
          subjectType: 'artifact',
          subjectId: expiredArtifact.id,
          kind: 'extract',
          actorUserId,
          operationKeyHash: createHash('sha256')
            .update(`retention-purged:${expiredArtifact.id}`)
            .digest('hex'),
          requestHash: createHash('sha256')
            .update(`retention-purged-request:${expiredArtifact.id}`)
            .digest('hex'),
          status: 'running',
          leaseToken: randomUUID(),
          leaseUntil: new Date(Date.now() + 60_000),
        },
      }),
      'evidence extraction operation requires retained ready bytes',
    );
    await expect(retention.sweepExpired(new Date())).resolves.toEqual({
      examined: 0,
      purged: 0,
      deferred: 0,
    });
  });

  it('serializes a purge claim behind an extraction operation reservation', async () => {
    const racing = await createUnlinkedFixture({
      fileName: 'retention-racing.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('RACING-SKU,6,PCS,USD,8'),
    });
    const artifact = await prisma.procSupplierResponseEvidenceArtifact.create({
      data: {
        tenantId,
        responseId: racing.responseId,
        ordinal: 1,
        kind: 'uploaded_file',
        attachmentId: racing.attachmentId,
        fileNameSnapshot: 'retention-racing.txt',
        declaredMimeType: 'text/plain',
        detectedMimeType: 'text/plain',
        byteSize: fs.statSync(racing.filePath).size,
        byteHash: racing.byteHash,
        provenanceJson: { channel: 'manual_upload', retentionRace: true },
        captureStatus: 'ready',
        securityStatus: 'structurally_validated',
        ...cleanMalwareMetadata(),
        retentionUntil: new Date('2021-01-01T00:00:00.000Z'),
        capturedByUserId: actorUserId,
        capturedAt: new Date('2020-01-01T00:00:00.000Z'),
      },
    });
    const audit = new AuditService(
      prisma,
      tenantContext as never,
      { get: () => null } as never,
    );
    const retention = new SupplierEvidenceRetentionSweepService(
      prisma,
      tenantContext as never,
      attachments,
      audit,
    );

    let markOperationInserted!: () => void;
    let releaseOperation!: () => void;
    const operationInserted = new Promise<void>((resolve) => {
      markOperationInserted = resolve;
    });
    const holdOperation = new Promise<void>((resolve) => {
      releaseOperation = resolve;
    });
    const operationTransaction = prisma.$transaction(async (tx) => {
      await tx.procSupplierResponseEvidenceOperation.create({
        data: {
          tenantId,
          supplierInquiryId: inquiryId,
          responseId: racing.responseId,
          artifactId: artifact.id,
          subjectType: 'artifact',
          subjectId: artifact.id,
          kind: 'extract',
          actorUserId,
          operationKeyHash: createHash('sha256')
            .update(`retention-race:${artifact.id}`)
            .digest('hex'),
          requestHash: createHash('sha256')
            .update(`retention-race-request:${artifact.id}`)
            .digest('hex'),
          status: 'running',
          leaseToken: randomUUID(),
          leaseUntil: new Date(Date.now() + 60_000),
        },
      });
      markOperationInserted();
      await holdOperation;
    });
    await operationInserted;

    const sweep = retention.sweepExpired(new Date());
    let purgeWaitedForAttachmentLock = false;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const [activity] = await prisma.$queryRawUnsafe<
        Array<{ blocked: boolean }>
      >(`
        SELECT EXISTS (
          SELECT 1
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND pid <> pg_backend_pid()
            AND state = 'active'
            AND wait_event_type = 'Lock'
            AND query ILIKE '%attachments%'
        ) AS blocked
      `);
      if (activity?.blocked) {
        purgeWaitedForAttachmentLock = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    releaseOperation();
    await operationTransaction;
    expect(purgeWaitedForAttachmentLock).toBe(true);
    await expect(sweep).resolves.toEqual({
      examined: 1,
      purged: 0,
      deferred: 1,
    });
    expect(fs.existsSync(racing.filePath)).toBe(true);
    await expect(
      prisma.procSupplierResponseEvidenceArtifact.findUniqueOrThrow({
        where: { id: artifact.id },
      }),
    ).resolves.toMatchObject({ rawBytesPurgedAt: null });
  });
});

function cleanMalwareScanner(): SupplierEvidenceMalwareScanner {
  return {
    scan: jest.fn().mockResolvedValue({
      status: 'clean',
      scanner: 'clamav',
      scannerVersion: 'ClamAV test/1/test',
    }),
  };
}

function cleanMalwareMetadata() {
  return {
    malwareScanStatus: 'clean',
    malwareScanner: 'clamav',
    malwareScannerVersion: 'ClamAV test/1/test',
    malwareScannedAt: new Date(),
  } as const;
}
