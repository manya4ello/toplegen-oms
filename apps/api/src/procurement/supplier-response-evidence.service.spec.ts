/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/require-await */
import { ConflictException, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { AttachmentsService } from '../attachments/attachments.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { SupplierDocumentExtractionService } from './supplier-document-extraction.service';
import { SupplierResponseEvidenceService } from './supplier-response-evidence.service';
import { SupplierResponseOcrProvider } from './supplier-response-ocr.provider';
import type { SupplierEvidenceValidation } from './supplier-response-evidence.types';
import type { SupplierEvidenceMalwareScanner } from './supplier-evidence-malware-scanner';

type Row = Record<string, unknown> & { id: string };

function createHarness() {
  const tenantId = 'tenant-a';
  const responseId = '11111111-1111-4111-8111-111111111111';
  const inquiryId = '22222222-2222-4222-8222-222222222222';
  const artifactId = '33333333-3333-4333-8333-333333333333';
  const attachmentId = '44444444-4444-4444-8444-444444444444';
  const actorUserId = '55555555-5555-4555-8555-555555555555';
  const buffer = Buffer.from('SKU-1,10,PCS,USD,5');
  const byteHash = createHash('sha256').update(buffer).digest('hex');
  const operations: Row[] = [];
  const artifacts: Row[] = [];
  const extractions: Row[] = [];
  let sequence = 0;
  let transactionTail = Promise.resolve();

  const matches = (row: Row, where: Record<string, unknown>): boolean =>
    Object.entries(where).every(([key, value]) => {
      if (key === 'malwareScanStatus') {
        return (row[key] ?? 'clean') === value;
      }
      if (key === 'rawBytesPurgedAt') {
        return (row[key] ?? null) === value;
      }
      if (
        key === 'response' ||
        key === 'captureStatus' ||
        key === 'securityStatus'
      )
        return true;
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const filter = value as Record<string, unknown>;
        if ('gt' in filter) {
          return (
            row[key] instanceof Date &&
            filter.gt instanceof Date &&
            row[key].getTime() > filter.gt.getTime()
          );
        }
      }
      return row[key] === value;
    });

  const operationDelegate = {
    findUnique: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) => {
        if (typeof where.id === 'string')
          return operations.find((row) => row.id === where.id) ?? null;
        const key = Object.values(where)[0] as Record<string, unknown>;
        return operations.find((row) => matches(row, key)) ?? null;
      },
    ),
    create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
      const row = {
        id: `operation-${++sequence}`,
        retryCount: 0,
        ...data,
      } as Row;
      operations.push(row);
      return row;
    }),
    update: jest.fn(
      async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
      }) => {
        const row = operations.find((item) => item.id === where.id);
        if (!row) throw new Error('operation missing');
        for (const [key, value] of Object.entries(data)) {
          row[key] =
            value && typeof value === 'object' && 'increment' in value
              ? Number(row[key] ?? 0) +
                Number((value as { increment: number }).increment)
              : value;
        }
        return row;
      },
    ),
    updateMany: jest.fn(
      async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        const rows = operations.filter((row) => matches(row, where));
        rows.forEach((row) => {
          for (const [key, value] of Object.entries(data)) {
            row[key] =
              value && typeof value === 'object' && 'increment' in value
                ? Number(row[key] ?? 0) +
                  Number((value as { increment: number }).increment)
                : value;
          }
        });
        return { count: rows.length };
      },
    ),
    findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: string } }) => {
      const row = operations.find((item) => item.id === where.id);
      if (!row) throw new Error('operation missing');
      return row;
    }),
  };

  const artifactDelegate = {
    aggregate: jest.fn(
      async ({ where }: { where?: Record<string, unknown> } = {}) => {
        const kindFilter = where?.kind as { in?: string[] } | undefined;
        const selected = kindFilter?.in
          ? artifacts.filter((row) => kindFilter.in!.includes(String(row.kind)))
          : artifacts;
        return {
          _count: { id: selected.length },
          _sum: {
            byteSize: selected.reduce(
              (sum, row) => sum + Number(row.byteSize ?? 0),
              0,
            ),
          },
          _max: {
            ordinal:
              selected.reduce(
                (max, row) => Math.max(max, Number(row.ordinal ?? 0)),
                0,
              ) || null,
          },
        };
      },
    ),
    create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
      const row = { id: artifactId, createdAt: new Date(), ...data } as Row;
      artifacts.push(row);
      return row;
    }),
    findFirst: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) =>
        artifacts.find((row) => matches(row, where)) ?? null,
    ),
    updateMany: jest.fn(
      async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        const rows = artifacts.filter((row) => matches(row, where));
        rows.forEach((row) => Object.assign(row, data));
        return { count: rows.length };
      },
    ),
  };

  const extractionDelegate = {
    findFirst: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) =>
        [...extractions].reverse().find((row) => matches(row, where)) ?? null,
    ),
    aggregate: jest.fn(async () => ({
      _max: {
        attemptNo:
          extractions.reduce(
            (max, row) => Math.max(max, Number(row.attemptNo ?? 0)),
            0,
          ) || null,
      },
    })),
    create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
      const row = {
        id: `extraction-${++sequence}`,
        resultIdentity: null,
        resultHash: null,
        extractedTextSnapshot: null,
        extractedTextHash: null,
        failureCode: null,
        failureDetail: null,
        pageMetadataJson: null,
        segmentMetadataJson: null,
        completedAt: null,
        ...data,
      } as Row;
      extractions.push(row);
      return row;
    }),
    updateMany: jest.fn(
      async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        const rows = extractions.filter((row) => matches(row, where));
        rows.forEach((row) => Object.assign(row, data));
        return { count: rows.length };
      },
    ),
    update: jest.fn(
      async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
      }) => {
        const row = extractions.find((item) => item.id === where.id);
        if (!row) throw new Error('extraction missing');
        Object.assign(row, data);
        return row;
      },
    ),
    findUnique: jest.fn(
      async ({ where }: { where: { id: string } }) =>
        extractions.find((row) => row.id === where.id) ?? null,
    ),
    findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: string } }) => {
      const row = extractions.find((item) => item.id === where.id);
      if (!row) throw new Error('extraction missing');
      return row;
    }),
  };

  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    procSupplierResponse: {
      findFirst: jest.fn(
        async ({ where }: { where: Record<string, unknown> }) =>
          where.id === responseId &&
          where.tenantId === tenantId &&
          where.supplierInquiryId === inquiryId
            ? { id: responseId }
            : null,
      ),
    },
    procSupplierResponseEvidenceOperation: operationDelegate,
    procSupplierResponseEvidenceArtifact: artifactDelegate,
    procSupplierEvidenceExtraction: extractionDelegate,
  };
  const prisma = {
    connectionEnabled: true,
    ...tx,
    $transaction: jest.fn(
      (callback: (client: typeof tx) => Promise<unknown>) => {
        const run = transactionTail.then(() => callback(tx));
        transactionTail = run.then(
          () => undefined,
          () => undefined,
        );
        return run;
      },
    ),
  } as unknown as PrismaService;

  const validation: SupplierEvidenceValidation = {
    format: 'txt',
    detectedMimeType: 'text/plain',
    byteSize: buffer.length,
    byteHash,
    securityStatus: 'structurally_validated',
  };
  const attachments = {
    readVerifiedEvidenceBinary: jest.fn().mockResolvedValue({
      attachmentId,
      tenantId,
      entityType: 'proc_supplier_response',
      entityId: responseId,
      fileName: 'quote.txt',
      fileSize: buffer.length,
      mimeType: 'text/plain',
      contentHash: byteHash,
      uploadedByUserId: actorUserId,
      buffer,
    }),
  } as unknown as AttachmentsService;
  const documentExtraction = {
    validateEvidenceEnvelope: jest.fn().mockReturnValue({
      format: validation.format,
      detectedMimeType: validation.detectedMimeType,
      byteSize: validation.byteSize,
      byteHash: validation.byteHash,
    }),
    validateCleanEvidence: jest.fn().mockResolvedValue(validation),
    validateEvidence: jest.fn().mockResolvedValue(validation),
    extractNative: jest.fn().mockResolvedValue({
      status: 'succeeded',
      method: 'native_txt',
      version: 'native-v1',
      text: buffer.toString('utf8'),
      segmentMetadata: { encoding: 'utf-8' },
    }),
  } as unknown as SupplierDocumentExtractionService;
  const ocr = {
    getConfiguration: jest.fn().mockResolvedValue({
      status: 'available',
      provider: 'openai',
      model: 'tenant-model',
    }),
    transcribe: jest.fn(),
  } as unknown as SupplierResponseOcrProvider;
  const malwareScan = jest.fn().mockResolvedValue({
    status: 'clean',
    scanner: 'clamav',
    scannerVersion: 'ClamAV test/1/test',
  });
  const service = new SupplierResponseEvidenceService(
    prisma,
    { getTenantId: () => tenantId } as TenantContextService,
    attachments,
    documentExtraction,
    ocr,
    { scan: malwareScan } as unknown as SupplierEvidenceMalwareScanner,
  );
  const linkInput = {
    supplierInquiryId: inquiryId,
    responseId,
    attachmentId,
    ordinal: 1,
    kind: 'uploaded_file' as const,
    actorUserId,
    operationKey: 'capture-key',
    provenance: { channel: 'manual_upload' },
  };
  const extractInput = {
    supplierInquiryId: inquiryId,
    responseId,
    artifactId,
    actorUserId,
    operationKey: 'extract-key',
  };
  return {
    service,
    tx,
    operations,
    artifacts,
    extractions,
    attachments: attachments as unknown as {
      readVerifiedEvidenceBinary: jest.Mock;
    },
    documentExtraction: documentExtraction as unknown as {
      validateEvidenceEnvelope: jest.Mock;
      validateCleanEvidence: jest.Mock;
      validateEvidence: jest.Mock;
      extractNative: jest.Mock;
    },
    ocr: ocr as unknown as {
      getConfiguration: jest.Mock;
      transcribe: jest.Mock;
    },
    malwareScan,
    linkInput,
    extractInput,
    validation,
    byteHash,
    buffer,
  };
}

