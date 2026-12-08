import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AttachmentsService } from '../attachments/attachments.service';
import type { AuthUser } from '../auth/auth.types';
import { CompaniesService } from '../companies/companies.service';
import { PrismaService } from '../database/prisma.service';
import { assertUploadBytesSafe } from '../common/upload-byte-safety';
import {
  assertFileTypeAllowed,
  ATTACHMENTS_ANY_POLICY,
} from '../common/upload-safety';
import { ExternalIntakeService } from '../external-intake/external-intake.service';
import type {
  ExternalIntakePreview,
  IntakeApplyRequest,
  IntakeCanonicalEntity,
  IntakeJsonObject,
  IntakeMultipartSource,
  IntakeReconciliation,
  IntakeReceiptEntry,
  IntakeSourceDescriptor,
} from '../external-intake/external-intake.types';
import {
  assertIntakeIdentifier,
  intakeHash,
  jsonObject,
  normalizeSourceDescriptors,
} from '../external-intake/external-intake.validation';
import {
  parseSourceReference,
  normalizeSourceReference,
  sourceReferenceNormalizationCandidates,
} from './sales-order-source-reference';
import { normalizeSalesOrderSourceIssuedAt } from './sales-order-source-date';
import { normalizePromisedDate } from './sales-order-promise';
import { CUSTOMER_PO_CONFIRMED_APPROVAL_REASON, CUSTOMER_PO_UNCONFIRMED_APPROVAL_REASON } from './customer-po-import-reasons';
import {
  directOrderRequestHash,
  directOrderLegacyRequestHash,
} from './sales-order-direct-operation';
import type { CreateDirectSalesOrderInput } from './sales-orders.types';
import { SalesOrdersService } from './sales-orders.service';
import type {
  CustomerPoImportInput,
  CustomerPoImportPreview,
} from './customer-po-import.types';
import { quotationNumbers, SalesOrderDocumentaryLinksService } from './sales-order-documentary-links.service';

const IMPORT_SOURCE_NOTES =
  'Original customer-issued purchase order. Delivery promise requires separate confirmation.';
const CONFIRMED_IMPORT_SOURCE_NOTES =
  'Original customer-issued purchase order. Delivery promise confirmed from the reviewed source.';
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Db = PrismaService | Prisma.TransactionClient;
class DocumentaryLinkReviewChanged extends Error {}
interface NormalizedInput extends CustomerPoImportInput {
  buyerReviewed?: true;
  normalizedReference: string;
  sourceDocumentHash: string;
  literalSource: IntakeJsonObject;
}

@Injectable()
export class CustomerPoImportService {
  constructor(
    private readonly salesOrdersService: SalesOrdersService,
    private readonly prismaService: PrismaService,
    private readonly attachmentsService: AttachmentsService,
    private readonly intake: ExternalIntakeService,
    @Optional() private readonly documentaryLinks?: SalesOrderDocumentaryLinksService,
  ) {}

  async preview(
    raw: CustomerPoImportInput,
    actor: AuthUser,
  ): Promise<CustomerPoImportPreview> {
    const input = normalizeInput(raw);
    const reconciliation = await this.reconcile(
      input,
      actor,
      this.prismaService,
    );
    const documentaryCandidates = await this.documentaryLinks?.suggest(
      actor, input.customerCompanyId || null, input.lines, input.documentaryQuoteReferences ?? [],
    ) ?? [];
    if (input.documentaryLink && !documentaryCandidates.some(candidate =>
      candidate.eligible && candidate.rfqId === input.documentaryLink?.rfqId
      && candidate.quotationId === input.documentaryLink?.quotationId)) {
      throw new ConflictException('The documentary link is no longer available. Review the current suggestions.');
    }
    if (input.documentaryLink) this.documentaryLinks?.authorizeSelection(actor, input.documentaryLink.quotationId);
    if (documentaryCandidates.length) reconciliation.details.documentaryCandidates = jsonObject(
      { options: documentaryCandidates }, 'documentary order link candidates',
    ).options!;
    const saved = await this.intake.createPreview('customer_po', actor, {
      input: jsonObject(input, 'customer PO'),
      reconciliation,
      files: input.files,
    });
    return this.previewView(saved, actor);
  }

  async lookup(
    previewId: string,
    actor: AuthUser,
  ): Promise<CustomerPoImportPreview> {
    const saved = await this.intake.lookup('customer_po', actor, previewId);
    if (saved.input.customerCompanyId) await this.resolveCustomer(
      String(saved.input.customerCompanyId),
      actor,
      this.prismaService,
      true,
    );
    for (const entity of saved.canonicalEntities) {
      const order = await this.prismaService.salesOrder.findFirst({
        where: {
          id: entity.entityId,
          tenantId: actor.tenantId,
          ...(saved.input.customerCompanyId ? { companyId: String(saved.input.customerCompanyId) } : {}),
        },
        select: { id: true, companyId: true },
      });
      if (!order) throw new NotFoundException('Canonical customer order not found');
      if (order.companyId && !saved.input.customerCompanyId)
        await this.resolveCustomer(order.companyId, actor, this.prismaService, true);
    }
    return this.previewView(saved, actor);
  }

