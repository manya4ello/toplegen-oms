import { lastValueFrom, of } from 'rxjs';
import type { ExecutionContext } from '@nestjs/common';
import { SupplierTierVisibilityInterceptor, MISSING_SUPPLIER_TIER_METHOD } from '../auth/supplier-tier-visibility';
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument */
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ConflictException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { stableStringify } from '../common/idempotency.service';
import { CurrenciesService } from '../currencies/currencies.service';
import { PrismaService } from '../database/prisma.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { ProcurementComparisonService } from '../procurement/comparison.service';
import { SupplierDocumentExtractionService } from '../procurement/supplier-document-extraction.service';
import { SupplierResponseEvidenceService } from '../procurement/supplier-response-evidence.service';
import type { SupplierEvidenceMalwareScanner } from '../procurement/supplier-evidence-malware-scanner';
import { TasksService } from '../tasks/tasks.service';
import { AuditService } from '../users/audit.service';
import type {
  SupplierOfferParseEvidenceInput,
  SupplierOfferParseEvidenceResult,
} from './inbox-supplier-parser.service';
import { InboxSupplierOfferWorkflowService } from './inbox-supplier-offer-workflow.service';

jest.setTimeout(120_000);

const describePostgres =
  process.env.U14_SUPPLIER_RESPONSE_PG_TESTS === 'true' &&
  process.env.DATABASE_URL
    ? describe
    : describe.skip;

function jsonRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

