import { isMinimized } from '../pii-erasure/pii-retained-receipt';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma, type EmailExtractionAction } from '@prisma/client';
import type { AuthUser, PermissionCode } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { companyVisibilityWhere } from '../companies/company-visibility';
import { CompaniesService } from '../companies/companies.service';
import { ProductsService, type ReviewedSupplierPriceCommand } from '../products/products.service';
import { normalizeCreateProductInput } from '../products/products.input';
import { AuditService } from '../users/audit.service';
import { RfqsService } from '../rfqs/rfqs.service';
import type { ReviewedRfqIntakeCommand } from '../rfqs/rfqs.types';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import type { ReviewedSalesOrderCommand } from '../sales-orders/sales-orders.types';
import { QuotationsService } from '../quotations/quotations.service';
import type { ReviewedQuotationCommand } from '../quotations/quotations.types';
import { withScrubbedPricing } from '../auth/sensitive-pricing';
import { entityProposalPayloadSchema } from './extraction/inbox-extraction-review.types';
import { senderMetadataHash } from './extraction/inbox-candidates-receipt';
import {
  normalizeRfqIncotermPair,
  RfqIncotermValidationError,
} from '../rfqs/rfq-incoterms';
import {
  InboxExtractionReviewService,
  type ExtractionActionSourceFence,
} from './inbox-extraction-review.service';
import { canonicalReviewJson } from './extraction/inbox-extraction-review-snapshot';
import {
  parseExtractionActionPrepare,
  parseExtractionActionLookup,
  parseExtractionActionConfirm,
  type ExtractionActionPrepare,
} from './extraction/inbox-extraction-actions.contract';

type Db = Prisma.TransactionClient;
const hash = (value: unknown) =>
  createHash('sha256')
    .update(canonicalReviewJson(JSON.parse(JSON.stringify(value))))
    .digest('hex');
const json = (value: unknown) => value as Prisma.InputJsonObject;
type SelectedItem = ExtractionActionSourceFence['state']['items'][number];
type PreparedAction = {
  schemaVersion: 1;
  kind: 'rfq.create' | 'rfq.add' | 'quotation.create' | 'quotation.add' | 'sales_order.create' | 'sales_order.add' | 'supplier_price.update';
  source: {
    threadId: string;
    messageId: string;
    jobId: string;
    generation: number;
    sourceHash: string;
    sourceSchemaVersion: number | null;
    provenance: string;
    originalSnapshotHash: string;
  };
  review: { id: string; revision: number; counterpartyRevision: number };
  counterparty: ExtractionActionSourceFence['state']['counterparty'];
  items: Array<{
    original: ExtractionActionSourceFence['original']['items'][number];
    reviewed: SelectedItem;
  }>;
  operatorInput: ExtractionActionPrepare['operatorInput'];
  nativeInput: {
    requesterCompanyId: string;
    requesterContactId: string | null;
    lines: Array<{
      originalItemId: string;
      productId: string;
      requestedText: string;
      quantity: string | null;
      uom: string;
    }>;
    salesOrderCommand?: ReviewedSalesOrderCommand;
    supplierPriceCommand?: ReviewedSupplierPriceCommand;
    supplierPricePreview?: Awaited<ReturnType<ProductsService['prepareReviewedSupplierPriceInTransaction']>>;
    salesOrderPreview?: Awaited<ReturnType<SalesOrdersService['prepareReviewedSalesOrderInTransaction']>>;
    quotationCommand?: ReviewedQuotationCommand;
    quotationPreview?: Awaited<ReturnType<QuotationsService['prepareReviewedQuotationInTransaction']>>;
  } & Record<string, unknown>;
  target: null | {
    id: string;
    updatedAt: string;
    linesHash: string;
    lineIds: string[];
    headerHash: string;
    revisionId?: string;
    revisionNo?: number;
    baseSnapshotHash?: string;
  };
  effects: Record<string, unknown>;
};
type CanonicalCommand = Extract<ExtractionActionPrepare, { kind: 'product.create' | 'company.create' }>;
type PreparedCanonical = Omit<PreparedAction, 'kind' | 'operatorInput' | 'nativeInput' | 'target' | 'counterparty'> & {
  kind: CanonicalCommand['kind'];
  counterparty: null;
  operatorInput: CanonicalCommand['operatorInput'];
  nativeInput: CanonicalCommand['operatorInput'];
  proposal: { id: string; kind: string; originalItemId: string | null; revision: number; payload: unknown };
  expectedSenderHash: string | null;
  target: null;
};
type DurablePrepared = PreparedAction | PreparedCanonical;