  async apply(
    request: IntakeApplyRequest,
    sources: IntakeMultipartSource[],
    actor: AuthUser,
  ) {
    if (
      !request ||
      Object.keys(request).some(
        (key) =>
          ![
            'previewId',
            'previewHash',
            'operationKey',
            'acknowledgedLineIds',
          ].includes(key),
      )
    ) {
      throw new BadRequestException(
        'Apply accepts only reviewed preview, acknowledgements and operation key',
      );
    }
    // Admission precedes ledger claim as well as all domain/storage side effects.
    for (const { file } of sources ?? []) {
      assertFileTypeAllowed(file, ATTACHMENTS_ANY_POLICY);
      await assertUploadBytesSafe(file, 25 * 1024 * 1024);
    }
    const started = await this.intake.beginApply(
      'customer_po',
      actor,
      request,
      sources,
      (preview) => this.revalidate(preview, actor, this.prismaService),
    );
    if (started.status === 'applied') {
      const completed = await this.lookup(request.previewId, actor);
      if (!completed.receipt) throw new ConflictException('Customer PO receipt changed; refresh the reviewed import');
      return completed.receipt;
    }
    const { preview, lease } = started;
    const input = preview.input as unknown as NormalizedInput;
    this.attachmentsService.assertCustomerPoSourceStorageReady();
    const customer = await this.reviewedCustomer(input, actor, this.prismaService);
    await this.intake.renewLease(lease);
    const created = await this.salesOrdersService.createCustomerPoImportDraft(
      orderInput(input, customer, actor),
      actor,
      `customer-po:${identityHash(actor.tenantId, customer.id ?? buyerKey(input), input.normalizedReference)}`,
      (tx) => this.revalidate(preview, actor, tx),
      async (tx, salesOrderId) => {
        await this.intake.checkpointCanonical(
          lease,
          [
            {
              slot: 'order',
              entityType: 'sales_order',
              entityId: salesOrderId,
              externalReference: input.sourceReference,
            },
          ],
          tx,
        );
      },
    );
    const canonical: IntakeCanonicalEntity = {
      slot: 'order',
      entityType: 'sales_order',
      entityId: created.order.id,
      externalReference: input.sourceReference,
    };
    const ready: Array<{ fileId: string; attachmentId: string }> = [];
    const confirmed = Boolean(activePromisedDate(input));
    const sourceNotes = confirmed ? CONFIRMED_IMPORT_SOURCE_NOTES : IMPORT_SOURCE_NOTES;
    try {
      for (const descriptor of preview.files) {
        await this.intake.renewLease(lease);
        const file = sources.find(
          (source) => source.fileId === descriptor.fileId,
        )!.file;
        const alreadyAttached =
          await this.attachmentsService.findReadyCustomerPoSourceAttachment(
            created.order.id,
            descriptor.contentHash,
            confirmed ? [sourceNotes, IMPORT_SOURCE_NOTES] : sourceNotes,
            actor,
            preview.files.length > 1 ? descriptor : undefined,
          );
        if (alreadyAttached && !sameFile(alreadyAttached, descriptor))
          throw metadataConflict();
        const body = {
          entityType: 'sales_order' as const,
          entityId: created.order.id,
          entityLabel: created.order.orderNo,
          category: 'other' as const,
          notes: sourceNotes,
        };
        const identity = identityHash(
          actor.tenantId,
          customer.id ?? buyerKey(input),
          input.normalizedReference,
        );
        const fileIdentity =
          preview.files.length === 1
            ? identity
            : intakeHash({
                identity,
                contentHash: descriptor.contentHash,
                fileName: descriptor.fileName,
                mimeType: descriptor.mimeType,
              });
        const attachment =
          alreadyAttached ??
          (await this.attachmentsService.uploadBinary(body, file, actor, {
            keyHash: createHash('sha256')
              .update(`customer-po-source:${fileIdentity}`, 'utf8')
              .digest('hex'),
            sharedOperationKeyHash: fileIdentity,
            sourceContract: 'customer_po_original',
            validateHistoricalOriginal: () => this.intake.renewLease(lease),
            requestHash: createHash('sha256')
              .update(
                JSON.stringify({
                  ...body,
                  // Source notes are descriptive. Retain the existing upload identity.
                  notes: IMPORT_SOURCE_NOTES,
                  contentHash: descriptor.contentHash,
                }),
                'utf8',
              )
              .digest('hex'),
            contentHash: descriptor.contentHash,
          }));
        if (!sameFile(attachment, descriptor)) throw metadataConflict();
        ready.push({ fileId: descriptor.fileId, attachmentId: attachment.id });
      }
      const entries: IntakeReceiptEntry[] = [
          {
            outcome:
              created.replayed && preview.canonicalEntities.length === 0
                ? 'found'
                : 'created',
            sourceReference: input.sourceReference,
            entity: canonical,
          },
          ...preview.reconciliation.unmatchedLineIds.map((lineId) => ({
            outcome: 'unmatched' as const,
            lineId,
            reason:
              'No canonical product selected; acknowledgement does not create a product',
            sourceReference: input.sourceReference,
          })),
      ];
      try {
        const selectedLink = input.documentaryLink;
        const receipt = await this.intake.completeApply(lease, actor, { entries, sourceFiles: ready },
          selectedLink ? async tx => {
            try {
              if (!this.documentaryLinks) throw new DocumentaryLinkReviewChanged();
              await this.documentaryLinks.record(tx, created.order.id, {
                rfqId: selectedLink.rfqId, quotationId: selectedLink.quotationId ?? null,
                expectedRevision: 0, reason: 'Confirmed during customer PO import',
              }, `import:${preview.id}`, actor, async () => {
                const fresh = await this.documentaryLinks!.suggest(
                  actor, input.customerCompanyId || null, input.lines, input.documentaryQuoteReferences ?? [], tx,
                );
                if (!fresh.some(candidate => candidate.eligible && candidate.rfqId === selectedLink.rfqId
                  && candidate.quotationId === selectedLink.quotationId)) throw new DocumentaryLinkReviewChanged();
              });
            } catch (error) {
              if (error instanceof ConflictException || error instanceof ForbiddenException || error instanceof NotFoundException) {
                throw new DocumentaryLinkReviewChanged();
              }
              throw error;
            }
          } : undefined);
        if (selectedLink) this.documentaryLinks?.invalidateAudit();
        return preview.reconciliation.details.documentaryCandidates
          ? (await this.previewView({ ...preview, receipt }, actor)).receipt! : receipt;
      } catch (error) {
        if (!(error instanceof DocumentaryLinkReviewChanged)) throw error;
        const receipt = await this.intake.completeApply(lease, actor, { sourceFiles: ready, entries: [
          ...entries, { outcome: 'skipped', reason: 'documentaryLinkReviewChanged', entity: canonical },
        ] });
        return (await this.previewView({ ...preview, receipt }, actor)).receipt!;
      }
    } catch (error) {
      if (error instanceof ConflictException) throw error;
      throw new ServiceUnavailableException({
        code: 'CUSTOMER_PO_IMPORT_SOURCE_ATTACHMENT_PENDING',
        message:
          'The draft is durable but originals are not complete. Look up this preview and retry the same reviewed request after the apply lease expires.',
        previewId: preview.id,
        salesOrderId: canonical.entityId,
        orderNo: created.order.orderNo,
        retryWithSameIdempotencyKey: true,
        retryAfterSeconds: 60,
      });
    }
  }