function createInboundEmailLinkHarness(manifestCount = 2) {
  const tenantId = '10000000-0000-4000-8000-000000000001';
  const responseId = '10000000-0000-4000-8000-000000000002';
  const inquiryId = '10000000-0000-4000-8000-000000000003';
  const actorUserId = '10000000-0000-4000-8000-000000000004';
  const secondActorUserId = '10000000-0000-4000-8000-000000000005';
  const threadId = '10000000-0000-4000-8000-000000000006';
  const messageId = '10000000-0000-4000-8000-000000000007';
  let activeTenantId = tenantId;
  const bodyText = 'See the complete attached supplier quote';
  const bodyHash = createHash('sha256').update(bodyText).digest('hex');
  const buffers = Array.from({ length: manifestCount }, (_, ordinal) =>
    Buffer.from(`SKU-${ordinal + 1},${ordinal + 2},PCS,USD,${ordinal + 3}`),
  );
  const manifests = buffers.map((buffer, ordinal) => {
    const attachmentId = `20000000-0000-4000-8000-${String(ordinal + 1).padStart(12, '0')}`;
    const contentHash = createHash('sha256').update(buffer).digest('hex');
    return {
      id: `30000000-0000-4000-8000-${String(ordinal + 1).padStart(12, '0')}`,
      tenantId,
      threadId,
      messageId,
      provider: 'gmail',
      connectorId: 'gmail-connector',
      providerMessageId: 'gmail-message',
      rfcMessageId: '<supplier@example.test>',
      providerAttachmentId: `gmail-attachment-${ordinal}`,
      providerPartPath: `gmail-part:${ordinal}`,
      ordinal,
      fileName: `quote-${ordinal + 1}.txt`,
      mimeType: 'text/plain',
      contentId: null,
      disposition: 'attachment',
      declaredSize: buffer.length,
      attachmentId,
      actualSize: buffer.length,
      contentHash,
      status: 'stored',
      attachment: {
        id: attachmentId,
        entityType: 'sales_intake_message',
        entityId: messageId,
        fileSize: buffer.length,
        mimeType: 'text/plain',
        contentHash,
        uploadState: 'ready',
      },
    };
  });
  const artifacts: Row[] = [
    {
      id: '40000000-0000-4000-8000-000000000001',
      responseId,
      ordinal: 0,
      kind: 'email_body',
      attachmentId: null,
      providerAttachmentId: null,
      providerPartPath: null,
      fileNameSnapshot: null,
      declaredMimeType: 'text/plain',
      detectedMimeType: 'text/plain',
      byteSize: Buffer.byteLength(bodyText, 'utf8'),
      byteHash: bodyHash,
      contentIdSnapshot: null,
      dispositionSnapshot: null,
      provenanceJson: {
        sourceKind: 'email',
        sourceThreadId: threadId,
        sourceMessageId: messageId,
      },
      textSnapshot: bodyText,
      captureStatus: 'ready',
      securityStatus: 'not_applicable',
      capturedByUserId: actorUserId,
    },
  ];
  const response = {
    id: responseId,
    supplierInquiryId: inquiryId,
    sourceKind: 'email',
    sourceAuthenticity: 'provider_observed',
    sourceThreadId: threadId,
    sourceMessageId: messageId,
    subjectSnapshot: 'Supplier offer',
    senderSnapshot: 'supplier@example.test',
    bodyTextSnapshot: bodyText,
    contentHash: bodyHash,
    evidenceManifestHash: 'db-manifest-1',
    sourceMessage: {
      emailAttachmentDescriptorHash: 'sealed-descriptor-hash',
      emailAttachmentDescriptorCount: manifestCount,
      emailAttachmentDeclaredTotalSize: BigInt(
        manifests.reduce((sum, manifest) => sum + manifest.declaredSize, 0),
      ),
      emailAttachmentDescriptorSealedAt: new Date('2026-07-13T06:00:00.000Z'),
      emailAttachmentDescriptorStatus: 'accepted',
      emailAttachments: manifests,
    },
    evidenceArtifacts: artifacts,
  };
  const operations: Row[] = [];
  let sequence = 0;
  let transactionTail = Promise.resolve();
  const findResponse = jest.fn(
    async ({ where }: { where: Record<string, unknown> }) =>
      where.id === responseId &&
      where.tenantId === activeTenantId &&
      activeTenantId === tenantId &&
      where.supplierInquiryId === inquiryId
        ? response
        : null,
  );
  const operationDelegate = {
    findUnique: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) => {
        const key = Object.values(where)[0] as Record<string, unknown>;
        return (
          operations.find(
            (item) =>
              item.subjectType === key.subjectType &&
              item.subjectId === key.subjectId &&
              item.kind === key.kind &&
              item.operationKeyHash === key.operationKeyHash,
          ) ?? null
        );
      },
    ),
    create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
      const row = { id: `email-operation-${++sequence}`, ...data } as Row;
      operations.push(row);
      return row;
    }),
    update: jest.fn(
      async ({ where, data }: { where: { id: string }; data: Row }) => {
        const row = operations.find((item) => item.id === where.id);
        if (!row) throw new Error('operation missing');
        Object.assign(row, data);
        return row;
      },
    ),
  };
  const artifactCreate = jest.fn(
    async ({ data }: { data: Record<string, unknown> }) => {
      const row = {
        id: `email-artifact-${++sequence}`,
        textSnapshot: null,
        ...data,
      } as Row;
      artifacts.push(row);
      response.evidenceManifestHash = `db-manifest-${artifacts.length}`;
      return row;
    },
  );
  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    procSupplierResponse: { findFirst: findResponse },
    procSupplierResponseEvidenceOperation: operationDelegate,
    procSupplierResponseEvidenceArtifact: { create: artifactCreate },
  };
  const prisma = {
    connectionEnabled: true,
    ...tx,
    $transaction: jest.fn(
      (callback: (client: typeof tx) => Promise<unknown>) => {
        const run = transactionTail.then(() => callback(tx));
        transactionTail = run.then(
          () => undefined,
          () => undefined,
        );
        return run;
      },
    ),
  } as unknown as PrismaService;
  const readVerifiedEvidenceBinary = jest.fn(
    async ({ attachmentId }: { attachmentId: string }) => {
      const index = manifests.findIndex(
        (manifest) => manifest.attachmentId === attachmentId,
      );
      if (index < 0) throw new NotFoundException('attachment missing');
      return {
        attachmentId,
        tenantId,
        entityType: 'sales_intake_message',
        entityId: messageId,
        fileName: manifests[index]!.fileName,
        fileSize: buffers[index]!.length,
        mimeType: 'text/plain',
        contentHash: manifests[index]!.contentHash,
        uploadedByUserId: null,
        buffer: buffers[index]!,
      };
    },
  );
  const validateEvidenceEnvelope = jest.fn(
    (_fileName: string, _mimeType: string, buffer: Buffer) => ({
      format: 'txt' as const,
      detectedMimeType: 'text/plain',
      byteSize: buffer.length,
      byteHash: createHash('sha256').update(buffer).digest('hex'),
    }),
  );
  const validateCleanEvidence = jest.fn(
    async (envelope: Record<string, unknown>) => ({
      ...envelope,
      securityStatus: 'structurally_validated' as const,
    }),
  );
  const validateEvidence = jest.fn(
    async (_fileName: string, _mimeType: string, buffer: Buffer) => ({
      ...validateEvidenceEnvelope(_fileName, _mimeType, buffer),
      securityStatus: 'structurally_validated' as const,
    }),
  );
  const service = new SupplierResponseEvidenceService(
    prisma,
    { getTenantId: () => activeTenantId } as TenantContextService,
    { readVerifiedEvidenceBinary } as unknown as AttachmentsService,
    {
      validateEvidenceEnvelope,
      validateCleanEvidence,
      validateEvidence,
    } as unknown as SupplierDocumentExtractionService,
    {} as SupplierResponseOcrProvider,
    {
      scan: jest.fn().mockResolvedValue({
        status: 'clean',
        scanner: 'clamav',
        scannerVersion: 'ClamAV test/1/test',
      }),
    } as unknown as SupplierEvidenceMalwareScanner,
  );
  const input = {
    supplierInquiryId: inquiryId,
    responseId,
    actorUserId,
    operationKey: 'server-derived-email-set',
  };
  return {
    service,
    input,
    secondActorUserId,
    response,
    manifests,
    artifacts,
    operations,
    artifactCreate,
    readVerifiedEvidenceBinary,
    validateCleanEvidence,
    validateEvidence,
    setActiveTenantId(value: string) {
      activeTenantId = value;
    },
  };
}