describePostgres('supplier response workflow PostgreSQL contract', () => {
  const tenantId = randomUUID();
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'u14-response-pg@example.test',
    displayName: 'U14 Response PG User',
    roles: ['procurement_manager'],
    permissions: ['purchase_order.read', 'purchase_order.write'],
  };
  const recoveringActor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'u14-response-recovery@example.test',
    displayName: 'U14 Response Recovery User',
    roles: ['procurement_manager'],
    permissions: ['purchase_order.read', 'purchase_order.write'],
  };
  const tenantContext = { getTenantId: () => tenantId };
  const originalAutoConnect = process.env.DATABASE_AUTO_CONNECT;
  let prisma: PrismaService;
  let audit: AuditService;
  let currencies: CurrenciesService;
  let comparison: ProcurementComparisonService;
  let tasks: TasksService;
  let attachments: AttachmentsService;
  let responseEvidence: SupplierResponseEvidenceService;
  let connected = false;
  const storedFixturePaths: string[] = [];

  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(tenantContext as never);
    await prisma.connectIfConfigured();
    connected = true;
    await prisma.tenant.create({
      data: {
        id: tenantId,
        name: 'U14 Supplier Response PG Tenant',
        slug: `u14-response-pg-${tenantId}`,
        defaultCurrency: 'ILS',
        trialEndsAt: new Date('2030-01-01T00:00:00.000Z'),
        isTestTenant: true,
      },
    });
    await prisma.authUser.create({
      data: {
        id: actor.id,
        tenantId,
        login: actor.login,
        displayName: actor.displayName,
        rolesJson: actor.roles,
        permissionsJson: actor.permissions,
      },
    });
    await prisma.authUser.create({
      data: {
        id: recoveringActor.id,
        tenantId,
        login: recoveringActor.login,
        displayName: recoveringActor.displayName,
        rolesJson: recoveringActor.roles,
        permissionsJson: recoveringActor.permissions,
      },
    });
    await prisma.exchangeRate.create({
      data: {
        tenantId,
        fromCurrency: 'USD',
        toCurrency: 'ILS',
        rate: '3.5',
        rateDate: new Date('2026-07-12T00:00:00.000Z'),
        source: 'manual',
      },
    });
    audit = new AuditService(
      prisma,
      tenantContext as never,
      { get: () => null } as never,
    );
    currencies = new CurrenciesService(prisma, audit, tenantContext as never);
    tasks = new TasksService(prisma, tenantContext as never, audit, {
      cancelPendingForEntity: jest.fn().mockResolvedValue(undefined),
    } as never);
    comparison = new ProcurementComparisonService(
      prisma,
      tenantContext as never,
      audit,
      currencies,
    );
    attachments = new AttachmentsService(prisma, audit, tenantContext as never);
    responseEvidence = new SupplierResponseEvidenceService(
      prisma,
      tenantContext as never,
      attachments,
      new SupplierDocumentExtractionService(),
      {
        getConfiguration: jest.fn(),
        transcribe: jest.fn(),
      } as never,
      {
        scan: jest.fn().mockResolvedValue({
          status: 'clean',
          scanner: 'clamav',
          scannerVersion: 'ClamAV test/1/test',
        }),
      } as unknown as SupplierEvidenceMalwareScanner,
    );
  });

  afterAll(async () => {
    try {
      if (!connected) return;
      await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(
          `SET LOCAL session_replication_role = 'replica'`,
        );
        await tx.$executeRawUnsafe(
          `DELETE FROM "proc_supplier_parse_evidence_bindings" WHERE "tenantId" = $1`,
          tenantId,
        );
        await tx.$executeRawUnsafe(
          `DELETE FROM "proc_supplier_response_operations" WHERE "tenantId" = $1`,
          tenantId,
        );
      });
      await prisma.procSupplierOffer.deleteMany({ where: { tenantId } });
      await prisma.handoff.deleteMany({ where: { tenantId } });
      await prisma.task.deleteMany({ where: { tenantId } });
      await prisma.procSupplierResponseRevisionLine.deleteMany({
        where: { tenantId },
      });
      await prisma.procSupplierResponseRevision.deleteMany({
        where: { tenantId },
      });
      await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(
          `SET LOCAL session_replication_role = 'replica'`,
        );
        for (const table of [
          'proc_supplier_parse_evidence_bindings',
          'proc_supplier_response_evidence_operations',
          'proc_supplier_evidence_extractions',
          'proc_supplier_response_evidence_artifacts',
          'proc_supplier_responses',
          'sales_intake_email_attachments',
        ]) {
          await tx.$executeRawUnsafe(
            `DELETE FROM "${table}" WHERE "tenantId" = $1`,
            tenantId,
          );
        }
        await tx.$executeRawUnsafe(
          `DELETE FROM "sales_intake_messages" WHERE "threadId" IN (SELECT "id" FROM "sales_intake_threads" WHERE "tenantId" = $1)`,
          tenantId,
        );
        await tx.$executeRawUnsafe(
          `DELETE FROM "sales_intake_threads" WHERE "tenantId" = $1`,
          tenantId,
        );
      });
      await prisma.procSupplierResponse.deleteMany({ where: { tenantId } });
      await prisma.attachment.deleteMany({ where: { tenantId } });
      await prisma.authAuditEvent.deleteMany({ where: { tenantId } });
      await prisma.procSupplierInquiry.deleteMany({ where: { tenantId } });
      await prisma.procDemandGroup.deleteMany({ where: { tenantId } });
      await prisma.crmCompany.deleteMany({ where: { tenantId } });
      await prisma.exchangeRate.deleteMany({ where: { tenantId } });
      await prisma.authUser.deleteMany({ where: { tenantId } });
      await prisma.tenant.deleteMany({ where: { id: tenantId } });
    } finally {
      for (const filePath of storedFixturePaths) {
        try {
          fs.rmSync(filePath, { force: true });
        } catch {
          // Best-effort disposable PG fixture cleanup.
        }
      }
      if (connected) await prisma.$disconnect();
      connected = false;
      process.env.DATABASE_AUTO_CONNECT = originalAutoConnect;
    }
  });

  function workflow(
    parseEvidence: jest.Mock<
      Promise<SupplierOfferParseEvidenceResult>,
      [SupplierOfferParseEvidenceInput]
    >,
    auditService: AuditService | object = audit,
    reloadFromDb = jest.fn().mockResolvedValue(undefined),
    tasksService: TasksService | object = tasks,
    evidenceService:
      | SupplierResponseEvidenceService
      | object = responseEvidence,
  ) {
    return {
      service: new InboxSupplierOfferWorkflowService(
        prisma,
        tenantContext as never,
        { parseEvidence } as never,
        auditService as never,
        currencies,
        tasksService as never,
        { reloadFromDb } as never,
        evidenceService as never,
        attachments,
        {
          requireThreadCapability: jest.fn().mockResolvedValue(undefined),
        } as never,
      ),
      reloadFromDb,
    };
  }

  async function fixture(
    options: { pendingAttachment?: boolean; storedAttachment?: boolean } = {},
  ) {
    const fixtureId = randomUUID();
    const companyId = randomUUID();
    const demandGroupId = randomUUID();
    const demandItemId = randomUUID();
    const inquiryId = randomUUID();
    const inquiryLineId = randomUUID();
    const threadId = randomUUID();
    const messageIds = Array.from({ length: 5 }, () => randomUUID());
    const providerMessageId = `<provider-${fixtureId}@example.test>`;
    const subject = `Offer response ${fixtureId}`;
    const latestBody = `LATEST OFFER ${fixtureId}: USD 10.00 for five pieces`;
    const latestSender = `Supplier ${fixtureId} <supplier@example.test>`;
    const latestReceivedAt = new Date('2026-07-12T05:00:00.000Z');
    const attachmentTailSentinel = `TAIL-SENTINEL-${fixtureId}`;
    const attachmentBytes = Buffer.from(
      `ATTACHMENT OFFER ${fixtureId}: USD 10.00\n${attachmentTailSentinel}`,
      'utf8',
    );
    const attachmentHash = createHash('sha256')
      .update(attachmentBytes)
      .digest('hex');
    const attachmentId = randomUUID();
    const manifestId = randomUUID();
    const attachmentPath = path.join(
      process.cwd(),
      'uploads',
      'u14-workflow-pg',
      `oms-u14-workflow-${attachmentId}.txt`,
    );

    await prisma.crmCompany.create({
      data: {
        id: companyId,
        tenantId,
        legalName: `U14 Response Supplier ${fixtureId}`,
        displayName: `U14 Response Supplier ${fixtureId}`,
        roles: { create: { roleType: 'supplier' } },
      },
    });
    await prisma.procDemandGroup.create({
      data: {
        id: demandGroupId,
        tenantId,
        label: `U14 response group ${fixtureId}`,
        status: 'open',
        baseCurrency: 'ILS',
        items: {
          create: {
            id: demandItemId,
            description: 'Disposable response item',
            needQty: 5,
            awardedQty: 0,
            uom: 'pcs',
          },
        },
      },
    });
    await prisma.procSupplierInquiry.create({
      data: {
        id: inquiryId,
        tenantId,
        inquiryNo: `INQ-U14-${fixtureId}`,
        status: 'draft',
        supplierCompanyId: companyId,
        supplierCompanyName: `U14 Response Supplier ${fixtureId}`,
        demandGroupId,
        linkedOrderNo: `RFQ-U14-${fixtureId}`,
        responsibleUser: actor.displayName,
        requestedAt: new Date('2026-07-12T00:00:00.000Z'),
        linesCount: 1,
        lines: {
          create: {
            id: inquiryLineId,
            tenantId,
            demandItemId,
            lineNo: 1,
            requestedText: 'Disposable response item',
            quantity: 5,
            uom: 'pcs',
            supplierProductCode: 'SUP-U14-1',
          },
        },
      },
    });
    await prisma.salesIntakeThread.create({
      data: {
        id: threadId,
        tenantId,
        sourceType: 'email',
        externalThreadRef: providerMessageId,
        companyId,
        subject,
        senderText: latestSender,
        latestMessagePreview: latestBody,
        status: 'linked',
        messages: {
          create: messageIds.map((id, index) => ({
            id,
            direction: 'incoming',
            senderText: index === 4 ? latestSender : 'Older Supplier Message',
            bodyText: index === 4 ? latestBody : `Older email ${index + 1}`,
            receivedAt:
              index === 4
                ? latestReceivedAt
                : new Date(`2026-07-12T0${index + 1}:00:00.000Z`),
            ...(index === 4
              ? {
                  parsedJson: {
                    emailSource: {
                      provider: 'gmail',
                      connectorId: 'pg-fixture',
                      providerMessageId,
                      providerThreadId: null,
                      rfcMessageId: null,
                    },
                  },
                }
              : {}),
            ...(index === 4 &&
            !options.pendingAttachment &&
            !options.storedAttachment
              ? {
                  emailAttachmentDescriptorHash: createHash('sha256')
                    .update(
                      JSON.stringify({
                        provider: 'gmail',
                        connectorId: 'pg-fixture',
                        providerMessageId,
                        rfcMessageId: null,
                      }),
                    )
                    .digest('hex'),
                  emailAttachmentDescriptorCount: options.storedAttachment
                    ? 1
                    : 0,
                  emailAttachmentDeclaredTotalSize: options.storedAttachment
                    ? BigInt(attachmentBytes.length)
                    : BigInt(0),
                  emailAttachmentDescriptorSealedAt: new Date(),
                  emailAttachmentDescriptorStatus: 'accepted',
                }
              : {}),
          })),
        },
      },
    });
    if (options.storedAttachment) {
      fs.mkdirSync(path.dirname(attachmentPath), { recursive: true });
      fs.writeFileSync(attachmentPath, attachmentBytes);
      storedFixturePaths.push(attachmentPath);
      await prisma.$transaction(async (tx) => {
        await tx.salesIntakeMessage.update({
          where: { id: messageIds[4]! },
          data: {
            emailAttachmentDescriptorHash: createHash('sha256')
              .update(
                JSON.stringify({
                  ordinal: 0,
                  attachmentId,
                  providerPartPath: 'gmail-part:stored-0',
                  size: attachmentBytes.length,
                  hash: attachmentHash,
                }),
              )
              .digest('hex'),
            emailAttachmentDescriptorCount: 1,
            emailAttachmentDeclaredTotalSize: BigInt(attachmentBytes.length),
            emailAttachmentDescriptorSealedAt: new Date(),
            emailAttachmentDescriptorStatus: 'accepted',
          },
        });
        await tx.attachment.create({
          data: {
            id: attachmentId,
            tenantId,
            entityType: 'sales_intake_message',
            entityId: messageIds[4]!,
            fileName: 'supplier-offer.txt',
            fileSize: attachmentBytes.length,
            mimeType: 'text/plain',
            uploadedBy: 'Inbound Gmail connector',
            uploadedByUserId: actor.id,
            storageKey: attachmentPath,
            inboundEmailOperationKeyHash: createHash('sha256')
              .update(`email-set:${attachmentId}`)
              .digest('hex'),
            contentHash: attachmentHash,
            uploadState: 'ready',
          },
        });
        const leaseToken = randomUUID();
        await tx.salesIntakeEmailAttachment.create({
          data: {
            id: manifestId,
            tenantId,
            threadId,
            messageId: messageIds[4]!,
            provider: 'gmail',
            connectorId: 'pg-fixture',
            providerMessageId,
            providerPartPath: 'gmail-part:stored-0',
            ordinal: 0,
            fileName: 'supplier-offer.txt',
            mimeType: 'text/plain',
            disposition: 'attachment',
            declaredSize: attachmentBytes.length,
            status: 'observed',
            processingLeaseToken: leaseToken,
            processingLeaseUntil: new Date(Date.now() + 60_000),
          },
        });
        await tx.salesIntakeEmailAttachment.update({
          where: { id: manifestId },
          data: {
            status: 'stored',
            attachmentId,
            actualSize: attachmentBytes.length,
            contentHash: attachmentHash,
            processingLeaseToken: null,
            processingLeaseUntil: null,
          },
        });
      });
    }
    if (options.pendingAttachment) {
      await prisma.$transaction(async (tx) => {
        await tx.salesIntakeMessage.update({
          where: { id: messageIds[4]! },
          data: {
            emailAttachmentDescriptorHash: createHash('sha256')
              .update(
                JSON.stringify({
                  provider: 'gmail',
                  connectorId: 'pg-fixture',
                  providerMessageId,
                  rfcMessageId: null,
                }),
              )
              .digest('hex'),
            emailAttachmentDescriptorCount: 1,
            emailAttachmentDeclaredTotalSize: BigInt(5),
            emailAttachmentDescriptorSealedAt: new Date(),
            emailAttachmentDescriptorStatus: 'accepted',
          },
        });
        await tx.salesIntakeEmailAttachment.create({
          data: {
            tenantId,
            threadId,
            messageId: messageIds[4]!,
            provider: 'gmail',
            connectorId: 'pg-fixture',
            providerMessageId,
            providerPartPath: 'gmail-part:pending',
            ordinal: 0,
            fileName: 'pending.txt',
            mimeType: 'text/plain',
            declaredSize: 5,
            status: 'observed',
          },
        });
      });
    }

    return {
      companyId,
      demandGroupId,
      demandItemId,
      inquiryId,
      inquiryLineId,
      threadId,
      latestMessageId: messageIds[4]!,
      providerMessageId,
      subject,
      latestBody,
      latestSender,
      latestReceivedAt,
      attachmentId,
      attachmentHash,
      attachmentText: attachmentBytes.toString('utf8'),
      attachmentTailSentinel,
    };
  }

  function parsedResult(
    lineNo = 1,
    price = 10,
    leadTimeDays: number | null = 7,
  ): SupplierOfferParseEvidenceResult {
    return {
      parsed: {
        supplierCompanyName: 'Disposable Supplier',
        supplierReference: 'SUP-REF-001',
        lines: [
          {
            inquiryLineNo: lineNo,
            supplierCode: 'SUP-U14-1',
            productName: 'Disposable response item',
            unitPrice: price,
            currencyCode: 'USD',
            quantity: 5,
            uom: 'pcs',
            moq: 1,
            qtyMultiple: 1,
            leadTimeDays,
            validUntil: '2026-12-31T00:00:00.000Z',
            supplierNote: 'PG proof quote',
            notQuoted: false,
          },
        ],
        totalAmount: price * 5,
        currencyCode: 'USD',
        leadTimeDays,
        validUntil: '2026-12-31T00:00:00.000Z',
        paymentTerms: 'Net 30',
        incoterm: 'FCA',
        notes: 'Disposable PostgreSQL proof',
      },
      rawOutput: JSON.stringify({ fixture: true, price }),
      provider: 'openai',
      providerResponseId: `pg-provider-${price}-${lineNo}`,
      model: 'pg-proof-parser',
      promptVersion: 'pg-proof-v1',
      parserInputHash: createHash('sha256')
        .update(`pg-input-${price}-${lineNo}`)
        .digest('hex'),
      parserInputCanonical: '{}',
    };
  }

  function correction(row: Awaited<ReturnType<typeof fixture>>, version = 1) {
    return {
      expectedVersion: version,
      supplierReference: 'SUP-REF-CORRECTED',
      currencyCode: 'USD',
      validUntil: '2026-12-31T00:00:00.000Z',
      leadTimeDays: 6,
      paymentTerms: 'Net 30',
      incoterm: 'FCA',
      notes: 'Corrected full snapshot',
      lines: [
        {
          inquiryLineId: row.inquiryLineId,
          disposition: 'quoted' as const,
          description: 'Disposable response item',
          supplierProductCode: 'SUP-U14-1',
          quotedQty: '5',
          uom: 'pcs',
          unitPrice: '11',
          currencyCode: 'USD',
          leadTimeDays: 6,
          moq: '1',
          qtyMultiple: '1',
          validUntil: '2026-12-31T00:00:00.000Z',
          supplierNote: 'Corrected PG quote',
        },
      ],
    };
  }

  function uploadedFile(
    originalname: string,
    content: Buffer | string,
    mimetype = 'text/plain',
  ): Express.Multer.File {
    const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content);
    return {
      fieldname: 'files',
      originalname,
      encoding: '7bit',
      mimetype,
      size: buffer.length,
      buffer,
      destination: '',
      filename: '',
      path: '',
      stream: undefined,
    } as unknown as Express.Multer.File;
  }

  async function rememberResponseAttachmentPaths(responseId: string) {
    const rows = await prisma.attachment.findMany({
      where: {
        tenantId,
        entityType: 'proc_supplier_response',
        entityId: responseId,
      },
      select: { storageKey: true },
    });
    storedFixturePaths.push(
      ...rows.flatMap((row) => (row.storageKey ? [row.storageKey] : [])),
    );
  }

  it.each(['known', 'unknown'])('projects %s-mode parsed email tiers as confidential structured evidence', async method => {
    const row = await fixture();
    const tiers = [{ fromQuantity: '1', unitPrice: '12.5' }, { fromQuantity: '19', unitPrice: '9.876543' }];
    const source = parsedResult();
    const line = source.parsed.lines[0]!;
    line.supplierNote = 'Ship only in matched pairs. Supplier mentioned a confidential rate 9.876543 in passing.';
    if (method === 'known') line.priceSchedule = { mode: 'all_units', tiers };
    else line.unconfirmedTiers = tiers;
    const { service } = workflow(jest.fn(async () => source));
    const parsed = await service.createParse(row.threadId, { inquiryId: row.inquiryId }, actor, 'tier-mode-' + row.inquiryId);
    const saved = parsed.latestRevision!.lines[0]!;
    expect(saved.supplierNote).toContain('Ship only in matched pairs.');
    if (method === 'unknown') expect(saved.supplierNote).toContain(MISSING_SUPPLIER_TIER_METHOD);
    const evidence = await prisma.procSupplierResponse.findUniqueOrThrow({ where: { id: parsed.id } });
    expect(JSON.stringify(evidence.parseResultJson)).toContain('confidential rate 9.876543');
    const project = async (permissions: AuthUser['permissions']) => {
      const context = { switchToHttp: () => ({ getRequest: () => ({ user: { ...actor, permissions } }) }) } as ExecutionContext;
      return lastValueFrom(new SupplierTierVisibilityInterceptor().intercept(context, { handle: () => of(parsed) }));
    };
    for (const permissions of [[], ['pricing.cost.read'], ['pricing.supplier_terms.read']] as AuthUser['permissions'][]) {
      expect(JSON.stringify(await project(permissions))).not.toContain('9.876543');
    }
    const full = await project(['pricing.cost.read', 'pricing.supplier_terms.read']) as typeof parsed;
    expect(full.latestRevision!.lines[0]?.supplierNote).toContain('Ship only in matched pairs.');
    expect(full.latestRevision!.lines[0]).toMatchObject(method === 'known'
      ? { disposition: 'quoted', priceSchedule: { mode: 'all_units', tiers } }
      : { disposition: 'unresolved', unitPrice: null, unconfirmedTiers: tiers });
  });

  it('reviews a tiered supplier response and preserves its stated method and quoted total', async () => {
    const row = await fixture();
    const { service } = workflow(jest.fn());
    const schedule = { mode: 'all_units' as const, tiers: [{ fromQuantity: '1', unitPrice: '12.5' }, { fromQuantity: '5', unitPrice: '11' }] };
    const request = { sourceChannel: 'phone' as const, sourceOccurredAt: '2026-07-12T06:30:00.000Z', senderSnapshot: 'Fixture seller',
      attestationNote: 'Supplier confirmed volume prices', responseText: 'USD 12.50 each or USD 11 for all pieces from five',
      currencyCode: 'USD', validUntil: '2099-12-31', leadTimeDays: 6,
      lines: correction(row).lines.map(line => ({ ...line, priceSchedule: schedule, unitPrice: '12.5', quotedQty: '5' })) };
    const result = await service.createManualResponse(row.inquiryId, request, actor, 'tiers-capture-' + row.inquiryId);
    const reviewed = await service.reviewRevision(result.revision.id, actor, 'tiers-review-' + row.inquiryId);
    expect(reviewed.revision.lines[0]?.priceSchedule).toEqual(schedule);
    const offer = await prisma.procSupplierOffer.findUniqueOrThrow({ where: { id: reviewed.offer.id }, include: { offerLines: true } });
    expect(offer.totalAmount).toBe('55');
    expect(offer.offerLines[0]?.priceSchedule).toEqual(schedule);
  });

  it('converges attested WhatsApp capture and reviews it into one canonical offer', async () => {
    const row = await fixture();
    const { service } = workflow(jest.fn());
    const request = {
      sourceChannel: 'whatsapp' as const,
      sourceOccurredAt: '2026-07-12T06:30:00.000Z',
      sourceExternalId: `wa:${row.inquiryId}`,
      senderSnapshot: 'Supplier sales desk',
      attestationNote:
        'Recorded by the purchaser from the supplier WhatsApp reply.',
      responseText: 'Five pieces at USD 11, FCA, six days, valid through 2026.',
      supplierReference: 'WA-SUP-REF-001',
      currencyCode: 'USD',
      validUntil: '2026-12-31T00:00:00.000Z',
      leadTimeDays: 6,
      paymentTerms: 'Net 30',
      incoterm: 'FCA',
      notes: 'Attested PostgreSQL manual-response proof',
      lines: correction(row).lines,
    };

    const captured = await service.createManualResponse(
      row.inquiryId,
      request,
      actor,
      `manual-wa-${row.inquiryId}`,
    );
    const sameKeyReplay = await service.createManualResponse(
      row.inquiryId,
      request,
      actor,
      `manual-wa-${row.inquiryId}`,
    );
    const differentActorReplay = await service.createManualResponse(
      row.inquiryId,
      request,
      recoveringActor,
      `manual-wa-recovery-${row.inquiryId}`,
    );

    expect(captured.replayed).toBe(false);
    expect(sameKeyReplay).toEqual({ ...captured, replayed: true });
    expect(differentActorReplay).toEqual({ ...captured, replayed: true });
    const response = await prisma.procSupplierResponse.findUniqueOrThrow({
      where: { id: captured.responseId },
      include: {
        evidenceArtifacts: true,
        revisions: { include: { lines: true } },
      },
    });
    expect(response).toMatchObject({
      supplierInquiryId: row.inquiryId,
      sourceKind: 'manual_entry',
      sourceAuthenticity: 'operator_attested',
      sourceChannel: 'whatsapp',
      sourceExternalId: request.sourceExternalId,
      attestedByUserId: actor.id,
      parseStatus: 'pending',
    });
    expect(response.evidenceManifestHash).toBe(captured.evidenceManifestHash);
    expect(response.evidenceArtifacts).toEqual([
      expect.objectContaining({
        kind: 'manual_attestation',
        captureStatus: 'ready',
        securityStatus: 'not_applicable',
        capturedByUserId: actor.id,
        textSnapshot: request.responseText,
      }),
    ]);
    expect(response.revisions).toHaveLength(1);
    expect(response.revisions[0]!.lines).toHaveLength(1);
    await expect(
      prisma.procSupplierResponseOperation.count({
        where: {
          tenantId,
          kind: 'manual_capture',
          subjectId: row.inquiryId,
        },
      }),
    ).resolves.toBe(2);
    await expect(
      prisma.task.count({
        where: {
          tenantId,
          sourceType: 'messenger',
          sourceId: captured.responseId,
          status: 'in_progress',
        },
      }),
    ).resolves.toBe(1);

    const reviewed = await service.reviewRevision(
      captured.revision.id,
      actor,
      `manual-wa-review-${row.inquiryId}`,
    );
    const recoveredSameKey = await service.createManualResponse(
      row.inquiryId,
      request,
      actor,
      `manual-wa-${row.inquiryId}`,
    );
    const recoveredCrossUser = await service.createManualResponse(
      row.inquiryId,
      request,
      recoveringActor,
      `manual-wa-recovery-${row.inquiryId}`,
    );
    for (const recovered of [recoveredSameKey, recoveredCrossUser]) {
      expect(recovered).toMatchObject({
        responseId: captured.responseId,
        taskId: captured.taskId,
        replayed: true,
        revision: { id: captured.revision.id, status: 'reviewed' },
        reviewed: {
          offer: { id: reviewed.offer.id, demandGroupId: row.demandGroupId },
        },
      });
    }
    const originalArtifact = response.evidenceArtifacts[0]!;
    await expect(
      prisma.procSupplierResponseEvidenceArtifact.create({
        data: {
          tenantId,
          responseId: captured.responseId,
          ordinal: 1,
          kind: 'manual_attestation',
          byteHash: createHash('sha256').update('late evidence').digest('hex'),
          provenanceJson: { sourceChannel: 'whatsapp', late: true },
          textSnapshot: 'Late evidence must not change the reviewed manifest.',
          captureStatus: 'ready',
          securityStatus: 'not_applicable',
          capturedByUserId: actor.id,
        },
      }),
    ).rejects.toThrow(/attested supplier evidence is immutable/i);
    await expect(
      prisma.procSupplierResponseEvidenceArtifact.update({
        where: { id: originalArtifact.id },
        data: { textSnapshot: 'Mutated attestation' },
      }),
    ).rejects.toThrow(/immutable/i);
    await expect(
      prisma.procSupplierResponseEvidenceArtifact.delete({
        where: { id: originalArtifact.id },
      }),
    ).rejects.toThrow(/append-only|immutable/i);
    const evidenceAfterReview =
      await prisma.procSupplierResponse.findUniqueOrThrow({
        where: { id: captured.responseId },
        include: { evidenceArtifacts: true },
      });
    expect(evidenceAfterReview.evidenceManifestHash).toBe(
      captured.evidenceManifestHash,
    );
    expect(evidenceAfterReview.evidenceArtifacts).toEqual([
      expect.objectContaining({
        id: originalArtifact.id,
        textSnapshot: request.responseText,
      }),
    ]);
    await expect(
      prisma.task.findUniqueOrThrow({ where: { id: captured.taskId } }),
    ).resolves.toMatchObject({ status: 'done' });
    const offer = await prisma.procSupplierOffer.findUniqueOrThrow({
      where: { id: reviewed.offer.id },
      include: { offerLines: true },
    });
    expect(offer).toMatchObject({
      supplierInquiryId: row.inquiryId,
      reviewedRevisionId: captured.revision.id,
      reviewedByUserId: actor.id,
      status: 'reviewed',
      currencyCode: 'USD',
    });
    expect(offer.offerLines).toHaveLength(1);
    expect(offer.offerLines[0]).toMatchObject({
      demandItemId: row.demandItemId,
      currency: 'USD',
    });
    expect(offer.offerLines[0]!.unitPrice.toString()).toBe('11');
    await expect(
      prisma.authAuditEvent.count({
        where: {
          tenantId,
          action: 'procurement.supplier_response_attested',
          entityId: captured.responseId,
        },
      }),
    ).resolves.toBe(1);
    await expect(
      prisma.authAuditEvent.count({
        where: {
          tenantId,
          action: 'procurement.supplier_offer_reviewed',
          entityId: reviewed.offer.id,
        },
      }),
    ).resolves.toBe(1);
  });

  it('uploads a supplier file into an exact evidence set, parses it, and reviews the offer', async () => {
    const row = await fixture();
    const fileText = `UPLOADED OFFER ${row.inquiryId}: five pcs at USD 12, FCA, seven days`;
    const fileBuffer = Buffer.from(fileText, 'utf8');
    const file = {
      fieldname: 'files',
      originalname: 'supplier-upload.txt',
      encoding: '7bit',
      mimetype: 'text/plain',
      size: fileBuffer.length,
      buffer: fileBuffer,
      destination: '',
      filename: '',
      path: '',
      stream: undefined,
    } as unknown as Express.Multer.File;
    const parseEvidence = jest.fn(
      async (
        input: SupplierOfferParseEvidenceInput,
      ): Promise<SupplierOfferParseEvidenceResult> => {
        expect(input.untrustedEvidence).toMatchObject({
          sourceKind: 'manual_upload',
          body: {
            text: '',
          },
        });
        expect(input.untrustedEvidence.attachments).toEqual([
          expect.objectContaining({
            ordinal: 1,
            fileName: 'supplier-upload.txt',
            text: fileText,
            byteHash: createHash('sha256').update(fileBuffer).digest('hex'),
            extractorKind: 'native_txt',
          }),
        ]);
        return parsedResult(1, 12, 7);
      },
    );
    const { service } = workflow(parseEvidence);
    const request = {
      sourceChannel: 'file' as const,
      sourceOccurredAt: '2026-07-12T08:30:00.000Z',
      senderSnapshot: 'Supplier upload desk',
      attestationNote:
        'Uploaded from the supplier document received by purchasing.',
    };

    const captured = await service.createUploadedResponse(
      row.inquiryId,
      request,
      [file],
      actor,
      `uploaded-response-${row.inquiryId}`,
    );
    expect(captured).toMatchObject({
      inquiryId: row.inquiryId,
      sourceChannel: 'file',
      fileCount: 1,
      parse: {
        parseStatus: 'parsed',
        sourceThreadId: null,
        sourceMessageId: null,
        latestRevision: { version: 1, status: 'draft' },
      },
      reviewed: null,
    });
    expect(parseEvidence).toHaveBeenCalledTimes(1);

    const response = await prisma.procSupplierResponse.findUniqueOrThrow({
      where: { id: captured.responseId },
    });
    expect(response).toMatchObject({
      sourceKind: 'manual_upload',
      sourceAuthenticity: 'operator_uploaded',
      parseStatus: 'parsed',
      evidenceManifestHash: captured.evidenceManifestHash,
    });
    const bindings = await prisma.procSupplierParseEvidenceBinding.findMany({
      where: { tenantId, responseId: captured.responseId },
      orderBy: { ordinal: 'asc' },
    });
    expect(bindings.map((binding) => binding.artifactKind)).toEqual([
      'manual_attestation',
      'uploaded_file',
    ]);
    const uploadedArtifact =
      await prisma.procSupplierResponseEvidenceArtifact.findFirstOrThrow({
        where: {
          tenantId,
          responseId: captured.responseId,
          kind: 'uploaded_file',
        },
      });
    const storedAttachment = await prisma.attachment.findFirstOrThrow({
      where: {
        tenantId,
        entityType: 'proc_supplier_response',
        entityId: captured.responseId,
      },
    });
    if (storedAttachment.storageKey) {
      storedFixturePaths.push(storedAttachment.storageKey);
    }
    await expect(
      prisma.procSupplierResponseEvidenceArtifact.update({
        where: { id: uploadedArtifact.id },
        data: { fileNameSnapshot: 'mutated.txt' },
      }),
    ).rejects.toThrow(
      /(parsed supplier evidence|ready evidence artifact provenance) is immutable/i,
    );

    const reviewed = await service.reviewRevision(
      captured.parse.latestRevision!.id,
      actor,
      `uploaded-review-${row.inquiryId}`,
    );
    expect(reviewed.offer).toMatchObject({
      status: 'reviewed',
      inquiryId: row.inquiryId,
    });
    await expect(
      prisma.task.findUniqueOrThrow({ where: { id: captured.taskId } }),
    ).resolves.toMatchObject({ status: 'done', sourceType: 'file' });
    const matrix = await comparison.getComparison(row.demandGroupId);
    expect(matrix.suppliers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          inquiryId: row.inquiryId,
          currency: 'USD',
          status: 'reviewed',
        }),
      ]),
    );
    expect(matrix.cells).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          unitPrice: 12,
          currency: 'USD',
        }),
      ]),
    );

    const replay = await service.createUploadedResponse(
      row.inquiryId,
      request,
      [file],
      actor,
      `uploaded-response-${row.inquiryId}`,
    );
    expect(replay.responseId).toBe(captured.responseId);
    expect(replay.replayed).toBe(true);
    expect(replay).toMatchObject({
      parse: { latestRevision: { status: 'reviewed' } },
      reviewed: {
        offer: { id: reviewed.offer.id, demandGroupId: row.demandGroupId },
      },
    });
    const recoveredByAnotherPurchaser = await service.createUploadedResponse(
      row.inquiryId,
      request,
      [file],
      recoveringActor,
      `uploaded-response-recovery-${row.inquiryId}`,
    );
    expect(recoveredByAnotherPurchaser.responseId).toBe(captured.responseId);
    expect(recoveredByAnotherPurchaser.replayed).toBe(true);
    expect(recoveredByAnotherPurchaser).toMatchObject({
      parse: { latestRevision: { status: 'reviewed' } },
      reviewed: { offer: { id: reviewed.offer.id } },
    });
    await expect(
      prisma.procSupplierResponseEvidenceArtifact.count({
        where: { tenantId, responseId: captured.responseId },
      }),
    ).resolves.toBe(2);
    await expect(
      prisma.procSupplierResponseRevision.count({
        where: { tenantId, responseId: captured.responseId },
      }),
    ).resolves.toBe(1);
    await expect(
      prisma.attachment.count({
        where: {
          tenantId,
          entityType: 'proc_supplier_response',
          entityId: captured.responseId,
        },
      }),
    ).resolves.toBe(1);
  });

  it('rejects corrupt file bytes before creating response, task, audit, attachment, or quota state', async () => {
    const row = await fixture();
    const { service } = workflow(jest.fn());
    const beforeTenant = await prisma.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { storageUsedBytes: true },
    });
    const beforeAttachments = await prisma.attachment.count({
      where: { tenantId },
    });
    const beforeAudits = await prisma.authAuditEvent.count({
      where: {
        tenantId,
        action: 'procurement.supplier_response_uploaded',
      },
    });
    const beforeTasks = await prisma.task.count({ where: { tenantId } });

    await expect(
      service.createUploadedResponse(
        row.inquiryId,
        {
          sourceChannel: 'file',
          sourceOccurredAt: '2026-07-12T09:00:00.000Z',
          senderSnapshot: 'Corrupt upload supplier',
          attestationNote: 'Operator received a PDF and selected it unchanged.',
        },
        [uploadedFile('corrupt-offer.pdf', 'not a PDF', 'application/pdf')],
        actor,
        `corrupt-upload-${row.inquiryId}`,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'FILE_MAGIC_MISMATCH' }),
    });

    await expect(
      prisma.procSupplierResponse.count({
        where: { tenantId, supplierInquiryId: row.inquiryId },
      }),
    ).resolves.toBe(0);
    await expect(
      prisma.authAuditEvent.count({
        where: {
          tenantId,
          action: 'procurement.supplier_response_uploaded',
        },
      }),
    ).resolves.toBe(beforeAudits);
    await expect(
      prisma.attachment.count({ where: { tenantId } }),
    ).resolves.toBe(beforeAttachments);
    await expect(prisma.task.count({ where: { tenantId } })).resolves.toBe(
      beforeTasks,
    );
    await expect(
      prisma.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { storageUsedBytes: true },
      }),
    ).resolves.toEqual(beforeTenant);
  });

  it('serializes concurrent cross-user upload recovery into one attachment and one quota reservation', async () => {
    const row = await fixture();
    const content = `CONCURRENT OFFER ${row.inquiryId}: five pcs at USD 13`;
    const file = uploadedFile('concurrent-offer.txt', content);
    const parser = jest.fn(async () => parsedResult(1, 13, 5));
    const { service } = workflow(parser);
    const request = {
      sourceChannel: 'file' as const,
      sourceOccurredAt: '2026-07-12T09:15:00.000Z',
      senderSnapshot: 'Concurrent supplier desk',
      attestationNote: 'Two purchasers recovered the same supplier file.',
    };
    const before = await prisma.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { storageUsedBytes: true },
    });

    const [first, second] = await Promise.all([
      service.createUploadedResponse(
        row.inquiryId,
        request,
        [file],
        actor,
        `concurrent-upload-a-${row.inquiryId}`,
      ),
      service.createUploadedResponse(
        row.inquiryId,
        request,
        [file],
        recoveringActor,
        `concurrent-upload-b-${row.inquiryId}`,
      ),
    ]);

    expect(first.responseId).toBe(second.responseId);
    expect(parser).toHaveBeenCalledTimes(1);
    await expect(
      prisma.procSupplierResponseEvidenceArtifact.count({
        where: {
          tenantId,
          responseId: first.responseId,
          kind: 'uploaded_file',
        },
      }),
    ).resolves.toBe(1);
    await expect(
      prisma.attachment.count({
        where: {
          tenantId,
          entityType: 'proc_supplier_response',
          entityId: first.responseId,
        },
      }),
    ).resolves.toBe(1);
    const after = await prisma.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { storageUsedBytes: true },
    });
    expect(after.storageUsedBytes - before.storageUsedBytes).toBe(
      BigInt(file.size),
    );
    await rememberResponseAttachmentPaths(first.responseId);
  });

  it('replays the same uploaded file set when the selection order changes', async () => {
    const row = await fixture();
    const firstFile = uploadedFile(
      'alpha-offer.txt',
      `ALPHA OFFER ${row.inquiryId}: five pcs at USD 15`,
    );
    const secondFile = uploadedFile(
      'zeta-terms.txt',
      `ZETA TERMS ${row.inquiryId}: delivery in four weeks`,
    );
    const parser = jest.fn(async () => parsedResult(1, 15, 5));
    const { service } = workflow(parser);
    const request = {
      sourceChannel: 'file' as const,
      sourceOccurredAt: '2026-07-12T09:25:00.000Z',
      senderSnapshot: 'Order-independent supplier desk',
      attestationNote: 'The same supplier response was selected again.',
    };

    const first = await service.createUploadedResponse(
      row.inquiryId,
      request,
      [firstFile, secondFile],
      actor,
      `ordered-upload-a-${row.inquiryId}`,
    );
    const replay = await service.createUploadedResponse(
      row.inquiryId,
      request,
      [secondFile, firstFile],
      recoveringActor,
      `ordered-upload-b-${row.inquiryId}`,
    );

    expect(replay).toMatchObject({
      responseId: first.responseId,
      replayed: true,
      fileCount: 2,
    });
    expect(parser).toHaveBeenCalledTimes(1);
    const artifacts =
      await prisma.procSupplierResponseEvidenceArtifact.findMany({
        where: {
          tenantId,
          responseId: first.responseId,
          kind: 'uploaded_file',
        },
        orderBy: { ordinal: 'asc' },
        select: {
          ordinal: true,
          fileNameSnapshot: true,
          byteHash: true,
        },
      });
    expect(artifacts.map((artifact) => artifact.ordinal)).toEqual([1, 2]);
    const canonicalNames = [firstFile, secondFile]
      .map((file) => ({
        fileName: file.originalname,
        mimeType: file.mimetype,
        byteSize: file.size,
        byteHash: createHash('sha256').update(file.buffer).digest('hex'),
      }))
      .sort((left, right) =>
        stableStringify(left).localeCompare(stableStringify(right)),
      )
      .map((file) => file.fileName);
    expect(artifacts.map((artifact) => artifact.fileNameSnapshot)).toEqual(
      canonicalNames,
    );
    expect(new Set(artifacts.map((artifact) => artifact.byteHash)).size).toBe(
      2,
    );
    await expect(
      prisma.attachment.count({
        where: {
          tenantId,
          entityType: 'proc_supplier_response',
          entityId: first.responseId,
        },
      }),
    ).resolves.toBe(2);
    await expect(
      prisma.procSupplierResponseEvidenceArtifact.count({
        where: { tenantId, responseId: first.responseId },
      }),
    ).resolves.toBe(3);
    await rememberResponseAttachmentPaths(first.responseId);
  });

  it('preserves multiplicity when two uploaded files have identical names and bytes', async () => {
    const row = await fixture();
    const content = `DUPLICATE ATTACHMENTS ${row.inquiryId}: five pcs at USD 14`;
    const files = [
      uploadedFile('duplicate.txt', content),
      uploadedFile('duplicate.txt', content),
    ];
    const parser = jest.fn(async (input: SupplierOfferParseEvidenceInput) => {
      expect(input.untrustedEvidence.body.text).toBe('');
      expect(input.untrustedEvidence.attachments).toHaveLength(2);
      expect(
        input.untrustedEvidence.attachments.map((artifact) => artifact.ordinal),
      ).toEqual([1, 2]);
      return parsedResult(1, 14, 4);
    });
    const { service } = workflow(parser);

    const result = await service.createUploadedResponse(
      row.inquiryId,
      {
        sourceChannel: 'file',
        sourceOccurredAt: '2026-07-12T09:30:00.000Z',
        senderSnapshot: 'Duplicate-file supplier desk',
        attestationNote: 'Supplier intentionally provided two identical files.',
      },
      files,
      actor,
      `duplicate-files-${row.inquiryId}`,
    );

    expect(result).toMatchObject({ fileCount: 2, reviewed: null });
    const artifacts =
      await prisma.procSupplierResponseEvidenceArtifact.findMany({
        where: {
          tenantId,
          responseId: result.responseId,
          kind: 'uploaded_file',
        },
        orderBy: { ordinal: 'asc' },
      });
    expect(artifacts.map((artifact) => artifact.ordinal)).toEqual([1, 2]);
    expect(new Set(artifacts.map((artifact) => artifact.byteHash)).size).toBe(
      1,
    );
    await expect(
      prisma.attachment.count({
        where: {
          tenantId,
          entityType: 'proc_supplier_response',
          entityId: result.responseId,
        },
      }),
    ).resolves.toBe(2);
    await rememberResponseAttachmentPaths(result.responseId);
  });

  it('reviews a complete phone no-bid response without leaving controlled work open', async () => {
    const row = await fixture();
    const { service } = workflow(jest.fn());
    const captured = await service.createManualResponse(
      row.inquiryId,
      {
        sourceChannel: 'phone',
        sourceOccurredAt: '2026-07-12T07:30:00.000Z',
        sourceExternalId: `call:${row.inquiryId}`,
        senderSnapshot: 'Supplier sales desk',
        attestationNote: 'Supplier declined every requested line by phone.',
        responseText: 'We cannot quote this request.',
        supplierReference: null,
        currencyCode: null,
        validUntil: null,
        leadTimeDays: null,
        paymentTerms: null,
        incoterm: null,
        notes: 'Complete no-bid response',
        lines: [
          {
            inquiryLineId: row.inquiryLineId,
            disposition: 'no_bid',
            description: 'Disposable response item',
            supplierProductCode: null,
            quotedQty: null,
            uom: 'pcs',
            unitPrice: null,
            currencyCode: null,
            leadTimeDays: null,
            moq: null,
            qtyMultiple: null,
            validUntil: null,
            alternativeProductId: null,
            supplierNote: 'Supplier declined this line',
          },
        ],
      },
      actor,
      `manual-no-bid-${row.inquiryId}`,
    );

    const reviewed = await service.reviewRevision(
      captured.revision.id,
      actor,
      `manual-no-bid-review-${row.inquiryId}`,
    );
    const offer = await prisma.procSupplierOffer.findUniqueOrThrow({
      where: { id: reviewed.offer.id },
      include: { offerLines: true },
    });
    expect(offer).toMatchObject({
      status: 'reviewed',
      totalAmount: '0',
      currencyCode: 'ILS',
      leadTimeDays: 0,
      reviewedRevisionId: captured.revision.id,
    });
    expect(offer.offerLines).toEqual([]);
    await expect(
      prisma.procSupplierInquiry.findUniqueOrThrow({
        where: { id: row.inquiryId },
      }),
    ).resolves.toMatchObject({ status: 'answered' });
    await expect(
      prisma.task.findUniqueOrThrow({ where: { id: captured.taskId } }),
    ).resolves.toMatchObject({ status: 'done' });
    const matrix = await comparison.getComparison(row.demandGroupId);
    expect(matrix.suppliers).toEqual([]);
    expect(matrix.cells).toEqual([]);
  });

  it('fails closed on a pending source-message attachment manifest without calling the parser', async () => {
    const row = await fixture({ pendingAttachment: true });
    const parseEvidence = jest.fn().mockResolvedValue(parsedResult());
    const { service } = workflow(parseEvidence);

    const result = await service.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      actor,
      'pending-attachment-safety-gate',
    );

    expect(result).toMatchObject({
      parseStatus: 'failed',
      parseFailure: expect.stringContaining('attachment'),
    });
    expect(parseEvidence).not.toHaveBeenCalled();
    await expect(
      prisma.task.count({
        where: {
          tenantId,
          sourceType: 'email',
          sourceId: row.latestMessageId,
          status: 'open',
        },
      }),
    ).resolves.toBe(1);
  });

  it('parses one real stored attachment end-to-end with exact tail and normalized checkpoint binding', async () => {
    const row = await fixture({ storedAttachment: true });
    const parseEvidence = jest.fn(
      (
        input: SupplierOfferParseEvidenceInput,
      ): Promise<SupplierOfferParseEvidenceResult> => {
        expect(input.untrustedEvidence.body).toMatchObject({
          text: row.latestBody,
          byteHash: createHash('sha256').update(row.latestBody).digest('hex'),
        });
        expect(input.untrustedEvidence.attachments).toHaveLength(1);
        expect(input.untrustedEvidence.attachments[0]).toMatchObject({
          ordinal: 1,
          fileName: 'supplier-offer.txt',
          byteHash: row.attachmentHash,
          text: row.attachmentText,
          textHash: createHash('sha256')
            .update(row.attachmentText)
            .digest('hex'),
          extractorKind: 'native_txt',
          extractorVersion: expect.any(String),
          extractionResultHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        });
        expect(input.untrustedEvidence.attachments[0]!.text).toContain(
          row.attachmentTailSentinel,
        );
        return Promise.resolve(parsedResult());
      },
    );
    const { service } = workflow(parseEvidence);

    const parsed = await service.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      actor,
      'real-stored-attachment-parse',
    );
    expect(parsed.parseFailure).toBeNull();
    expect(parsed).toMatchObject({
      parseStatus: 'parsed',
      latestRevision: { version: 1, kind: 'extracted' },
    });
    expect(parseEvidence).toHaveBeenCalledTimes(1);
    const response = await prisma.procSupplierResponse.findFirstOrThrow({
      where: { tenantId, sourceThreadId: row.threadId },
    });
    const operation =
      await prisma.procSupplierResponseOperation.findFirstOrThrow({
        where: { tenantId, responseId: response.id, kind: 'parse' },
      });
    const bindings = await prisma.procSupplierParseEvidenceBinding.findMany({
      where: { tenantId, operationId: operation.id },
      orderBy: { ordinal: 'asc' },
    });
    expect(bindings).toHaveLength(2);
    expect(bindings.map((binding) => binding.artifactKind)).toEqual([
      'email_body',
      'email_attachment',
    ]);
    expect(bindings[1]).toMatchObject({
      ordinal: 1,
      byteHash: row.attachmentHash,
      extractorKind: 'native_txt',
      extractorVersion: expect.any(String),
      extractionId: expect.any(String),
      extractionResultHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      textHash: createHash('sha256').update(row.attachmentText).digest('hex'),
    });
    expect(operation).toMatchObject({
      status: 'completed',
      leaseToken: null,
      leaseUntil: null,
      providerResultHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(jsonRecord(operation.providerResultJson).evidenceBinding).toEqual(
      expect.arrayContaining([expect.objectContaining({ ordinal: 1 })]),
    );
    await expect(
      prisma.procSupplierResponseRevision.count({
        where: { tenantId, responseId: response.id },
      }),
    ).resolves.toBe(1);
  });

  it('keeps extraction waiting/manual/failure on one message Task and lets a second purchaser recover it', async () => {
    const row = await fixture();
    const parseEvidence = jest.fn(
      (): Promise<SupplierOfferParseEvidenceResult> =>
        Promise.resolve(parsedResult()),
    );
    const artifactId = randomUUID();
    const prepareEmailParserEvidence = jest
      .fn()
      .mockResolvedValueOnce({
        status: 'in_progress',
        responseId: randomUUID(),
        artifactId,
        failureCode: 'SUPPLIER_EXTRACTION_IN_PROGRESS',
        failureDetail: 'Native extraction is still running',
        retryable: true,
        recoveryAction: 'wait',
      })
      .mockResolvedValueOnce({
        status: 'needs_manual',
        responseId: randomUUID(),
        artifactId,
        failureCode: 'SUPPLIER_EXTRACTION_NEEDS_MANUAL',
        failureDetail: 'Manual transcription is required',
        retryable: false,
        recoveryAction: 'manual_transcription',
      })
      .mockResolvedValueOnce({
        status: 'failed',
        responseId: randomUUID(),
        artifactId,
        failureCode: 'SUPPLIER_EXTRACTION_FAILED',
        failureDetail: 'Extraction failed before parser invocation',
        retryable: true,
        recoveryAction: 'retry',
      });
    const { service: blockedService } = workflow(
      parseEvidence,
      audit,
      jest.fn().mockResolvedValue(undefined),
      tasks,
      { prepareEmailParserEvidence },
    );

    const waiting = await blockedService.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      actor,
      'extraction-waiting',
    );
    expect(waiting).toMatchObject({
      parseStatus: 'pending',
      parseFailure: null,
    });
    const task = await prisma.task.findFirstOrThrow({
      where: { tenantId, sourceType: 'email', sourceId: row.latestMessageId },
    });
    expect(task).toMatchObject({
      status: 'waiting',
      assigneeId: actor.id,
      waitingPartyType: 'system',
      waitingPartyName: 'Supplier evidence extraction',
      exceptionReason: null,
    });

    const manual = await blockedService.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      recoveringActor,
      'extraction-needs-manual',
    );
    expect(manual).toMatchObject({
      parseStatus: 'failed',
      parseFailure: expect.stringContaining('NEEDS_MANUAL'),
    });
    const failed = await blockedService.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      recoveringActor,
      'extraction-failed',
    );
    expect(failed).toMatchObject({
      parseStatus: 'failed',
      parseFailure: expect.stringContaining('EXTRACTION_FAILED'),
    });
    expect(parseEvidence).not.toHaveBeenCalled();
    await expect(
      prisma.task.count({
        where: { tenantId, sourceType: 'email', sourceId: row.latestMessageId },
      }),
    ).resolves.toBe(1);
    await expect(
      prisma.task.findUniqueOrThrow({ where: { id: task.id } }),
    ).resolves.toMatchObject({
      status: 'open',
      assigneeId: recoveringActor.id,
      waitingPartyType: null,
      waitingPartyName: null,
      exceptionReason: expect.stringContaining('EXTRACTION_FAILED'),
    });

    const { service: recoveryService } = workflow(parseEvidence);
    const recovered = await recoveryService.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      recoveringActor,
      'extraction-recovered-new-key',
    );
    expect(recovered).toMatchObject({
      parseStatus: 'parsed',
      latestRevision: { version: 1 },
    });
    expect(parseEvidence).toHaveBeenCalledTimes(1);
    await expect(
      prisma.task.count({
        where: { tenantId, sourceType: 'email', sourceId: row.latestMessageId },
      }),
    ).resolves.toBe(1);
    await expect(
      prisma.task.findUniqueOrThrow({ where: { id: task.id } }),
    ).resolves.toMatchObject({
      status: 'in_progress',
      assigneeId: recoveringActor.id,
    });
  });

  it('converges same-key parse concurrency, calls provider once, and freezes latest email evidence', async () => {
    const row = await fixture();
    let releaseProvider!: () => void;
    let providerStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      providerStarted = resolve;
    });
    const released = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });
    const parseEvidence = jest.fn(
      async (): Promise<SupplierOfferParseEvidenceResult> => {
        providerStarted();
        await released;
        return parsedResult();
      },
    );
    const { service } = workflow(parseEvidence);

    const first = service.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      actor,
      'same-key-parse',
    );
    await started;
    const second = service.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      actor,
      'same-key-parse',
    );
    await new Promise((resolve) => setTimeout(resolve, 25));
    releaseProvider();
    const results = await Promise.all([first, second]);

    expect(results[1]).toEqual(results[0]);
    expect(parseEvidence).toHaveBeenCalledTimes(1);
    const response = await prisma.procSupplierResponse.findUniqueOrThrow({
      where: { id: results[0].id },
    });
    expect(response).toMatchObject({
      sourceMessageId: row.latestMessageId,
      subjectSnapshot: row.subject,
      senderSnapshot: row.latestSender,
      bodyTextSnapshot: row.latestBody,
      receivedAtSnapshot: row.latestReceivedAt,
      providerMessageIdSnapshot: row.providerMessageId,
      contentHash: createHash('sha256').update(row.latestBody).digest('hex'),
      parseStatus: 'parsed',
    });
    const binding =
      await prisma.procSupplierParseEvidenceBinding.findFirstOrThrow({
        where: { tenantId, responseId: response.id },
      });
    await expect(
      prisma.procSupplierParseEvidenceBinding.update({
        where: { id: binding.id },
        data: { textHash: 'f'.repeat(64) },
      }),
    ).rejects.toBeDefined();
    await expect(
      prisma.procSupplierResponseOperation.delete({
        where: { id: response.parsedOperationId! },
      }),
    ).rejects.toBeDefined();
    await expect(
      prisma.procSupplierResponseEvidenceArtifact.create({
        data: {
          tenantId,
          responseId: response.id,
          ordinal: 99,
          kind: 'email_body',
          provenanceJson: { attemptedAfterParsed: true },
          textSnapshot: 'late evidence',
          byteSize: 13,
          byteHash: createHash('sha256').update('late evidence').digest('hex'),
          captureStatus: 'ready',
          securityStatus: 'not_applicable',
        },
      }),
    ).rejects.toBeDefined();
    await prisma.salesIntakeMessage.update({
      where: { id: row.latestMessageId },
      data: {
        senderText: 'Mutated source sender',
        bodyText: 'Mutated source body',
        receivedAt: new Date('2026-07-13T00:00:00.000Z'),
      },
    });
    await prisma.salesIntakeThread.update({
      where: { id: row.threadId },
      data: {
        subject: 'Mutated source subject',
        externalThreadRef: '<mutated-provider@example.test>',
      },
    });
    const immutable = await prisma.procSupplierResponse.findUniqueOrThrow({
      where: { id: response.id },
    });
    expect(immutable).toEqual(response);
    await expect(
      prisma.procSupplierResponseOperation.count({
        where: { tenantId, kind: 'parse', subjectId: row.threadId },
      }),
    ).resolves.toBe(1);
  });

  it('fences a paused stale parser owner after lease takeover without duplicate checkpoint, revision or Task', async () => {
    const row = await fixture();
    let releaseOld!: () => void;
    let oldStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      oldStarted = resolve;
    });
    const released = new Promise<void>((resolve) => {
      releaseOld = resolve;
    });
    let providerCall = 0;
    const parseEvidence = jest.fn(
      async (): Promise<SupplierOfferParseEvidenceResult> => {
        providerCall += 1;
        if (providerCall === 1) {
          oldStarted();
          await released;
        }
        return parsedResult();
      },
    );
    const { service } = workflow(parseEvidence);
    const oldAttempt = service.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      actor,
      'stale-parser-owner',
    );
    await started;
    const operation =
      await prisma.procSupplierResponseOperation.findFirstOrThrow({
        where: {
          tenantId,
          kind: 'parse',
          subjectId: row.threadId,
          status: 'running',
        },
      });
    await prisma.procSupplierResponseOperation.update({
      where: { id: operation.id },
      data: { leaseUntil: new Date(0) },
    });

    const winner = await service.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      actor,
      'stale-parser-owner',
    );
    expect(winner).toMatchObject({
      parseStatus: 'parsed',
      latestRevision: { version: 1 },
    });
    releaseOld();
    await expect(oldAttempt).resolves.toMatchObject({
      parseStatus: 'parsed',
      latestRevision: { version: 1 },
    });
    expect(parseEvidence).toHaveBeenCalledTimes(2);
    const terminal =
      await prisma.procSupplierResponseOperation.findUniqueOrThrow({
        where: { id: operation.id },
      });
    expect(terminal).toMatchObject({
      status: 'completed',
      retryCount: 1,
      leaseToken: null,
      leaseUntil: null,
      providerResultHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    const responseId = terminal.responseId!;
    await expect(
      prisma.procSupplierResponseRevision.count({
        where: { tenantId, responseId },
      }),
    ).resolves.toBe(1);
    await expect(
      prisma.procSupplierParseEvidenceBinding.count({
        where: { tenantId, operationId: operation.id },
      }),
    ).resolves.toBe(1);
    await expect(
      prisma.task.count({
        where: { tenantId, sourceType: 'email', sourceId: row.latestMessageId },
      }),
    ).resolves.toBe(0);
    await expect(
      prisma.taskEvent.count({
        where: {
          tenantId,
          AND: [
            {
              detailJson: {
                path: ['source'],
                equals: 'supplier_offer_parse',
              },
            },
            {
              detailJson: {
                path: ['supplierResponseId'],
                equals: responseId,
              },
            },
          ],
        },
      }),
    ).resolves.toBe(0);
  });

  it('converges different-key parse concurrency into one provider call and two completed operations', async () => {
    const row = await fixture();
    let releaseProvider!: () => void;
    let providerStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      providerStarted = resolve;
    });
    const released = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });
    const parseEvidence = jest.fn(
      async (): Promise<SupplierOfferParseEvidenceResult> => {
        providerStarted();
        await released;
        return parsedResult();
      },
    );
    const { service } = workflow(parseEvidence);

    const leader = service.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      actor,
      'different-key-parse-a',
    );
    await started;
    const follower = service.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      actor,
      'different-key-parse-b',
    );
    await new Promise((resolve) => setTimeout(resolve, 25));
    releaseProvider();
    const results = await Promise.all([leader, follower]);

    expect(results[1]).toEqual(results[0]);
    expect(results[0]).toMatchObject({
      parseStatus: 'parsed',
      parseFailure: null,
    });
    expect(parseEvidence).toHaveBeenCalledTimes(1);
    const operations = await prisma.procSupplierResponseOperation.findMany({
      where: { tenantId, kind: 'parse', subjectId: row.threadId },
      orderBy: { createdAt: 'asc' },
    });
    expect(operations).toHaveLength(2);
    expect(
      operations.every(
        (operation) =>
          operation.status === 'completed' &&
          operation.leaseUntil === null &&
          operation.responseJson !== null,
      ),
    ).toBe(true);
    expect(operations.map((operation) => operation.responseJson)).toEqual([
      results[0],
      results[0],
    ]);
    await expect(
      prisma.procSupplierResponse.count({
        where: { tenantId, sourceThreadId: row.threadId },
      }),
    ).resolves.toBe(1);
    await expect(
      prisma.procSupplierResponseRevision.count({
        where: { tenantId, responseId: results[0].id },
      }),
    ).resolves.toBe(1);
    await expect(
      prisma.task.count({
        where: { tenantId, sourceType: 'email', sourceId: row.latestMessageId },
      }),
    ).resolves.toBe(0);
  });

  it('keeps an expired follower behind a live leader, then promotes it for a third key after the leader dies', async () => {
    const row = await fixture();
    let releaseOldPrepare!: () => void;
    let oldPrepareStarted!: () => void;
    const oldPrepareGate = new Promise<void>((resolve) => {
      releaseOldPrepare = resolve;
    });
    const oldPrepareStartedGate = new Promise<void>((resolve) => {
      oldPrepareStarted = resolve;
    });
    let prepareCalls = 0;
    const evidenceService = {
      prepareEmailParserEvidence: jest.fn(async (input: any) => {
        prepareCalls += 1;
        if (prepareCalls === 1) {
          oldPrepareStarted();
          await oldPrepareGate;
        }
        return responseEvidence.prepareEmailParserEvidence(input);
      }),
    };
    let releaseProvider!: () => void;
    let providerStarted!: () => void;
    const providerGate = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });
    const providerStartedGate = new Promise<void>((resolve) => {
      providerStarted = resolve;
    });
    const parseEvidence = jest.fn(
      async (): Promise<SupplierOfferParseEvidenceResult> => {
        providerStarted();
        await providerGate;
        return parsedResult();
      },
    );
    const { service } = workflow(
      parseEvidence,
      audit,
      jest.fn().mockResolvedValue(undefined),
      tasks,
      evidenceService,
    );
    const hashKey = (key: string) =>
      createHash('sha256').update(key).digest('hex');
    const operationByKey = async (key: string) => {
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const operation = await prisma.procSupplierResponseOperation.findFirst({
          where: {
            tenantId,
            actorUserId: actor.id,
            kind: 'parse',
            subjectId: row.threadId,
            operationKeyHash: hashKey(key),
          },
        });
        if (operation) return operation;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(`operation ${key} was not created`);
    };

    /**
     * Waits for an operation to reach a retry count instead of sleeping a fixed
     * interval and hoping. The bare `setTimeout` this replaced raced the
     * concurrent call it was waiting on: it passed on a quiet machine and lost
     * the coin flip on a loaded CI runner, which is not a contract worth
     * asserting. What is asserted is unchanged — the retry is recorded.
     */
    const operationWithRetryCount = async (key: string, retryCount: number) => {
      for (let attempt = 0; attempt < 80; attempt += 1) {
        const operation = await operationByKey(key);
        if (operation.retryCount >= retryCount) return operation;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(
        `operation ${key} never reached retryCount ${retryCount}`,
      );
    };

    const oldLeader = service
      .createParse(
        row.threadId,
        { inquiryId: row.inquiryId },
        actor,
        'follower-promotion-leader',
      )
      .catch((error: unknown) => error);
    await oldPrepareStartedGate;
    const leader = await operationByKey('follower-promotion-leader');
    const initialFollower = service
      .createParse(
        row.threadId,
        { inquiryId: row.inquiryId },
        actor,
        'follower-promotion-candidate',
      )
      .catch((error: unknown) => error);
    let follower = await operationByKey('follower-promotion-candidate');
    expect(jsonRecord(follower.responseJson)).toMatchObject({
      responseId: leader.responseId,
      leaderOperationId: leader.id,
    });

    await prisma.procSupplierResponseOperation.update({
      where: { id: follower.id },
      data: { leaseUntil: new Date(0) },
    });
    const liveLeaderRetry = service
      .createParse(
        row.threadId,
        { inquiryId: row.inquiryId },
        actor,
        'follower-promotion-candidate',
      )
      .catch((error: unknown) => error);
    follower = await operationWithRetryCount(
      'follower-promotion-candidate',
      1,
    );
    expect(follower.retryCount).toBe(1);
    expect(jsonRecord(follower.responseJson)).toMatchObject({
      responseId: leader.responseId,
      leaderOperationId: leader.id,
    });
    expect(parseEvidence).not.toHaveBeenCalled();

    await prisma.procSupplierResponseOperation.updateMany({
      where: { id: { in: [leader.id, follower.id] } },
      data: { leaseUntil: new Date(0) },
    });
    const promoted = service.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      actor,
      'follower-promotion-candidate',
    );
    await providerStartedGate;
    follower = await operationByKey('follower-promotion-candidate');
    expect(follower.retryCount).toBe(2);
    expect(jsonRecord(follower.responseJson)).toEqual({
      responseId: leader.responseId,
    });

    const third = service.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      actor,
      'follower-promotion-third',
    );
    const thirdOperation = await operationByKey('follower-promotion-third');
    expect(jsonRecord(thirdOperation.responseJson)).toMatchObject({
      responseId: leader.responseId,
      leaderOperationId: follower.id,
    });
    releaseProvider();
    const [promotedResult, thirdResult] = await Promise.all([promoted, third]);
    expect(promotedResult).toMatchObject({
      parseStatus: 'parsed',
      latestRevision: { version: 1 },
    });
    expect(thirdResult).toEqual(promotedResult);
    releaseOldPrepare();
    const supersededCallers = await Promise.all([
      oldLeader,
      initialFollower,
      liveLeaderRetry,
    ]);
    for (const outcome of supersededCallers) {
      if (outcome instanceof ConflictException) {
        expect(outcome.getResponse()).toMatchObject({
          code: expect.stringMatching(
            /^(SUPPLIER_PARSE_LEASE_LOST|SUPPLIER_OFFER_PARSE_IN_PROGRESS)$/,
          ),
        });
      } else {
        expect(outcome).toEqual(promotedResult);
      }
    }

    expect(parseEvidence).toHaveBeenCalledTimes(1);
    await expect(
      prisma.procSupplierResponseRevision.count({
        where: { tenantId, responseId: leader.responseId! },
      }),
    ).resolves.toBe(1);
    await expect(
      prisma.procSupplierParseEvidenceBinding.count({
        where: { tenantId, operationId: follower.id },
      }),
    ).resolves.toBe(1);
    const terminal = await prisma.procSupplierResponseOperation.findMany({
      where: { tenantId, id: { in: [follower.id, thirdOperation.id] } },
    });
    expect(terminal).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: follower.id, status: 'completed' }),
        expect.objectContaining({ id: thirdOperation.id, status: 'completed' }),
      ]),
    );
  });

  it('cascades the leader terminal result to an abandoned follower operation', async () => {
    const row = await fixture();
    let releaseProvider!: () => void;
    let providerStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      providerStarted = resolve;
    });
    const released = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });
    const parseEvidence = jest.fn(
      async (): Promise<SupplierOfferParseEvidenceResult> => {
        providerStarted();
        await released;
        return parsedResult();
      },
    );
    const { service } = workflow(parseEvidence);

    const leaderRequest = service.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      actor,
      'abandoned-follower-leader',
    );
    await started;
    const response = await prisma.procSupplierResponse.findFirstOrThrow({
      where: { tenantId, sourceThreadId: row.threadId },
    });
    const leaderOperation =
      await prisma.procSupplierResponseOperation.findFirstOrThrow({
        where: {
          tenantId,
          kind: 'parse',
          subjectId: row.threadId,
          status: 'running',
        },
      });
    const followerId = randomUUID();
    await prisma.procSupplierResponseOperation.create({
      data: {
        id: followerId,
        tenantId,
        actorUserId: actor.id,
        kind: 'parse',
        subjectId: row.threadId,
        responseId: response.id,
        operationKeyHash: createHash('sha256')
          .update('abandoned-follower-key')
          .digest('hex'),
        requestHash: createHash('sha256')
          .update('abandoned-follower-request')
          .digest('hex'),
        status: 'running',
        leaseToken: randomUUID(),
        leaseUntil: new Date(Date.now() + 60_000),
        responseJson: {
          responseId: response.id,
          leaderOperationId: leaderOperation.id,
        },
      },
    });
    await prisma.procSupplierResponseOperation.update({
      where: { id: followerId },
      data: { leaseUntil: new Date(0) },
    });

    releaseProvider();
    const result = await leaderRequest;

    const follower =
      await prisma.procSupplierResponseOperation.findUniqueOrThrow({
        where: { id: followerId },
      });
    expect(follower.status).toBe('completed');
    expect(follower.leaseUntil).toBeNull();
    expect(follower.responseJson).toEqual(result);
    await expect(
      prisma.procSupplierResponseOperation.count({
        where: {
          tenantId,
          kind: 'parse',
          subjectId: row.threadId,
          status: 'running',
        },
      }),
    ).resolves.toBe(0);
    expect(parseEvidence).toHaveBeenCalledTimes(1);
  });

  it('replays a failed old key exactly while a deliberate new key succeeds and resolves one controlled task', async () => {
    const row = await fixture();
    const parseEvidence = jest
      .fn<
        Promise<SupplierOfferParseEvidenceResult>,
        [SupplierOfferParseEvidenceInput]
      >()
      .mockRejectedValueOnce(new Error('provider unavailable'))
      .mockResolvedValueOnce(parsedResult());
    const { service } = workflow(parseEvidence);

    const failed = await service.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      actor,
      'failed-old-key',
    );
    expect(failed).toMatchObject({
      parseStatus: 'failed',
      parseFailure: 'provider unavailable',
      latestRevision: null,
    });
    const failedResponse = await prisma.procSupplierResponse.findUniqueOrThrow({
      where: { id: failed.id },
    });
    expect(failedResponse).toMatchObject({
      parseStatus: 'failed',
      parseFailure: 'provider unavailable',
    });
    const failureTasks = await prisma.task.findMany({
      where: { tenantId, sourceType: 'email', sourceId: row.latestMessageId },
      include: { events: { orderBy: { createdAt: 'asc' } } },
    });
    expect(failureTasks).toHaveLength(1);
    expect(failureTasks[0]).toMatchObject({
      status: 'open',
      controlVersion: 1,
      sourceType: 'email',
      sourceId: row.latestMessageId,
      processKey: 'procurement_supplier_response',
      assigneeId: actor.id,
      responsibleRoleCode: actor.roles[0],
    });
    expect(failureTasks[0]!.events).toHaveLength(2);
    expect(failureTasks[0]!.events[0]).toMatchObject({ eventType: 'created' });
    expect(failureTasks[0]!.events[1]).toMatchObject({ eventType: 'updated' });
    const failedOperation =
      await prisma.procSupplierResponseOperation.findFirstOrThrow({
        where: { tenantId, kind: 'parse', subjectId: row.threadId },
      });
    expect(failedOperation.status).toBe('completed');
    expect(failedOperation.leaseUntil).toBeNull();
    expect(failedOperation.responseJson).toMatchObject({
      parseStatus: 'failed',
    });

    const failedReplay = await service.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      actor,
      'failed-old-key',
    );
    expect(failedReplay).toEqual(failed);
    await expect(
      prisma.task.count({
        where: { tenantId, sourceType: 'email', sourceId: row.latestMessageId },
      }),
    ).resolves.toBe(1);
    await expect(
      prisma.taskEvent.count({
        where: { tenantId, taskId: failureTasks[0]!.id },
      }),
    ).resolves.toBe(2);
    await prisma.task.update({
      where: { id: failureTasks[0]!.id },
      data: {
        status: 'waiting',
        waitingPartyType: 'system',
        waitingPartyName: 'Supplier parser',
        waitingReason: 'Deliberate retry requested',
      },
    });

    const retried = await service.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      actor,
      'retry-new-key',
    );
    const oldKeyAfterSuccess = await service.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      actor,
      'failed-old-key',
    );

    expect(oldKeyAfterSuccess).toEqual(failed);
    expect(retried).toMatchObject({ parseStatus: 'parsed' });
    expect(retried.id).toBe(failed.id);
    expect(parseEvidence).toHaveBeenCalledTimes(2);
    const resolvedTask = await prisma.task.findUniqueOrThrow({
      where: { id: failureTasks[0]!.id },
      include: { events: { orderBy: { createdAt: 'asc' } } },
    });
    expect(resolvedTask.status).toBe('in_progress');
    expect(resolvedTask.completedAt).toBeNull();
    expect(resolvedTask.waitingPartyType).toBeNull();
    expect(resolvedTask.waitingPartyName).toBeNull();
    expect(resolvedTask.waitingReason).toBeNull();
    expect(resolvedTask.events).toHaveLength(3);
    expect(resolvedTask.events[2]!.eventType).toBe('status_changed');
    expect(resolvedTask.events[2]!.detailJson).toMatchObject({
      previousStatus: 'waiting',
      status: 'in_progress',
      transition: 'supplier_offer_parsed',
    });
    expect(
      resolvedTask.events.some((event) => {
        const detail = jsonRecord(event.detailJson);
        return detail.previousStatus === 'waiting' && detail.status === 'done';
      }),
    ).toBe(false);
    const statusAudits = await prisma.authAuditEvent.findMany({
      where: {
        tenantId,
        actorUserId: actor.id,
        action: 'task.status_changed',
        entityType: 'Task',
        entityId: resolvedTask.id,
      },
    });
    expect(statusAudits).toHaveLength(1);
    const resumedAudit = statusAudits.find(
      (event) => jsonRecord(event.detailJson).previousStatus === 'waiting',
    );
    expect(resumedAudit).toMatchObject({
      tenantId,
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'task.status_changed',
      entityType: 'Task',
      entityId: resolvedTask.id,
      entityLabel: resolvedTask.taskNo,
    });
    expect(jsonRecord(resumedAudit?.detailJson)).toEqual({
      previousStatus: 'waiting',
      status: 'in_progress',
      transition: 'supplier_offer_parsed',
    });
    const operations = await prisma.procSupplierResponseOperation.findMany({
      where: { tenantId, kind: 'parse', subjectId: row.threadId },
    });
    expect(operations).toHaveLength(2);
    expect(
      operations.every(
        (operation) =>
          operation.status === 'completed' && operation.leaseUntil === null,
      ),
    ).toBe(true);
  });

  it('rolls parse failure finalization back when the controlled task cannot be persisted', async () => {
    const row = await fixture();
    const parseEvidence = jest
      .fn<
        Promise<SupplierOfferParseEvidenceResult>,
        [SupplierOfferParseEvidenceInput]
      >()
      .mockRejectedValueOnce(new Error('provider unavailable'));
    const failingTasks = {
      ensureCaptureTask: jest
        .fn()
        .mockRejectedValue(new Error('task unavailable')),
    };
    const { service } = workflow(
      parseEvidence,
      audit,
      jest.fn().mockResolvedValue(undefined),
      failingTasks,
    );

    await expect(
      service.createParse(
        row.threadId,
        { inquiryId: row.inquiryId },
        actor,
        'parse-task-rollback',
      ),
    ).rejects.toThrow('task unavailable');

    const response = await prisma.procSupplierResponse.findFirstOrThrow({
      where: { tenantId, sourceThreadId: row.threadId },
    });
    expect(response).toMatchObject({
      parseStatus: 'pending',
      parseFailure: null,
    });
    const operation =
      await prisma.procSupplierResponseOperation.findFirstOrThrow({
        where: { tenantId, kind: 'parse', subjectId: row.threadId },
      });
    expect(operation.status).toBe('running');
    expect(operation.leaseUntil).toBeInstanceOf(Date);
    await expect(
      prisma.task.count({
        where: { tenantId, sourceType: 'email', sourceId: row.latestMessageId },
      }),
    ).resolves.toBe(0);
    await expect(
      prisma.procSupplierResponseRevision.count({
        where: { tenantId, responseId: response.id },
      }),
    ).resolves.toBe(0);
    expect(failingTasks.ensureCaptureTask).toHaveBeenCalledTimes(1);
  });

  it('rolls task-audit failure back with the waiting task, handoff and parse finalization', async () => {
    const row = await fixture();
    const parseEvidence = jest
      .fn<
        Promise<SupplierOfferParseEvidenceResult>,
        [SupplierOfferParseEvidenceInput]
      >()
      .mockRejectedValueOnce(new Error('provider unavailable'))
      .mockResolvedValueOnce(parsedResult());
    const { service } = workflow(parseEvidence);
    const failed = await service.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      actor,
      'task-audit-failure-initial',
    );
    const failureTask = await prisma.task.findFirstOrThrow({
      where: { tenantId, sourceType: 'email', sourceId: row.latestMessageId },
    });
    await prisma.task.update({
      where: { id: failureTask.id },
      data: {
        status: 'waiting',
        waitingPartyType: 'system',
        waitingPartyName: 'Supplier parser',
        waitingReason: 'Retry awaits durable audit',
      },
    });
    const handoff = await prisma.handoff.create({
      data: {
        tenantId,
        entityType: 'task',
        entityId: failureTask.id,
        entityLabel: failureTask.taskNo,
        fromUserId: actor.id,
        fromUserName: actor.displayName,
        fromRoleCode: actor.roles[0],
        toUserId: recoveringActor.id,
        toUserName: recoveringActor.displayName,
        toRoleCode: recoveringActor.roles[0],
        controlledTaskId: failureTask.id,
        pendingKey: `task-audit-${failureTask.id}`,
        status: 'pending',
      },
    });
    const warmAuditBefore = await audit.listEvents(200);
    const warmTaskAuditBefore = await audit.listEntityEvents(
      'Task',
      failureTask.id,
    );
    expect(warmTaskAuditBefore).toEqual([]);
    let durableAuditCalls = 0;
    const failingTaskAudit = {
      recordEventDurably: jest.fn(
        async (...args: Parameters<AuditService['recordEventDurably']>) => {
          durableAuditCalls += 1;
          const event = await audit.recordEventDurably(...args);
          if (durableAuditCalls === 1) {
            throw new Error('task durable audit unavailable');
          }
          return event;
        },
      ),
    };
    const cancelPendingForEntity = jest.fn().mockResolvedValue(undefined);
    const failingTasks = new TasksService(
      prisma,
      tenantContext as never,
      failingTaskAudit as never,
      { cancelPendingForEntity } as never,
    );
    const { service: failingService } = workflow(
      parseEvidence,
      audit,
      jest.fn().mockResolvedValue(undefined),
      failingTasks,
    );

    await expect(
      failingService.createParse(
        row.threadId,
        { inquiryId: row.inquiryId },
        actor,
        'task-audit-failure-retry',
      ),
    ).rejects.toThrow('task durable audit unavailable');

    const [
      response,
      taskAfter,
      handoffAfter,
      revisionCount,
      operations,
      audits,
    ] = await Promise.all([
      prisma.procSupplierResponse.findUniqueOrThrow({
        where: { id: failed.id },
      }),
      prisma.task.findUniqueOrThrow({
        where: { id: failureTask.id },
        include: { events: true },
      }),
      prisma.handoff.findUniqueOrThrow({ where: { id: handoff.id } }),
      prisma.procSupplierResponseRevision.count({
        where: { tenantId, responseId: failed.id },
      }),
      prisma.procSupplierResponseOperation.findMany({
        where: { tenantId, kind: 'parse', subjectId: row.threadId },
      }),
      prisma.authAuditEvent.count({
        where: {
          tenantId,
          entityType: 'Task',
          entityId: failureTask.id,
          action: 'task.status_changed',
        },
      }),
    ]);
    expect(response).toMatchObject({
      parseStatus: 'pending',
      parseFailure: null,
    });
    expect(taskAfter).toMatchObject({
      status: 'waiting',
      completedAt: null,
      waitingPartyType: 'system',
      waitingPartyName: 'Supplier parser',
      waitingReason: 'Retry awaits durable audit',
    });
    expect(taskAfter.events).toHaveLength(2);
    expect(handoffAfter.status).toBe('pending');
    expect(revisionCount).toBe(0);
    expect(audits).toBe(0);
    expect(operations).toHaveLength(2);
    expect(
      operations.filter((operation) => operation.status === 'completed'),
    ).toHaveLength(1);
    const running = operations.filter(
      (operation) => operation.status === 'running',
    );
    expect(running).toHaveLength(1);
    expect(running[0]!.leaseUntil).toBeInstanceOf(Date);
    expect(failingTaskAudit.recordEventDurably).toHaveBeenCalledTimes(1);
    expect(cancelPendingForEntity).not.toHaveBeenCalled();
    await expect(audit.listEvents(200)).resolves.toEqual(warmAuditBefore);
    await expect(
      audit.listEntityEvents('Task', failureTask.id),
    ).resolves.toEqual(warmTaskAuditBefore);
  });

  it('lets a second authorized purchaser recover the first purchaser task while denying cross-tenant retry', async () => {
    const row = await fixture();
    const parseEvidence = jest
      .fn<
        Promise<SupplierOfferParseEvidenceResult>,
        [SupplierOfferParseEvidenceInput]
      >()
      .mockRejectedValueOnce(new Error('provider unavailable'))
      .mockResolvedValueOnce(parsedResult());
    const { service } = workflow(parseEvidence);
    const failed = await service.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      actor,
      'cross-user-initial-failure',
    );
    const failureTask = await prisma.task.findFirstOrThrow({
      where: { tenantId, sourceType: 'email', sourceId: row.latestMessageId },
    });
    await prisma.task.update({
      where: { id: failureTask.id },
      data: {
        status: 'waiting',
        waitingPartyType: 'system',
        waitingPartyName: 'Supplier parser',
        waitingReason: 'Authorized purchaser retry',
      },
    });
    const warmAuditBefore = await audit.listEvents(200);
    await expect(
      audit.listEntityEvents('Task', failureTask.id),
    ).resolves.toEqual([]);
    const crossTenantActor: AuthUser = {
      ...recoveringActor,
      id: randomUUID(),
      tenantId: randomUUID(),
      login: 'outside-tenant@example.test',
    };
    await expect(
      service.createParse(
        row.threadId,
        { inquiryId: row.inquiryId },
        crossTenantActor,
        'cross-tenant-retry-denied',
      ),
    ).rejects.toThrow('Resource not found');
    expect(parseEvidence).toHaveBeenCalledTimes(1);

    const recovered = await service.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      recoveringActor,
      'cross-user-authorized-retry',
    );
    expect(recovered).toMatchObject({
      id: failed.id,
      parseStatus: 'parsed',
      parseFailure: null,
    });
    expect(parseEvidence).toHaveBeenCalledTimes(2);
    const warmAuditAfter = await audit.listEvents(200);
    const warmTaskAudits = await audit.listEntityEvents('Task', failureTask.id);
    expect(warmAuditAfter).toHaveLength(warmAuditBefore.length + 1);
    expect(warmTaskAudits).toHaveLength(1);
    expect(
      warmTaskAudits.every(
        (event) =>
          event.action === 'task.status_changed' &&
          event.entityType === 'Task' &&
          event.entityId === failureTask.id &&
          event.actorUserId === recoveringActor.id &&
          event.actorLogin === recoveringActor.login,
      ),
    ).toBe(true);
    expect(warmTaskAudits.map((event) => event.detail)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          previousStatus: 'waiting',
          status: 'in_progress',
          transition: 'supplier_offer_parsed',
        }),
      ]),
    );
    const [taskAfter, taskCount, responseCount, revisions, audits, operations] =
      await Promise.all([
        prisma.task.findUniqueOrThrow({
          where: { id: failureTask.id },
          include: { events: { orderBy: { createdAt: 'asc' } } },
        }),
        prisma.task.count({
          where: {
            tenantId,
            sourceType: 'email',
            sourceId: row.latestMessageId,
          },
        }),
        prisma.procSupplierResponse.count({
          where: { tenantId, sourceThreadId: row.threadId },
        }),
        prisma.procSupplierResponseRevision.findMany({
          where: { tenantId, responseId: failed.id },
        }),
        prisma.authAuditEvent.findMany({
          where: {
            tenantId,
            entityType: 'Task',
            entityId: failureTask.id,
            action: 'task.status_changed',
          },
        }),
        prisma.procSupplierResponseOperation.findMany({
          where: { tenantId, kind: 'parse', subjectId: row.threadId },
        }),
      ]);
    expect(taskAfter.status).toBe('in_progress');
    expect(taskAfter.assigneeId).toBe(actor.id);
    expect(taskAfter.events).toHaveLength(3);
    expect(
      taskAfter.events
        .slice(2)
        .every((event) => event.actorId === recoveringActor.id),
    ).toBe(true);
    expect({ taskCount, responseCount }).toEqual({
      taskCount: 1,
      responseCount: 1,
    });
    expect(revisions).toHaveLength(1);
    expect(revisions[0]!.createdByUserId).toBe(recoveringActor.id);
    expect(audits).toHaveLength(1);
    expect(
      audits.every(
        (event) =>
          event.actorUserId === recoveringActor.id &&
          event.actorLogin === recoveringActor.login,
      ),
    ).toBe(true);
    expect(operations).toHaveLength(2);
    expect(
      operations.every(
        (operation) =>
          operation.status === 'completed' && operation.leaseUntil === null,
      ),
    ).toBe(true);
  });

  it('keeps provider success pending and recoverable when post-parse finalization fails', async () => {
    const row = await fixture();
    const parseEvidence = jest.fn(
      (): Promise<SupplierOfferParseEvidenceResult> =>
        Promise.resolve(parsedResult()),
    );
    const failingTasks = {
      transitionControlledSourceTask: jest
        .fn()
        .mockRejectedValue(new Error('post-parse finalizer unavailable')),
    };
    const { service: failingService } = workflow(
      parseEvidence,
      audit,
      jest.fn().mockResolvedValue(undefined),
      failingTasks,
    );
    const warmAuditBefore = await audit.listEvents(200);

    await expect(
      failingService.createParse(
        row.threadId,
        { inquiryId: row.inquiryId },
        actor,
        'post-parse-finalizer-failure',
      ),
    ).rejects.toThrow('post-parse finalizer unavailable');

    const pending = await prisma.procSupplierResponse.findFirstOrThrow({
      where: { tenantId, sourceThreadId: row.threadId },
    });
    expect(pending).toMatchObject({
      parseStatus: 'pending',
      parseFailure: null,
    });
    await expect(
      prisma.procSupplierResponseRevision.count({
        where: { tenantId, responseId: pending.id },
      }),
    ).resolves.toBe(0);
    await expect(
      prisma.task.count({
        where: { tenantId, sourceType: 'email', sourceId: row.latestMessageId },
      }),
    ).resolves.toBe(0);
    const abandonedOperation =
      await prisma.procSupplierResponseOperation.findFirstOrThrow({
        where: {
          tenantId,
          kind: 'parse',
          subjectId: row.threadId,
          status: 'running',
        },
      });
    expect(abandonedOperation.leaseUntil).toBeInstanceOf(Date);
    expect(failingTasks.transitionControlledSourceTask).toHaveBeenCalledTimes(
      1,
    );
    await expect(audit.listEvents(200)).resolves.toEqual(warmAuditBefore);

    const { service: recoveryService } = workflow(parseEvidence);
    const recovered = await recoveryService.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      actor,
      'post-parse-finalizer-failure',
    );
    expect(recovered).toMatchObject({
      id: pending.id,
      parseStatus: 'parsed',
      parseFailure: null,
    });
    expect(parseEvidence).toHaveBeenCalledTimes(1);
    await expect(
      prisma.procSupplierResponseRevision.count({
        where: { tenantId, responseId: pending.id },
      }),
    ).resolves.toBe(1);
    await expect(
      prisma.task.count({
        where: { tenantId, sourceType: 'email', sourceId: row.latestMessageId },
      }),
    ).resolves.toBe(0);
    const operations = await prisma.procSupplierResponseOperation.findMany({
      where: { tenantId, kind: 'parse', subjectId: row.threadId },
    });
    expect(operations).toHaveLength(1);
    expect(
      operations.every(
        (operation) =>
          operation.status === 'completed' && operation.leaseUntil === null,
      ),
    ).toBe(true);
  });

  it('turns a drifted provider checkpoint into one visible stale recovery path before a new-key parse', async () => {
    const row = await fixture();
    const parseEvidence = jest.fn(
      (): Promise<SupplierOfferParseEvidenceResult> =>
        Promise.resolve(parsedResult()),
    );
    const failingTasks = {
      transitionControlledSourceTask: jest
        .fn()
        .mockRejectedValueOnce(new Error('post-parse finalizer unavailable')),
    };
    const { service: failingService } = workflow(
      parseEvidence,
      audit,
      jest.fn().mockResolvedValue(undefined),
      failingTasks,
    );

    await expect(
      failingService.createParse(
        row.threadId,
        { inquiryId: row.inquiryId },
        actor,
        'checkpoint-drift-recovery',
      ),
    ).rejects.toThrow('post-parse finalizer unavailable');
    const response = await prisma.procSupplierResponse.findFirstOrThrow({
      where: { tenantId, sourceThreadId: row.threadId },
    });
    const checkpointed =
      await prisma.procSupplierResponseOperation.findFirstOrThrow({
        where: {
          tenantId,
          responseId: response.id,
          kind: 'parse',
          status: 'running',
        },
      });
    expect(checkpointed.providerResultJson).not.toBeNull();
    expect(checkpointed.providerResultHash).toMatch(/^[a-f0-9]{64}$/);
    await prisma.procSupplierInquiry.update({
      where: { id: row.inquiryId },
      data: { inquiryNo: `INQ-DRIFT-${randomUUID()}` },
    });

    const { service: staleRecoveryService } = workflow(parseEvidence);
    const stale = await staleRecoveryService.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      actor,
      'checkpoint-drift-recovery',
    );
    expect(stale).toMatchObject({
      id: response.id,
      parseStatus: 'failed',
      parseFailure: expect.stringContaining('SUPPLIER_PARSE_EVIDENCE_CHANGED'),
      latestRevision: null,
    });
    expect(parseEvidence).toHaveBeenCalledTimes(1);
    await expect(
      prisma.procSupplierResponseRevision.count({
        where: { tenantId, responseId: response.id },
      }),
    ).resolves.toBe(0);
    await expect(
      prisma.task.count({
        where: { tenantId, sourceType: 'email', sourceId: row.latestMessageId },
      }),
    ).resolves.toBe(1);
    await expect(
      prisma.procSupplierResponseOperation.findUniqueOrThrow({
        where: { id: checkpointed.id },
      }),
    ).resolves.toMatchObject({
      status: 'stale',
      leaseToken: null,
      leaseUntil: null,
      providerResultJson: checkpointed.providerResultJson,
      providerResultHash: checkpointed.providerResultHash,
    });

    const recovered = await staleRecoveryService.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      actor,
      'checkpoint-drift-recovery-new-key',
    );
    expect(recovered).toMatchObject({
      id: response.id,
      parseStatus: 'parsed',
      parseFailure: null,
      latestRevision: { version: 1 },
    });
    expect(parseEvidence).toHaveBeenCalledTimes(2);
    const operations = await prisma.procSupplierResponseOperation.findMany({
      where: { tenantId, responseId: response.id, kind: 'parse' },
      orderBy: { createdAt: 'asc' },
    });
    expect(operations.map((operation) => operation.status)).toEqual([
      'stale',
      'completed',
    ]);
  });

  it('serializes different-key corrections into one revision and one structured stale conflict', async () => {
    const row = await fixture();
    const parseEvidence = jest.fn(
      (
        input: SupplierOfferParseEvidenceInput,
      ): Promise<SupplierOfferParseEvidenceResult> => {
        expect(input.inquiry.lines).toHaveLength(1);
        return Promise.resolve(parsedResult());
      },
    );
    const { service } = workflow(parseEvidence);
    const parsed = await service.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      actor,
      'parse-before-correction-race',
    );
    const sourceRevision = parsed.latestRevision!;

    const results = await Promise.allSettled([
      service.correctRevision(
        sourceRevision.id,
        correction(row),
        actor,
        'correction-race-a',
      ),
      service.correctRevision(
        sourceRevision.id,
        correction(row),
        actor,
        'correction-race-b',
      ),
    ]);
    const fulfilled = results.find((result) => result.status === 'fulfilled');
    const rejected = results.find((result) => result.status === 'rejected');
    expect(fulfilled).toBeDefined();
    expect(rejected).toBeDefined();
    if (!fulfilled || fulfilled.status !== 'fulfilled') {
      throw new Error('Expected one successful correction');
    }
    if (!rejected || rejected.status !== 'rejected') {
      throw new Error('Expected one rejected stale correction');
    }
    expect(rejected.reason).toBeInstanceOf(ConflictException);
    const conflict = rejected.reason as ConflictException;
    expect(conflict.getStatus()).toBe(409);
    expect(conflict.getResponse()).toEqual(
      expect.objectContaining({
        code: 'STALE_SUPPLIER_OFFER_REVISION',
        latestRevisionId: fulfilled.value.id,
        latestVersion: 2,
      }),
    );
    await expect(
      prisma.procSupplierResponseRevision.count({
        where: { tenantId, responseId: sourceRevision.responseId },
      }),
    ).resolves.toBe(2);
    await expect(
      prisma.authAuditEvent.count({
        where: {
          tenantId,
          action: 'procurement.supplier_offer_revision_corrected',
          entityId: fulfilled.value.id,
        },
      }),
    ).resolves.toBe(1);
  });

  it('replays a repeated different-key review into one canonical offer, audit and FX snapshot', async () => {
    const row = await fixture();
    const parseEvidence = jest.fn(
      (
        input: SupplierOfferParseEvidenceInput,
      ): Promise<SupplierOfferParseEvidenceResult> => {
        expect(input.inquiry.lines).toHaveLength(1);
        return Promise.resolve(parsedResult());
      },
    );
    const { service, reloadFromDb } = workflow(parseEvidence);
    const messageTask = await tasks.ensureCaptureTask({
      captureId: randomUUID(),
      durableSourceId: row.latestMessageId,
      sourceType: 'email',
      sourceLabel: row.subject,
      title: 'Review supplier response',
      nextAction: 'Extract the supplier offer',
      responsibleRoleCode: actor.roles[0],
      assigneeId: actor.id,
      processKey: 'inbox',
      actorType: 'human',
      actorId: actor.id,
      actorName: actor.displayName,
      actorRoleCode: actor.roles[0],
    });
    const parsed = await service.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      actor,
      'parse-before-review',
    );
    await expect(
      prisma.task.findUniqueOrThrow({ where: { id: messageTask.id } }),
    ).resolves.toMatchObject({
      id: messageTask.id,
      sourceId: row.latestMessageId,
      status: 'in_progress',
      completedAt: null,
    });

    const reviewed = await service.reviewRevision(
      parsed.latestRevision!.id,
      actor,
      'review-canonical-offer',
    );
    const repeated = await service.reviewRevision(
      parsed.latestRevision!.id,
      actor,
      'review-canonical-offer-different-key',
    );
    expect(repeated).toEqual(reviewed);
    await expect(
      prisma.task.findUniqueOrThrow({ where: { id: messageTask.id } }),
    ).resolves.toMatchObject({
      id: messageTask.id,
      sourceId: row.latestMessageId,
      status: 'done',
    });
    await expect(
      prisma.task.count({
        where: {
          tenantId,
          sourceType: 'email',
          sourceId: row.latestMessageId,
        },
      }),
    ).resolves.toBe(1);

    const offer = await prisma.procSupplierOffer.findUniqueOrThrow({
      where: { id: reviewed.offer.id },
      include: { offerLines: true },
    });
    expect(offer).toMatchObject({
      status: 'reviewed',
      supplierInquiryId: row.inquiryId,
      reviewedRevisionId: parsed.latestRevision!.id,
      reviewedByUserId: actor.id,
      currencyCode: 'USD',
      totalAmount: '50',
    });
    expect(offer.offerLines).toHaveLength(1);
    expect(offer.offerLines[0]).toMatchObject({
      demandItemId: row.demandItemId,
      sourceRevisionLineId: parsed.latestRevision!.lines[0]!.id,
      currency: 'USD',
      supplierProductCode: 'SUP-U14-1',
      uom: 'pcs',
    });
    expect(offer.offerLines[0]!.unitPrice.toString()).toBe('10');
    expect(offer.offerLines[0]!.unitPriceBase?.toString()).toBe('35');
    const matrix = await comparison.getComparison(row.demandGroupId);
    expect(matrix.suppliers).toEqual([
      expect.objectContaining({ offerId: offer.id, status: 'reviewed' }),
    ]);
    expect(matrix.cells).toEqual([
      expect.objectContaining({
        offerId: offer.id,
        demandItemId: row.demandItemId,
        currency: 'USD',
        unitPrice: 10,
        unitPriceBase: 35,
      }),
    ]);
    await expect(
      prisma.authAuditEvent.count({
        where: {
          tenantId,
          action: 'procurement.supplier_offer_reviewed',
          entityId: offer.id,
        },
      }),
    ).resolves.toBe(1);
    await expect(
      prisma.procSupplierOffer.count({
        where: {
          tenantId,
          reviewedRevisionId: parsed.latestRevision!.id,
        },
      }),
    ).resolves.toBe(1);
    const reviewOperations =
      await prisma.procSupplierResponseOperation.findMany({
        where: {
          tenantId,
          kind: 'review',
          subjectId: parsed.latestRevision!.id,
        },
      });
    expect(reviewOperations).toHaveLength(2);
    expect(
      reviewOperations.every(
        (operation) =>
          operation.status === 'completed' && operation.responseJson !== null,
      ),
    ).toBe(true);
    expect(reloadFromDb).toHaveBeenCalledTimes(2);
  });

  it('rejects review when both header and quoted-line lead time are unknown', async () => {
    const row = await fixture();
    const parseEvidence = jest.fn(
      (
        input: SupplierOfferParseEvidenceInput,
      ): Promise<SupplierOfferParseEvidenceResult> => {
        expect(input.inquiry.lines).toHaveLength(1);
        return Promise.resolve(parsedResult(1, 10, null));
      },
    );
    const { service, reloadFromDb } = workflow(parseEvidence);
    const parsed = await service.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      actor,
      'parse-unknown-lead-time',
    );

    let rejected: unknown;
    try {
      await service.reviewRevision(
        parsed.latestRevision!.id,
        actor,
        'review-unknown-lead-time',
      );
    } catch (error) {
      rejected = error;
    }
    expect(rejected).toBeInstanceOf(ConflictException);
    expect((rejected as ConflictException).getStatus()).toBe(409);
    expect((rejected as ConflictException).getResponse()).toEqual(
      expect.objectContaining({ code: 'SUPPLIER_OFFER_LEAD_TIME_REQUIRED' }),
    );
    await expect(
      prisma.procSupplierOffer.count({
        where: { tenantId, supplierInquiryId: row.inquiryId },
      }),
    ).resolves.toBe(0);
    await expect(
      prisma.procSupplierResponseOperation.count({
        where: {
          tenantId,
          kind: 'review',
          subjectId: parsed.latestRevision!.id,
        },
      }),
    ).resolves.toBe(0);
    await expect(
      prisma.authAuditEvent.count({
        where: {
          tenantId,
          action: 'procurement.supplier_offer_reviewed',
          detailJson: { path: ['supplierInquiryId'], equals: row.inquiryId },
        },
      }),
    ).resolves.toBe(0);
    const revision =
      await prisma.procSupplierResponseRevision.findUniqueOrThrow({
        where: { id: parsed.latestRevision!.id },
        include: { lines: true },
      });
    expect(revision.leadTimeDays).toBeNull();
    expect(revision.lines[0]!.leadTimeDays).toBeNull();
    expect(revision.status).toBe('draft');
    expect(reloadFromDb).not.toHaveBeenCalled();
  });

  it('rolls back offer, lines, revision state, inquiry state and audit when durable audit fails', async () => {
    const row = await fixture();
    const parseEvidence = jest.fn(
      (
        input: SupplierOfferParseEvidenceInput,
      ): Promise<SupplierOfferParseEvidenceResult> => {
        expect(input.inquiry.lines).toHaveLength(1);
        return Promise.resolve(parsedResult());
      },
    );
    const { service } = workflow(parseEvidence);
    const parsed = await service.createParse(
      row.threadId,
      { inquiryId: row.inquiryId },
      actor,
      'parse-before-audit-failure',
    );
    const failingAudit = {
      recordEventDurably: jest.fn(
        async (...args: Parameters<AuditService['recordEventDurably']>) => {
          await audit.recordEventDurably(...args);
          throw new Error('durable audit unavailable');
        },
      ),
      rememberEvent: jest.fn(),
    };
    const { service: failingService, reloadFromDb } = workflow(
      parseEvidence,
      failingAudit,
    );

    await expect(
      failingService.reviewRevision(
        parsed.latestRevision!.id,
        actor,
        'review-audit-failure',
      ),
    ).rejects.toThrow('durable audit unavailable');

    const [revision, inquiry, offers, offerLines, operations, auditEvents] =
      await Promise.all([
        prisma.procSupplierResponseRevision.findUniqueOrThrow({
          where: { id: parsed.latestRevision!.id },
        }),
        prisma.procSupplierInquiry.findUniqueOrThrow({
          where: { id: row.inquiryId },
        }),
        prisma.procSupplierOffer.count({
          where: { tenantId, supplierInquiryId: row.inquiryId },
        }),
        prisma.procSupplierOfferLine.count({
          where: { offer: { tenantId, supplierInquiryId: row.inquiryId } },
        }),
        prisma.procSupplierResponseOperation.count({
          where: {
            tenantId,
            kind: 'review',
            subjectId: parsed.latestRevision!.id,
          },
        }),
        prisma.authAuditEvent.count({
          where: {
            tenantId,
            action: 'procurement.supplier_offer_reviewed',
            detailJson: { path: ['supplierInquiryId'], equals: row.inquiryId },
          },
        }),
      ]);
    expect(revision.status).toBe('draft');
    expect(inquiry.status).toBe('draft');
    expect({ offers, offerLines, operations, auditEvents }).toEqual({
      offers: 0,
      offerLines: 0,
      operations: 0,
      auditEvents: 0,
    });
    expect(failingAudit.recordEventDurably).toHaveBeenCalledTimes(1);
    expect(failingAudit.rememberEvent).not.toHaveBeenCalled();
    expect(reloadFromDb).not.toHaveBeenCalled();
  });
});