  private async revalidate(
    preview: ExternalIntakePreview,
    actor: AuthUser,
    db: Db,
  ): Promise<void> {
    let live: IntakeReconciliation;
    try {
      live = await this.reconcile(
        preview.input as unknown as NormalizedInput,
        actor,
        db,
      );
    } catch (error) {
      if (!(error instanceof NotFoundException)) throw error;
      throw new ConflictException({
        code: 'CUSTOMER_PO_IMPORT_PREVIEW_STALE',
        message:
          'Reviewed customer or product is unavailable. Create a new customer PO preview before applying.',
      });
    }
    const reviewed = preview.reconciliation.details;
    const changed =
      live.blockingReasons.length ||
      intakeHash(live.details.customer) !== intakeHash(reviewed.customer) ||
      intakeHash(live.details.products) !== intakeHash(reviewed.products) ||
      (reviewed.canonical !== null &&
        intakeHash(live.details.canonical) !==
          intakeHash(reviewed.canonical)) ||
      (preview.canonicalEntities.length > 0 &&
        !preview.canonicalEntities.some(
          (entity) =>
            entity.entityId ===
            (live.details.canonical as IntakeJsonObject | null)?.id,
        ));
    if (changed)
      throw new ConflictException({
        code: 'CUSTOMER_PO_IMPORT_PREVIEW_STALE',
        message:
          'Customer, product or canonical source changed. Create a new customer PO preview and review conflicts before applying.',
        reasons: live.blockingReasons,
        reconciliation: live.details,
      });
  }

