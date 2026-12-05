import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { checkPurchasingQualification } from './supplier-qualification';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { DEFAULT_ROLE_CATALOG } from '../auth/auth.seed';
import { lockAuthUserActorFence } from '../auth/auth-user-fence';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { CompaniesService } from '../companies/companies.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { ExternalIntakeService } from '../external-intake/external-intake.service';
import {
  assertIntakeUuid,
  intakeHash,
  jsonObject,
  verifyMultipartSources,
} from '../external-intake/external-intake.validation';
import type {
  ExternalIntakePreview,
  IntakeApplyRequest,
  IntakeCanonicalEntity,
  IntakeMultipartSource,
  IntakeReconciliation,
  IntakeJson,
  IntakeJsonObject,
  ReviewedIntakeSource,
} from '../external-intake/external-intake.types';
import { assertUploadBytesSafe } from '../common/upload-byte-safety';
import {
  assertFileTypeAllowed,
  ATTACHMENTS_ANY_POLICY,
} from '../common/upload-safety';
import { AuditService } from '../users/audit.service';
import { externalPurchaseOrderSourceView } from './external-purchase-order-source-view';
import { ProcurementService } from './procurement.service';
import { PurchaseOrderCommitmentService } from './purchase-order-commitment.service';
import { normalizeSourceReference } from '../sales-orders/sales-order-source-reference';
import {
  normalizeExternalPurchaseOrder,
  externalLineAmount,
  externalOrderAmount,
  supplierSourceHash,
  type ExternalPurchaseOrderInput,
  type NormalizedExternalPurchaseOrder,
} from './external-purchase-order.types';

type Db = Prisma.TransactionClient | PrismaService;
const SOURCE_NOTES =
  'Original external supplier purchase order; source assertions are not confirmation, payment or receipt.';