/** Explicit DB-only actions. No extractor, matcher, provider or implicit selection. */
@Injectable()
export class InboxExtractionActionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reviews: InboxExtractionReviewService,
    private readonly products: ProductsService,
    private readonly companies: CompaniesService,
    private readonly audit: AuditService,
    private readonly rfqs: RfqsService,
    private readonly quotations?: QuotationsService,
    private readonly salesOrders?: SalesOrdersService,
  ) {}

  async prepare(
    threadId: string,
    messageId: string,
    actor: AuthUser,
    raw: unknown,
  ) {
    const command = parseExtractionActionPrepare(raw);
    const legacyRequestHash = this.u1PrepareRequestHash(threadId, messageId, command, raw);
    threadId = threadId.toLowerCase();
    messageId = messageId.toLowerCase();
    actor = { ...actor, id: actor.id.toLowerCase() };
    const requestHash = hash({ threadId, messageId, command });
    return this.persist(async (tx) => {
      // A reused identity must not select a retained review from another source.
      // Disclose the conflict only after checking current requested-source access.
      let previous = await tx.emailExtractionAction.findFirst({
        where: {
          tenantId: actor.tenantId,
          OR: [{ prepareOperationId: command.operationId }, { confirmOperationId: command.operationId }],
        },
      });
      if (
        previous &&
        (previous.prepareOperationId !== command.operationId ||
          (previous.prepareRequestHash !== requestHash && previous.prepareRequestHash !== legacyRequestHash) ||
          previous.actorId !== actor.id ||
          previous.actorPrincipalType !== (actor.principalType ?? 'human'))
      ) {
        await this.reviews.fenceActionLookup(tx, threadId, messageId, actor);
        throw this.conflict('EMAIL_ACTION_OPERATION_REUSED');
      }
      const fence = await this.reviews.fenceActionSource(
        tx,
        threadId,
        messageId,
        actor,
        previous?.reviewId ?? command.reviewId,
        true,
      );
      this.requirePermissions(fence.actor, true, command.kind);
      if (
        (actor.principalType ?? 'human') !==
        (fence.actor.principalType ?? 'human')
      )
        throw new ForbiddenException('Current action principal changed');
      await this.lockOperations(tx, actor.tenantId, [command.operationId]);
      previous = await tx.emailExtractionAction.findFirst({
        where: {
          tenantId: actor.tenantId,
          OR: [{ prepareOperationId: command.operationId }, { confirmOperationId: command.operationId }],
        },
      });
      if (previous) {
        if (
          previous.prepareOperationId !== command.operationId ||
          (previous.prepareRequestHash !== requestHash && previous.prepareRequestHash !== legacyRequestHash) ||
          previous.actorId !== actor.id ||
          previous.actorPrincipalType !== (fence.actor.principalType ?? 'human')
        )
          throw this.conflict('EMAIL_ACTION_OPERATION_REUSED');
        const stored = await this.lockAction(tx, previous.id, actor.tenantId);
        return this.project(fence, stored);
      }
      await this.reviews.assertActionSourceCurrent(fence, command);
      const prepared = await this.buildPrepared(fence, command);
      const anchors = 'proposal' in command ? [{
        reviewId: fence.review.id, proposalId: command.proposal.id,
        family: command.kind === 'product.create' ? 'product' : 'company', targetScope: 'new-canon',
      }] : command.items.map((item) => ({
        reviewId: fence.review.id,
        originalItemId: item.originalItemId,
        family: command.kind.split('.')[0],
        targetScope:
          command.kind.endsWith('.create')
            ? 'new-document'
            : `${command.kind.split('.')[0]}:${'target' in command ? command.target.id : ''}`,
      }));
      const [clock] = await tx.$queryRaw<
        Array<{ now: Date }>
      >`SELECT clock_timestamp()::timestamp(3) AS now`;
      if (!clock) throw new Error('Action database clock unavailable');
      const action = await tx.emailExtractionAction.create({
        data: {
          tenantId: actor.tenantId,
          reviewId: fence.review.id,
          actorId: actor.id,
          actorPrincipalType: fence.actor.principalType ?? 'human',
          prepareOperationId: command.operationId,
          prepareRequestHash: requestHash,
          kind: command.kind,
          generation: fence.review.generation,
          reviewRevision: fence.review.revision,
          originalSnapshotHash: fence.review.originalSnapshotHash,
          sourceContentHash: fence.snapshot.sourceHash,
          consumptionAnchorsJson: anchors,
          preparedJson: json(prepared),
          preparedHash: hash(prepared),
          createdAt: clock.now,
          expiresAt: new Date(clock.now.getTime() + 15 * 60_000),
        },
      });
      // Includes byte verification after INSERT; a late storage failure rolls
      // the intent back, while an unknown commit remains recoverable by UUID.
      await this.reviews.assertActionSourceCurrent(fence, command);
      return this.project(fence, action);
    }, command.operationId);
  }

  async confirm(threadId: string, messageId: string, actor: AuthUser, raw: unknown) {
    threadId = threadId.toLowerCase();
    messageId = messageId.toLowerCase();
    actor = { ...actor, id: actor.id.toLowerCase() };
    const command = parseExtractionActionConfirm(raw);
    const requestHash = hash({ threadId, messageId, command });
    const committed = await this.persist(async (tx) => {
      const observed = await tx.emailExtractionAction.findFirst({
        where: { tenantId: actor.tenantId, id: command.actionId },
      });
      if (!observed) {
        await this.reviews.fenceActionLookup(tx, threadId, messageId, actor);
        throw new NotFoundException('Extraction action not found');
      }
      // Source/authority locks always precede the action and native writes.
      const fence = await this.reviews.fenceActionSource(tx, threadId, messageId, actor, observed.reviewId, true);
      await this.lockOperations(tx, actor.tenantId, [observed.prepareOperationId, command.operationId]);
      const action = await this.lockAction(tx, observed.id, actor.tenantId);
      if (action.actorId !== actor.id || action.actorPrincipalType !== (fence.actor.principalType ?? 'human'))
        throw new NotFoundException('Extraction action not found');
      const prepared = this.readPrepared(fence, action);
      this.requirePermissions(fence.actor, true, prepared.kind);
      if (command.preparedHash !== action.preparedHash)
        throw this.conflict('EMAIL_ACTION_PREPARED_HASH_CHANGED');
      if (action.committedAt) {
        if (action.confirmOperationId !== command.operationId || action.confirmRequestHash !== requestHash)
          throw this.conflict('EMAIL_ACTION_ALREADY_APPLIED');
        return { result: await this.project(fence, action), publication: null, recover: prepared.kind };
      }
      if (await tx.emailExtractionAction.findFirst({
        where: { tenantId: actor.tenantId,
          OR: [{ prepareOperationId: command.operationId }, { confirmOperationId: command.operationId }] },
      })) throw this.conflict('EMAIL_ACTION_OPERATION_REUSED');
      const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp()::timestamp(3) AS now`;
      if (!clock) throw new Error('Action database clock unavailable');
      if (action.expiresAt <= clock.now) throw this.conflict('EMAIL_ACTION_EXPIRED');
      const expected = this.preparedCommand(action, prepared);
      await this.reviews.assertActionSourceCurrent(fence, expected);
      if (!('proposal' in prepared)) {
        const consumed = await this.consumedRfq(tx, action);
        if (consumed) {
          const previous = this.readPrepared(fence, consumed);
          if ('proposal' in previous || hash(previous.nativeInput) !== hash(prepared.nativeInput) ||
            hash(previous.effects) !== hash(prepared.effects) ||
            hash(consumed.consumptionAnchorsJson) !== hash(action.consumptionAnchorsJson))
            throw this.conflict('EMAIL_ACTION_ITEMS_CONSUMED');
          const applied = await tx.emailExtractionAction.update({
            where: { tenantId_id: { tenantId: actor.tenantId, id: action.id } },
            data: { confirmOperationId: command.operationId, confirmRequestHash: requestHash,
              committedAt: clock.now, receiptJson: consumed.receiptJson as Prisma.InputJsonObject },
          });
          await this.reviews.assertActionSourceCurrent(fence, expected);
          return { result: await this.project(fence, applied), publication: null, recover: prepared.kind };
        }
      }
      if (hash(await this.buildPrepared(fence, expected, true)) !== action.preparedHash)
        throw this.conflict('EMAIL_ACTION_PREVIEW_CHANGED');
      if (!('proposal' in prepared)) {
        const detail = { actionId: action.id, operationId: command.operationId, preparedHash: action.preparedHash,
          source: prepared.source, review: prepared.review, originalItemIds: prepared.items.map(item => item.original.id) };
        if (prepared.kind === 'supplier_price.update') {
          const native = await this.products.applyReviewedSupplierPriceInTransaction(
            prepared.nativeInput.supplierPriceCommand!, prepared.nativeInput.supplierPricePreview!, fence.actor, tx, detail);
          const receipt = { schemaVersion: 1, actionId: action.id, kind: prepared.kind,
            operationId: command.operationId, preparedHash: action.preparedHash,
            canonical: { entityType: 'supplier_product_link', id: native.linkId },
            productId: prepared.nativeInput.supplierPriceCommand!.productId,
            beforeVersion: native.beforeVersion, afterVersion: native.afterVersion, before: native.before, after: native.after,
            source: prepared.source, review: prepared.review, originalItemIds: detail.originalItemIds,
            auditEventId: native.event.id, committedAt: clock.now.toISOString() };
          const applied = await tx.emailExtractionAction.update({ where: { tenantId_id: { tenantId: actor.tenantId, id: action.id } },
            data: { confirmOperationId: command.operationId, confirmRequestHash: requestHash, committedAt: clock.now, receiptJson: json(receipt) } });
          await this.assertSupplierSourceAvailable(fence);
          await this.reviews.assertActionSourceCurrent(fence, expected);
          return { result: await this.project(fence, applied), publication: { workspace: native.workspace, event: native.event }, recover: null };
        }
        if (prepared.kind === 'sales_order.create' || prepared.kind === 'sales_order.add') {
          const native = await this.salesOrders!.applyReviewedSalesOrderInTransaction(
            prepared.nativeInput.salesOrderCommand!, prepared.nativeInput.salesOrderPreview!, fence.actor, tx, detail);
          const receipt = { schemaVersion: 1, actionId: action.id, kind: prepared.kind,
            operationId: command.operationId, preparedHash: action.preparedHash,
            canonical: { entityType: 'sales_order', id: native.workspace.order.id, orderNo: native.workspace.order.orderNo },
            lineIds: native.workspace.lines.map(line => line.id), addedLineIds: native.addedLineIds,
            beforeVersion: native.beforeVersion, afterVersion: native.afterVersion,
            authorizationScopes: native.workspace.order.commitmentSnapshot?.authorizationScopes,
            source: prepared.source, review: prepared.review, originalItemIds: detail.originalItemIds,
            auditEventId: native.event.id, committedAt: clock.now.toISOString() };
          const applied = await tx.emailExtractionAction.update({ where: { tenantId_id: { tenantId: actor.tenantId, id: action.id } },
            data: { confirmOperationId: command.operationId, confirmRequestHash: requestHash, committedAt: clock.now, receiptJson: json(receipt) } });
          await this.reviews.assertActionSourceCurrent(fence, expected);
          return { result: await this.project(fence, applied), publication: { workspace: native.workspace, event: native.event }, recover: null };
        }
        if (prepared.kind === 'quotation.create' || prepared.kind === 'quotation.add') {
          const native = await this.quotations!.applyReviewedQuotationInTransaction(
            prepared.nativeInput.quotationCommand!, prepared.nativeInput.quotationPreview!, fence.actor, tx, detail);
          const receipt = { schemaVersion: 1, actionId: action.id, kind: prepared.kind,
            operationId: command.operationId, preparedHash: action.preparedHash,
            canonical: { entityType: 'quotation', id: native.workspace.quotation.id, quotationNo: native.workspace.quotation.quotationNo },
            lineIds: native.workspace.currentRevision.lines.map(line => line.id), addedLineIds: native.addedLineIds,
            revisionId: native.workspace.currentRevision.revisionId, revisionNo: native.workspace.currentRevision.revisionNo,
            beforeVersion: native.beforeVersion, afterVersion: native.afterVersion,
            source: prepared.source, review: prepared.review, originalItemIds: detail.originalItemIds,
            auditEventId: native.event.id, committedAt: clock.now.toISOString() };
          const applied = await tx.emailExtractionAction.update({ where: { tenantId_id: { tenantId: actor.tenantId, id: action.id } },
            data: { confirmOperationId: command.operationId, confirmRequestHash: requestHash, committedAt: clock.now, receiptJson: json(receipt) } });
          await this.reviews.assertActionSourceCurrent(fence, expected);
          return { result: await this.project(fence, applied), publication: { workspace: native.workspace, event: native.event }, recover: null };
        }
        const lines = prepared.nativeInput.lines.map(line => ({ requestedText: line.requestedText,
          productId: line.productId, quantity: line.quantity === null ? null : Number(line.quantity), uom: line.uom }));
        const native = prepared.kind === 'rfq.create'
          ? await this.rfqs.createReviewedThreadInTransaction(threadId, {
            ...prepared.operatorInput, requesterCompanyId: prepared.nativeInput.requesterCompanyId,
            ...(prepared.nativeInput.requesterContactId ? { requesterContactId: prepared.nativeInput.requesterContactId } : {}),
            lines,
          } as ReviewedRfqIntakeCommand, fence.actor, tx, detail)
          : await this.rfqs.appendReviewedLinesInTransaction(prepared.target!.id, lines, fence.actor, tx, detail);
        const receipt = { schemaVersion: 1, actionId: action.id, kind: prepared.kind,
          operationId: command.operationId, preparedHash: action.preparedHash,
          canonical: { entityType: 'rfq', id: native.workspace.rfq.id, rfqNo: native.workspace.rfq.rfqNo },
          lineIds: native.workspace.lines.map(line => line.id),
          addedLineIds: prepared.kind === 'rfq.create' ? native.workspace.lines.map(line => line.id)
            : native.workspace.lines.slice(prepared.target!.lineIds.length).map(line => line.id),
          beforeVersion: native.beforeVersion, afterVersion: native.afterVersion,
          source: prepared.source, review: prepared.review, originalItemIds: detail.originalItemIds,
          auditEventId: native.event.id, committedAt: clock.now.toISOString() };
        const applied = await tx.emailExtractionAction.update({
          where: { tenantId_id: { tenantId: actor.tenantId, id: action.id } },
          data: { confirmOperationId: command.operationId, confirmRequestHash: requestHash,
            committedAt: clock.now, receiptJson: json(receipt) },
        });
        await this.reviews.assertActionSourceCurrent(fence, expected);
        return { result: await this.project(fence, applied), publication: { workspace: native.workspace, event: native.event }, recover: null };
      }
      // The retained review lock serializes all preparations of this proposal,
      // including different actors/operation UUIDs. Review edits never free it.
      const consumed = await tx.emailExtractionAction.findFirst({
        where: { tenantId: actor.tenantId, reviewId: action.reviewId,
          committedAt: { not: null }, consumptionAnchorsJson: {
            array_contains: action.consumptionAnchorsJson as Prisma.InputJsonValue,
          } },
      });
      if (consumed) throw this.conflict('EMAIL_ACTION_PROPOSAL_CONSUMED');
      const workspace = prepared.kind === 'product.create'
        ? await this.products.createProductInTransaction(prepared.nativeInput, tx)
        : await this.companies.createCompanyInTransaction(prepared.nativeInput as Extract<CanonicalCommand, { kind: 'company.create' }>['operatorInput'], tx);
      const product = 'product' in workspace ? workspace.product : null;
      const company = 'company' in workspace ? workspace.company : null;
      const entityId = product?.id ?? company!.id;
      const entityType = product ? 'product' : 'company';
      const event = await this.audit.recordEventDurably({
        actorUserId: fence.actor.id, actorLogin: fence.actor.login,
        action: `${entityType}.created`, entityType, entityId,
        entityLabel: product?.defaultName ?? company!.displayName,
        detail: { actionId: action.id, operationId: command.operationId,
          preparedHash: action.preparedHash, source: prepared.source,
          review: prepared.review, proposal: prepared.proposal,
          ...(product ? { internalCode: product.internalCode } : { roles: company!.roles }) },
      }, randomUUID(), tx);
      const receipt = { schemaVersion: 1, actionId: action.id, kind: prepared.kind,
        operationId: command.operationId, preparedHash: action.preparedHash,
        canonical: { entityType, id: entityId }, source: prepared.source,
        review: prepared.review, proposal: prepared.proposal,
        auditEventId: event.id, committedAt: clock.now.toISOString() };
      const applied = await tx.emailExtractionAction.update({
        where: { tenantId_id: { tenantId: actor.tenantId, id: action.id } },
        data: { confirmOperationId: command.operationId, confirmRequestHash: requestHash,
          committedAt: clock.now, receiptJson: json(receipt) },
      });
      // The late byte check covers the native row, durable audit and receipt.
      await this.reviews.assertActionSourceCurrent(fence, expected);
      return { result: await this.project(fence, applied), publication: { workspace, event }, recover: null };
    }, command.operationId, false);
    if (committed.recover === 'sales_order.create' || committed.recover === 'sales_order.add') this.salesOrders!.publishCommittedReviewedSalesOrder();
    if (committed.recover === 'product.create') this.products.publishCommittedProduct();
    if (committed.recover === 'supplier_price.update') this.products.publishCommittedProduct();
    if (committed.recover === 'company.create') this.companies.publishCommittedCompany();
    if (committed.recover === 'rfq.create' || committed.recover === 'rfq.add')
      this.rfqs.publishCommittedRfq(committed.recover === 'rfq.create' ? threadId : undefined);
    if (committed.recover === 'quotation.create' || committed.recover === 'quotation.add') {
      this.quotations!.publishCommittedQuotation();
      if (committed.recover === 'quotation.create') this.rfqs.publishCommittedRfq();
    }
    if (committed.publication) {
      try {
        const { workspace, event } = committed.publication;
        if ('product' in workspace) this.products.publishCommittedProduct(workspace);
        else if ('company' in workspace) this.companies.publishCommittedCompany(workspace);
        else if ('order' in workspace) this.salesOrders!.publishCommittedReviewedSalesOrder();
        else if ('quotation' in workspace) this.quotations!.publishCommittedQuotation(workspace.quotation.linkedRfqId);
        else this.rfqs.publishCommittedRfq('sourceThreadId' in workspace.rfq && workspace.rfq.sourceThreadId === threadId ? threadId : undefined);
        this.audit.rememberEvent(event);
      } catch {
        // No retry or compensation: GET/exact operation replay recovers commit.
        throw new ServiceUnavailableException({ code: 'EMAIL_ACTION_PERSISTENCE_UNAVAILABLE',
          operationId: command.operationId, actionId: command.actionId, acknowledgement: 'unknown' });
      }
    }
    return committed.result;
  }

  async lookup(
    threadId: string,
    messageId: string,
    actor: AuthUser,
    raw: unknown,
  ) {
    threadId = threadId.toLowerCase();
    messageId = messageId.toLowerCase();
    actor = { ...actor, id: actor.id.toLowerCase() };
    const query = parseExtractionActionLookup(raw);
    return this.persist(async (tx) => {
      const action = await tx.emailExtractionAction.findFirst({
        where: {
          tenantId: actor.tenantId,
          ...('actionId' in query
            ? { id: query.actionId }
            : { OR: [{ prepareOperationId: query.operationId }, { confirmOperationId: query.operationId }] }),
        },
      });
      if (!action) {
        // Even an absent-operation response requires current mailbox access.
        // getReview is intentionally not called: it owns a different transaction.
        await this.reviews.fenceActionLookup(tx, threadId, messageId, actor);
        return {
          schemaVersion: 1,
          status: 'not_observed',
          acknowledgement: 'unknown',
        };
      }
      const fence = await this.reviews.fenceActionSource(
        tx,
        threadId,
        messageId,
        actor,
        action.reviewId,
        false,
      );
      if (
        action.actorId !== actor.id ||
        action.actorPrincipalType !== (fence.actor.principalType ?? 'human')
      )
        throw new NotFoundException('Extraction action not found');
      return this.project(
        fence,
        await this.lockAction(tx, action.id, actor.tenantId),
      );
    });
  }

  private requirePermissions(actor: AuthUser, write: boolean, kind: ExtractionActionPrepare['kind'] = 'rfq.create') {
    const permissions = kind === 'supplier_price.update'
      ? ['products.read', 'companies.read', 'pricing.cost.read', 'pricing.supplier_terms.read', ...(write ? ['products.write'] : [])]
      : kind === 'product.create'
      ? ['products.read', ...(write ? ['products.write'] : [])]
      : kind === 'company.create'
        ? ['companies.read', ...(write ? ['companies.write'] : [])]
        : kind.startsWith('sales_order.')
          ? ['sales_order.read', 'companies.read', ...(write ? ['sales_order.manage'] : [])]
        : kind.startsWith('quotation.')
          ? ['quotation.read', 'companies.read', ...(write ? ['quotation.manage'] : [])]
        : [
      'rfq.read',
      'companies.read',
      ...(write ? ['rfq.write'] : []),
    ];
    for (const permission of permissions as PermissionCode[])
      if (!actor.permissions.includes(permission))
        throw new ForbiddenException({
          code: 'MISSING_PERMISSION',
          missingPermissions: [permission],
        });
  }

  private async buildPrepared(
    fence: ExtractionActionSourceFence,
    command: ExtractionActionPrepare,
    lockTaskForWrite = false,
  ): Promise<DurablePrepared> {
    if (command.kind === 'product.create' || command.kind === 'company.create')
      return this.buildCanonicalPrepared(fence, command);
    const { tx, actor, state, original, review, job, snapshot } = fence;
    if (state.counterparty.revision !== command.expectedCounterpartyRevision)
      throw this.conflict('EMAIL_ACTION_REVIEW_CHANGED');
    if (state.counterparty.choice.kind !== 'company')
      this.issue('counterparty', 'REVIEWED_COMPANY_REQUIRED');
    const choice = state.counterparty.choice;
    if (choice.kind !== 'company') throw new Error('Unreachable counterparty');
    const items = command.items.map((selection) => {
      const reviewed = state.items.find(
        (item) => item.itemId === selection.originalItemId,
      );
      const saved = original.items.find(
        (item) => item.id === selection.originalItemId,
      );
      if (!reviewed || !saved)
        throw this.conflict('EMAIL_ACTION_ORIGINAL_MEMBERSHIP');
      if (reviewed.revision !== selection.expectedRevision)
        throw this.conflict('EMAIL_ACTION_REVIEW_CHANGED');
      if (
        !['confirmed', 'corrected'].includes(reviewed.disposition) ||
        reviewed.productChoice.kind !== 'catalog'
      )
        this.issue(
          `items.${selection.originalItemId}`,
          'REVIEWED_CATALOG_ITEM_REQUIRED',
        );
      return { original: saved, reviewed };
    });
    await this.pinCanon(
      tx,
      actor,
      choice.companyId,
      choice.contactId,
      items.map(
        (item) =>
          (item.reviewed.productChoice as { productId: string }).productId,
      ),
    );
    if (command.kind === 'supplier_price.update') {
      await this.assertSupplierSourceAvailable(fence);
      const item = items[0];
      if (!item) this.issue('items', 'ONE_REVIEWED_SUPPLIER_PRICE_REQUIRED');
      const facts = item.reviewed.facts;
      if (facts.unitPrice === null || facts.currencyCode === null)
        this.issue('items.price', 'REVIEWED_SUPPLIER_PRICE_AND_CURRENCY_REQUIRED');
      const nativeCommand: ReviewedSupplierPriceCommand = { productId: (item.reviewed.productChoice as { productId: string }).productId,
        supplierCompanyId: choice.companyId, target: command.target, price: facts.unitPrice!, currencyCode: facts.currencyCode!,
        reason: command.operatorInput.reason };
      const preview = await this.products.prepareReviewedSupplierPriceInTransaction(nativeCommand, actor, tx);
      return { schemaVersion: 1, kind: command.kind,
        source: { threadId: snapshot.threadId, messageId: snapshot.messageId, jobId: job.id,
          generation: review.generation, sourceHash: snapshot.sourceHash, sourceSchemaVersion: review.sourceSchemaVersion,
          provenance: 'provenance' in original ? original.provenance : 'known', originalSnapshotHash: review.originalSnapshotHash },
        review: { id: review.id, revision: review.revision, counterpartyRevision: state.counterparty.revision },
        counterparty: state.counterparty, items, operatorInput: command.operatorInput,
        nativeInput: { requesterCompanyId: choice.companyId, requesterContactId: choice.contactId,
          lines: [{ originalItemId: item.original.id, productId: nativeCommand.productId, quantity: facts.quantity ?? '',
            uom: facts.unit ?? '', requestedText: item.original.rawText }], supplierPriceCommand: nativeCommand, supplierPricePreview: preview },
        target: { id: command.target.id, updatedAt: command.target.updatedAt, linesHash: preview.version, headerHash: preview.version, lineIds: [] },
        effects: { before: preview.before, after: preview.after, priceRole: command.operatorInput.priceRole,
          productId: nativeCommand.productId, supplierCompanyId: choice.companyId, linkId: command.target.id } };
    }
    const lines = items.map(({ original: saved, reviewed }) => {
      const value = reviewed.facts.quantity;
      const numeric = value === null ? NaN : Number(value);
      const quantityRequired = command.kind === 'sales_order.create' || command.kind === 'sales_order.add';
      if (value === null ? quantityRequired : (
        !Number.isFinite(numeric) ||
        numeric <= 0 ||
        !new Prisma.Decimal(numeric).equals(value) ||
        new Prisma.Decimal(value).decimalPlaces() > (command.kind.startsWith('quotation.') ? 6 : 4) ||
        new Prisma.Decimal(value).greaterThan(command.kind.startsWith('quotation.') ? '1000000000' : '99999999999999.9999')
      ))
        this.issue(
          `items.${reviewed.itemId}.quantity`,
          'POSITIVE_NATIVE_QUANTITY_REQUIRED',
        );
      const uom = reviewed.facts.unit?.trim();
      if (!uom)
        this.issue(`items.${reviewed.itemId}.unit`, 'REVIEWED_UOM_REQUIRED');
      const requestedText =
        reviewed.facts.description?.trim() ||
        reviewed.facts.sku?.trim() ||
        reviewed.facts.mpn?.trim() ||
        saved.rawText.trim();
      if (!requestedText)
        this.issue(
          `items.${reviewed.itemId}.description`,
          'REVIEWED_TEXT_REQUIRED',
        );
      return {
        originalItemId: saved.id,
        productId: (reviewed.productChoice as { productId: string }).productId,
        requestedText,
        quantity: value,
        uom: uom!,
      };
    });
    if (command.kind === 'sales_order.create' || command.kind === 'sales_order.add') {
      if (!this.salesOrders) throw new ServiceUnavailableException('Sales order native adapter unavailable');
      const prices = command.operatorInput.sellingPrices;
      if (prices.length !== lines.length || prices.some(price => !lines.some(line => line.originalItemId === price.originalItemId)))
        this.issue('operatorInput.sellingPrices', 'EXACT_CUSTOMER_SELLING_PRICES_REQUIRED');
      const nativeCommand: ReviewedSalesOrderCommand = {
        kind: command.kind, customerCompanyId: choice.companyId, currencyCode: command.operatorInput.currencyCode,
        approvalContext: command.operatorInput.approvalContext,
        ...(command.kind === 'sales_order.create' ? {
          responsibleUserId: command.operatorInput.responsibleUserId, sourceType: command.operatorInput.sourceType,
          sourceReference: command.operatorInput.sourceReference, sourceIssuedAt: command.operatorInput.sourceIssuedAt,
          paymentTerms: command.operatorInput.paymentTerms, incoterm: command.operatorInput.incoterm,
          promisedDate: command.operatorInput.promisedDate, notes: command.operatorInput.notes,
        } : { target: command.target }),
        lines: lines.map(line => {
          const price = prices.find(price => price.originalItemId === line.originalItemId)!;
          const decimal = new Prisma.Decimal(price.unitPrice), numeric = Number(price.unitPrice);
          if (decimal.lte(0) || decimal.gt('1000000000') || decimal.decimalPlaces() > 2 || !decimal.equals(numeric))
            this.issue(`operatorInput.sellingPrices.${line.originalItemId}.unitPrice`, 'EXACT_POSITIVE_CUSTOMER_SELLING_PRICE_REQUIRED');
          if (decimal.times(line.quantity!).times(100).greaterThan(Number.MAX_SAFE_INTEGER))
            this.issue(`items.${line.originalItemId}.quantity`, 'NATIVE_MONEY_OVERFLOW');
          return { ...line, quantity: Number(line.quantity), unitPrice: numeric, sellingPriceReason: price.reason };
        }),
      };
      const preview = await this.salesOrders.prepareReviewedSalesOrderInTransaction(nativeCommand, actor, tx);
      return { schemaVersion: 1, kind: command.kind,
        source: { threadId: snapshot.threadId, messageId: snapshot.messageId, jobId: job.id,
          generation: review.generation, sourceHash: snapshot.sourceHash, sourceSchemaVersion: review.sourceSchemaVersion,
          provenance: 'provenance' in original ? original.provenance : 'known', originalSnapshotHash: review.originalSnapshotHash },
        review: { id: review.id, revision: review.revision, counterpartyRevision: state.counterparty.revision },
        counterparty: state.counterparty, items, operatorInput: command.operatorInput,
        nativeInput: { requesterCompanyId: choice.companyId, requesterContactId: choice.contactId, lines,
          salesOrderCommand: nativeCommand, salesOrderPreview: preview },
        target: preview.target ? { ...preview.target, headerHash: preview.target.snapshotHash,
          linesHash: preview.target.snapshotHash, lineIds: preview.effects.before!.lines.map(line => line.id) } : null,
        effects: { ...preview.effects, sourceLinks: { reviewId: review.id, threadId: snapshot.threadId,
          messageId: snapshot.messageId, originalItemIds: lines.map(line => line.originalItemId) } },
      };
    }
    if (command.kind === 'quotation.create' || command.kind === 'quotation.add') {
      if (!this.quotations) throw new ServiceUnavailableException('Quotation native adapter unavailable');
      const prices = command.operatorInput.sellingPrices;
      if (prices.length !== lines.length || prices.some(price => !lines.some(line => line.originalItemId === price.originalItemId)))
        this.issue('operatorInput.sellingPrices', 'EXACT_CUSTOMER_SELLING_PRICES_REQUIRED');
      const nativeCommand: ReviewedQuotationCommand = {
        kind: command.kind, requesterCompanyId: choice.companyId, currencyCode: command.operatorInput.currencyCode,
        ...(command.kind === 'quotation.create' ? {
          responsibleUserId: command.operatorInput.responsibleUserId, validUntil: command.operatorInput.validUntil,
          incoterm: command.operatorInput.incoterm, paymentTerms: command.operatorInput.paymentTerms,
          notes: command.operatorInput.notes, linkedRfqId: command.operatorInput.linkedRfqId,
        } : { target: command.target }),
        lines: lines.map(line => {
          const price = prices.find(price => price.originalItemId === line.originalItemId)!;
          const decimal = new Prisma.Decimal(price.unitPrice), numeric = Number(price.unitPrice);
          if (decimal.lte(0) || decimal.gt('1000000000') || decimal.decimalPlaces() > 2 || !decimal.equals(numeric))
            this.issue(`operatorInput.sellingPrices.${line.originalItemId}.unitPrice`, 'EXACT_POSITIVE_CUSTOMER_SELLING_PRICE_REQUIRED');
          const total = line.quantity === null ? null : decimal.times(line.quantity);
          if (total && (total.times(100).greaterThan(Number.MAX_SAFE_INTEGER) || !Number.isFinite(Number(total))))
            this.issue(`items.${line.originalItemId}.quantity`, 'NATIVE_MONEY_OVERFLOW');
          return { ...line, quantity: line.quantity === null ? null : Number(line.quantity), customerPrice: { unitPrice: numeric, reason: price.reason } };
        }),
      };
      const preview = await this.quotations.prepareReviewedQuotationInTransaction(nativeCommand, actor, tx);
      return { schemaVersion: 1, kind: command.kind,
        source: { threadId: snapshot.threadId, messageId: snapshot.messageId, jobId: job.id,
          generation: review.generation, sourceHash: snapshot.sourceHash, sourceSchemaVersion: review.sourceSchemaVersion,
          provenance: 'provenance' in original ? original.provenance : 'known', originalSnapshotHash: review.originalSnapshotHash },
        review: { id: review.id, revision: review.revision, counterpartyRevision: state.counterparty.revision },
        counterparty: state.counterparty, items, operatorInput: command.operatorInput,
        nativeInput: { requesterCompanyId: choice.companyId, requesterContactId: choice.contactId, lines,
          quotationCommand: nativeCommand, quotationPreview: preview }, target: preview.target,
        effects: { ...preview.effects, sourceLinks: { reviewId: review.id, threadId: snapshot.threadId,
          messageId: snapshot.messageId, originalItemIds: lines.map(line => line.originalItemId) } },
      };
    }
    const target =
      command.kind === 'rfq.add'
        ? await this.pinTarget(
            fence,
            command.target,
            choice.companyId,
            lines.length,
            choice.contactId,
          )
        : null;
    let effects: Record<string, unknown>;
    let nativeInput: PreparedAction['nativeInput'] = {
      requesterCompanyId: choice.companyId,
      requesterContactId: choice.contactId,
      lines,
    };
    if (command.kind === 'rfq.create') {
      const input = command.operatorInput;
      const waitingContextPresent = Boolean(
        input.waitingPartyType ||
        input.waitingPartyId?.trim() ||
        input.waitingPartyName?.trim() ||
        input.waitingReason?.trim(),
      );
      if (
        waitingContextPresent &&
        !input.waitingReason?.trim() &&
        !(input.waitingPartyType && input.waitingPartyName?.trim())
      )
        this.issue(
          'operatorInput.waitingReason',
          'WAITING_CONTEXT_INCOMPLETE',
        );
      let incoterm: ReturnType<typeof normalizeRfqIncotermPair>;
      try {
        incoterm = normalizeRfqIncotermPair(
          input.incotermCode,
          input.incotermPlace,
        );
      } catch (error) {
        if (!(error instanceof RfqIncotermValidationError)) throw error;
        this.issue(`operatorInput.${error.field}`, error.code);
      }
      await tx.$queryRaw`SELECT id FROM auth_users WHERE "tenantId"=${actor.tenantId} AND id=${input.responsibleUserId}::uuid FOR SHARE`;
      const responsible = await tx.authUser.findFirst({
        where: {
          tenantId: actor.tenantId,
          id: input.responsibleUserId,
          isActive: true,
        },
      });
      await tx.$queryRaw`SELECT code FROM auth_roles WHERE "tenantId"=${actor.tenantId} AND code=${input.responsibleRoleCode} FOR SHARE`;
      const role = await tx.authRole.findFirst({
        where: { tenantId: actor.tenantId, code: input.responsibleRoleCode },
      });
      if (
        !responsible ||
        responsible.principalType !== 'human' ||
        !Array.isArray(responsible.rolesJson) ||
        !responsible.rolesJson.includes(input.responsibleRoleCode) ||
        !role
      )
        this.issue(
          'operatorInput.responsibleUserId',
          'ACTIVE_RESPONSIBLE_ROLE_REQUIRED',
        );
      const thread = await tx.salesIntakeThread.findFirstOrThrow({
        where: { tenantId: actor.tenantId, id: snapshot.threadId },
      });
      if (
        thread.ownerUserId &&
        thread.ownerUserId !== actor.id &&
        !actor.permissions.includes('tasks.oversee')
      )
        throw new ForbiddenException('Inbox ownership requires tasks.oversee');
      if (
        thread.linkedRfqId ||
        (await tx.salesRfq.findFirst({
          where: {
            tenantId: actor.tenantId,
            sourceThreadId: snapshot.threadId,
          },
        }))
      )
        throw this.conflict('EMAIL_ACTION_SOURCE_ALREADY_LINKED');
      let capture = await tx.captureRecord.findFirst({
        where: {
          tenantId: actor.tenantId,
          OR: [
            {
              primaryEntityType: 'inbox_thread',
              primaryEntityId: snapshot.threadId,
            },
            {
              operationalLinks: {
                some: {
                  entityType: 'inbox_thread',
                  entityId: snapshot.threadId,
                },
              },
            },
          ],
        },
      });
      if (!capture?.controlledTaskId)
        this.issue('source', 'SOURCE_NOT_CONTROLLED');
      await tx.$queryRaw`SELECT id FROM capture_records WHERE "tenantId"=${actor.tenantId} AND id=${capture!.id}::uuid FOR SHARE`;
      capture = await tx.captureRecord.findFirst({
        where: { tenantId: actor.tenantId, id: capture!.id, OR: [
          { primaryEntityType: 'inbox_thread', primaryEntityId: snapshot.threadId },
          { operationalLinks: { some: { entityType: 'inbox_thread', entityId: snapshot.threadId } } },
        ] },
      });
      if (!capture?.controlledTaskId)
        this.issue('source', 'SOURCE_NOT_CONTROLLED');
      // Confirm must own the task write lock before the native RFQ number lock.
      // Different captures may legitimately share one controlled_existing task.
      if (lockTaskForWrite)
        await tx.$queryRaw`SELECT id FROM tasks WHERE "tenantId"=${actor.tenantId} AND id=${capture!.controlledTaskId}::uuid FOR UPDATE`;
      else
        await tx.$queryRaw`SELECT id FROM tasks WHERE "tenantId"=${actor.tenantId} AND id=${capture!.controlledTaskId}::uuid FOR SHARE`;
      const task = await tx.task.findFirst({
        where: { tenantId: actor.tenantId, id: capture!.controlledTaskId! },
      });
      if (!task || ['done', 'canceled'].includes(task.status))
        this.issue('source', 'SOURCE_NOT_CONTROLLED');
      const controlledSourceLink =
        (thread.linkedEntityType === 'task' && thread.linkedEntityId === capture!.controlledTaskId) ||
        (thread.linkedEntityType === 'capture' && thread.linkedEntityId === capture!.id);
      if ((thread.linkedEntityId && !controlledSourceLink) ||
        capture!.primaryEntityType !== 'inbox_thread' || capture!.primaryEntityId !== snapshot.threadId)
        throw this.conflict('EMAIL_ACTION_SOURCE_ALREADY_LINKED');
      if (
        task.assigneeId &&
        task.assigneeId !== actor.id &&
        !actor.permissions.includes('tasks.oversee')
      )
        throw new ForbiddenException(
          'Controlled task ownership requires tasks.oversee',
        );
      nativeInput = { ...nativeInput, ...input, ...incoterm };
      effects = {
        rfq: { operation: 'create', status: 'new', lineCount: lines.length },
        thread: { operation: 'link_primary_rfq', id: snapshot.threadId },
        capture: {
          operation: 'link_primary_rfq',
          id: capture!.id,
          version: capture!.version,
        },
        task: {
          operation: 'update',
          id: task.id,
          updatedAt: task.updatedAt.toISOString(),
          status: waitingContextPresent ? 'waiting' : 'open',
          responsibleUserId: input.responsibleUserId,
          responsibleRoleCode: input.responsibleRoleCode,
          nextAction: input.nextAction,
          sourceNotes: input.sourceNotes,
          targetResponseAt: input.targetResponseAt ?? null,
        },
        handoff: {
          operation:
            input.responsibleUserId === actor.id ? 'none' : 'create_pending',
          fromUserId: actor.id,
          toUserId: input.responsibleUserId,
          toRoleCode: input.responsibleRoleCode,
        },
        sourceLinks: {
          reviewId: review.id,
          originalItemIds: lines.map((line) => line.originalItemId),
        },
      };
    } else
      effects = {
        rfq: {
          operation: 'append',
          id: target!.id,
          beforeLineCount: target!.lineIds.length,
          afterLineCount: target!.lineIds.length + lines.length,
          retainedLineIds: target!.lineIds,
        },
        sourceLinks: {
          reviewId: review.id,
          threadId: snapshot.threadId,
          messageId: snapshot.messageId,
          originalItemIds: lines.map((line) => line.originalItemId),
        },
      };
    return {
      schemaVersion: 1,
      kind: command.kind,
      source: {
        threadId: snapshot.threadId,
        messageId: snapshot.messageId,
        jobId: job.id,
        generation: review.generation,
        sourceHash: snapshot.sourceHash,
        sourceSchemaVersion: review.sourceSchemaVersion,
        provenance: 'provenance' in original ? original.provenance : 'known',
        originalSnapshotHash: review.originalSnapshotHash,
      },
      review: {
        id: review.id,
        revision: review.revision,
        counterpartyRevision: state.counterparty.revision,
      },
      counterparty: state.counterparty,
      items,
      operatorInput: command.operatorInput,
      nativeInput,
      target,
      effects,
    };
  }

  private async buildCanonicalPrepared(fence: ExtractionActionSourceFence, command: CanonicalCommand): Promise<PreparedCanonical> {
    const { tx, actor, state, original, review, job, snapshot } = fence;
    if (state.counterparty.revision !== command.expectedCounterpartyRevision)
      throw this.conflict('EMAIL_ACTION_REVIEW_CHANGED');
    const proposal = await tx.emailExtractionEntityProposal.findFirst({
      where: { tenantId: actor.tenantId, reviewId: review.id, id: command.proposal.id },
    });
    if (!proposal || proposal.status !== 'proposed' ||
      proposal.revision !== command.proposal.expectedRevision ||
      proposal.kind !== command.kind.split('.')[0])
      throw this.conflict('EMAIL_ACTION_PROPOSAL_CHANGED');
    const payload = entityProposalPayloadSchema.parse(proposal.payloadJson);
    const items: PreparedCanonical['items'] = [];
    let nativeInput: PreparedCanonical['nativeInput'];
    let expectedSenderHash: string | null = null;
    if (command.kind === 'product.create') {
      const selection = command.items[0];
      if (!selection || command.items.length !== 1)
        this.issue('items', 'EXACTLY_ONE_PRODUCT_ITEM_REQUIRED');
      const saved = original.items.find((item) => item.id === selection.originalItemId);
      const reviewed = state.items.find((item) => item.itemId === selection.originalItemId);
      if (!saved || !reviewed || proposal.originalItemId !== selection.originalItemId)
        throw this.conflict('EMAIL_ACTION_ORIGINAL_MEMBERSHIP');
      if (reviewed.revision !== selection.expectedRevision)
        throw this.conflict('EMAIL_ACTION_REVIEW_CHANGED');
      if (!['confirmed', 'corrected'].includes(reviewed.disposition) ||
        reviewed.productChoice.kind !== 'proposal' || reviewed.productChoice.proposalId !== proposal.id)
        this.issue('proposal', 'REVIEWED_PRODUCT_PROPOSAL_REQUIRED');
      items.push({ original: saved, reviewed });
      nativeInput = normalizeCreateProductInput(command.operatorInput) as PreparedCanonical['nativeInput'];
    } else {
      if (proposal.originalItemId !== null || state.counterparty.choice.kind !== 'proposal' ||
        state.counterparty.choice.proposalId !== proposal.id)
        this.issue('proposal', 'REVIEWED_COMPANY_PROPOSAL_REQUIRED');
      const savedHash = original.sourceReceipt?.matching.sender.senderHash ??
        ('observedSenderHash' in original ? original.observedSenderHash : null);
      if (!savedHash || command.expectedSenderHash !== savedHash || senderMetadataHash(snapshot.message.senderText) !== savedHash)
        throw this.conflict('EMAIL_ACTION_SENDER_CHANGED');
      expectedSenderHash = savedHash;
      nativeInput = this.companies.normalizeCompanyCreateInput(command.operatorInput);
    }
    return {
      schemaVersion: 1, kind: command.kind,
      source: { threadId: snapshot.threadId, messageId: snapshot.messageId,
        jobId: job.id, generation: review.generation, sourceHash: snapshot.sourceHash,
        sourceSchemaVersion: review.sourceSchemaVersion,
        provenance: 'provenance' in original ? original.provenance : 'known',
        originalSnapshotHash: review.originalSnapshotHash },
      review: { id: review.id, revision: review.revision, counterpartyRevision: state.counterparty.revision },
      counterparty: null, items, operatorInput: command.operatorInput, nativeInput, target: null,
      proposal: { id: proposal.id, kind: proposal.kind, originalItemId: proposal.originalItemId,
        revision: proposal.revision, payload }, expectedSenderHash,
      effects: { canonical: { operation: 'create', entityType: proposal.kind,
        ...(proposal.kind === 'product' ? { lifecycleStatus: 'candidate' } : { roles: (nativeInput as { roles: string[] }).roles }) },
        audit: { action: `${proposal.kind}.created` },
        sourceLinks: { reviewId: review.id, proposalId: proposal.id,
          originalItemIds: items.map(({ original: item }) => item.id) } },
    };
  }

  private preparedCommand(action: EmailExtractionAction, prepared: DurablePrepared): ExtractionActionPrepare {
    return parseExtractionActionPrepare({
      operationId: action.prepareOperationId, reviewId: prepared.review.id,
      expectedGeneration: action.generation, expectedSourceHash: action.sourceContentHash,
      expectedOriginalHash: action.originalSnapshotHash, expectedReviewRevision: action.reviewRevision,
      expectedCounterpartyRevision: prepared.review.counterpartyRevision,
      items: prepared.items.map(({ reviewed }) => ({ originalItemId: reviewed.itemId, expectedRevision: reviewed.revision })),
      kind: prepared.kind, operatorInput: prepared.operatorInput,
      ...('proposal' in prepared ? { proposal: { id: prepared.proposal.id, expectedRevision: prepared.proposal.revision },
        ...(prepared.kind === 'company.create' ? { expectedSenderHash: prepared.expectedSenderHash } : {}) }
        : prepared.kind === 'supplier_price.update' ? { target: prepared.nativeInput.supplierPriceCommand!.target }
        : prepared.kind === 'sales_order.add' ? { target: prepared.nativeInput.salesOrderCommand!.target }
        : prepared.kind === 'quotation.add' ? { target: prepared.nativeInput.quotationCommand!.target }
        : prepared.target ? { target: { id: prepared.target.id, updatedAt: prepared.target.updatedAt,
          linesHash: prepared.target.linesHash, lineIds: prepared.target.lineIds } } : {}),
    });
  }

  private readPrepared(fence: ExtractionActionSourceFence, action: EmailExtractionAction): DurablePrepared {
    if (isMinimized(action.preparedJson)) throw this.conflict('EMAIL_ACTION_EXPIRED');
    const prepared = action.preparedJson as unknown as DurablePrepared;
    if (hash(prepared) !== action.preparedHash || prepared.kind !== action.kind ||
      prepared.review.id !== action.reviewId || prepared.source.threadId !== fence.snapshot.threadId ||
      prepared.source.messageId !== fence.snapshot.messageId)
      throw new Error('Invalid durable action identity');
    return prepared;
  }

  private async projectCanonical(fence: ExtractionActionSourceFence, action: EmailExtractionAction, prepared: PreparedCanonical) {
    const { actor, tx } = fence;
    const withheld = () => ({ schemaVersion: 1, status: 'withheld', reason: 'current_action_access_required' });
    try { this.requirePermissions(actor, false, prepared.kind); }
    catch (error) { if (error instanceof ForbiddenException) return withheld(); throw error; }
    if (action.committedAt) {
      const receipt = action.receiptJson as unknown as { canonical: { id: string } };
      const found = prepared.kind === 'company.create'
        ? await tx.crmCompany.findFirst({ where: { tenantId: actor.tenantId, id: receipt.canonical.id, ...companyVisibilityWhere(actor) }, select: { id: true } })
        : await tx.catalogProduct.findFirst({ where: { tenantId: actor.tenantId, id: receipt.canonical.id }, select: { id: true } });
      if (!found) return withheld();
    }
    const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
    if (!clock) throw new Error('Action database clock unavailable');
    let reason: string | null = null, writeAllowed = true;
    try {
      await this.reviews.assertActionWriteAuthority(fence);
      this.requirePermissions(actor, true, prepared.kind);
    } catch (error) { if (!(error instanceof ForbiddenException)) throw error; writeAllowed = false; }
    if (!action.committedAt) {
      if (action.expiresAt <= clock.now) reason = 'expired';
      else {
        try {
          const command = this.preparedCommand(action, prepared);
          await this.reviews.assertActionSourceCurrent(fence, command);
          if (hash(await this.buildPrepared(fence, command)) !== action.preparedHash)
            throw this.conflict('EMAIL_ACTION_PREVIEW_CHANGED');
          if (await tx.emailExtractionAction.findFirst({ where: { tenantId: actor.tenantId,
            reviewId: action.reviewId, committedAt: { not: null },
            consumptionAnchorsJson: { array_contains: action.consumptionAnchorsJson as Prisma.InputJsonValue } } }))
            reason = 'proposal_consumed';
        } catch (error) {
          if (!(error instanceof ConflictException || error instanceof BadRequestException || error instanceof NotFoundException)) throw error;
          reason = 'source_or_proposal_changed';
        }
      }
    }
    return { schemaVersion: 1, status: action.committedAt ? 'applied' : 'prepared', actionId: action.id,
      operationId: action.prepareOperationId, preparedHash: action.preparedHash,
      createdAt: action.createdAt.toISOString(), expiresAt: action.expiresAt.toISOString(),
      eligibility: { eligible: !action.committedAt && reason === null && writeAllowed,
        reason: reason ?? (!writeAllowed ? 'write_authority_required' : null) },
      prepared, receipt: action.receiptJson, committedAt: action.committedAt?.toISOString() ?? null };
  }

  private async assertSupplierSourceAvailable(fence: ExtractionActionSourceFence) {
    // The source thread/message are already pinned by the shared Inbox fence.
    // Supplier inquiry/response evidence remains owned by the U14 workflow.
    const { tx, actor, snapshot } = fence;
    const thread = await tx.salesIntakeThread.findFirstOrThrow({ where: { tenantId: actor.tenantId, id: snapshot.threadId } });
    const owned = ['supplier_inquiry', 'supplier_response', 'proc_supplier_response', 'supplier_offer'].includes(thread.linkedEntityType ?? '') ||
      await tx.procSupplierResponse.findFirst({ where: { tenantId: actor.tenantId,
        OR: [{ sourceThreadId: snapshot.threadId }, { sourceMessageId: snapshot.messageId }] }, select: { id: true } });
    if (owned) this.issue('source', 'SUPPLIER_RESPONSE_WORKFLOW_REQUIRED');
  }

  private async pinCanon(
    tx: Db,
    actor: AuthUser,
    companyId: string,
    contactId: string | null,
    productIds: string[],
  ) {
    await tx.$queryRaw`SELECT id FROM crm_companies WHERE "tenantId"=${actor.tenantId} AND id=${companyId}::uuid FOR UPDATE`;
    const company = await tx.crmCompany.findFirst({
      where: {
        tenantId: actor.tenantId,
        id: companyId,
        isActive: true,
        ...companyVisibilityWhere(actor),
      },
      select: { id: true },
    });
    if (!company)
      throw new NotFoundException('Current action company not found');
    if (contactId) {
      await tx.$queryRaw`SELECT c.id FROM crm_contacts c JOIN crm_companies p ON p.id=c."companyId" WHERE p."tenantId"=${actor.tenantId} AND p.id=${companyId}::uuid AND c.id=${contactId}::uuid FOR SHARE OF c`;
      if (
        !(await tx.crmContact.findFirst({
          where: {
            id: contactId,
            companyId,
            isActive: true,
            company: { tenantId: actor.tenantId },
          },
        }))
      )
        throw new NotFoundException('Current action contact not found');
    }
    for (const id of [...new Set(productIds)].sort()) {
      await tx.$queryRaw`SELECT id FROM catalog_products WHERE "tenantId"=${actor.tenantId} AND id=${id}::uuid FOR SHARE`;
      if (
        !(await tx.catalogProduct.findFirst({
          where: { tenantId: actor.tenantId, id, isActive: true },
          select: { id: true },
        }))
      )
        throw new NotFoundException('Current action product not found');
    }
  }

  private async pinTarget(
    fence: ExtractionActionSourceFence,
    expected: Extract<ExtractionActionPrepare, { kind: 'rfq.add' }>['target'],
    companyId: string,
    added: number,
    contactId: string | null,
  ) {
    const { tx, actor } = fence;
    await tx.$queryRaw`SELECT id FROM sales_rfqs WHERE "tenantId"=${actor.tenantId} AND id=${expected.id}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT l.id FROM sales_rfq_lines l JOIN sales_rfqs r ON r.id=l."rfqId" WHERE r."tenantId"=${actor.tenantId} AND r.id=${expected.id}::uuid ORDER BY l."lineNo", l.id FOR SHARE OF l`;
    const target = await tx.salesRfq.findFirst({
      where: { tenantId: actor.tenantId, id: expected.id },
      include: { lines: { orderBy: [{ lineNo: 'asc' }, { id: 'asc' }] } },
    });
    if (!target || target.requesterCompanyId !== companyId || target.requesterContactId !== contactId)
      throw new NotFoundException('Current action target not found');
    const linesHash = hash(target.lines);
    const lineIds = target.lines.map((line) => line.id);
    if (
      target.updatedAt.toISOString() !==
        new Date(expected.updatedAt).toISOString() ||
      linesHash !== expected.linesHash ||
      hash(lineIds) !== hash(expected.lineIds)
    )
      throw this.conflict('EMAIL_ACTION_TARGET_CHANGED');
    if (['converted', 'lost', 'closed', 'cancelled'].includes(target.status))
      this.issue('target', 'RFQ_CLOSED');
    if (lineIds.length + added > 500) this.issue('items', 'RFQ_LINE_LIMIT');
    const { lines: _lines, ...header } = target;
    return {
      id: target.id,
      updatedAt: target.updatedAt.toISOString(),
      linesHash,
      lineIds,
      headerHash: hash(header),
    };
  }

  private async lockAction(tx: Db, id: string, tenantId: string) {
    await tx.$queryRaw`SELECT id FROM email_extraction_actions WHERE "tenantId"=${tenantId} AND id=${id}::uuid FOR UPDATE`;
    return tx.emailExtractionAction.findFirstOrThrow({
      where: { tenantId, id },
    });
  }

  private async consumedRfq(tx: Db, action: EmailExtractionAction) {
    const anchors = action.consumptionAnchorsJson as Array<{ originalItemId: string; family: string; targetScope: string }>;
    const committed = await tx.emailExtractionAction.findMany({
      where: { tenantId: action.tenantId, reviewId: action.reviewId, committedAt: { not: null } },
      orderBy: [{ committedAt: 'asc' }, { id: 'asc' }],
    });
    return committed.find(previous => (previous.consumptionAnchorsJson as typeof anchors).some(saved =>
      anchors.some(anchor => anchor.originalItemId === saved.originalItemId &&
        anchor.family === saved.family && anchor.targetScope === saved.targetScope))) ?? null;
  }

  private async project(
    fence: ExtractionActionSourceFence,
    action: EmailExtractionAction,
  ) {
    const { actor, tx } = fence;
    if (isMinimized(action.preparedJson)) {
      this.requirePermissions(actor, false, action.kind as ExtractionActionPrepare['kind']);
      return { schemaVersion: 1, status: 'expired', actionId: action.id, operationId: action.prepareOperationId,
        preparedHash: action.preparedHash, createdAt: action.createdAt.toISOString(), expiresAt: action.expiresAt.toISOString(),
        eligibility: { eligible: false, reason: 'expired' }, prepared: null, receipt: null, committedAt: null, payloadMinimized: true };
    }
    const prepared = this.readPrepared(fence, action);
    if ('proposal' in prepared) return this.projectCanonical(fence, action, prepared);
    let canRead = true;
    try { this.requirePermissions(actor, false, prepared.kind); }
    catch (error) { if (!(error instanceof ForbiddenException)) throw error; canRead = false; }
    if (prepared.nativeInput.quotationPreview?.effects.linkedRfqId && !actor.permissions.includes('rfq.read')) canRead = false;
    if (!canRead)
      return {
        schemaVersion: 1,
        status: 'withheld',
        reason: 'current_action_access_required',
      };
    try {
      await this.pinCanon(
        tx,
        actor,
        prepared.nativeInput.requesterCompanyId,
        prepared.nativeInput.requesterContactId,
        prepared.nativeInput.lines.map((line) => line.productId),
      );
    } catch (error) {
      if (!(error instanceof NotFoundException)) throw error;
      return {
        schemaVersion: 1,
        status: 'withheld',
        reason: 'current_action_access_required',
      };
    }
    if (action.committedAt) {
      const receipt = action.receiptJson as unknown as { canonical: { id: string } };
      const target = prepared.kind === 'supplier_price.update'
        ? await tx.catalogSupplierProductLink.findFirst({ where: { id: receipt.canonical.id,
          productId: prepared.nativeInput.supplierPriceCommand!.productId,
          supplierCompanyId: prepared.nativeInput.requesterCompanyId, product: { tenantId: actor.tenantId }, supplierCompany: { tenantId: actor.tenantId } }, select: { id: true } })
        : prepared.kind.startsWith('sales_order.')
        ? await tx.salesOrder.findFirst({ where: { tenantId: actor.tenantId, id: receipt.canonical.id,
          companyId: prepared.nativeInput.requesterCompanyId }, select: { id: true } })
        : prepared.kind.startsWith('quotation.')
        ? await tx.salesQuotation.findFirst({ where: { tenantId: actor.tenantId, id: receipt.canonical.id,
          requesterCompanyId: prepared.nativeInput.requesterCompanyId }, select: { id: true } })
        : await tx.salesRfq.findFirst({ where: { tenantId: actor.tenantId, id: receipt.canonical.id,
          requesterCompanyId: prepared.nativeInput.requesterCompanyId }, select: { id: true } });
      if (!target)
        return { schemaVersion: 1, status: 'withheld', reason: 'current_action_access_required' };
    }
    const [clock] = await tx.$queryRaw<
      Array<{ now: Date }>
    >`SELECT clock_timestamp() AS now`;
    if (!clock) throw new Error('Action database clock unavailable');
    let reason: string | null = null;
    if (!action.committedAt) {
      if (action.expiresAt <= clock.now) reason = 'expired';
      else {
        try {
          await this.reviews.assertActionSourceCurrent(fence, {
            expectedGeneration: action.generation,
            expectedSourceHash: action.sourceContentHash,
            expectedOriginalHash: action.originalSnapshotHash,
            expectedReviewRevision: action.reviewRevision,
          });
          const current = await this.buildPrepared(
            fence,
            this.preparedCommand(action, prepared),
          );
          if (hash(current) !== action.preparedHash)
            throw this.conflict('EMAIL_ACTION_PREVIEW_CHANGED');
        } catch (error) {
          if (
            !(
              error instanceof ConflictException ||
              error instanceof BadRequestException ||
              error instanceof NotFoundException
            )
          )
            throw error;
          reason =
            error instanceof NotFoundException
              ? 'target_changed'
              : 'source_or_target_changed';
        }
      }
    }
    let writeAllowed = true;
    try {
      await this.reviews.assertActionWriteAuthority(fence);
      this.requirePermissions(actor, true, prepared.kind);
    } catch (error) {
      if (!(error instanceof ForbiddenException)) throw error;
      writeAllowed = false;
    }
    // Historical receipt recovery is independent of generation eligibility.
    const projection = {
      schemaVersion: 1,
      status: action.committedAt ? 'applied' : 'prepared',
      actionId: action.id,
      operationId: action.prepareOperationId,
      preparedHash: action.preparedHash,
      createdAt: action.createdAt.toISOString(),
      expiresAt: action.expiresAt.toISOString(),
      eligibility: {
        eligible:
          action.committedAt === null && reason === null && writeAllowed,
        reason: reason ?? (!writeAllowed ? 'write_authority_required' : null),
      },
      prepared,
      receipt: action.receiptJson,
      committedAt: action.committedAt?.toISOString() ?? null,
    };
    return (prepared.kind.startsWith('quotation.') || prepared.kind.startsWith('sales_order.')) ? withScrubbedPricing(projection, actor) : projection;
  }

  private issue(field: string, code: string): never {
    throw new BadRequestException({
      code: 'EMAIL_ACTION_INELIGIBLE',
      issues: [{ field, code }],
    });
  }
  private u1PrepareRequestHash(threadId: string, messageId: string, command: ExtractionActionPrepare, raw: unknown): string | null {
    if (command.kind !== 'rfq.create' && command.kind !== 'rfq.add') return null;
    // U1 hashed parsed/trimmed fields while preserving UUID case. Reconstruct
    // only that accepted RFQ wire identity; never rewrite an immutable row.
    const supplied = raw as Extract<ExtractionActionPrepare, { kind: 'rfq.create' | 'rfq.add' }>;
    const legacy = { ...command, operationId: supplied.operationId, reviewId: supplied.reviewId,
      items: command.items.map((item, index) => ({ ...item, originalItemId: supplied.items[index]!.originalItemId })) };
    if (command.kind === 'rfq.create') {
      const original = raw as Extract<ExtractionActionPrepare, { kind: 'rfq.create' }>;
      return hash({ threadId, messageId, command: { ...legacy,
        operatorInput: { ...command.operatorInput, responsibleUserId: original.operatorInput.responsibleUserId } } });
    }
    const original = raw as Extract<ExtractionActionPrepare, { kind: 'rfq.add' }>;
    return hash({ threadId, messageId, command: { ...legacy,
      target: { ...command.target, id: original.target.id, lineIds: original.target.lineIds } } });
  }
  private conflict(code: string) {
    return new ConflictException({
      code,
      message:
        'Recover this operation or explicitly prepare again from current review',
    });
  }
  private async lockOperations(tx: Db, tenantId: string, operationIds: string[]) {
    // Source locks -> sorted operation UUIDs -> action lock. The durable guard
    // uses the same keys/order across preparation and confirmation columns.
    for (const operationId of [...new Set(operationIds)].sort()) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(
        ${'email-extraction-action-operation:' + tenantId + ':' + operationId}, 0))`;
    }
  }
  private async persist<T>(
    work: (tx: Db) => Promise<T>,
    operationId?: string,
    retryPrepare = true,
  ): Promise<T> {
    const unavailable = () =>
      new ServiceUnavailableException({
        code: 'EMAIL_ACTION_PERSISTENCE_UNAVAILABLE',
        operationId: operationId ?? null,
        acknowledgement: operationId ? 'unknown' : null,
      });
    if (!this.prisma.connectionEnabled) throw unavailable();
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.prisma.$transaction(work, { timeout: 30_000 });
      } catch (error) {
        if (error instanceof HttpException) throw error;
        // Different sources do not share parent locks. After a unique-operation
        // race, release the failed transaction and recheck identity/access once.
        if (
          retryPrepare && operationId &&
          attempt === 0 &&
          error !== null &&
          typeof error === 'object' &&
          'code' in error &&
          error.code === 'P2002'
        )
          continue;
        if (!retryPrepare && error !== null && typeof error === 'object' && 'code' in error && error.code === 'P2002')
          throw this.conflict('EMAIL_ACTION_NATIVE_UNIQUENESS_CONFLICT');
        throw unavailable();
      }
    }
  }
}