  private async reconcile(
    input: NormalizedInput,
    actor: AuthUser,
    db: Db,
  ): Promise<IntakeReconciliation> {
    const customer = await this.reviewedCustomer(input, actor, db);
    const productIds = [
      ...new Set(
        input.lines.flatMap((line) => (line.productId ? [line.productId] : [])),
      ),
    ].sort();
    const products = productIds.length
      ? await db.catalogProduct.findMany({
          where: {
            tenantId: actor.tenantId,
            id: { in: productIds },
            isActive: true,
          },
          select: { id: true, defaultName: true, baseUomCode: true },
          orderBy: { id: 'asc' },
        })
      : [];
    if (products.length !== productIds.length)
      throw new NotFoundException(
        'Every selected product must be active in this organization',
      );
    const candidates = await db.salesOrder.findMany({
      where: {
        tenantId: actor.tenantId,
        origin: { in: ['direct', 'external_history'] },
        ...(input.buyerReviewed ? { OR: [
          { poBuyerKey: buyerKey(input) },
          { sourceDocumentHash: input.sourceDocumentHash },
          ...(customer.id ? [{ companyId: customer.id }] : []),
        ] } : { companyId: customer.id }),
        sourceType: 'customer_purchase_order',
        sourceReferenceNormalized: {
          in: sourceReferenceNormalizationCandidates(input.normalizedReference),
        },
      },
    });
    const blockingReasons: string[] = [];
    const mismatches: string[] = [];
    if (input.executionAssessment === 'unknown')
      blockingReasons.push('execution_not_confirmed');
    if (candidates.length > 1)
      blockingReasons.push('ambiguous_canonical_source');
    const existing = candidates[0];
    let canonical: IntakeJsonObject | null = null;
    if (existing) {
      if (existing.companyId && existing.companyId !== customer.id)
        await this.resolveCustomer(existing.companyId, actor, db, true);
      const operations = await db.salesOrderDirectOperation.findMany({
        where: { tenantId: actor.tenantId, salesOrderId: existing.id },
        select: { requestHash: true },
      });
      const direct = orderInput(input, customer, actor);
      const expectedHashes = [
        directOrderRequestHash(direct),
        directOrderLegacyRequestHash(direct),
      ];
      if (
        !operations.some((operation) =>
          expectedHashes.includes(operation.requestHash),
        )
      )
        mismatches.push(
          operations.length ? 'source_facts' : 'unproved_legacy_facts',
        );
      if (existing.sourceDocumentHash !== input.sourceDocumentHash)
        mismatches.push('source_files');
      if (existing.status !== (input.executionAssessment === 'executed' ? 'historical_executed' : 'draft') ||
          existing.origin !== (input.executionAssessment === 'executed' ? 'external_history' : 'direct'))
        mismatches.push('existing_non_draft_order');
      const fields: Array<[string, unknown, unknown]> = [
        [
          'sourceIssuedAt',
          existing.sourceIssuedAt?.toISOString().slice(0, 10),
          input.sourceIssuedAt,
        ],
        ['currencyCode', existing.currencyCode, input.currencyCode],
        ['paymentTerms', existing.paymentTerms, input.paymentTerms],
        ['incoterm', existing.incoterm, input.incoterm],
      ];
      for (const [field, actual, expected] of fields)
        if (actual !== expected) mismatches.push(field);
      const expectedTotal = input.lines.reduce(
        (sum, line) =>
          sum.add(
            new Prisma.Decimal(String(line.unitPrice)).mul(
              String(line.quantity),
            ),
          ),
        new Prisma.Decimal(0),
      );
      if (
        existing.totalAmount !==
        `${input.currencyCode} ${expectedTotal.toFixed(2)}`
      )
        mismatches.push('totalAmount');
      const savedLines = existing.linesJson as unknown as Array<
        Record<string, unknown>
      >;
      const lineFacts = (lines: Array<Record<string, unknown>>) =>
        lines.map((line) => ({
          productId: line.productId ?? null,
          requestedText: line.requestedText,
          quantity: line.quantity,
          uom: line.uom,
          unitPrice:
            typeof line.unitPrice === 'string'
              ? line.unitPrice
              : `${input.currencyCode} ${Number(line.unitPrice).toFixed(2)}`,
        }));
      if (
        !Array.isArray(savedLines) ||
        intakeHash(lineFacts(savedLines)) !== intakeHash(lineFacts(input.lines))
      )
        mismatches.push('lines');
      const prior = await db.externalIntakePreview.findMany({
        where: {
          tenantId: actor.tenantId,
          kind: 'customer_po',
          status: { in: ['applying', 'applied'] },
          canonicalJson: {
            array_contains: [
              {
                slot: 'order',
                entityType: 'sales_order',
                entityId: existing.id,
              },
            ],
          },
        },
        select: { inputJson: true, filesJson: true },
      });
      const extraFacts = input.sourceFacts ?? null;
      if (
        prior.some(
          (row) =>
            intakeHash(
              (row.inputJson as IntakeJsonObject).sourceFacts ?? null,
            ) !== intakeHash(extraFacts),
        ) ||
        (extraFacts !== null && prior.length === 0)
      )
        mismatches.push('source_assertions');
      // Only a snapshot bound inside the native commit proves the source
      // contract. A rejected applying preview has no canonical authority.
      if (
        prior.some(
          (row) =>
            sourcePackageHash(
              row.filesJson as unknown as IntakeSourceDescriptor[],
            ) !== sourcePackageHash(input.files),
        )
      )
        mismatches.push('original_metadata');
      const originals = await db.attachment.findMany({
        where: {
          tenantId: actor.tenantId,
          entityType: 'sales_order',
          entityId: existing.id,
          category: 'other',
          notes: activePromisedDate(input)
            ? { in: [CONFIRMED_IMPORT_SOURCE_NOTES, IMPORT_SOURCE_NOTES] }
            : IMPORT_SOURCE_NOTES,
        },
        select: {
          fileName: true,
          mimeType: true,
          fileSize: true,
          contentHash: true,
        },
      });
      if (
        originals.some(
          (original) =>
            !input.files.some(
              (file) =>
                original.contentHash === file.contentHash &&
                sameFile(original, file),
            ),
        )
      )
        mismatches.push('original_metadata');
      if (
        prior.length === 0 &&
        sourcePackageHash(originals) !== sourcePackageHash(input.files)
      )
        mismatches.push('unproved_original_metadata');
      canonical = {
        id: existing.id,
        orderNo: existing.orderNo,
        status: existing.status,
        sourceReference: existing.sourceReference,
        sourceIssuedAt:
          existing.sourceIssuedAt?.toISOString().slice(0, 10) ?? null,
        sourceDocumentHash: existing.sourceDocumentHash,
        currencyCode: existing.currencyCode,
        paymentTerms: existing.paymentTerms,
        incoterm: existing.incoterm,
        lines: existing.linesJson as unknown as IntakeJsonObject[],
        totalAmount: existing.totalAmount,
      };
    }
    if (mismatches.length) blockingReasons.push('source_reference_conflict');
    const related = customer.id && actor.permissions.includes('purchase_order.read')
      ? await db.procDirectTradeRecord.findMany({
          where: {
            tenantId: actor.tenantId,
            customerCompanyId: customer.id,
            mode: 'historical_completed',
          },
          select: {
            id: true,
            recordNo: true,
            saleReference: true,
            status: true,
          },
        })
      : [];
    const relatedEvidence = related.filter(
      (record) =>
        normalizeSourceReference(record.saleReference) ===
        input.normalizedReference,
    );
    if (!existing && relatedEvidence.length)
      blockingReasons.push('related_historical_evidence_requires_review');
    return {
      unmatchedLineIds: input.lines
        .filter((line) => !line.productId)
        .map((line) => line.lineId),
      blockingReasons,
      details: jsonObject(
        {
          customer: {
            id: customer.id,
            name: customer.displayName,
            managerUserId: customer.managerUserId,
          },
          products,
          canonical,
          mismatches,
          relatedEvidence,
        },
        'customer PO reconciliation',
      ),
    };
  }