@Injectable()
export class ExternalPurchaseOrderService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantContextService,
    private readonly intake: ExternalIntakeService,
    private readonly attachments: AttachmentsService,
    private readonly procurement: ProcurementService,
    private readonly commitment: PurchaseOrderCommitmentService,
    private readonly audit: AuditService,
  ) {}

  async preview(raw: ExternalPurchaseOrderInput, actor: AuthUser) {
    this.authorize(actor, false);
    const input = normalizeExternalPurchaseOrder(raw);
    const files: ReviewedIntakeSource[] = [];
    for (const descriptor of input.files) {
      const upstream = descriptor.upstreamAttachmentId
        ? await this.attachments.readVerifiedInboundIntakeSource(
            descriptor.upstreamAttachmentId,
            actor,
            descriptor,
          )
        : null;
      files.push({
        ...descriptor,
        origin: upstream
          ? { kind: 'inbound_email', ...upstream.provenance }
          : { kind: 'manual_upload' },
      });
    }
    const reconciliation = await this.reconcile(
      input,
      files,
      actor,
      this.prisma,
    );
    const saved = await this.intake.createPreview('supplier_po', actor, {
      input: jsonObject(input, 'supplier PO'),
      files: input.files,
      reconciliation,
    });
    // A manifest change between the two authoritative reads must require review.
    if (intakeHash(saved.files) !== intakeHash(files))
      throw new ConflictException(
        'Original provenance changed during preview; review again',
      );
    return this.view(saved, actor);
  }

  async lookup(previewId: string, actor: AuthUser) {
    this.authorize(actor, false);
    const saved = await this.intake.lookup('supplier_po', actor, previewId);
    await this.currentActor(actor, this.prisma);
    const input = saved.input as unknown as NormalizedExternalPurchaseOrder;
    await this.supplier(input.supplierCompanyId, actor, this.prisma, true);
    for (const entity of saved.canonicalEntities) {
      const po = await this.prisma.procPurchaseOrder.findFirst({
        where: {
          id: entity.entityId,
          tenantId: actor.tenantId,
          supplierCompanyId: input.supplierCompanyId,
        },
      });
      if (
        !po ||
        po.externalSourceHash !== supplierSourceHash(input, saved.files)
      )
        throw new NotFoundException('Canonical supplier PO is not visible');
    }
    return this.view(saved, actor);
  }

  async apply(
    request: IntakeApplyRequest,
    sources: IntakeMultipartSource[],
    actor: AuthUser,
  ) {
    this.authorize(actor, true);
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
    )
      throw new BadRequestException(
        'Apply accepts only the reviewed preview, operation key and acknowledgements',
      );
    for (const { file } of sources ?? []) {
      assertFileTypeAllowed(file, ATTACHMENTS_ANY_POLICY);
      await assertUploadBytesSafe(file, 25 * 1024 * 1024);
    }
    const started = await this.intake.beginApply(
      'supplier_po',
      actor,
      request,
      sources,
      (preview) => this.revalidate(preview, actor, this.prisma),
    );
    if (started.status === 'applied') {
      const visible = await this.lookup(request.previewId, actor);
      return visible.receipt!;
    }
    const { preview, lease } = started;
    const input = preview.input as unknown as NormalizedExternalPurchaseOrder;
    const sourceHash = supplierSourceHash(input, preview.files);
    const identity = intakeHash({
      tenantId: actor.tenantId,
      supplier: input.supplierCompanyId,
      reference: input.normalizedReference,
    });
    const files = preview.files.map((descriptor) => {
      const { fileId: _local, ...facts } = descriptor;
      return {
        ...descriptor,
        storageIdentity: intakeHash({ identity, original: facts }),
      };
    });
    const audits: Awaited<ReturnType<AuditService['recordEventDurably']>>[] =
      [];
    const native = await this.intake.withLease(lease, async (tx) => {
      await this.lockSource(tx, identity, input, actor);
      await this.revalidate(preview, actor, tx);
      await this.verifyFiles(preview, sources, actor, tx);
      let po = await tx.procPurchaseOrder.findFirst({
        where: {
          tenantId: actor.tenantId,
          supplierCompanyId: input.supplierCompanyId,
          externalSourceReferenceNormalized: input.normalizedReference,
        },
      });
      if (po && po.externalSourceHash !== sourceHash) throw this.conflict();
      if (!po) {
        const supplier = await this.supplier(
          input.supplierCompanyId,
          actor,
          tx,
        );
        const historical = input.executionAssessment === 'historical';
        const total = historical
          ? input.declaredTotal == null
            ? ''
            : String(input.declaredTotal)
          : externalOrderAmount(
              input.lines.map((line) => ({
                quantity: line.quantity!,
                unitPrice: line.unitPrice!,
              })),
            ).toString();
        po = await tx.procPurchaseOrder.create({
          data: {
            id: randomUUID(),
            tenantId: actor.tenantId,
            poNo: `PO-EXT-${randomUUID()}`,
            origin: historical ? 'external_history' : 'external_document',
            status: historical ? 'historical_executed' : 'sent',
            supplierCompanyId: supplier.id,
            supplierCompanyName: supplier.displayName,
            responsibleUser: actor.displayName || actor.login,
            linkedOrderNo: '',
            totalAmount: total,
            currencyCode: input.currencyCode ?? '',
            etaDate: input.promisedDate ?? '',
            expectedShipDate: input.promisedDate ?? null,
            paymentTerms: input.paymentTerms ?? '',
            incoterm: input.incoterm ?? '',
            nextAction: historical
              ? ''
              : 'Await explicit supplier confirmation',
            externalSourceReference: input.sourceReference,
            externalSourceReferenceNormalized: input.normalizedReference,
            externalSourceIssuedAt: input.sourceIssuedAt ?? null,
            externalSourceHash: sourceHash,
            externalSourceJson: {
              input,
              files,
              createdByPreviewId: preview.id,
            } as unknown as Prisma.InputJsonValue,
            historicalFactsJson: historical
              ? (input as unknown as Prisma.InputJsonValue)
              : Prisma.DbNull,
            linesJson: [],
            linkedSalesOrderJson: Prisma.JsonNull,
            sourceOfferJson: Prisma.JsonNull,
            linkedShipmentsJson: [],
            timelineJson: [
              {
                at: new Date().toISOString(),
                label: historical
                  ? 'External source archived; no operational execution recorded'
                  : 'Existing external issue recorded; supplier confirmation pending',
                actor: actor.displayName || actor.login,
              },
            ],
          },
        });
        if (!historical) {
          await checkPurchasingQualification(tx, actor, { subjectId: po.id, action: 'record_external_issue',
            supplierCompanyId: supplier.id, productIds: input.lines.map((line) => line.productId ?? null),
            recordExistingFact: true });
          for (const line of input.lines)
            await tx.procPurchaseOrderLine.create({
              data: {
                tenantId: actor.tenantId,
                purchaseOrderId: po.id,
                productId: line.productId ?? null,
                description: line.requestedText,
                quantity: new Prisma.Decimal(line.quantity!),
                uom: line.uom!,
                unitCost: new Prisma.Decimal(line.unitPrice!),
                currencyCode: input.currencyCode!,
                lineTotal: externalLineAmount(line.quantity!, line.unitPrice!),
                sourceEvidenceJson: line as unknown as Prisma.InputJsonValue,
              },
            });
          const work = await this.commitment.recordExternalIssueWork(
            tx,
            po.id,
            actor,
          );
          audits.push(...work.audits);
        }
        audits.push(
          await this.audit.recordEventDurably(
            {
              actorUserId: actor.id,
              actorLogin: actor.login,
              action: historical
                ? 'purchase_order.external_history_recorded'
                : 'purchase_order.external_issue_recorded',
              entityType: 'purchase_order',
              entityId: po.id,
              entityLabel: po.poNo,
              detail: { sourceHash, sourceReference: input.sourceReference },
            },
            randomUUID(),
            tx,
          ),
        );
      }
      const canonical: IntakeCanonicalEntity = {
        slot: 'order',
        entityType: 'purchase_order',
        entityId: po.id,
        externalReference: input.sourceReference,
      };
      await this.intake.checkpointCanonical(lease, [canonical], tx);
      // Creation ownership survives lease expiry and another preview's checkpoint.
      // A pre-existing source without this proof is reused, never claimed as created.
      const source = po.externalSourceJson as {
        createdByPreviewId?: string;
      } | null;
      return {
        po,
        canonical,
        created: source?.createdByPreviewId === preview.id,
      };
    });
    // Publish only committed state, including a PO whose originals need recovery.
    this.procurement.invalidateCurrentTenantBucket();
    for (const event of audits) this.audit.rememberEvent(event);
    const authorizeOriginal = async (tx: Prisma.TransactionClient) => {
      await this.intake.checkpointCanonical(lease, [native.canonical], tx);
      await this.lockSource(tx, identity, input, actor);
      await this.revalidate(preview, actor, tx);
      await this.verifyFiles(preview, sources, actor, tx);
    };
    try {
      const ready: Array<{ fileId: string; attachmentId: string }> = [];
      for (const descriptor of files) {
        await this.intake.renewLease(lease);
        await this.prisma.$transaction(authorizeOriginal);
        const file = sources.find(
          (source) => source.fileId === descriptor.fileId,
        )!.file;
        const attachment = await this.attachments.uploadBinary(
          {
            entityType: 'purchase_order',
            entityId: native.po.id,
            entityLabel: native.po.poNo,
            category: 'other',
            notes: SOURCE_NOTES,
          },
          file,
          actor,
          {
            keyHash: descriptor.storageIdentity,
            sharedOperationKeyHash: descriptor.storageIdentity,
            requestHash: intakeHash({
              entityId: native.po.id,
              sourceHash,
              storageIdentity: descriptor.storageIdentity,
            }),
            contentHash: descriptor.contentHash,
            sourceContract: 'supplier_po_original',
            validateHistoricalOriginal: () =>
              this.prisma.$transaction(authorizeOriginal),
            authorizeInTransaction: authorizeOriginal,
          },
        );
        await this.attachments.readVerifiedStoredIntakeSource(
          attachment.id,
          actor,
          descriptor,
          [native.canonical],
        );
        ready.push({ fileId: descriptor.fileId, attachmentId: attachment.id });
      }
      await this.prisma.$transaction(authorizeOriginal);
      return await this.intake.completeApply(
        lease,
        actor,
        {
          entries: [
            {
              outcome: native.created ? 'created' : 'found',
              entity: native.canonical,
              sourceReference: input.sourceReference,
            },
            ...preview.reconciliation.unmatchedLineIds.map((lineId) => ({
              outcome: 'unmatched' as const,
              lineId,
              reason:
                'No canonical product selected; acknowledgement does not create stock identity',
              sourceReference: input.sourceReference,
            })),
          ],
          sourceFiles: ready,
        },
        authorizeOriginal,
      );
    } catch (error) {
      if (
        error instanceof ConflictException ||
        error instanceof ForbiddenException ||
        error instanceof NotFoundException
      )
        throw error;
      throw new ServiceUnavailableException({
        code: 'SUPPLIER_PO_SOURCE_PENDING',
        previewId: preview.id,
        purchaseOrderId: native.po.id,
        retryAfterSeconds: 60,
        message:
          'Native PO is durable; look up this preview and retry its exact reviewed originals after lease expiry',
      });
    }
  }

  private authorize(actor: AuthUser, write: boolean) {
    if (
      !actor ||
      actor.tenantId !== this.tenant.getTenantId() ||
      !actor.permissions.includes('purchase_order.read') ||
      (write && !actor.permissions.includes('purchase_order.write'))
    )
      throw new ForbiddenException(
        'Missing purchase order permission or tenant',
      );
    if (!this.prisma.connectionEnabled)
      throw new ServiceUnavailableException({
        code: 'INTAKE_STORAGE_UNAVAILABLE',
        message: 'External intake requires durable PostgreSQL storage',
      });
    assertIntakeUuid(actor.id, 'actor.id');
  }
  private async currentActor(actor: AuthUser, db: Db, write = false) {
    const user = await db.authUser.findFirst({
      where: { id: actor.id, tenantId: actor.tenantId, isActive: true },
      select: {
        id: true,
        rolesJson: true,
        permissionsJson: true,
        authorizationEpoch: true,
      },
    });
    if (!user)
      throw new ForbiddenException('Current intake actor is unavailable');
    const roles = Array.isArray(user.rolesJson)
      ? user.rolesJson.filter(
          (role): role is string => typeof role === 'string',
        )
      : [];
    const stored = await db.authRole.findMany({
      where: { tenantId: actor.tenantId, code: { in: roles } },
      orderBy: { code: 'asc' },
    });
    const permissions = new Set(
      roles.flatMap((code) => {
        const value = stored.find(
          (role) => role.code === code,
        )?.permissionsJson;
        return Array.isArray(value)
          ? value.filter((entry): entry is string => typeof entry === 'string')
          : (DEFAULT_ROLE_CATALOG.find((role) => role.code === code)
              ?.permissions ?? []);
      }),
    );
    if (
      !permissions.has('purchase_order.read') ||
      (write && !permissions.has('purchase_order.write'))
    )
      throw new ForbiddenException(
        'Current actor no longer has purchase order authority',
      );
    if (intakeHash([...roles].sort()) !== intakeHash([...actor.roles].sort()))
      throw new ForbiddenException(
        'Actor role state changed; refresh authentication',
      );
    return { ...user, rolePermissions: [...permissions].sort() };
  }
  private async supplier(
    id: string,
    actor: AuthUser,
    db: Db,
    inspection = false,
  ) {
    const supplier = await db.crmCompany.findFirst({
      where: {
        id,
        tenantId: actor.tenantId,
        ...(inspection
          ? {}
          : { isActive: true, roles: { some: { roleType: 'supplier' } } }),
      },
      select: { id: true, displayName: true, managerUserId: true },
    });
    if (!supplier || !CompaniesService.isVisibleTo(supplier, actor))
      throw new NotFoundException('Active visible supplier not found');
    return supplier;
  }
  private async reconcile(
    input: NormalizedExternalPurchaseOrder,
    files: ReviewedIntakeSource[],
    actor: AuthUser,
    db: Db,
  ): Promise<IntakeReconciliation> {
    const supplier = await this.supplier(input.supplierCompanyId, actor, db);
    const authority = await this.currentActor(actor, db);
    const ids = [
      ...new Set(
        input.lines.flatMap((line) => (line.productId ? [line.productId] : [])),
      ),
    ].sort();
    const products = await db.catalogProduct.findMany({
      where: { tenantId: actor.tenantId, id: { in: ids }, isActive: true },
      select: { id: true, defaultName: true, baseUomCode: true },
      orderBy: { id: 'asc' },
    });
    if (products.length !== ids.length)
      throw new NotFoundException(
        'Every selected product must be active in the current tenant',
      );
    const rows = await db.procPurchaseOrder.findMany({
      where: { tenantId: actor.tenantId, supplierCompanyId: supplier.id },
      select: {
        id: true,
        poNo: true,
        status: true,
        externalSourceReference: true,
        externalSourceReferenceNormalized: true,
        externalSourceHash: true,
        externalSourceJson: true,
        currencyCode: true,
        paymentTerms: true,
        incoterm: true,
        expectedShipDate: true,
      },
      orderBy: { id: 'asc' },
    });
    const candidates = rows.filter(
      (row) =>
        row.externalSourceReferenceNormalized === input.normalizedReference ||
        (!row.externalSourceReferenceNormalized &&
          normalizeSourceReference(row.externalSourceReference ?? row.poNo) ===
            input.normalizedReference),
    );
    const related = (
      await db.procDirectTradeRecord.findMany({
        where: { tenantId: actor.tenantId, supplierCompanyId: supplier.id },
        select: {
          id: true,
          recordNo: true,
          purchaseReference: true,
          status: true,
          mode: true,
        },
      })
    ).filter(
      (row) =>
        normalizeSourceReference(row.purchaseReference ?? '') ===
        input.normalizedReference,
    );
    const blockingReasons: string[] = [];
    if (input.executionAssessment === 'unknown')
      blockingReasons.push('execution_not_confirmed');
    if (candidates.length > 1)
      blockingReasons.push('ambiguous_canonical_source');
    if (
      candidates.some(
        (row) =>
          !row.externalSourceHash ||
          row.externalSourceHash !== supplierSourceHash(input, files),
      )
    )
      blockingReasons.push('source_reference_conflict');
    if (!candidates.length && related.length)
      blockingReasons.push('related_historical_evidence_requires_review');
    const visibleCandidates = candidates.map((row) => {
      const snapshot = row.externalSourceJson as unknown as {
        input?: NormalizedExternalPurchaseOrder;
      } | null;
      const proven = Boolean(row.externalSourceHash && snapshot?.input);
      const existing = proven
        ? snapshot!.input!
        : {
            sourceReference: row.externalSourceReference ?? row.poNo,
            currencyCode: row.currencyCode || null,
            paymentTerms: row.paymentTerms || null,
            incoterm: row.incoterm || null,
            promisedDate: row.expectedShipDate,
          };
      return {
        id: row.id,
        poNo: row.poNo,
        status: row.status,
        externalSourceReference: row.externalSourceReference,
        externalSourceReferenceNormalized:
          row.externalSourceReferenceNormalized,
        externalSourceHash: row.externalSourceHash,
        proven,
        differences:
          row.externalSourceHash === supplierSourceHash(input, files)
            ? []
            : this.sourceDifferences(existing, input, actor),
      };
    });
    return {
      unmatchedLineIds: input.lines
        .filter((line) => !line.productId)
        .map((line) => line.lineId),
      blockingReasons,
      details: jsonObject(
        {
          supplier,
          authority,
          products,
          canonical: visibleCandidates[0] ?? null,
          candidates: visibleCandidates,
          relatedEvidence: related,
        },
        'supplier reconciliation',
      ),
    };
  }
  private async revalidate(
    preview: ExternalIntakePreview,
    actor: AuthUser,
    db: Db,
  ) {
    this.authorize(actor, true);
    await this.currentActor(actor, db, true);
    const current = await this.reconcile(
      preview.input as unknown as NormalizedExternalPurchaseOrder,
      preview.files,
      actor,
      db,
    );
    if (
      current.blockingReasons.length ||
      ['supplier', 'authority', 'products'].some(
        (key) =>
          intakeHash(current.details[key]) !==
          intakeHash(preview.reconciliation.details[key]),
      )
    )
      throw new ConflictException({
        code: 'SUPPLIER_PO_PREVIEW_STALE',
        message:
          'Supplier, products, actor or source facts changed; review a new preview',
        reasons: current.blockingReasons,
      });
    const expected = preview.canonicalEntities[0]?.entityId;
    if (
      expected &&
      (current.details.canonical as { id?: string } | null)?.id !== expected
    )
      throw this.conflict();
    const canonicalId = (current.details.canonical as { id?: string } | null)
      ?.id;
    if (canonicalId) {
      const canonical = await db.procPurchaseOrder.findFirst({
        where: { id: canonicalId, tenantId: actor.tenantId },
        select: { externalSourceJson: true },
      });
      const originals = (
        canonical?.externalSourceJson as unknown as {
          files: Array<ReviewedIntakeSource & { storageIdentity: string }>;
        }
      ).files;
      for (const original of originals) {
        const ready = await db.attachment.findFirst({
          where: {
            tenantId: actor.tenantId,
            sharedOperationKeyHash: original.storageIdentity,
            uploadState: 'ready',
          },
          select: { id: true },
        });
        if (ready)
          await this.attachments.readVerifiedStoredIntakeSource(
            ready.id,
            actor,
            original,
            [{ entityType: 'purchase_order', entityId: canonicalId }],
            db === this.prisma ? undefined : (db as Prisma.TransactionClient),
          );
      }
    }
  }
  private async lockSource(
    tx: Prisma.TransactionClient,
    identity: string,
    input: NormalizedExternalPurchaseOrder,
    actor: AuthUser,
  ) {
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`external-po:${identity}`}, 0::bigint))`,
    );
    if (!(await lockAuthUserActorFence(tx, actor.tenantId, actor.id)))
      throw new ForbiddenException('Current actor unavailable');
    for (const role of [...actor.roles].sort())
      await tx.$queryRaw(
        Prisma.sql`SELECT code FROM auth_roles WHERE code = ${role} AND "tenantId" = ${actor.tenantId} FOR SHARE`,
      );
    await tx.$queryRaw(
      Prisma.sql`SELECT id FROM crm_companies WHERE id = ${input.supplierCompanyId}::uuid AND "tenantId" = ${actor.tenantId} FOR SHARE`,
    );
    await tx.$queryRaw(
      Prisma.sql`SELECT id FROM crm_company_roles WHERE "companyId" = ${input.supplierCompanyId}::uuid FOR SHARE`,
    );
    for (const id of [
      ...new Set(
        input.lines.flatMap((line) => (line.productId ? [line.productId] : [])),
      ),
    ].sort())
      await tx.$queryRaw(
        Prisma.sql`SELECT id FROM catalog_products WHERE id = ${id}::uuid AND "tenantId" = ${actor.tenantId} FOR SHARE`,
      );
  }
  private async verifyFiles(
    preview: ExternalIntakePreview,
    sources: IntakeMultipartSource[],
    actor: AuthUser,
    tx: Prisma.TransactionClient,
  ) {
    verifyMultipartSources(preview.files, sources);
    await this.attachments.fenceInboundIntakeSources(
      preview.files.flatMap((file) =>
        file.upstreamAttachmentId ? [file.upstreamAttachmentId] : [],
      ),
      actor,
      tx,
    );
    for (const file of preview.files)
      if (file.upstreamAttachmentId) {
        const upstream = await this.attachments.readVerifiedInboundIntakeSource(
          file.upstreamAttachmentId,
          actor,
          file,
          tx,
        );
        if (
          intakeHash({ kind: 'inbound_email', ...upstream.provenance }) !==
          intakeHash(file.origin)
        )
          throw this.conflict();
      }
  }
  private conflict() {
    return new ConflictException({
      code: 'SUPPLIER_PO_SOURCE_CONFLICT',
      message:
        'This supplier reference already has different or unproven source facts/originals',
    });
  }
  private visibleDifference(field: string, actor: AuthUser): boolean {
    if ((actor.permissions as string[]).includes('*')) return true;
    if (/^(declaredTotal|currencyCode)$|\.unitPrice$/.test(field))
      return actor.permissions.includes('pricing.cost.read');
    if (/^(paymentTerms|incoterm)$/.test(field))
      return actor.permissions.includes('pricing.supplier_terms.read');
    return true;
  }
  private sourceDifferences(
    existing: Partial<ExternalPurchaseOrderInput>,
    incoming: NormalizedExternalPurchaseOrder,
    actor: AuthUser,
  ): Array<{ field: string; existing: IntakeJson; incoming: IntakeJson }> {
    const result: Array<{
      field: string;
      existing: IntakeJson;
      incoming: IntakeJson;
    }> = [];
    const compare = (
      field: string,
      left: IntakeJson | undefined,
      right: IntakeJson | undefined,
    ) => {
      if (
        this.visibleDifference(field, actor) &&
        intakeHash(left ?? null) !== intakeHash(right ?? null)
      )
        result.push({ field, existing: left ?? null, incoming: right ?? null });
    };
    for (const field of [
      'sourceReference',
      'sourceIssuedAt',
      'executionAssessment',
      'currencyCode',
      'paymentTerms',
      'incoterm',
      'promisedDate',
      'declaredTotal',
    ] as const)
      compare(field, existing[field], incoming[field]);
    if (existing.lines) {
      compare('lines.length', existing.lines.length, incoming.lines.length);
      for (
        let index = 0;
        index < Math.max(existing.lines.length, incoming.lines.length);
        index++
      )
        for (const field of [
          'productId',
          'requestedText',
          'quantity',
          'uom',
          'unitPrice',
          'promisedDate',
        ] as const)
          compare(
            `lines[${index}].${field}`,
            existing.lines[index]?.[field],
            incoming.lines[index]?.[field],
          );
    }
    if (existing.files) {
      compare('files.length', existing.files.length, incoming.files.length);
      for (
        let index = 0;
        index < Math.max(existing.files.length, incoming.files.length);
        index++
      )
        for (const field of [
          'fileName',
          'mimeType',
          'fileSize',
          'contentHash',
          'upstreamAttachmentId',
        ] as const)
          compare(
            `files[${index}].${field}`,
            existing.files[index]?.[field],
            incoming.files[index]?.[field],
          );
    }
    return result;
  }
  private view(preview: ExternalIntakePreview, actor: AuthUser) {
    const rights = new Set<string>(actor.permissions);
    const full = rights.has('*') || (rights.has('pricing.cost.read') && rights.has('pricing.supplier_terms.read'));
    // Reuse the native response-only source projection; never modify the ledger.
    const source = externalPurchaseOrderSourceView({ reference: String(preview.input.sourceReference), issuedAt: null, snapshot: { input: preview.input } }, actor)!;
    const input = (source.snapshot as { input: IntakeJsonObject }).input;
    const reconciliation = JSON.parse(JSON.stringify(preview.reconciliation)) as IntakeReconciliation;
    const record = (value: IntakeJson | undefined): IntakeJsonObject => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const scalars = (value: IntakeJson | undefined, keys: string[]): IntakeJsonObject => {
      const row = record(value);
      const result: IntakeJsonObject = {};
      for (const key of keys) {
        const value = row[key];
        if (Object.prototype.hasOwnProperty.call(row, key) && (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')) result[key] = value;
      }
      return result;
    };
    const candidate = (value: IntakeJson): IntakeJson => {
      if (value === null) return null;
      const row = record(value);
      const result = full ? row : scalars(row, ['id', 'poNo', 'status', 'externalSourceReference', 'externalSourceReferenceNormalized', 'externalSourceHash', 'proven']);
      result.differences = (Array.isArray(row.differences) ? row.differences : []).filter(item => {
        const diff = record(item);
        return typeof diff.field === 'string' && this.visibleDifference(diff.field, actor)
          && (full || /^(sourceReference|sourceIssuedAt|executionAssessment|currencyCode|paymentTerms|incoterm|promisedDate|declaredTotal|lines\.length|lines\[\d+\]\.(productId|requestedText|quantity|uom|unitPrice|promisedDate))$/.test(diff.field));
      }).map(item => full ? item : scalars(item, ['field', 'existing', 'incoming']));
      return result;
    };
    const details = reconciliation.details;
    if (!full) {
      reconciliation.details = {
        supplier: scalars(details.supplier, ['id', 'displayName', 'managerUserId']),
        authority: scalars(details.authority, ['id', 'authorizationEpoch']),
        products: (Array.isArray(details.products) ? details.products : []).map(item => scalars(item, ['id', 'defaultName', 'baseUomCode'])),
        relatedEvidence: (Array.isArray(details.relatedEvidence) ? details.relatedEvidence : []).map(item => scalars(item, ['id', 'recordNo', 'purchaseReference', 'status', 'mode'])),
      };
    }
    reconciliation.details.canonical = candidate(details.canonical ?? null);
    reconciliation.details.candidates = (Array.isArray(details.candidates) ? details.candidates : []).map(candidate);
    const receipt = preview.receipt;
    return {
      previewId: preview.id, previewHash: preview.previewHash, expiresAt: preview.expiresAt,
      ledgerStatus: preview.status, input, reconciliation, files: preview.files,
      unmatchedLines: (input as unknown as NormalizedExternalPurchaseOrder).lines.filter(line => !line.productId),
      canonicalEntities: preview.canonicalEntities,
      receipt: receipt ? { previewId: receipt.previewId, previewHash: receipt.previewHash, kind: receipt.kind,
        appliedAt: receipt.appliedAt, canonicalEntities: receipt.canonicalEntities, links: receipt.links,
        entries: receipt.entries, counts: receipt.counts, files: receipt.files, reconciliation } : null,
    };
  }
}