/** A captured, scanned and validated upload that is waiting to be read by an extraction. */
function seedReadyUpload(h: ReturnType<typeof createHarness>, fileName: string, mimeType: string) {
  h.artifacts.push({
    id: h.extractInput.artifactId,
    kind: 'uploaded_file',
    tenantId: 'tenant-a',
    responseId: h.extractInput.responseId,
    attachmentId: h.linkInput.attachmentId,
    byteHash: h.byteHash,
    byteSize: h.buffer.length,
    fileNameSnapshot: fileName,
    declaredMimeType: mimeType,
    captureStatus: 'ready',
    securityStatus: 'structurally_validated',
  });
}

/** The native reader cannot read the file, so only OCR can. */
function requireOcr(h: ReturnType<typeof createHarness>) {
  h.documentExtraction.extractNative.mockResolvedValue({ status: 'needs_ocr', method: 'openai_ocr', version: 'ocr-v1' });
}

describe('SupplierResponseEvidenceService', () => {
  it.each(['failed', 'needs_manual', 'in_progress'] as const)(
    'blocks parser evidence when an attachment extraction is %s',
    async (status) => {
      const harness = createInboundEmailLinkHarness(1);
      jest.spyOn(harness.service, 'extractArtifact').mockResolvedValue({
        status,
        artifactId: 'email-artifact-1',
        failureCode: `EXTRACTION_${status.toUpperCase()}`,
        failureDetail: `Extraction is ${status}`,
        retryable: status !== 'needs_manual',
        recoveryAction:
          status === 'needs_manual'
            ? 'manual_transcription'
            : status === 'in_progress'
              ? 'wait'
              : 'retry',
        replayed: false,
      });

      await expect(
        harness.service.prepareEmailParserEvidence({
          ...harness.input,
          operationKey: `prepare-${status}`,
        }),
      ).resolves.toMatchObject({ status, failureCode: expect.any(String) });
    },
  );

  it('prepares a body-only bundle without invoking file extraction', async () => {
    const harness = createInboundEmailLinkHarness(0);
    const extract = jest.spyOn(harness.service, 'extractArtifact');

    await expect(
      harness.service.prepareEmailParserEvidence({
        ...harness.input,
        operationKey: 'prepare-body-only',
      }),
    ).resolves.toMatchObject({
      status: 'ready',
      bundle: {
        attachments: [],
        body: { text: 'See the complete attached supplier quote' },
      },
    });
    expect(extract).not.toHaveBeenCalled();
  });

  it('accepts an attachment-only email with a valid empty body artifact', async () => {
    const harness = createInboundEmailLinkHarness(1);
    const emptyHash = createHash('sha256').update('').digest('hex');
    harness.response.bodyTextSnapshot = '';
    harness.response.contentHash = emptyHash;
    Object.assign(harness.artifacts[0]!, {
      textSnapshot: '',
      byteSize: 0,
      byteHash: emptyHash,
    });
    jest
      .spyOn(harness.service, 'extractArtifact')
      .mockImplementation(async (input) => {
        const artifact = harness.artifacts.find(
          (row) => row.id === input.artifactId,
        )!;
        const text = 'attachment quote';
        return {
          status: 'succeeded',
          extractionId: '71717171-7171-4717-8717-717171717171',
          artifactId: input.artifactId,
          inputHash: String(artifact.byteHash),
          resultHash: 'result-hash',
          method: 'text_native',
          extractorVersion: 'native-v1',
          text,
          textHash: createHash('sha256').update(text).digest('hex'),
          retryable: false,
          replayed: false,
        };
      });

    await expect(
      harness.service.prepareEmailParserEvidence({
        ...harness.input,
        operationKey: 'attachment-only',
      }),
    ).resolves.toMatchObject({
      status: 'ready',
      bundle: {
        body: { text: '', byteHash: emptyHash },
        attachments: [{ text: 'attachment quote' }],
      },
    });
  });

  it('links the exact ordered inbound manifest set and replays it across actors without caller metadata', async () => {
    const harness = createInboundEmailLinkHarness();

    const first = await harness.service.linkInboundEmailArtifactSet(
      harness.input,
    );
    const replay = await harness.service.linkInboundEmailArtifactSet({
      ...harness.input,
      actorUserId: harness.secondActorUserId,
    });

    expect(first).toMatchObject({
      responseId: harness.input.responseId,
      evidenceManifestHash: 'db-manifest-3',
      replayed: false,
      artifacts: [
        { ordinal: 0, kind: 'email_body', attachmentId: null },
        {
          ordinal: 1,
          kind: 'email_attachment',
          providerPartPath: 'gmail-part:0',
        },
        {
          ordinal: 2,
          kind: 'email_attachment',
          providerPartPath: 'gmail-part:1',
        },
      ],
    });
    expect(replay).toEqual({ ...first, replayed: true });
    expect(harness.artifactCreate).toHaveBeenCalledTimes(2);
    expect(harness.artifacts.slice(1)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ordinal: 1,
          capturedByUserId: null,
          providerAttachmentId: 'gmail-attachment-0',
          provenanceJson: expect.objectContaining({
            source: 'sales_intake_email_attachment',
            manifestId: harness.manifests[0]!.id,
          }),
        }),
        expect.objectContaining({
          ordinal: 2,
          capturedByUserId: null,
          providerAttachmentId: 'gmail-attachment-1',
        }),
      ]),
    );
    expect(harness.operations).toHaveLength(1);
    expect(harness.operations[0]).toMatchObject({
      actorUserId: harness.input.actorUserId,
      kind: 'capture',
      status: 'completed',
      leaseToken: null,
      leaseUntil: null,
    });
  });

  it('preflights every binary before the transaction and leaves no file artifacts when the second validation fails', async () => {
    const harness = createInboundEmailLinkHarness();
    harness.validateCleanEvidence
      .mockImplementationOnce(async (envelope) => ({
        ...envelope,
        securityStatus: 'structurally_validated',
      }))
      .mockRejectedValueOnce(new Error('second file is malformed'));

    await expect(
      harness.service.linkInboundEmailArtifactSet(harness.input),
    ).rejects.toThrow('second file is malformed');
    expect(harness.artifacts).toHaveLength(1);
    expect(harness.operations).toHaveLength(0);
    expect(harness.artifactCreate).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: 'unsealed',
      mutate: (harness: ReturnType<typeof createInboundEmailLinkHarness>) => {
        harness.response.sourceMessage.emailAttachmentDescriptorSealedAt = null;
      },
    },
    {
      label: 'rejected',
      mutate: (harness: ReturnType<typeof createInboundEmailLinkHarness>) => {
        harness.response.sourceMessage.emailAttachmentDescriptorStatus =
          'rejected';
      },
    },
    {
      label: 'not stored',
      mutate: (harness: ReturnType<typeof createInboundEmailLinkHarness>) => {
        harness.manifests[0]!.status = 'observed';
      },
    },
    {
      label: 'count mismatch',
      mutate: (harness: ReturnType<typeof createInboundEmailLinkHarness>) => {
        harness.response.sourceMessage.emailAttachmentDescriptorCount = 3;
      },
    },
    {
      label: 'noncontiguous',
      mutate: (harness: ReturnType<typeof createInboundEmailLinkHarness>) => {
        harness.manifests[1]!.ordinal = 3;
      },
    },
  ])(
    'rejects a $label inbound manifest set before binary work',
    async ({ mutate }) => {
      const harness = createInboundEmailLinkHarness();
      mutate(harness);

      await expect(
        harness.service.linkInboundEmailArtifactSet(harness.input),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(harness.readVerifiedEvidenceBinary).not.toHaveBeenCalled();
      expect(harness.artifacts).toHaveLength(1);
      expect(harness.operations).toHaveLength(0);
    },
  );

  it('conflicts when the sealed server snapshot changes under the same key', async () => {
    const harness = createInboundEmailLinkHarness();
    await harness.service.linkInboundEmailArtifactSet(harness.input);
    harness.response.sourceMessage.emailAttachmentDescriptorHash =
      'changed-descriptor-hash';

    await expect(
      harness.service.linkInboundEmailArtifactSet(harness.input),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'IDEMPOTENCY_KEY_REUSED' }),
    });
    expect(harness.artifactCreate).toHaveBeenCalledTimes(2);
    expect(harness.artifacts).toHaveLength(3);
  });

  it('fails closed on tenant or response-source mismatch before any artifact side effect', async () => {
    const foreignTenant = createInboundEmailLinkHarness();
    foreignTenant.setActiveTenantId('90000000-0000-4000-8000-000000000001');
    await expect(
      foreignTenant.service.linkInboundEmailArtifactSet(foreignTenant.input),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(foreignTenant.artifactCreate).not.toHaveBeenCalled();

    const manualSource = createInboundEmailLinkHarness();
    manualSource.response.sourceKind = 'manual_upload';
    manualSource.response.sourceAuthenticity = 'operator_uploaded';
    await expect(
      manualSource.service.linkInboundEmailArtifactSet(manualSource.input),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'SUPPLIER_EVIDENCE_EMAIL_SOURCE_REQUIRED',
      }),
    });
    expect(manualSource.artifactCreate).not.toHaveBeenCalled();
  });

  it('ignores legacy email-provider metadata for uploaded-file capture and persists null provenance columns', async () => {
    const h = createHarness();
    const first = await h.service.linkAttachment({
      ...h.linkInput,
      providerAttachmentId: 'spoofed-provider-attachment',
      providerPartPath: 'gmail-part:spoofed',
      contentId: 'spoofed-content-id',
      disposition: 'inline',
    } as never);
    const replay = await h.service.linkAttachment(h.linkInput);

    expect(replay).toEqual({ ...first, replayed: true });
    expect(h.artifacts).toHaveLength(1);
    expect(h.artifacts[0]).toMatchObject({
      providerAttachmentId: null,
      providerPartPath: null,
      contentIdSnapshot: null,
      dispositionSnapshot: null,
    });
  });

  it('keeps generic capture limited to actor-bound uploaded files', async () => {
    const email = createHarness();
    await expect(
      email.service.linkAttachment({
        ...email.linkInput,
        kind: 'email_attachment',
        provenance: { channel: 'gmail', providerPartPath: 'gmail-part:1' },
      } as never),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'SUPPLIER_EVIDENCE_SERVER_DERIVED_EMAIL_REQUIRED',
      }),
    });

    const uploaded = createHarness();
    await uploaded.service.linkAttachment(uploaded.linkInput);
    await expect(
      uploaded.service.linkAttachment({
        ...uploaded.linkInput,
        actorUserId: '66666666-6666-4666-8666-666666666666',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('persists infected evidence as quarantined metadata and never exposes it to extraction', async () => {
    const h = createHarness();
    h.malwareScan.mockResolvedValue({
      status: 'infected',
      scanner: 'clamav',
      scannerVersion: 'ClamAV test/1/test',
      threat: 'Win.Test.EICAR_HDB-1',
    });

    await h.service.linkAttachment(h.linkInput);

    expect(h.artifacts[0]).toMatchObject({
      malwareScanStatus: 'infected',
      malwareScanner: 'clamav',
      malwareScannerVersion: 'ClamAV test/1/test',
      malwareThreat: 'Win.Test.EICAR_HDB-1',
      malwareScannedAt: expect.any(Date),
      retentionUntil: expect.any(Date),
    });
    await expect(
      h.service.extractArtifact(h.extractInput),
    ).resolves.toMatchObject({
      status: 'failed',
      failureCode: 'EVIDENCE_ARTIFACT_NOT_EXTRACTABLE',
    });
    expect(h.documentExtraction.extractNative).not.toHaveBeenCalled();
  });

  it('quarantines an infected file even when its structure is also malformed, and never parses it', async () => {
    const h = createHarness();
    h.malwareScan.mockResolvedValue({ status: 'infected', scanner: 'clamav', scannerVersion: 'ClamAV test/1/test', threat: 'Win.Test.EICAR_HDB-1' });
    h.documentExtraction.validateCleanEvidence.mockRejectedValue(new Error('structure is malformed'));

    await expect(h.service.linkAttachment(h.linkInput)).resolves.toMatchObject({ validation: { securityStatus: 'quarantined' } });

    expect(h.documentExtraction.validateCleanEvidence).not.toHaveBeenCalled();
    expect(h.artifacts[0]).toMatchObject({ malwareScanStatus: 'infected' });
  });

  it('counts only file artifacts so an attestation does not consume a file slot', async () => {
    const h = createHarness();
    h.artifacts.push({
      id: 'manual-attestation',
      kind: 'manual_attestation',
      ordinal: 0,
      captureStatus: 'ready',
      byteSize: h.buffer.length,
    });
    for (let index = 0; index < 9; index += 1) {
      h.artifacts.push({
        id: `file-${index}`,
        kind: 'uploaded_file',
        ordinal: index + 1,
        captureStatus: 'ready',
        byteSize: 1,
      });
    }

    await expect(
      h.service.linkAttachment({
        ...h.linkInput,
        ordinal: 10,
        kind: 'uploaded_file',
        operationKey: 'capture-tenth-file',
        provenance: { channel: 'manual_upload', ordinal: 10 },
      }),
    ).resolves.toMatchObject({ ordinal: 10, replayed: false });
  });

  it('refuses to reuse an operation key for a different request', async () => {
    const h = createHarness();
    await h.service.linkAttachment(h.linkInput);

    await expect(
      h.service.linkAttachment({ ...h.linkInput, provenance: { channel: 'manual_upload', source: 'other-request' } }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(h.artifacts).toHaveLength(1);
  });

  it('does not find evidence for a response that is not under the stated inquiry', async () => {
    const h = createHarness();
    h.tx.procSupplierResponse.findFirst.mockResolvedValue(null);

    await expect(h.service.linkAttachment(h.linkInput)).rejects.toBeInstanceOf(NotFoundException);
    expect(h.artifacts).toHaveLength(0);
  });

  it.each([
    ['ten file artifacts already', { _count: { id: 10 }, _sum: { byteSize: 100 }, _max: { ordinal: 10 } }, 'SUPPLIER_EVIDENCE_ARTIFACT_LIMIT'],
    ['fifty megabytes of evidence already', { _count: { id: 2 }, _sum: { byteSize: 50 * 1024 * 1024 }, _max: { ordinal: 2 } }, 'SUPPLIER_EVIDENCE_BUNDLE_SIZE_LIMIT'],
  ])('refuses another file for a response holding %s', async (_label, aggregate, code) => {
    const h = createHarness();
    h.tx.procSupplierResponseEvidenceArtifact.aggregate.mockResolvedValue(aggregate);

    await expect(h.service.linkAttachment(h.linkInput)).rejects.toMatchObject({ response: expect.objectContaining({ code }) });
    expect(h.artifacts).toHaveLength(0);
  });

  it('accepts a file that exactly fills the response\'s size allowance', async () => {
    const h = createHarness();
    h.tx.procSupplierResponseEvidenceArtifact.aggregate.mockResolvedValue(
      { _count: { id: 2 }, _sum: { byteSize: 50 * 1024 * 1024 - h.buffer.length }, _max: { ordinal: 2 } });

    await expect(h.service.linkAttachment(h.linkInput)).resolves.toMatchObject({ replayed: false });
  });

  it.each([
    ['the tenant has switched AI off', (h: ReturnType<typeof createHarness>) =>
      h.ocr.getConfiguration.mockResolvedValue({ status: 'needs_manual', failureCode: 'AI_UNAVAILABLE', failureDetail: 'Tenant AI disabled' }),
      { status: 'needs_manual', failureCode: 'AI_UNAVAILABLE', recoveryAction: 'manual_transcription' }, 0],
    ['the provider fails but may succeed on a retry', (h: ReturnType<typeof createHarness>) =>
      h.ocr.transcribe.mockResolvedValue({ status: 'failed', failureCode: 'OCR_PROVIDER_FAILED', failureDetail: 'timeout', retryable: true }),
      { status: 'failed', failureCode: 'OCR_PROVIDER_FAILED', retryable: true }, 1],
    ['the provider rejects the tenant\'s credential for good', (h: ReturnType<typeof createHarness>) =>
      h.ocr.transcribe.mockResolvedValue({ status: 'needs_manual', failureCode: 'OCR_PROVIDER_AUTH_INVALID', failureDetail: 'OpenAI rejected the configured tenant credential' }),
      { status: 'needs_manual', failureCode: 'OCR_PROVIDER_AUTH_INVALID', retryable: false, recoveryAction: 'manual_transcription' }, 1],
  ])('when %s, reports a controlled outcome and never a false success', async (_label, arrange, expected, providerCalls) => {
    const h = createHarness();
    seedReadyUpload(h, 'quote.png', 'image/png');
    requireOcr(h);
    arrange(h);

    await expect(h.service.extractArtifact(h.extractInput)).resolves.toMatchObject(expected);

    expect(h.ocr.transcribe).toHaveBeenCalledTimes(providerCalls);
    if (providerCalls) expect(h.extractions[0]).toMatchObject({ status: expected.status, failureCode: expected.failureCode });
    expect(h.extractions.some((row) => row.status === 'succeeded')).toBe(false);
  });

  it('fails closed and redacts an unexpected OCR provider exception', async () => {
    const h = createHarness();
    seedReadyUpload(h, 'quote.png', 'image/png');
    requireOcr(h);
    h.ocr.transcribe.mockRejectedValue(
      new Error('provider leaked sk-secret and AAAA-binary-payload'),
    );

    const outcome = await h.service.extractArtifact(h.extractInput);

    expect(outcome).toMatchObject({
      status: 'failed',
      failureCode: 'OCR_PROVIDER_UNCLASSIFIED',
      failureDetail: 'OCR provider failed with an unclassified error',
      retryable: false,
      recoveryAction: 'manual_transcription',
    });
    expect(outcome.failureDetail).not.toContain('sk-secret');
    expect(outcome.failureDetail).not.toContain('AAAA-binary-payload');
    expect(h.extractions[0]).toMatchObject({
      status: 'failed',
      failureCode: 'OCR_PROVIDER_UNCLASSIFIED',
      failureDetail: 'OCR provider failed with an unclassified error',
    });
  });

  it('renews operation and extraction leases during OCR work longer than five minutes', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-07-12T12:00:00.000Z'));
    try {
      const h = createHarness();
      seedReadyUpload(h, 'quote.png', 'image/png');
      requireOcr(h);
      let providerStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        providerStarted = resolve;
      });
      let releaseProvider!: () => void;
      const released = new Promise<void>((resolve) => {
        releaseProvider = resolve;
      });
      h.ocr.transcribe.mockImplementation(async () => {
        providerStarted();
        await released;
        return {
          status: 'succeeded',
          provider: 'openai',
          model: 'tenant-model',
          responseId: 'resp-heartbeat',
          text: 'HEARTBEAT SKU 4 PCS USD 8',
        };
      });

      const extraction = h.service.extractArtifact(h.extractInput);
      await started;
      await jest.advanceTimersByTimeAsync(6 * 60_000);
      const now = Date.now();
      expect((h.operations[0]!.leaseUntil as Date).getTime()).toBeGreaterThan(
        now,
      );
      expect((h.extractions[0]!.leaseUntil as Date).getTime()).toBeGreaterThan(
        now,
      );
      const takeoverCanWin =
        (h.operations[0]!.leaseUntil as Date).getTime() <= now ||
        (h.extractions[0]!.leaseUntil as Date).getTime() <= now;
      expect(takeoverCanWin).toBe(false);
      releaseProvider();
      await expect(extraction).resolves.toMatchObject({
        status: 'succeeded',
        text: 'HEARTBEAT SKU 4 PCS USD 8',
      });
      expect(h.ocr.transcribe).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

});