  private async reviewedCustomer(input: NormalizedInput, actor: AuthUser, db: Db) {
    if (!input.customerCompanyId)
      return { id: null, displayName: input.sourceFacts!.customerParty!, managerUserId: null };
    const company = await this.resolveCustomer(input.customerCompanyId, actor, db);
    if (input.buyerReviewed && (!input.customerTaxId || input.customerTaxId !== company.taxId?.trim()))
      throw new ConflictException({ code: 'CUSTOMER_PO_TAX_ID_MISMATCH', message: 'Customer binding requires the exact tax ID from the PO. Leave the customer unmatched to save a draft.' });
    return company;
  }

  private async resolveCustomer(
    id: string,
    actor: AuthUser,
    db: Db,
    inspection = false,
  ) {
    const company = await db.crmCompany.findFirst({
      where: {
        id,
        tenantId: actor.tenantId,
        ...(inspection
          ? {}
          : { isActive: true, roles: { some: { roleType: 'customer' } } }),
      },
      select: { id: true, displayName: true, managerUserId: true, taxId: true },
    });
    if (
      !company ||
      !CompaniesService.isVisibleTo(
        { managerUserId: company.managerUserId },
        actor,
      )
    )
      throw new NotFoundException('Customer company not found');
    return company;
  }

  private async previewView(saved: ExternalIntakePreview, actor: AuthUser): Promise<CustomerPoImportPreview> {
    const input = saved.input as unknown as NormalizedInput;
    const details = { ...saved.reconciliation.details };
    const visibleInput = { ...saved.input };
    if (Array.isArray(details.documentaryCandidates)) {
      const live = await this.documentaryLinks?.suggest(
        actor, input.customerCompanyId || null, input.lines, input.documentaryQuoteReferences ?? [],
      ) ?? [];
      details.documentaryCandidates = details.documentaryCandidates.filter(candidate =>
        !!candidate && typeof candidate === 'object' && live.some(item =>
          item.rfqId === ('rfqId' in candidate ? candidate.rfqId : undefined)
          && item.quotationId === ('quotationId' in candidate ? candidate.quotationId : undefined),
        ));
      if (input.documentaryLink && !live.some(item =>
        item.rfqId === input.documentaryLink?.rfqId && item.quotationId === input.documentaryLink?.quotationId,
      )) delete visibleInput.documentaryLink;
    }
    const canonical = details.canonical as IntakeJsonObject | null;
    const reason = saved.reconciliation.blockingReasons[0];
    return {
      previewId: saved.id,
      previewHash: saved.previewHash,
      expiresAt: saved.expiresAt,
      input: visibleInput,
      ledgerStatus: saved.status,
      status: reason
        ? input.executionAssessment === 'unknown'
          ? 'unsupported'
          : 'conflict'
        : canonical
          ? input.executionAssessment === 'executed' ? 'existing_history' : 'existing_draft'
          : 'ready',
      canApply: !reason && saved.status !== 'expired',
      ...(reason ? { reason } : {}),
      customer: {
        id: input.customerCompanyId ?? null,
        name: String((details.customer as IntakeJsonObject).name),
      },
      purchaseOrder: {
        number: input.sourceReference,
        issuedAt: input.sourceIssuedAt,
      },
      lineCount: input.lines.length,
      unmatchedLineCount: saved.reconciliation.unmatchedLineIds.length,
      unmatchedLines: input.lines
        .filter((line) => !line.productId)
        .map((line) => ({
          lineId: line.lineId,
          requestedText: line.requestedText,
          productId: null,
        })),
      ...(canonical
        ? {
            existingOrder: {
              id: String(canonical.id),
              orderNo: String(canonical.orderNo),
              status: String(canonical.status),
            },
          }
        : {}),
      reconciliation: details,
      files: saved.files,
      canonicalEntities: saved.canonicalEntities,
      receipt: saved.receipt && Array.isArray(details.documentaryCandidates)
        ? { ...saved.receipt, reconciliation: { ...saved.receipt.reconciliation, details } }
        : saved.receipt,
      deliveryPromiseRequiresConfirmation: !activePromisedDate(input),
    };
  }
}

function activePromisedDate(input: Pick<CustomerPoImportInput, 'executionAssessment' | 'promisedDate'>) {
  return input.executionAssessment === 'not_executed' ? input.promisedDate : undefined;
}

function orderInput(
  input: NormalizedInput,
  customer: { id: string | null; displayName: string },
  actor: AuthUser,
): CreateDirectSalesOrderInput {
  const promisedDate = activePromisedDate(input);
  return {
    ...(input.executionAssessment === 'executed' ? {
      historicalFacts: {
        executionAssessment: 'executed' as const,
        paymentAssessment: input.sourceFacts?.paymentAssessment ?? 'unknown',
        deliveryAssessment: input.sourceFacts?.deliveryAssessment ?? 'unknown',
        source: input.literalSource as unknown as Omit<CustomerPoImportInput, 'files'>,
      },
    } : {}),
    ...(input.buyerReviewed ? { poBuyer: { name: input.sourceFacts?.customerParty?.trim() || customer.displayName, taxId: input.customerTaxId ?? null, key: buyerKey(input) } } : {}),
    customerCompanyId: customer.id,
    customerCompanyName: customer.displayName,
    responsibleUser: actor.displayName || actor.login,
    responsibleUserId: actor.id,
    currencyCode: input.currencyCode,
    paymentTerms: input.paymentTerms,
    incoterm: input.incoterm,
    sourceType: 'customer_purchase_order',
    sourceReference: input.sourceReference,
    sourceIssuedAt: input.sourceIssuedAt,
    ...(promisedDate ? { promisedDate } : {}),
    sourceDocumentHash: input.sourceDocumentHash,
    approvalContext: {
      decision: 'not_required',
      reason: input.executionAssessment === 'executed'
        ? 'Historical source evidence; no current order confirmation or delivery promise.'
        : promisedDate ? CUSTOMER_PO_CONFIRMED_APPROVAL_REASON : CUSTOMER_PO_UNCONFIRMED_APPROVAL_REASON,
    },
    lines: input.lines.map((line) => ({
      productId: line.productId ?? null,
      requestedText: line.requestedText,
      quantity: line.quantity,
      uom: line.uom,
      unitPrice: line.unitPrice,
    })),
  };
}
function buyerKey(input: NormalizedInput): string {
  return intakeHash(input.customerTaxId ? ['taxId', input.customerTaxId] : ['name', input.sourceFacts!.customerParty!.trim()]);
}

function identityHash(
  tenantId: string,
  customerId: string,
  reference: string,
): string {
  return createHash('sha256')
    .update(
      `${tenantId}\u0000customer_purchase_order\u0000${customerId}\u0000${reference}`,
      'utf8',
    )
    .digest('hex');
}
function sameFile(
  actual: { fileName: string; mimeType: string; fileSize: number },
  expected: IntakeSourceDescriptor,
): boolean {
  return (
    actual.fileName === expected.fileName &&
    actual.mimeType === expected.mimeType &&
    actual.fileSize === expected.fileSize
  );
}
function sourcePackageHash(
  files: Array<{
    contentHash: string | null;
    fileName: string;
    mimeType: string;
    fileSize: number;
  }>,
): string {
  // Keep multiplicity and literal descriptors, excluding client IDs/provenance
  // and ordering, which belong to the individual immutable preview.
  return intakeHash(
    files
      .map((file) =>
        JSON.stringify([
          file.contentHash,
          file.fileName,
          file.mimeType,
          file.fileSize,
        ]),
      )
      .sort(),
  );
}
function metadataConflict() {
  return new ConflictException({
    code: 'CUSTOMER_PO_IMPORT_SOURCE_METADATA_CONFLICT',
    message:
      'Use a new preview with the first persisted original filename and MIME type; original metadata cannot be overwritten',
  });
}
function normalizeInput(raw: CustomerPoImportInput): NormalizedInput {
  const literal = jsonObject(raw, 'customer PO');
  const allowed = [
    'customerCompanyId', 'customerTaxId',
    'sourceReference',
    'sourceIssuedAt',
    'promisedDate',
    'executionAssessment',
    'currencyCode',
    'paymentTerms',
    'incoterm',
    'sourceFacts',
    'documentaryQuoteReferences',
    'documentaryLink',
    'lines',
    'files',
  ];
  if (Object.keys(raw).some((key) => !allowed.includes(key)))
    throw new BadRequestException('Unsupported customer PO fields');
  if (raw.customerTaxId !== undefined && (typeof raw.customerTaxId !== 'string' || !raw.customerTaxId.trim() || raw.customerTaxId.length > 100))
    throw new BadRequestException('Customer tax ID must be bounded text');
  if (!raw.customerCompanyId && (raw.executionAssessment !== 'not_executed' || typeof raw.sourceFacts?.customerParty !== 'string' || !raw.sourceFacts.customerParty.trim()))
    throw new BadRequestException('An unmatched customer requires the literal buyer name and a draft order');
  if (raw.customerCompanyId != null && !UUID_PATTERN.test(raw.customerCompanyId))
    throw new BadRequestException('customerCompanyId must be a valid UUID');
  const refs = raw.documentaryQuoteReferences;
  if (refs !== undefined && (!Array.isArray(refs) || refs.length > 10 || refs.some(
    ref => typeof ref !== 'string' || quotationNumbers(ref).at(0) !== ref.trim().toUpperCase(),
  ))) throw new BadRequestException('Provide at most ten quotation numbers from the PO');
  const chosen = raw.documentaryLink;
  if (chosen !== undefined && (!chosen || typeof chosen !== 'object' || Array.isArray(chosen)
    || Object.keys(chosen).some(key => key !== 'rfqId' && key !== 'quotationId') || typeof chosen.rfqId !== 'string'
    || !UUID_PATTERN.test(chosen.rfqId)
    || (chosen.quotationId !== undefined && (typeof chosen.quotationId !== 'string' || !UUID_PATTERN.test(chosen.quotationId))))) {
    throw new BadRequestException('Select a documentary RFQ with its optional quotation');
  }
  const parsed = parseSourceReference(raw.sourceReference);
  if (!parsed.ok) throw new BadRequestException(parsed.reason);
  const issuedAt = normalizeSalesOrderSourceIssuedAt(raw.sourceIssuedAt);
  const promisedDate = normalizePromisedDate(raw.promisedDate);
  if (!issuedAt)
    throw new BadRequestException(
      'Original customer PO issue date is required',
    );
  if (
    !['not_executed', 'executed', 'unknown'].includes(raw.executionAssessment)
  )
    throw new BadRequestException(
      'executionAssessment must be explicitly selected',
    );
  if (
    typeof raw.currencyCode !== 'string' ||
    typeof raw.paymentTerms !== 'string' ||
    typeof raw.incoterm !== 'string'
  )
    throw new BadRequestException(
      'Currency, payment terms and incoterm must be text',
    );
  const currency = raw.currencyCode.trim().toUpperCase();
  if (
    !currency ||
    !/^[A-Z]{3}$/.test(currency) ||
    !raw.paymentTerms.trim() ||
    !raw.incoterm.trim()
  )
    throw new BadRequestException(
      'Currency, payment terms and incoterm are required',
    );
  if (!Array.isArray(raw.lines) || !raw.lines.length || raw.lines.length > 100)
    throw new BadRequestException('Customer PO must contain 1–100 lines');
  const lines = raw.lines.map((line, index) => {
    assertIntakeIdentifier(line?.lineId, `line ${index + 1} ID`);
    if (
      Object.keys(line).some(
        (key) =>
          ![
            'lineId',
            'productId',
            'requestedText',
            'quantity',
            'uom',
            'unitPrice',
          ].includes(key),
      ) ||
      typeof line.requestedText !== 'string' ||
      !line.requestedText.trim() ||
      line.requestedText.trim().length > 500 ||
      (line.uom !== undefined &&
        (typeof line.uom !== 'string' || line.uom.length > 100)) ||
      !Number.isFinite(line.quantity) ||
      line.quantity <= 0 ||
      !Number.isFinite(line.unitPrice) ||
      line.unitPrice <= 0 ||
      (line.productId != null && !UUID_PATTERN.test(line.productId))
    )
      throw new BadRequestException(`Customer PO line ${index + 1} is invalid`);
    const price = new Prisma.Decimal(String(line.unitPrice));
    const total = price.mul(String(line.quantity));
    if (
      price.decimalPlaces() > 2 ||
      total.decimalPlaces() > 2 ||
      line.unitPrice >= 1e21 ||
      line.quantity * line.unitPrice >= 1e21 ||
      !new Prisma.Decimal(line.unitPrice.toFixed(2)).eq(price) ||
      !new Prisma.Decimal((line.unitPrice * line.quantity).toFixed(2)).eq(total)
    )
      throw new ConflictException({
        code: 'CUSTOMER_PO_IMPORT_PRECISION_UNSUPPORTED',
        message: `Line ${line.lineId} cannot be represented by native two-decimal prices/totals without rounding`,
      });
    return {
      ...line,
      requestedText: line.requestedText.trim(),
      productId: line.productId ?? null,
      uom: line.uom?.trim() || 'pcs',
    };
  });
  if (new Set(lines.map((line) => line.lineId)).size !== lines.length)
    throw new BadRequestException('Duplicate customer PO lineId');
  const exactTotal = lines.reduce(
    (sum, line) =>
      sum.add(
        new Prisma.Decimal(String(line.unitPrice)).mul(String(line.quantity)),
      ),
    new Prisma.Decimal(0),
  );
  const nativeTotal = lines.reduce(
    (sum, line) => sum + Number((line.unitPrice * line.quantity).toFixed(2)),
    0,
  );
  if (
    !Number.isFinite(nativeTotal) ||
    nativeTotal >= 1e21 ||
    !new Prisma.Decimal(nativeTotal.toFixed(2)).eq(exactTotal)
  )
    throw new ConflictException({
      code: 'CUSTOMER_PO_IMPORT_PRECISION_UNSUPPORTED',
      message:
        'Native total cannot preserve the literal source amount without rounding',
    });
  if (raw.sourceFacts) {
    const facts = raw.sourceFacts;
    if (
      Object.keys(facts).some(
        (key) =>
          ![
            'customerParty',
            'supplierParty',
            'declaredGoodsTotal',
            'declaredTotal',
            'taxAmount',
            'taxRate',
            'paymentAssessment',
            'deliveryAssessment',
          ].includes(key),
      )
    )
      throw new BadRequestException('Unsupported source facts');
    for (const value of Object.values(facts))
      if (typeof value !== 'string' || !value || value.length > 500)
        throw new BadRequestException(
          'Source assertions must be literal bounded text',
        );
    for (const key of [
      'declaredGoodsTotal',
      'declaredTotal',
      'taxAmount',
      'taxRate',
    ] as const)
      if (facts[key] !== undefined && !/^\d+(?:\.\d+)?$/.test(facts[key]!))
        throw new BadRequestException(
          `${key} must be a literal non-negative decimal`,
        );
    if (
      facts.paymentAssessment &&
      !['paid', 'unpaid', 'partial', 'unknown'].includes(
        facts.paymentAssessment,
      )
    )
      throw new BadRequestException('Invalid source payment assessment');
    if (facts.deliveryAssessment && !['delivered', 'partial', 'not_delivered', 'unknown'].includes(facts.deliveryAssessment))
      throw new BadRequestException('Invalid source delivery assessment');
    const sum = lines.reduce(
      (total, line) =>
        total.add(
          new Prisma.Decimal(String(line.unitPrice)).mul(String(line.quantity)),
        ),
      new Prisma.Decimal(0),
    );
    if (
      (facts.declaredGoodsTotal !== undefined &&
        !sum.eq(facts.declaredGoodsTotal)) ||
      (facts.declaredTotal !== undefined &&
        facts.taxAmount !== undefined &&
        !sum.add(facts.taxAmount).eq(facts.declaredTotal))
    )
      throw new ConflictException({
        code: 'CUSTOMER_PO_IMPORT_DECLARED_TOTAL_CONFLICT',
        message:
          'Declared source amounts conflict with literal line amounts; review before applying',
      });
  }
  const files = normalizeSourceDescriptors(raw.files);
  const sourceDocumentHash =
    files.length === 1
      ? files[0]!.contentHash
      : intakeHash(files.map((file) => file.contentHash).sort());
  delete literal.files;
  delete literal.documentaryLink;
  delete literal.documentaryQuoteReferences;
  return {
    buyerReviewed: true,
    ...(raw.customerTaxId ? { customerTaxId: raw.customerTaxId.trim() } : {}),
    customerCompanyId: raw.customerCompanyId ?? null,
    sourceReference: raw.sourceReference.trim(),
    normalizedReference: parsed.value,
    sourceIssuedAt: issuedAt,
    ...(promisedDate ? { promisedDate } : {}),
    executionAssessment: raw.executionAssessment,
    currencyCode: currency,
    paymentTerms: raw.paymentTerms.trim(),
    incoterm: raw.incoterm.trim(),
    lines,
    files,
    sourceDocumentHash,
    literalSource: literal,
    ...(refs?.length ? { documentaryQuoteReferences: [...new Set(refs.map(ref => ref.trim().toUpperCase()))] } : {}),
    ...(chosen ? { documentaryLink: chosen } : {}),
    ...(raw.sourceFacts ? { sourceFacts: { ...raw.sourceFacts } } : {}),
  };
}
