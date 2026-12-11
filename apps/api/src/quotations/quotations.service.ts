import type { SupplierTierBasis } from '../procurement/supplier-price-tiers';
import { assertQuotationQuantities, assertQuotationReadyForIssue, hasUnpricedRequestLines, hasUnresolvedQuotationQuantity, knownQuotationQuantity, quotationQuantityRequired } from './quotation-quantity';
import { markQuotationMarginBreaches, quotationMarginBreaches } from './quotation-margin-floor';
import { resolveParticipants, type ParticipantsInput } from '../common/transaction-participants';
import { createHash, randomUUID } from 'node:crypto';
import {
  forwardRef,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { stableStringify } from '../common/idempotency.service';
import { noIdempotencyEffect } from '../common/idempotency-retention';
import { isHumanPrincipal, type AuthUser } from '../auth/auth.types';
import { companyVisibilityWhere } from '../companies/company-visibility';
import {
  quotationStatusAxesConflict,
  quotationStatusAxesConflictMessage,
} from './quotation-status-axes';
import {
  quotationVatAmount,
  resolveQuotationVatBasis,
  vatRatePercent,
  UNRESOLVED_QUOTATION_VAT,
} from './quotation-vat';
import { VatService } from '../vat/vat.service';
import type { VatRuleDto } from '../vat/vat.types';
import { canReadSupplierTiers } from '../auth/supplier-tier-visibility';
import { withScrubbedPricing } from '../auth/sensitive-pricing';
import { AlertsService } from '../alerts/alerts.service';
import { CurrenciesService } from '../currencies/currencies.service';
import { HandoffsService } from '../handoffs/handoffs.service';
import { PricingService } from '../pricing/pricing.service';
import { RfqsService } from '../rfqs/rfqs.service';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import { AuditService } from '../users/audit.service';
import {
  cloneDefaultQuotations,
  DEFAULT_QUOTATIONS,
  type QuotationRecord,
} from './quotations.seed';
import { normalizeLinkedRfqId } from './quotations.types';
import type {
  CreateQuotationRequest,
  DocumentLegalStatusInfo,
  DecideQuotationApprovalDto,
  LinkedSalesOrderSummary,
  QuotationApprovalContext,
  QuotationLayoutInputRow,
  QuotationLayoutRow,
  QuotationLine,
  QuotationNotOfferedLine,
  QuotationListItem,
  QuotationPricingPreview,
  QuotationRevision,
  QuotationRevisionSummary,
  QuotationVatSnapshot,
  QuotationWorkspace,
  RequestQuotationApprovalDto,
  SupplierAwardPricingSnapshot,
  UpdateQuotationRowsCommand,
  UpdateQuotationVatRuleCommand,
  UpdateDocumentLegalStatusDto,
  ReviewedQuotationCommand,
} from './quotations.types';
import {
  normalizedQuotationLayoutRows,
  quotationRevisionSnapshotHash,
  quotationRevisionWorkspaceView,
} from './quotation-revision-snapshot';

type AwardedPricingGroup = Prisma.ProcDemandGroupGetPayload<{
  include: {
    demandAwards: {
      include: {
        demandItem: true;
        offer: {
          include: {
            supplierInquiry: {
              select: { supplierCompanyId: true };
            };
          };
        };
      };
    };
  };
}>;

type QuotationApprovalAction = 'request' | 'approve' | 'reject';
const MAX_APPROVAL_REASON_LENGTH = 1000;

@Injectable()
export class QuotationsService implements OnModuleInit {
  private readonly logger = new Logger(QuotationsService.name);
  // Per-tenant in-memory store (BUG-135 Phase B): one bucket per tenantId so a
  // tenant's quotation lookups only ever see its own records — fixing the
  // cross-tenant read leak that the single shared array + cachedTenantId allowed.
  // Stores the load PROMISE so concurrent cold loads for the same tenant share
  // one load and a rejected load is never left cached. Mirrors ClaimsService.
  private quotationsByTenant = new Map<string, Promise<QuotationRecord[]>>();
  private readonly approvalOperationsInMemory = new Map<
    string,
    { requestHash: string; response: QuotationWorkspace }
  >();
  private readonly approvalTransitionsInFlight = new Map<
    string,
    Promise<QuotationWorkspace>
  >();
  private readonly rowMutationQueues = new Map<string, Promise<void>>();
  private readonly reviewedWritesByTenant = new Set<string>();

  constructor(
    private readonly rfqsService: RfqsService,
    private readonly prismaService: PrismaService,
    @Inject(forwardRef(() => SalesOrdersService))
    private readonly salesOrdersService: SalesOrdersService,
    private readonly auditService: AuditService,
    private readonly pricingService: PricingService,
    @Inject(forwardRef(() => AlertsService))
    private readonly alertsService: AlertsService,
    private readonly tenantContext: TenantContextService,
    private readonly handoffsService: HandoffsService,
    private readonly currenciesService: CurrenciesService,
    private readonly vatService: VatService,
  ) {}

  async onModuleInit(): Promise<void> {
    const isConnected = await this.prismaService.connectIfConfigured();

    if (!isConnected) {
      return;
    }

    // Buckets load lazily per tenant via getQuotations(); only seed at startup.
    await this.seedIfNeeded();
  }

  /**
   * The current tenant's quotation bucket, loaded from the DB on first access.
   * Every read AND write goes through this, so all access is scoped to the
   * requesting tenant and never sees/mutates another tenant's quotation.
   */
  private getQuotations(): Promise<QuotationRecord[]> {
    const tid = this.tenantContext.getTenantId();
    // Durable reviewed actions may commit before their acknowledgement/cache
    // publication. Ordinary DB reads must still observe those commits.
    if (this.prismaService.connectionEnabled && this.reviewedWritesByTenant.has(tid)) return this.loadFromPrisma();
    return this.quotationsByTenant.get(tid) ?? this.loadBucket(tid);
  }

  /**
   * Loads a tenant's bucket and caches the load PROMISE — set synchronously
   * before any await so concurrent cold callers share one load, and dropped on
   * failure so a rejected load is never left cached (the next call retries).
   */
  private loadBucket(tid: string): Promise<QuotationRecord[]> {
    const bucket = (
      this.prismaService.connectionEnabled
        ? this.loadFromPrisma()
        : Promise.resolve(cloneDefaultQuotations())
    ).catch((err) => {
      this.quotationsByTenant.delete(tid);
      throw err;
    });
    this.quotationsByTenant.set(tid, bucket);
    return bucket;
  }

  async listQuotations(
    query?: string,
    companyId?: string,
    status?: string,
    linkedRfqId?: string,
  ): Promise<QuotationListItem[]> {
    const normalizedRfqId = normalizeLinkedRfqId(linkedRfqId);
    const quotations = await this.getQuotations();
    const normalizedQuery = query?.trim().toLowerCase();

    return quotations
      .filter(({ quotation, revisions }) => {
        if (normalizedRfqId && quotation.linkedRfqId !== normalizedRfqId) {
          return false;
        }
        if (companyId && quotation.requesterCompanyId !== companyId) {
          return false;
        }

        if (status && quotation.status !== status) {
          return false;
        }

        if (!normalizedQuery) {
          return true;
        }

        return [
          quotation.quotationNo,
          quotation.requesterCompanyName,
          quotation.linkedRfqNo,
          quotation.notes,
          ...revisions.flatMap((revision) =>
            revision.lines.map((line) => line.requestedText),
          ),
        ]
          .join(' ')
          .toLowerCase()
          .includes(normalizedQuery);
      })
      .map(({ quotation }) => quotation);
  }

  /**
   * Rules the current tenant may explicitly select on a quotation. This is
   * narrower than Settings → VAT: only persisted, active rows can be stored in
   * SalesQuotation.vatRuleId (a UUID column).
   */
  async listSelectableVatRules(): Promise<VatRuleDto[]> {
    const tenantId = this.tenantContext.getTenantId();
    if (this.prismaService.connectionEnabled) {
      const rules = await this.prismaService.vatRule.findMany({
        where: { tenantId, isActive: true },
        orderBy: [{ countryCode: 'asc' }, { ruleType: 'asc' }],
        select: {
          id: true,
          countryCode: true,
          ruleType: true,
          rate: true,
          label: true,
          isDefault: true,
          isActive: true,
        },
      });
      return rules.map((rule) => ({
        ...rule,
        ruleType: rule.ruleType as VatRuleDto['ruleType'],
        rate: Number(rule.rate),
      }));
    }

    // The disconnected development fallback has no persistable UUID rules.
    // Do not offer synthetic defaults / mem-* IDs that the write contract
    // cannot safely store in the production UUID column.
    return (await this.vatService.list(tenantId)).filter(
      (rule) =>
        rule.isActive &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          rule.id,
        ),
    );
  }

  /**
   * Quotations whose current amounts a service account may read. Without a markup
   * rule the pricing engine sets the selling price to the cost, so an unsent draft
   * can carry the purchase price under unitPrice. Only a sent revision, or a draft
   * this account priced itself with no line priced by the engine, is safe.
   */
  async getServiceVisiblePriceIds(actorId: string): Promise<Set<string>> {
    const quotations = await this.getQuotations();
    return new Set(
      quotations
        .filter((record) => {
          const revision = this.getCurrentRevision(record);
          if (revision.sentAt) return true;
          return (
            record.quotation.createdByServiceUserId === actorId &&
            revision.lines.every(
              (line) => !line.pricingBasisSource && !line.pricingBasisSnapshot,
            )
          );
        })
        .map((record) => record.quotation.id),
    );
  }

  async getRevisionSupplierTiers(quotationId: string, revisionId: string, actor: AuthUser) {
    if (actor.tenantId !== this.tenantContext.getTenantId() || !actor.permissions.includes('quotation.read') || !canReadSupplierTiers(actor))
      throw new ForbiddenException('Supplier pricing access is required');
    const quotation = await this.getQuotationRecord(quotationId);
    const revision = quotation.revisions.find(item => item.revisionId === revisionId);
    if (!revision) throw new NotFoundException('Quotation revision not found');
    return revision.lines.flatMap(line => {
      const awards = line.pricingBasisSnapshot?.awards ?? [];
      if (!awards.some(award => award.tierPricingBasis)) return [];
      return [{ id: line.id, quantity: line.quantity, awards: awards.map(award => ({
        awardId: award.awardId, supplierValidUntil: award.supplierValidUntil, tierPricingBasis: award.tierPricingBasis ?? null,
      })) }];
    });
  }

  async getQuotationWorkspace(
    quotationId: string,
    actor?: AuthUser,
  ): Promise<QuotationWorkspace> {
    const quotation = await this.getQuotationRecord(quotationId);
    // Revisions written before FEAT-141 carry no position; work it out for the
    // reader without writing it back, which would move the snapshot hash a
    // pending approval is bound to.
    const vat = this.getCurrentRevision(quotation).vat
      ? undefined
      : await this.resolveVatSnapshot(quotation);
    return this.buildWorkspaceFromRecord(
      quotation,
      actor,
      await this.buildLinkedRfq(quotation.quotation.linkedRfqId),
      vat,
      this.prismaService.connectionEnabled && quotation.quotation.status === 'draft'
        ? await quotationMarginBreaches(this.prismaService, this.tenantContext.getTenantId(),
            this.getCurrentRevision(quotation).lines, this.pricingService.getMinimumMarginPct())
        : undefined,
    );
  }

  private buildWorkspaceFromRecord(
    quotation: QuotationRecord,
    actor: AuthUser | undefined,
    linkedRfq: QuotationWorkspace['linkedRfq'],
    /** Resolved for display when the stored revision has none pinned yet. */
    resolvedVat?: QuotationVatSnapshot,
    liveBreaches?: Map<string, number>,
  ): QuotationWorkspace {
    const rawCurrentRevision = this.getCurrentRevision(quotation);
    // Hashed from what is stored, before the display-only position is added.
    const currentRevisionSnapshotHash =
      quotationRevisionSnapshotHash(rawCurrentRevision);
    const currentRevision = quotationRevisionWorkspaceView(rawCurrentRevision);
    if (resolvedVat && !currentRevision.vat) currentRevision.vat = resolvedVat;
    if (liveBreaches) markQuotationMarginBreaches(currentRevision.lines, liveBreaches);
    const quotationHeader = liveBreaches && liveBreaches.size > 0 && !quotation.quotation.approvalRequired
      ? { ...quotation.quotation, approvalRequired: true, approvalState: 'required' }
      : quotation.quotation;
    const workspace: QuotationWorkspace = {
      quotation: quotationHeader,
      currentRevision,
      lastSentRevision: this.getLastSentRevision(quotation),
      currentRevisionSnapshotHash,
      revisions: this.mapRevisionSummaries(quotation.revisions),
      linkedRfq,
      linkedSalesOrder: quotation.linkedSalesOrder,
      pricingPreview: this.buildPricingPreview(currentRevision),
      timeline: quotation.timeline,
    };

    // Default-deny scrub of cost/margin fields per FEAT-069 / brief §5.5.
    // When actor is omitted (internal callers like SalesOrdersService.createFromQuotation)
    // we return the unscrubbed view since the caller already operates inside
    // the trusted in-memory layer and needs the cost data to compute margins.
    return actor ? withScrubbedPricing(workspace, actor) : workspace;
  }

  // BUG-138: in-flight guard keyed by tenant + rfqId. The find-existing idempotency check
  // below and the eventual insert are separated by awaits, so two concurrent
  // "Create quotation" clicks both pass the check before either inserts → two
  // quotations from one RFQ. Sharing one promise per RFQ (set synchronously,
  // before any await) collapses concurrent conversions; the find-existing check
  // still covers the sequential (already-done) retry.
  private readonly conversionsInFlight = new Map<
    string,
    Promise<QuotationWorkspace>
  >();

  async createFromRfq(
    rfqId: string,
    actor: AuthUser,
  ): Promise<QuotationWorkspace> {
    const conversionKey = JSON.stringify([
      this.tenantContext.getTenantId(),
      rfqId,
    ]);
    const inFlight = this.conversionsInFlight.get(conversionKey);
    if (inFlight) {
      const existing = await inFlight;
      // Deduplicate the mutation, never another actor's pricing projection.
      return this.getQuotationWorkspace(existing.quotation.id, actor);
    }

    const promise = this.rfqsService
      .withRfqWriteLock(rfqId, () => this.createFromRfqImpl(rfqId, actor))
      .finally(() => {
        this.conversionsInFlight.delete(conversionKey);
      });
    this.conversionsInFlight.set(conversionKey, promise);
    return promise;
  }

  private async createFromRfqImpl(
    rfqId: string,
    actor: AuthUser,
  ): Promise<QuotationWorkspace> {
    const rfq = await this.rfqsService.getRfqWorkspace(rfqId);
    const quotations = await this.getQuotations();
    const existing = quotations.find(
      (entry) => entry.quotation.linkedRfqId === rfqId,
    );

    if (existing) {
      return this.getQuotationWorkspace(existing.quotation.id, actor);
    }

    const quotationId = randomUUID();
    const quotationNo = this.nextQuotationNo(quotations);
    const createdAt = new Date().toISOString();
    const awardedPricingGroup = await this.findAwardedPricingGroup(rfqId);
    if (hasUnresolvedQuotationQuantity(rfq.lines)) {
      throw noIdempotencyEffect(new ConflictException({
        ...quotationQuantityRequired,
        message: 'RFQ quantities are incomplete. Open a manual linked draft and enter the actual quantities and prices.',
        suggestedActions: ['create_manual_linked_draft'],
      }));
    }
    if (!awardedPricingGroup) {
      throw new UnprocessableEntityException({
        code: 'QUOTATION_PRICING_BASIS_REQUIRED',
        message:
          'Quotation creation from RFQ requires a complete awarded supplier pricing basis. No quotation was created and no price was estimated.',
        suggestedActions: [
          'record_supplier_offer',
          'award_supplier_offer',
          'create_quotation_with_explicit_prices',
        ],
      });
    }
    // BUG-147: validity must be in the FUTURE or createFromQuotation's expiry
    // guard rejects every conversion. Default = +30 days (same as createQuotation).
    const defaultValidUntil = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    const notOfferedLines = this.notOfferedLinesFromSourcing(
      rfq.lines,
      awardedPricingGroup,
    );
    const excludedIds = new Set(notOfferedLines.map((line) => line.rfqLineId));
    const awardedPricing = await this.buildLinesFromAwardedBasis(
      rfq.lines.filter((line) => !excludedIds.has(line.id)),
      awardedPricingGroup,
      createdAt,
      rfq.rfq.participants?.pricingParty.companyId ?? rfq.rfq.requesterCompanyId ?? undefined,
    );
    const currencyCode = awardedPricingGroup.baseCurrency;
    const validUntil = awardedPricing.validUntil ?? defaultValidUntil;
    const lines = awardedPricing.lines;
    const totalAmount = this.sumLines(lines, currencyCode);

    const quotationRecord: QuotationRecord = {
      quotation: {
        id: quotationId,
        quotationNo,
        status: 'draft',
        currentRevisionNo: 1,
        requesterCompanyName: rfq.rfq.requesterCompanyName,
        requesterCompanyId: rfq.rfq.requesterCompanyId ?? undefined,
        responsibleUser: rfq.rfq.responsibleUser,
        currencyCode,
        totalAmount,
        validUntil,
        linkedRfqNo: rfq.rfq.rfqNo,
        linkedRfqId: rfq.rfq.id,
        notes: 'Draft created from RFQ conversion flow.',
        approvalRequired: false,
        approvalState: 'not required',
        customerMessage:
          'Prepare commercial text and confirm validity before send.',
      },
      revisions: [
        {
          ...(rfq.rfq.participants ? { participants: structuredClone(rfq.rfq.participants) } : {}),
          revisionId: `${quotationId}-r1`,
          revisionNo: 1,
          status: 'draft',
          createdAt,
          sentAt: null,
          currencyCode,
          exchangeRateAtQuote: await this.currenciesService.getRateForDate(
            currencyCode,
            'ILS',
            createdAt.slice(0, 10),
          ),
          validUntil,
          incoterm:
            rfq.rfq.incotermCode && rfq.rfq.incotermPlace
              ? `${rfq.rfq.incotermCode} ${rfq.rfq.incotermPlace}`
              : 'EXW Haifa',
          paymentTerms: '100% before dispatch',
          subtotal: totalAmount,
          totalAmount,
          lines,
          ...(notOfferedLines.length > 0 ? { notOfferedLines } : {}),
        },
      ],
      linkedSalesOrder: null,
      timeline: [
        {
          at: createdAt,
          label: 'Quotation created from RFQ',
          actor: rfq.rfq.responsibleUser,
        },
      ],
    };

    await this.pinVatBasis(quotationRecord);
    const breachedFloors = await this.applyMarginFloors(this.getCurrentRevision(quotationRecord).lines);
    this.applyPricingState(quotationRecord);

    // BUG-168: persist the new quotation AND the "quotation linked" update on the
    // source RFQ in ONE database transaction, so a failure of the second write
    // rolls back the first — never an orphaned quotation or an RFQ that doesn't
    // reflect its quotation. Caches are mutated only AFTER the tx commits (the
    // write-before-cache invariant from BUG-137 still holds). When the DB is
    // disabled (unit tests) the tx is skipped and only the caches are updated.
    const linkSummary = {
      id: quotationId,
      quotationNo,
      status: 'draft' as const,
      currentRevisionNo: 1,
    };
    const linkAt = new Date().toISOString();
    if (this.prismaService.connectionEnabled) {
      await this.prismaService.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM sales_rfqs WHERE "tenantId"=${actor.tenantId} AND id=${rfqId}::uuid FOR UPDATE`;
        const source = await tx.salesRfq.findFirst({ where: { id: rfqId, tenantId: actor.tenantId } });
        if (!source || source.participantsVersion !== (rfq.rfq.participantsVersion ?? 0)) throw new ConflictException('RFQ participants changed');
        await this.writeQuotationWith(tx, quotationRecord);
        await this.rfqsService.persistQuotationLinkTx(
          tx,
          rfqId,
          linkSummary,
          linkAt,
        );
      });
    }

    quotations.unshift(quotationRecord);
    if (breachedFloors.length) void this.createLowMarginAlert(quotationRecord, breachedFloors);
    await this.rfqsService.applyQuotationLinkToCache(
      rfqId,
      linkSummary,
      linkAt,
    );
    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'quotation.created_from_rfq',
      entityType: 'quotation',
      entityId: quotationRecord.quotation.id,
      entityLabel: quotationRecord.quotation.quotationNo,
      detail: { rfqId, rfqNo: rfq.rfq.rfqNo },
    });

    return this.getQuotationWorkspace(quotationId, actor);
  }

  async createQuotation(
    req: CreateQuotationRequest,
    actor: AuthUser,
  ): Promise<QuotationWorkspace> {
    const linkedRfqId = normalizeLinkedRfqId(req.linkedRfqId);
    if (linkedRfqId !== undefined) {
      return this.rfqsService.withRfqWriteLock(linkedRfqId, () =>
        this.createManualQuotation({ ...req, linkedRfqId }, actor),
      );
    }
    return this.createManualQuotation(req, actor);
  }

  /** Source/authority and canonical parents are fenced by the action runner first. */
  async prepareReviewedQuotationInTransaction(command: ReviewedQuotationCommand, actor: AuthUser, tx: Prisma.TransactionClient) {
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) throw new ForbiddenException('Quotation tenant mismatch');
    if (!/^[A-Z]{3}$/.test(command.currencyCode) || !command.lines.length ||
      command.lines.some(line => !line.productId || !line.customerPrice || !line.customerPrice.reason?.trim()))
      throw new BadRequestException({ code: 'QUOTATION_EXPLICIT_CUSTOMER_PRICE_REQUIRED' });
    const company = await tx.crmCompany.findFirst({ where: { tenantId, id: command.requesterCompanyId, isActive: true } });
    if (!company) throw new NotFoundException('Quotation customer not found');
    let saved = command.target ? await tx.salesQuotation.findFirst({ where: { tenantId, id: command.target.id } }) : null;
    const linkedRfqId = command.kind === 'quotation.create' ? command.linkedRfqId : saved?.linkedRfqId;
    let linkedRfq: Awaited<ReturnType<typeof tx.salesRfq.findFirst>> = null;
    if (linkedRfqId) {
      if (!actor.permissions.includes('rfq.read')) throw new ForbiddenException('Current RFQ read authority required');
      await tx.$queryRaw`SELECT id FROM sales_rfqs WHERE "tenantId"=${tenantId} AND id=${linkedRfqId}::uuid FOR UPDATE`;
      linkedRfq = await tx.salesRfq.findFirst({ where: { tenantId, id: linkedRfqId } });
      if (!linkedRfq || linkedRfq.requesterCompanyId !== command.requesterCompanyId ||
        ['converted', 'lost', 'closed', 'cancelled'].includes(linkedRfq.status))
        throw new ConflictException({ code: 'QUOTATION_LINKED_RFQ_CHANGED' });
    }
    if (command.target) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`quotation-rows:${tenantId}:${command.target.id}`}))`;
      await tx.$queryRaw`SELECT id FROM sales_quotations WHERE "tenantId"=${tenantId} AND id=${command.target.id}::uuid FOR UPDATE`;
      saved = await tx.salesQuotation.findFirst({ where: { tenantId, id: command.target.id } });
    }
    let draft: QuotationRecord;
    let target: null | { id: string; updatedAt: string; linesHash: string; lineIds: string[]; headerHash: string;
      revisionId: string; revisionNo: number; baseSnapshotHash: string } = null;
    let responsible: { id: string; displayName: string } | null = null;
    if (command.kind === 'quotation.add') {
      if (!saved || !command.target || saved.requesterCompanyId !== command.requesterCompanyId ||
        saved.currencyCode !== command.currencyCode || saved.linkedRfqId !== (linkedRfqId ?? null))
        throw new NotFoundException('Current quotation target not found');
      draft = this.mapPersistedQuotation(saved);
      const current = this.getCurrentRevision(draft);
      this.assertCurrentRowsCommand(current, { revisionId: command.target.revisionId, revisionNo: command.target.revisionNo,
        baseSnapshotHash: command.target.baseSnapshotHash, rows: [] });
      if (saved.status !== 'draft' || current.status !== 'draft' || saved.documentStatusLegal !== 'draft' || draft.linkedSalesOrder)
        throw new ConflictException({ code: 'QUOTATION_REVISION_NOT_EDITABLE' });
      target = { ...command.target, updatedAt: saved.updatedAt.toISOString(), linesHash: this.reviewedHash(current.lines),
        lineIds: current.lines.map(line => line.id), headerHash: this.reviewedHash(saved) };
    } else {
      if (!command.responsibleUserId || !command.validUntil || !command.incoterm || !command.paymentTerms ||
        !/^\d{4}-\d{2}-\d{2}$/.test(command.validUntil) ||
        !Number.isFinite(Date.parse(command.validUntil)) || new Date(command.validUntil).toISOString().slice(0, 10) !== command.validUntil)
        throw new BadRequestException({ code: 'QUOTATION_NATIVE_FIELDS_REQUIRED' });
      await tx.$queryRaw`SELECT id FROM auth_users WHERE "tenantId"=${tenantId} AND id=${command.responsibleUserId}::uuid FOR SHARE`;
      responsible = await tx.authUser.findFirst({ where: { tenantId, id: command.responsibleUserId, isActive: true, principalType: 'human' }, select: { id: true, displayName: true } });
      if (!responsible) throw new BadRequestException({ code: 'QUOTATION_RESPONSIBLE_REQUIRED' });
      draft = {
        quotation: { id: 'pending', quotationNo: 'pending', status: 'draft', currentRevisionNo: 1,
          requesterCompanyId: company.id, requesterCompanyName: company.displayName, responsibleUser: responsible.displayName,
          currencyCode: command.currencyCode, totalAmount: '', validUntil: command.validUntil,
          linkedRfqId: linkedRfq?.id ?? null, linkedRfqNo: linkedRfq?.rfqNo ?? null, notes: command.notes ?? '',
          approvalRequired: false, approvalState: 'not required', customerMessage: '' },
        revisions: [{ ...(linkedRfq?.participantsJson ? { participants: structuredClone(linkedRfq.participantsJson) as unknown as import('../common/transaction-participants').TransactionParticipants } : {}), revisionId: 'pending-r1', revisionNo: 1, status: 'draft', createdAt: '', sentAt: null,
          currencyCode: command.currencyCode, exchangeRateAtQuote: null, validUntil: command.validUntil,
          incoterm: command.incoterm, paymentTerms: command.paymentTerms, subtotal: '', totalAmount: '', lines: [], layoutRows: [] }],
        linkedSalesOrder: null, timeline: [],
      };
    }
    // Config rows are read on this connection; no provider or cached config is
    // allowed to manufacture the cost/VAT basis of a reviewed sale decision.
    await tx.$queryRaw`SELECT id FROM vat_rules WHERE "tenantId"=${tenantId} ORDER BY id FOR SHARE`;
    await tx.$queryRaw`SELECT key FROM system_settings WHERE "tenantId"=${tenantId} AND key='min_margin_pct' FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM exchange_rates WHERE "tenantId" IN ('default',${tenantId}) ORDER BY id FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM tenants WHERE id=${tenantId}::uuid FOR SHARE`;
    const [rules, rates, settings, tenant] = await Promise.all([
      tx.vatRule.findMany({ where: { tenantId }, orderBy: { id: 'asc' } }),
      tx.exchangeRate.findMany({ where: { tenantId: { in: ['default', tenantId] } }, orderBy: { id: 'asc' } }),
      tx.systemSettings.findMany({ where: { tenantId, key: 'min_margin_pct' } }),
      tx.tenant.findUnique({ where: { id: tenantId }, select: { country: true } }),
    ]);
    const current = this.getCurrentRevision(draft);
    const rows: QuotationLayoutInputRow[] = normalizedQuotationLayoutRows(current).map(row => {
      if (row.type !== 'product') return row;
      const line = current.lines.find(item => item.id === row.lineId)!;
      return { type: 'product', lineId: line.id, ...(line.productId ? { productId: line.productId } : {}),
        requestedText: line.requestedText, quantity: line.quantity, uom: line.uom };
    });
    rows.push(...command.lines.map(line => ({ type: 'product' as const, productId: line.productId,
      requestedText: line.requestedText, quantity: line.quantity, uom: line.uom, customerPrice: line.customerPrice })));
    const minMarginPct = Number(settings[0]?.value ?? '10');
    if (!Number.isFinite(minMarginPct)) throw new ConflictException({ code: 'QUOTATION_PRICING_BASIS_UNAVAILABLE' });
    // The row builder records an event, but preview must retain the saved
    // timeline. Detach the array so its unshift cannot mutate saved.timelineJson.
    const originalTimeline = draft.timeline;
    draft.timeline = [...originalTimeline];
    await this.applyRevisionRows(draft, { revisionId: current.revisionId, revisionNo: current.revisionNo,
      baseSnapshotHash: quotationRevisionSnapshotHash(current), rows }, actor, tx, true, minMarginPct);
    const addedLines = current.lines.slice(target?.lineIds.length ?? 0);
    addedLines.forEach((line, index) => {
      if (line.uom !== command.lines[index]!.uom) throw new BadRequestException({ code: 'QUOTATION_REVIEWED_UOM_MISMATCH' });
      line.id = `reviewed:${command.lines[index]!.originalItemId}`;
    });
    const retainedRows = rows.slice(0, rows.length - command.lines.length);
    current.layoutRows = [...retainedRows.map(row => row.type === 'product'
      ? { type: 'product' as const, lineId: row.lineId! } : { id: row.id!, type: row.type, text: row.text }),
      ...addedLines.map(line => ({ type: 'product' as const, lineId: line.id }))];
    if (!current.vat) {
      current.vat = await this.resolveVatSnapshot(draft, tx);
      current.vat.resolvedAt = '';
    }
    // Preserve an already pinned revision VAT snapshot; current configuration
    // is still part of the fingerprint and cannot silently change this intent.
    this.applyPricingState(draft);
    const preview = this.buildPricingPreview(current);
    for (const amount of [preview.subtotal, preview.vatAmount, preview.grandTotal]) {
      if (!amount && !preview.subtotal) continue;
      const numeric = this.parseAmount(amount);
      if (!Number.isFinite(numeric) || new Prisma.Decimal(numeric).abs().times(100).greaterThan(Number.MAX_SAFE_INTEGER))
        throw new BadRequestException({ code: 'QUOTATION_NATIVE_MONEY_OVERFLOW' });
    }
    const products = await tx.catalogProduct.findMany({ where: { tenantId, id: { in: command.lines.map(line => line.productId) } }, orderBy: { id: 'asc' } });
    draft.timeline = originalTimeline;
    return { draft, target, responsible,
      basisHash: this.reviewedHash({ products, rules, rates, settings, tenant,
        company: { id: company.id, displayName: company.displayName, countryCode: company.countryCode, vatRuleId: company.vatRuleId },
        linkedRfq, pricing: preview }),
      effects: { quotation: { operation: command.kind === 'quotation.create' ? 'create' : 'append', status: 'draft',
        revisionId: current.revisionId, revisionNo: current.revisionNo, lineCount: current.lines.length,
        retainedLineIds: target?.lineIds ?? [], layoutRows: current.layoutRows },
        pricing: preview, handoff: command.kind === 'quotation.create'
          ? { operation: responsible!.id === actor.id ? 'none' : 'create_pending', fromUserId: actor.id, toUserId: responsible!.id }
          : { operation: 'none' }, linkedRfqId: linkedRfq?.id ?? null } };
  }

  /** Atomic native write; no nested public writer, detached persistence or send. */
  async applyReviewedQuotationInTransaction(command: ReviewedQuotationCommand,
    expected: Awaited<ReturnType<QuotationsService['prepareReviewedQuotationInTransaction']>>,
    actor: AuthUser, tx: Prisma.TransactionClient, detail: Record<string, unknown>) {
    if (!actor.permissions.includes('quotation.manage')) throw new ForbiddenException('Current quotation management authority required');
    const current = await this.prepareReviewedQuotationInTransaction(command, actor, tx);
    if (this.reviewedHash(current) !== this.reviewedHash(expected))
      throw new ConflictException({ code: 'QUOTATION_REVIEWED_PREVIEW_CHANGED' });
    const tenantId = actor.tenantId, draft = current.draft, revision = this.getCurrentRevision(draft);
    // Flip before any native write: a committed transaction with a lost reply
    // must be visible through ordinary reads even when publication never ran.
    this.reviewedWritesByTenant.add(tenantId);
    const at = new Date().toISOString();
    const added = revision.lines.slice(current.target?.lineIds.length ?? 0);
    const ids = new Map(added.map(line => [line.id, randomUUID()]));
    for (const line of added) line.id = ids.get(line.id)!;
    revision.layoutRows = revision.layoutRows!.map(row => row.type === 'product' ? { ...row, lineId: ids.get(row.lineId) ?? row.lineId } : row);
    if (command.kind === 'quotation.create') {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`quotation-number:${tenantId}`}))`;
      const existing = await tx.salesQuotation.findMany({ where: { tenantId } });
      draft.quotation.id = randomUUID();
      draft.quotation.quotationNo = this.nextQuotationNo(existing.map(row => this.mapPersistedQuotation(row)));
      revision.revisionId = `${draft.quotation.id}-r1`;
      revision.createdAt = at;
      revision.exchangeRateAtQuote = await this.currenciesService.getRateForDate(command.currencyCode, 'ILS', at.slice(0, 10), tx);
      if (draft.quotation.linkedRfqId) await this.rfqsService.persistManualQuotationLinkTx(tx,
        draft.quotation.linkedRfqId, command.requesterCompanyId,
        { id: draft.quotation.id, quotationNo: draft.quotation.quotationNo, status: 'draft', currentRevisionNo: 1 }, at, actor.displayName);
    }
    if (revision.vat?.resolvedAt === '') revision.vat.resolvedAt = at;
    draft.timeline.unshift({ at, actor: actor.displayName, label: command.kind === 'quotation.create'
      ? 'Quotation created from reviewed inbox positions' : 'Reviewed inbox positions appended to draft' });
    if (await this.writeQuotationWith(tx, draft) !== 1) throw new NotFoundException('Quotation not found');
    if (command.kind === 'quotation.create') await this.handoffsService.createHandoff({
      entityType: 'quotation', entityId: draft.quotation.id, entityLabel: draft.quotation.quotationNo,
      fromUserId: actor.id, fromUserName: actor.displayName,
      toUserId: current.responsible!.id, toUserName: current.responsible!.displayName,
    }, { client: tx, strict: true });
    const event = await this.auditService.recordEventDurably({ actorUserId: actor.id, actorLogin: actor.login,
      action: command.kind === 'quotation.create' ? 'quotation.created' : 'quotation.rows_updated',
      entityType: 'quotation', entityId: draft.quotation.id, entityLabel: draft.quotation.quotationNo,
      detail: { ...detail, addedLineIds: added.map(line => line.id), basisHash: current.basisHash } }, randomUUID(), tx);
    const saved = await tx.salesQuotation.findFirstOrThrow({ where: { tenantId, id: draft.quotation.id } });
    const persisted = this.mapPersistedQuotation(saved);
    return { workspace: this.buildWorkspaceFromRecord(persisted, undefined, null), event,
      addedLineIds: added.map(line => line.id), beforeVersion: current.target?.baseSnapshotHash ?? null,
      afterVersion: quotationRevisionSnapshotHash(this.getCurrentRevision(persisted)), updatedAt: saved.updatedAt.toISOString() };
  }

  publishCommittedQuotation(linkedRfqId?: string | null): void {
    this.reviewedWritesByTenant.add(this.tenantContext.getTenantId());
    this.quotationsByTenant.delete(this.tenantContext.getTenantId());
    if (linkedRfqId) this.rfqsService.publishCommittedRfq();
  }

  private reviewedHash(value: unknown): string {
    return createHash('sha256').update(stableStringify(JSON.parse(JSON.stringify(value)))).digest('hex');
  }

  private async createManualQuotation(
    req: CreateQuotationRequest,
    actor: AuthUser,
  ): Promise<QuotationWorkspace> {
    const copyRfqLines = req.copyRfqLines === true;
    if (req.copyRfqLines !== undefined && (!copyRfqLines || !req.linkedRfqId || req.lines !== undefined || req.totalAmount !== undefined))
      throw noIdempotencyEffect(new BadRequestException({ code: 'QUOTATION_RFQ_COPY_INVALID' }));
    if (copyRfqLines && (!isHumanPrincipal(actor.principalType) || actor.portalCompanyId || actor.portalRole ||
      !actor.permissions.includes('rfq.read') || !actor.permissions.includes('companies.read')))
      throw noIdempotencyEffect(new ForbiddenException('Staff RFQ read access is required to copy request lines'));
    if (copyRfqLines && !this.prismaService.connectionEnabled)
      throw noIdempotencyEffect(new ConflictException('Copying the exact RFQ lines requires database storage'));

    const linkedRfq = req.linkedRfqId
      ? await this.rfqsService.getManualQuotationRfq(
          req.linkedRfqId,
          req.requesterCompanyId,
        )
      : null;
    const companyName = req.requesterCompanyName?.trim();
    if (!companyName) {
      throw new BadRequestException('requesterCompanyName is required');
    }

    // Accept either: (a) at least one valid line, or (b) totalAmount > 0
    // for document-mode quotations. Reject when both are empty so we don't
    // silently create a zero-value quotation.
    const incomingLines = (req.lines ?? []).filter((l) =>
      l.requestedText?.trim(),
    );
    const explicitTotal =
      typeof req.totalAmount === 'number'
        ? req.totalAmount
        : req.totalAmount
          ? parseFloat(String(req.totalAmount).replace(',', '.'))
          : 0;
    if (!copyRfqLines && incomingLines.length === 0 && (!explicitTotal || explicitTotal <= 0)) {
      throw new BadRequestException(
        'Provide at least one line item, or a positive totalAmount for document-mode quotation',
      );
    }

    // If caller passes requesterCompanyId, verify it belongs to the actor's tenant.
    // Otherwise a client could reference another tenant's company and cause pricing/rules
    // resolution to apply cross-tenant (pricingService uses companyId for tier/discount lookup).
    if (req.requesterCompanyId && this.prismaService.connectionEnabled) {
      const company = await this.prismaService.crmCompany.findFirst({
        where: {
          id: req.requesterCompanyId,
          tenantId: this.tenantContext.getTenantId(),
        },
        select: { id: true },
      });
      if (!company) {
        throw new BadRequestException(
          'requesterCompanyId does not belong to your tenant',
        );
      }
    }

    const quotations = await this.getQuotations();
    const quotationId = randomUUID();
    const quotationNo = this.nextQuotationNo(quotations);
    const createdAt = new Date().toISOString();
    const currencyCode = req.currencyCode?.trim() || 'USD';
    // Default validity = +30 days. Empty string sorts as 'earliest' and would make new
    // quotations look expired vs seed records with real dates.
    const defaultValidUntil = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    const validUntil = req.validUntil?.trim() || defaultValidUntil;
    const incoterm = req.incoterm?.trim() || 'EXW';
    const paymentTerms = req.paymentTerms?.trim() || '100% before dispatch';
    const responsibleUser = req.responsibleUser?.trim() || actor.displayName;

    const lines: QuotationLine[] = await Promise.all(
      incomingLines.map((line, index) => {
        const up = line.unitPrice ?? 0;
        const quantity = this.normalizeQuotationQuantity(line.quantity);
        const unitPriceMissing = quantity === null && !(Number.isFinite(up) && up > 0);
        return this.buildPricedLine(
          {
            id: `qt-${quotationId.slice(0, 8)}-${index + 1}`,
            requestedText: line.requestedText,
            productName: line.productName ?? null,
            quantity,
            uom: line.uom ?? 'pcs',
            costPrice: quantity === null ? '' : this.formatAmount(0, currencyCode),
            unitPrice: unitPriceMissing ? '' : this.formatAmount(up, currencyCode),
            lineTotal: this.quotationLineTotal(up, quantity, currencyCode),
            marginBand: quantity === null ? null : 'healthy',
            ...(unitPriceMissing ? { requiresExplicitPrice: true } : {}),
          },
          index,
          linkedRfq?.participants?.pricingParty.companyId ?? req.requesterCompanyId,
          currencyCode,
        );
      }),
    );
    // Document mode: no lines, use the explicit totalAmount the user typed.
    // Detail mode: total is derived from line items (existing behaviour).
    const totalAmount =
      copyRfqLines ? '' : lines.length > 0
        ? this.sumLines(lines, currencyCode)
        : this.formatAmount(explicitTotal, currencyCode);

    const quotationRecord: QuotationRecord = {
      quotation: {
        id: quotationId,
        quotationNo,
        status: 'draft',
        currentRevisionNo: 1,
        requesterCompanyName: companyName,
        requesterCompanyId: req.requesterCompanyId,
        responsibleUser,
        currencyCode,
        totalAmount,
        validUntil,
        linkedRfqNo: linkedRfq?.rfqNo ?? null,
        linkedRfqId: req.linkedRfqId ?? null,
        ...(actor.principalType === 'service'
          ? { createdByServiceUserId: actor.id }
          : {}),
        notes: req.notes?.trim() ?? '',
        approvalRequired: false,
        approvalState: 'not required',
        customerMessage: '',
      },
      revisions: [
        {

          revisionId: `${quotationId}-r1`,
          revisionNo: 1,
          status: 'draft',
          createdAt,
          sentAt: null,
          currencyCode,
          exchangeRateAtQuote: await this.currenciesService.getRateForDate(
            currencyCode,
            'ILS',
            createdAt.slice(0, 10),
          ),
          validUntil,
          incoterm,
          paymentTerms,
          subtotal: totalAmount,
          totalAmount,
          lines,
        },
      ],
      linkedSalesOrder: null,
      timeline: [
        {
          at: createdAt,
          label: linkedRfq
            ? `Quotation created and linked to RFQ ${linkedRfq.rfqNo}`
            : 'Quotation created',
          actor: actor.displayName,
        },
      ],
    };

    await this.pinVatBasis(quotationRecord);
    const breachedFloors = await this.applyMarginFloors(this.getCurrentRevision(quotationRecord).lines);
    this.applyPricingState(quotationRecord);

    // Persist FIRST (await + throws) so a failed insert surfaces to the user
    // instead of leaving a phantom quotation that vanishes on restart (BUG-137).
    if (req.linkedRfqId) {
      const linkSummary = {
        id: quotationId,
        quotationNo,
        status: 'draft' as const,
        currentRevisionNo: 1,
      };
      // Both aggregates commit before either cache, audit or handoff is published.
      const associate = async (tx?: Prisma.TransactionClient) => {
        const association = await this.rfqsService.persistManualQuotationLinkTx(
          tx,
          req.linkedRfqId!,
          req.requesterCompanyId,
          linkSummary,
          createdAt,
          actor.displayName || actor.login,
        );
        if (tx) {
          const source = await tx.salesRfq.findFirst({
            where: { id: req.linkedRfqId!, tenantId: actor.tenantId },
            include: { lines: { orderBy: { lineNo: 'asc' } } },
          });
          const revision = this.getCurrentRevision(quotationRecord);
          if (source?.participantsJson) revision.participants = structuredClone(source.participantsJson) as unknown as import('../common/transaction-participants').TransactionParticipants;
          if (copyRfqLines) {
            if (!source?.lines.length) throw noIdempotencyEffect(new ConflictException('The RFQ has no request lines to copy'));
            const requester = await tx.crmCompany.findFirst({
              where: { id: source.requesterCompanyId!, tenantId: actor.tenantId, ...companyVisibilityWhere(actor) },
              select: { id: true },
            });
            if (!requester) throw noIdempotencyEffect(new NotFoundException('RFQ requester is not visible'));
            quotationRecord.quotation.requesterCompanyName = source.requesterCompanyName;
            revision.lines = source.lines.map(line => ({
              id: `qt-${line.id}`, rfqLineId: line.id,
              ...(line.productId ? { productId: line.productId } : {}),
              requestedText: line.requestedText, productName: line.productName,
              quantity: line.quantity?.toNumber() ?? null, uom: line.uomCode,
              costPrice: '', unitPrice: '', lineTotal: '', marginBand: null,
              requiresExplicitPrice: true,
            }));
            this.applyPricingState(quotationRecord);
          }
        }
        quotationRecord.quotation.linkedRfqNo = association.rfqNo;
        quotationRecord.timeline[0]!.label = `Quotation created and linked to RFQ ${association.rfqNo}`;
        if (tx) await this.writeQuotationWith(tx, quotationRecord);
        return association;
      };
      const association = this.prismaService.connectionEnabled
        ? await this.prismaService.$transaction(associate)
        : await associate();
      await this.rfqsService.applyManualQuotationLinkToCache(
        req.linkedRfqId,
        association,
      );
    } else {
      await this.writeQuotation(quotationRecord);
    }

    quotations.unshift(quotationRecord);
    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'quotation.created',
      entityType: 'quotation',
      entityId: quotationRecord.quotation.id,
      entityLabel: quotationRecord.quotation.quotationNo,
    });

    void this.handoffsService.createHandoff({
      entityType: 'quotation',
      entityId: quotationRecord.quotation.id,
      entityLabel: quotationRecord.quotation.quotationNo,
      fromUserId: actor.id,
      fromUserName: actor.displayName,
      toUserName: responsibleUser,
    });

    if (breachedFloors.length) void this.createLowMarginAlert(quotationRecord, breachedFloors);
    return this.getQuotationWorkspace(quotationId, actor);
  }

  /**
   * Replace the current revision's lines with the provided set, then run
   * pricing recalculation so cost / margin / line totals are derived
   * server-side. Used by the LineItemEditor save flow (FEAT-080).
   *
   * Allowed only when the quotation is in 'draft' status — once it's been
   * sent or approved, callers must create a new revision via the existing
   * createRevision endpoint and edit there.
   *
   * Each input line keeps its existing id when the id matches a current
   * line; new lines (no matching id) get a fresh uuid. Lines whose id does
   * not appear in the input are dropped.
   */
  async updateRevisionRows(
    quotationId: string,
    command: UpdateQuotationRowsCommand,
    actor: AuthUser,
  ): Promise<QuotationWorkspace> {
    if (this.prismaService.connectionEnabled) {
      return this.updateRevisionRowsInDatabase(quotationId, command, actor);
    }
    return this.serializeMemoryRowMutation(quotationId, async () => {
      const mutation = await this.getQuotationMutationDraft(quotationId);
      const result = await this.applyRevisionRows(
        mutation.draft,
        command,
        actor,
        this.prismaService,
      );
      await this.commitQuotationDraft(mutation);
      this.recordRowMutationSideEffects(mutation.draft, actor, result);
      return this.getQuotationWorkspace(quotationId, actor);
    });
  }

  /**
   * Pin or clear the VAT rule on the current draft revision. A VAT selection
   * changes customer-visible totals, so it is revision-bound and uses the
   * same advisory lock as row edits. Sent/approved snapshots are immutable;
   * callers must create a new draft revision before changing its VAT basis.
   */
  async updateVatRule(
    quotationId: string,
    command: UpdateQuotationVatRuleCommand,
    actor: AuthUser,
  ): Promise<QuotationWorkspace> {
    this.assertQuotationVatRuleCommand(command);
    if (!this.prismaService.connectionEnabled) {
      return this.serializeMemoryRowMutation(quotationId, async () => {
        const mutation = await this.getQuotationMutationDraft(quotationId);
        const updated = await this.applyQuotationVatRule(
          mutation.draft,
          command,
          actor,
        );
        if (updated) await this.commitQuotationDraft(mutation);
        if (updated) this.recordVatRuleMutation(mutation.draft, command, actor);
        return this.getQuotationWorkspace(quotationId, actor);
      });
    }

    const tenantId = this.tenantContext.getTenantId();
    const result = await this.retryApprovalSerialization(() =>
      this.prismaService.$transaction(
        async (transaction) => {
          await transaction.$executeRaw(
            Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`quotation-rows:${tenantId}:${quotationId}`}))`,
          );
          const row = await transaction.salesQuotation.findFirst({
            where: { id: quotationId, tenantId },
          });
          if (!row) throw new NotFoundException('Quotation not found');

          const draft = this.mapPersistedQuotation(row);
          const updated = await this.applyQuotationVatRule(
            draft,
            command,
            actor,
            transaction,
          );
          if (updated) {
            const written = await this.writeQuotationWith(transaction, draft);
            if (written !== 1)
              throw new NotFoundException('Quotation not found');
          }
          return { draft, updated };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );

    if (result.updated) {
      await this.loadBucket(tenantId);
      this.recordVatRuleMutation(result.draft, command, actor);
    }
    return this.getQuotationWorkspace(quotationId, actor);
  }

  private assertQuotationVatRuleCommand(
    command: UpdateQuotationVatRuleCommand,
  ): void {
    if (
      !command ||
      typeof command.revisionId !== 'string' ||
      !command.revisionId.trim() ||
      !Number.isInteger(command.revisionNo) ||
      command.revisionNo < 1 ||
      typeof command.baseSnapshotHash !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(command.baseSnapshotHash) ||
      !Object.prototype.hasOwnProperty.call(command, 'vatRuleId') ||
      (command.vatRuleId !== null &&
        (typeof command.vatRuleId !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
            command.vatRuleId,
          )))
    ) {
      throw new BadRequestException({
        code: 'QUOTATION_VAT_RULE_COMMAND_INVALID',
        message:
          'revisionId, revisionNo, baseSnapshotHash and vatRuleId (UUID or null) are required',
      });
    }
    const allowedKeys = [
      'revisionId',
      'revisionNo',
      'baseSnapshotHash',
      'vatRuleId',
    ];
    const unknown = Object.keys(command).find(
      (key) => !allowedKeys.includes(key),
    );
    if (unknown) {
      throw new BadRequestException({
        code: 'QUOTATION_VAT_RULE_COMMAND_INVALID',
        message: `Unsupported quotation VAT field: ${unknown}`,
      });
    }
  }

  private async applyQuotationVatRule(
    quotation: QuotationRecord,
    command: UpdateQuotationVatRuleCommand,
    actor: AuthUser,
    transaction?: Prisma.TransactionClient,
  ): Promise<boolean> {
    const revision = this.getCurrentRevision(quotation);
    if (
      command.revisionId !== revision.revisionId ||
      command.revisionNo !== revision.revisionNo ||
      command.baseSnapshotHash !== quotationRevisionSnapshotHash(revision)
    ) {
      throw new ConflictException({
        code: 'STALE_QUOTATION_REVISION',
        message: 'The quotation revision changed; reload before changing VAT',
        suggestedActions: ['reload_quotation_workspace'],
      });
    }
    if (
      revision.status !== 'draft' || Boolean(revision.sentAt) ||
      !['draft', 'partially_revised'].includes(quotation.quotation.status) ||
      ['requested', 'approved'].includes(quotation.quotation.approvalState) ||
      quotation.quotation.approval?.state === 'requested' ||
      quotation.quotation.approval?.state === 'approved'
    ) {
      throw new BadRequestException({
        code: 'QUOTATION_REVISION_NOT_EDITABLE',
        message:
          'VAT can only be changed on a draft revision; create a new revision first',
      });
    }

    const tenantId = this.tenantContext.getTenantId();
    const selectedRule = command.vatRuleId
      ? await this.findActiveVatRule(command.vatRuleId, tenantId, transaction)
      : null;
    if (command.vatRuleId && !selectedRule) {
      // Same response for unknown, foreign-tenant and inactive IDs: do not
      // disclose whether another tenant owns a matching rule.
      throw new BadRequestException({
        code: 'VAT_RULE_NOT_AVAILABLE',
        message: 'Selected VAT rule is not available for this organization',
      });
    }

    const alreadySelected = command.vatRuleId
      ? quotation.quotation.vatRuleId === command.vatRuleId &&
        revision.vat?.basis === 'rule_override' &&
        revision.vat.ruleId === command.vatRuleId
      : !quotation.quotation.vatRuleId &&
        revision.vat?.basis !== 'rule_override';
    if (alreadySelected) return false;

    quotation.quotation.vatRuleId = command.vatRuleId;
    revision.vat = selectedRule
      ? this.vatRuleSnapshot(selectedRule)
      : await this.resolveVatSnapshot(quotation, transaction);
    this.applyPricingState(quotation);
    quotation.timeline.unshift({
      at: new Date().toISOString(),
      label: command.vatRuleId
        ? `VAT rule ${selectedRule!.label} selected for revision ${revision.revisionNo}`
        : `VAT rule override cleared for revision ${revision.revisionNo}`,
      actor: actor.displayName,
    });
    return true;
  }

  private async findActiveVatRule(
    ruleId: string,
    tenantId: string,
    transaction?: Prisma.TransactionClient,
  ): Promise<VatRuleDto | null> {
    if (this.prismaService.connectionEnabled) {
      const client = transaction ?? this.prismaService;
      const rule = await client.vatRule.findFirst({
        where: { id: ruleId, tenantId, isActive: true },
        select: {
          id: true,
          countryCode: true,
          ruleType: true,
          rate: true,
          label: true,
          isDefault: true,
          isActive: true,
        },
      });
      if (!rule) return null;
      return {
        ...rule,
        ruleType: rule.ruleType as VatRuleDto['ruleType'],
        rate: Number(rule.rate),
      };
    }

    const rules = await this.vatService.list(tenantId);
    return rules.find((rule) => rule.id === ruleId && rule.isActive) ?? null;
  }

  private vatRuleSnapshot(rule: VatRuleDto): QuotationVatSnapshot {
    return {
      basis: 'rule_override',
      ruleId: rule.id,
      label: rule.label,
      ratePct: vatRatePercent(rule.rate),
      resolvedAt: new Date().toISOString(),
    };
  }

  private recordVatRuleMutation(
    quotation: QuotationRecord,
    command: UpdateQuotationVatRuleCommand,
    actor: AuthUser,
  ): void {
    const revision = this.getCurrentRevision(quotation);
    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'quotation.vat_rule_updated',
      entityType: 'quotation',
      entityId: quotation.quotation.id,
      entityLabel: quotation.quotation.quotationNo,
      detail: {
        revisionNo: revision.revisionNo,
        vatRuleId: command.vatRuleId,
        basis: revision.vat?.basis ?? 'undetermined',
        ratePct: revision.vat?.ratePct ?? 0,
      },
    });
  }

  private async updateRevisionRowsInDatabase(
    quotationId: string,
    command: UpdateQuotationRowsCommand,
    actor: AuthUser,
  ): Promise<QuotationWorkspace> {
    const tenantId = this.tenantContext.getTenantId();
    const result = await this.retryApprovalSerialization(() =>
      this.prismaService.$transaction(
        async (transaction) => {
          await transaction.$executeRaw(
            Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`quotation-rows:${tenantId}:${quotationId}`}))`,
          );
          const row = await transaction.salesQuotation.findFirst({
            where: { id: quotationId, tenantId },
          });
          if (!row) throw noIdempotencyEffect(new NotFoundException('Quotation not found'));

          const draft = this.mapPersistedQuotation(row);
          const mutationResult = await this.applyRevisionRows(
            draft,
            command,
            actor,
            transaction,
          );
          const written = await this.writeQuotationWith(transaction, draft);
          if (written !== 1) throw new NotFoundException('Quotation not found');
          return { draft, mutationResult };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );

    await this.loadBucket(tenantId);
    this.recordRowMutationSideEffects(
      result.draft,
      actor,
      result.mutationResult,
    );
    return this.getQuotationWorkspace(quotationId, actor);
  }

  private async serializeMemoryRowMutation<T>(
    quotationId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const tenantId = this.tenantContext.getTenantId();
    const key = `${tenantId}:${quotationId}`;
    const previous = this.rowMutationQueues.get(key) ?? Promise.resolve();
    let release!: () => void;
    const turn = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.catch(() => undefined).then(() => turn);
    this.rowMutationQueues.set(key, tail);
    await previous.catch(() => undefined);
    try {
      return await operation();
    } finally {
      release();
      if (this.rowMutationQueues.get(key) === tail) {
        this.rowMutationQueues.delete(key);
      }
    }
  }

  private async applyRevisionRows(
    quotation: QuotationRecord,
    command: UpdateQuotationRowsCommand,
    actor: AuthUser,
    productClient: Pick<Prisma.TransactionClient, 'catalogProduct' | 'supplierMarginFloor' | 'systemSettings'>,
    retainExisting = false,
    minimumMarginPct = this.pricingService.getMinimumMarginPct(),
  ): Promise<{
    productCount: number;
    sectionCount: number;
    noteCount: number;
    breachedFloors: number[];
  }> {
    const currentRevision = this.getCurrentRevision(quotation);
    this.assertCurrentRowsCommand(currentRevision, command);
    this.assertRevisionNotReleased(currentRevision);
    if (currentRevision.status !== 'draft') {
      throw noIdempotencyEffect(new BadRequestException({
        code: 'QUOTATION_REVISION_NOT_EDITABLE',
        message:
          'Rows can only be edited while the quotation revision is in draft',
      }));
    }

    const currentLayout = normalizedQuotationLayoutRows(currentRevision);
    this.assertLayoutInvariant(currentRevision, currentLayout);
    this.assertRowsPayload(command.rows);

    const existingById = new Map(
      currentRevision.lines.map((line) => [line.id, line]),
    );
    const currentStructuralIds = new Set(
      currentLayout
        .filter(
          (row): row is Extract<QuotationLayoutRow, { id: string }> =>
            row.type !== 'product',
        )
        .map((row) => row.id),
    );
    const seenLineIds = new Set<string>();
    const seenStructuralIds = new Set<string>();
    const nextLayout: QuotationLayoutRow[] = [];
    const nextLines: QuotationLine[] = [];

    for (const row of command.rows) {
      if (row.type !== 'product') {
        const text = row.text.trim();
        let id: string;
        if (row.id !== undefined) {
          if (!currentStructuralIds.has(row.id)) {
            throw noIdempotencyEffect(new BadRequestException({
              code: 'QUOTATION_LAYOUT_ROW_STALE',
              message: `Structural row ${row.id} does not belong to the current revision`,
            }));
          }
          id = row.id;
        } else {
          id = randomUUID();
        }
        if (seenStructuralIds.has(id)) {
          throw noIdempotencyEffect(new BadRequestException({
            code: 'QUOTATION_LAYOUT_ROW_DUPLICATE',
            message: `Structural row ${id} is duplicated`,
          }));
        }
        seenStructuralIds.add(id);
        nextLayout.push({ id, type: row.type, text });
        continue;
      }

      const previous = row.lineId ? existingById.get(row.lineId) : undefined;
      if (row.lineId && !previous) {
        throw noIdempotencyEffect(new BadRequestException({
          code: 'QUOTATION_LINE_STALE',
          message: `Quotation line ${row.lineId} does not belong to the current revision`,
        }));
      }
      if (row.lineId && seenLineIds.has(row.lineId)) {
        throw noIdempotencyEffect(new BadRequestException({
          code: 'QUOTATION_LINE_DUPLICATE',
          message: `Quotation line ${row.lineId} is duplicated`,
        }));
      }

      if (row.customerPrice && (previous || !row.productId || row.priceOverride))
        throw noIdempotencyEffect(new UnprocessableEntityException({ code: 'QUOTATION_NEW_CATALOG_PRICE_REQUIRED' }));

      const nextLine = retainExisting && previous
        ? structuredClone(previous)
        : await this.buildLayoutProductLine(
        row,
        previous,
        nextLines.length,
        currentRevision.participants?.pricingParty.companyId ?? quotation.quotation.requesterCompanyId,
        currentRevision.currencyCode,
        productClient,
        minimumMarginPct,
      );
      if (row.customerPrice) {
        if (previous || !row.productId || row.priceOverride || nextLine.pricingBasisSnapshot)
          throw noIdempotencyEffect(new UnprocessableEntityException({ code: 'QUOTATION_NEW_CATALOG_PRICE_REQUIRED' }));
        this.applyCustomerPrice(nextLine, row.customerPrice, currentRevision.currencyCode, actor, minimumMarginPct);
      }
      if (row.priceOverride) {
        if (
          !previous ||
          previous.pricingBasisSnapshot ||
          nextLine.pricingBasisSnapshot
        ) {
          throw noIdempotencyEffect(new UnprocessableEntityException({
            code: 'QUOTATION_AWARDED_LINES_LOCKED',
            message:
              'Price override requires an existing line without an awarded pricing snapshot',
          }));
        }
        const { unitPrice, reason } = row.priceOverride;
        const cost = this.parseAmount(nextLine.costPrice);
        const margin = Number.isFinite(cost)
          ? this.pricingService.getMarginForPrice(cost, unitPrice, minimumMarginPct)
          : null;
        nextLine.unitPrice = this.formatAmount(
          unitPrice,
          currentRevision.currencyCode,
        );
        nextLine.lineTotal = this.quotationLineTotal(unitPrice, nextLine.quantity, currentRevision.currencyCode);
        nextLine.marginPct = margin?.marginPct;
        nextLine.marginBand = margin
          ? margin.marginPct <= 12 ? 'thin' : margin.marginPct <= 20 ? 'watch' : 'healthy'
          : null;
        nextLine.floorBreached = margin?.belowMinMargin;
        nextLine.overridePrice = nextLine.unitPrice;
        delete nextLine.requiresExplicitPrice;
        nextLine.overrideBy = actor.displayName;
        nextLine.overrideReason = reason.trim();
        // An old waterfall describes the pre-override calculation.
        nextLine.waterfall = undefined;
      }
      seenLineIds.add(nextLine.id);
      nextLines.push(nextLine);
      nextLayout.push({ type: 'product', lineId: nextLine.id });
    }

    if (nextLines.length === 0) {
      throw noIdempotencyEffect(new BadRequestException({
        code: 'QUOTATION_PRODUCT_ROW_REQUIRED',
        message: 'At least one product row is required',
      }));
    }
    if (retainExisting) {
      if (this.reviewedHash(currentRevision.lines) !== this.reviewedHash(nextLines.slice(0, currentRevision.lines.length)))
        throw noIdempotencyEffect(new ConflictException({ code: 'QUOTATION_REVIEWED_RETAINED_LINES_CHANGED' }));
    } else this.assertAwardedRowsMutation(currentRevision.lines, nextLines);

    currentRevision.lines = nextLines;
    currentRevision.layoutRows = nextLayout;
    currentRevision.subtotal = this.sumLines(
      nextLines,
      currentRevision.currencyCode,
    );
    currentRevision.totalAmount = currentRevision.subtotal;
    currentRevision.status = 'draft';
    quotation.quotation.totalAmount = currentRevision.totalAmount;
    quotation.quotation.status = 'draft';
    quotation.timeline.unshift({
      at: new Date().toISOString(),
      label: `Rows updated on revision ${currentRevision.revisionNo} (${nextLines.length} product${nextLines.length === 1 ? '' : 's'})`,
      actor: actor.displayName,
    });
    const breachedFloors = await this.applyMarginFloors(nextLines, minimumMarginPct, productClient);
    this.applyPricingState(quotation);
    quotation.quotation.approvalState = quotation.quotation.approvalRequired
      ? 'required'
      : 'not required';

    return {
      productCount: nextLines.length,
      sectionCount: nextLayout.filter((row) => row.type === 'section').length,
      noteCount: nextLayout.filter((row) => row.type === 'note').length,
      breachedFloors,
    };
  }

  private assertCurrentRowsCommand(
    revision: QuotationRevision,
    command: UpdateQuotationRowsCommand,
  ): void {
    if (
      !command ||
      typeof command.revisionId !== 'string' ||
      !Number.isInteger(command.revisionNo) ||
      typeof command.baseSnapshotHash !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(command.baseSnapshotHash) ||
      !Array.isArray(command.rows)
    ) {
      throw noIdempotencyEffect(new BadRequestException({
        code: 'QUOTATION_ROWS_COMMAND_INVALID',
        message:
          'revisionId, revisionNo, baseSnapshotHash and rows are required',
      }));
    }
    this.assertExactKeys(command, [
      'revisionId',
      'revisionNo',
      'baseSnapshotHash',
      'rows',
    ]);
    if (
      command.revisionId !== revision.revisionId ||
      command.revisionNo !== revision.revisionNo ||
      command.baseSnapshotHash !== quotationRevisionSnapshotHash(revision)
    ) {
      throw noIdempotencyEffect(new ConflictException({
        code: 'STALE_QUOTATION_REVISION',
        message: 'The quotation revision changed; reload before saving rows',
        suggestedActions: ['reload_quotation_workspace'],
      }));
    }
  }

  private assertRowsPayload(rows: QuotationLayoutInputRow[]): void {
    if (rows.length === 0 || rows.length > 1000) {
      throw noIdempotencyEffect(new BadRequestException({
        code: 'QUOTATION_ROWS_INVALID',
        message: 'Rows must contain between 1 and 1000 items',
      }));
    }
    for (const row of rows) {
      if (!row || typeof row !== 'object') {
        throw noIdempotencyEffect(new BadRequestException({ code: 'QUOTATION_ROW_INVALID' }));
      }
      if (row.type === 'product') {
        this.assertExactKeys(row, [
          'type',
          'lineId',
          'productId',
          'requestedText',
          'quantity',
          'uom',
          'priceOverride',
          'customerPrice',
        ]);
        for (const override of [row.priceOverride, row.customerPrice]) {
          if (override === undefined) continue;
          if (
            !override ||
            typeof override !== 'object' ||
            Array.isArray(override)
          ) {
            throw noIdempotencyEffect(new BadRequestException({
              code: 'QUOTATION_LINE_PRICE_INVALID',
            }));
          }
          this.assertExactKeys(override, ['unitPrice', 'reason']);
          if (
            typeof override.unitPrice !== 'number' ||
            !Number.isFinite(override.unitPrice) ||
            override.unitPrice <= 0 ||
            override.unitPrice > 1_000_000_000 ||
            Number(override.unitPrice.toFixed(2)) !== override.unitPrice
          ) {
            throw noIdempotencyEffect(new BadRequestException({
              code: 'QUOTATION_LINE_PRICE_INVALID',
            }));
          }
          this.assertSafeText(override.reason, 'reason', 500);
        }
        this.assertSafeText(row.requestedText, 'requestedText', 2000);
        if (!Object.hasOwn(row, 'quantity')) {
          throw noIdempotencyEffect(new BadRequestException({ code: 'QUOTATION_QUANTITY_INVALID' }));
        }
        this.normalizeQuotationQuantity(row.quantity);
        if (row.lineId !== undefined) this.assertSafeId(row.lineId, 'lineId');
        if (row.productId !== undefined) {
          this.assertUuid(row.productId, 'productId');
        }
        if (row.uom !== undefined) this.assertSafeText(row.uom, 'uom', 32);
      } else if (row.type === 'section' || row.type === 'note') {
        this.assertExactKeys(row, ['id', 'type', 'text']);
        this.assertSafeText(
          row.text,
          'text',
          row.type === 'section' ? 300 : 2000,
        );
        if (row.id !== undefined) this.assertSafeId(row.id, 'id');
      } else {
        throw noIdempotencyEffect(new BadRequestException({
          code: 'QUOTATION_ROW_TYPE_INVALID',
          message: 'Row type must be product, section or note',
        }));
      }
    }
  }

  private assertExactKeys(value: object, allowed: readonly string[]): void {
    const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
    if (unknown.length > 0) {
      throw noIdempotencyEffect(new BadRequestException({
        code: 'QUOTATION_ROW_FIELD_FORBIDDEN',
        message: `Unsupported quotation row field: ${unknown[0]}`,
      }));
    }
  }

  private assertSafeId(value: unknown, field: string): asserts value is string {
    if (
      typeof value !== 'string' ||
      value.trim().length === 0 ||
      value.length > 160
    ) {
      throw noIdempotencyEffect(new BadRequestException({
        code: 'QUOTATION_ROW_ID_INVALID',
        message: `${field} must be a bounded non-empty string`,
      }));
    }
  }

  private assertUuid(value: unknown, field: string): asserts value is string {
    if (
      typeof value !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        value,
      )
    ) {
      throw noIdempotencyEffect(new BadRequestException({
        code: 'QUOTATION_PRODUCT_ID_INVALID',
        message: `${field} must be a UUID`,
      }));
    }
  }

  private assertSafeText(value: unknown, field: string, max: number): void {
    const containsForbiddenCharacter =
      typeof value === 'string' &&
      [...value].some((character) => {
        const code = character.charCodeAt(0);
        return (
          character === '<' || character === '>' || code < 32 || code === 127
        );
      });
    if (
      typeof value !== 'string' ||
      value.trim().length === 0 ||
      value.length > max ||
      containsForbiddenCharacter
    ) {
      throw noIdempotencyEffect(new BadRequestException({
        code: 'QUOTATION_ROW_TEXT_INVALID',
        message: `${field} must be non-empty plain text up to ${max} characters`,
      }));
    }
  }

  private assertLayoutInvariant(
    revision: QuotationRevision,
    rows: QuotationLayoutRow[],
  ): void {
    const productIds = rows
      .filter((row) => row.type === 'product')
      .map((row) => row.lineId);
    const lineIds = revision.lines.map((line) => line.id);
    const structuralIds = rows
      .filter((row) => row.type !== 'product')
      .map((row) => row.id);
    if (
      productIds.length !== lineIds.length ||
      productIds.some((id, index) => id !== lineIds[index]) ||
      new Set(productIds).size !== productIds.length ||
      new Set(structuralIds).size !== structuralIds.length
    ) {
      throw noIdempotencyEffect(new ConflictException({
        code: 'QUOTATION_LAYOUT_INVARIANT_BROKEN',
        message: 'Stored quotation layout does not match its commercial lines',
      }));
    }
  }

  private async buildLayoutProductLine(
    row: Extract<QuotationLayoutInputRow, { type: 'product' }>,
    previous: QuotationLine | undefined,
    index: number,
    clientCompanyId: string | undefined,
    currencyCode: string,
    productClient: Pick<Prisma.TransactionClient, 'catalogProduct'>,
    minimumMarginPct?: number,
  ): Promise<QuotationLine> {
    const requestedText = row.requestedText.trim();
    const requestedProductId = row.productId?.trim();
    const productChanged =
      requestedProductId !== undefined &&
      requestedProductId !== previous?.productId;

    if (previous?.requiresExplicitPrice && productChanged)
      throw noIdempotencyEffect(new ConflictException('Resolve the copied request line price before changing its catalog product'));

    if (requestedProductId && (!previous || productChanged)) {
      const catalogLine = await this.buildCatalogPricedLine(
        previous?.id ?? randomUUID(),
        requestedProductId,
        requestedText,
        row.quantity ?? null,
        clientCompanyId,
        currencyCode,
        productClient,
        row.customerPrice,
        minimumMarginPct,
      );
      return {
        ...catalogLine,
        ...(previous?.rfqLineId !== undefined
          ? { rfqLineId: previous.rfqLineId }
          : {}),
      };
    }

    if (previous) {
      const nextUom =
        previous.pricingBasisSource === 'catalog_product'
          ? previous.uom
          : row.uom?.trim() || previous.uom;
      const unitPrice = this.parseAmount(previous.unitPrice);
      const next: QuotationLine = {
        ...previous,
        requestedText,
        quantity: row.quantity ?? null,
        uom: nextUom,
        lineTotal: previous.requiresExplicitPrice ? '' : this.quotationLineTotal(unitPrice, row.quantity, currencyCode),
      };
      return next.pricingBasisSnapshot
        ? this.restoreAwardedPricingLine(next, currencyCode)
        : next;
    }

    if (row.quantity == null) return {
      id: randomUUID(), requestedText, productName: null, quantity: null,
      uom: row.uom?.trim() || 'pcs', costPrice: '', unitPrice: '', lineTotal: '',
      marginBand: null, requiresExplicitPrice: true,
    };

    const estimatedCost = this.calculateUnitPrice(
      null,
      requestedText,
      row.quantity ?? null,
      index,
    );
    if (!Number.isFinite(estimatedCost) || estimatedCost <= 0) {
      throw new UnprocessableEntityException({
        code: 'QUOTATION_MANUAL_PRICING_UNAVAILABLE',
        message:
          'A non-zero server pricing estimate is required for a manual row',
      });
    }
    const calculated = await this.pricingService.getPricingForLine(
      estimatedCost,
      undefined,
      undefined,
      clientCompanyId,
      minimumMarginPct,
    );
    if (
      !Number.isFinite(calculated.sellingPrice) ||
      calculated.sellingPrice <= 0
    ) {
      throw new UnprocessableEntityException({
        code: 'QUOTATION_MANUAL_PRICING_UNAVAILABLE',
        message: 'A non-zero server selling price is required for a manual row',
      });
    }
    return {
      id: randomUUID(),
      requestedText,
      productName: null,
      quantity: row.quantity ?? null,
      uom: row.uom?.trim() || 'pcs',
      costPrice: this.formatAmount(estimatedCost, currencyCode),
      unitPrice: this.formatAmount(calculated.sellingPrice, currencyCode),
      lineTotal: this.quotationLineTotal(calculated.sellingPrice, row.quantity, currencyCode),
      marginBand:
        calculated.marginPct <= 12
          ? 'thin'
          : calculated.marginPct <= 20
            ? 'watch'
            : 'healthy',
      marginPct: calculated.marginPct,
      floorBreached: calculated.belowMinMargin,
      pricingBasisSource: 'server_estimate',
    };
  }

  private async buildCatalogPricedLine(
    lineId: string,
    productId: string,
    requestedText: string,
    quantity: number | null,
    clientCompanyId: string | undefined,
    currencyCode: string,
    productClient: Pick<Prisma.TransactionClient, 'catalogProduct'>,
    customerPrice?: { unitPrice: number; reason: string },
    minimumMarginPct?: number,
  ): Promise<QuotationLine> {
    const product = await productClient.catalogProduct.findFirst({
      where: {
        id: productId,
        tenantId: this.tenantContext.getTenantId(),
        isActive: true,
      },
      select: {
        id: true,
        defaultName: true,
        baseUomCode: true,
        costPrice: true,
        costCurrencyCode: true,
      },
    });
    if (!product) {
      throw new UnprocessableEntityException({
        code: 'QUOTATION_PRODUCT_NOT_AVAILABLE',
        message:
          'The catalog product is missing, inactive, or belongs to another tenant',
      });
    }
    const nativeCost = Number(product.costPrice?.toString());
    const nativeCurrency = product.costCurrencyCode?.trim();
    if (!Number.isFinite(nativeCost) || nativeCost <= 0 || !nativeCurrency) {
      throw new UnprocessableEntityException({
        code: 'QUOTATION_PRODUCT_COST_REQUIRED',
        message: 'The catalog product has no usable cost basis',
      });
    }
    const convertedCost = customerPrice
      ? await this.currenciesService.convertCross(nativeCost, nativeCurrency, currencyCode, productClient as Prisma.TransactionClient)
      : await this.currenciesService.convertCross(nativeCost, nativeCurrency, currencyCode);
    if (
      !Number.isFinite(convertedCost) ||
      convertedCost === null ||
      convertedCost <= 0
    ) {
      throw new UnprocessableEntityException({
        code: 'QUOTATION_PRODUCT_FX_REQUIRED',
        message:
          'The catalog product cost cannot be converted to the quotation currency',
      });
    }
    const calculated = customerPrice
      ? { sellingPrice: customerPrice.unitPrice, ...this.pricingService.getMarginForPrice(convertedCost, customerPrice.unitPrice, minimumMarginPct) }
      : await this.pricingService.getPricingForLine(convertedCost, undefined, undefined, clientCompanyId, minimumMarginPct);
    if (
      !Number.isFinite(calculated.sellingPrice) ||
      calculated.sellingPrice <= 0
    ) {
      throw new UnprocessableEntityException({
        code: 'QUOTATION_PRODUCT_PRICING_UNAVAILABLE',
        message: 'The catalog product has no non-zero selling price',
      });
    }
    return {
      id: lineId,
      productId: product.id,
      requestedText,
      productName: product.defaultName,
      quantity,
      uom: product.baseUomCode,
      costPrice: this.formatAmount(convertedCost, currencyCode),
      unitPrice: this.formatAmount(calculated.sellingPrice, currencyCode),
      lineTotal: this.quotationLineTotal(calculated.sellingPrice, quantity, currencyCode),
      marginBand:
        calculated.marginPct <= 12
          ? 'thin'
          : calculated.marginPct <= 20
            ? 'watch'
            : 'healthy',
      marginPct: calculated.marginPct,
      floorBreached: calculated.belowMinMargin,
      pricingBasisSource: 'catalog_product',
    };
  }

  private applyCustomerPrice(
    line: QuotationLine, price: { unitPrice: number; reason: string }, currency: string, actor: AuthUser, minimumMarginPct?: number,
  ): void {
    const margin = this.pricingService.getMarginForPrice(this.parseAmount(line.costPrice), price.unitPrice, minimumMarginPct);
    line.unitPrice = this.formatAmount(price.unitPrice, currency);
    line.lineTotal = this.quotationLineTotal(price.unitPrice, line.quantity, currency);
    // PostgreSQL JSONB rounds long binary-float tails. Keep the reviewed
    // preview, durable action hash, and persisted native line identical.
    line.marginPct = Number(margin.marginPct.toPrecision(12));
    line.marginBand = margin.marginPct <= 12 ? 'thin' : margin.marginPct <= 20 ? 'watch' : 'healthy';
    line.floorBreached = margin.belowMinMargin;
    line.overridePrice = line.unitPrice;
    line.overrideBy = actor.displayName;
    line.overrideReason = price.reason.trim();
    line.waterfall = undefined;
  }

  private assertAwardedRowsMutation(
    previousLines: QuotationLine[],
    nextLines: QuotationLine[],
  ): void {
    const awarded = previousLines.filter((line) => line.pricingBasisSnapshot);
    if (awarded.length === 0) return;
    if (
      nextLines.length !== previousLines.length ||
      nextLines.some((line, index) => line.id !== previousLines[index]?.id)
    ) {
      throw noIdempotencyEffect(new BadRequestException({
        code: 'QUOTATION_AWARDED_LINES_LOCKED',
        message:
          'Award-backed commercial lines cannot be added, removed, or reordered',
      }));
    }
    for (const line of awarded) {
      const next = nextLines.find((candidate) => candidate.id === line.id);
      const snapshot = line.pricingBasisSnapshot!;
      if (
        !next ||
        next.quantity !== Number(snapshot.quotedQuantity) ||
        next.uom !== snapshot.uom ||
        next.productName !== snapshot.productName ||
        next.productId !== line.productId
      ) {
        throw noIdempotencyEffect(new BadRequestException({
          code: 'QUOTATION_AWARDED_LINES_LOCKED',
          message: `Awarded pricing basis for quotation line ${line.id} is locked`,
        }));
      }
    }
  }

  private recordRowMutationSideEffects(
    quotation: QuotationRecord,
    actor: AuthUser,
    result: {
      productCount: number;
      sectionCount: number;
      noteCount: number;
      breachedFloors: number[];
    },
  ): void {
    if (result.breachedFloors.length) void this.createLowMarginAlert(quotation, result.breachedFloors);
    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'quotation.lines_updated',
      entityType: 'quotation',
      entityId: quotation.quotation.id,
      entityLabel: quotation.quotation.quotationNo,
      detail: {
        revisionNo: quotation.quotation.currentRevisionNo,
        productCount: result.productCount,
        sectionCount: result.sectionCount,
        noteCount: result.noteCount,
      },
    });
  }

  async recalculatePricing(
    quotationId: string,
    actor: AuthUser,
  ): Promise<QuotationWorkspace> {
    const mutation = await this.getQuotationMutationDraft(quotationId);
    const quotation = mutation.draft;
    const recalculation = await this.recalculatePricingDraft(quotation, actor);
    await this.commitQuotationDraft(mutation);

    if (recalculation.breachedFloors.length) {
      void this.createLowMarginAlert(quotation, recalculation.breachedFloors);
    }
    void this.auditPricingRecalculation(
      quotation,
      actor,
      recalculation.revisionNo,
    );

    return this.getQuotationWorkspace(quotationId, actor);
  }

  private async recalculatePricingDraft(
    quotation: QuotationRecord,
    actor: AuthUser,
  ): Promise<{ breachedFloors: number[]; revisionNo: number }> {
    const currentRevision = this.getCurrentRevision(quotation);
    this.assertRevisionNotReleased(currentRevision);

    const minimumMarginPct = this.pricingService.getMinimumMarginPct();


    const clientCompanyId = currentRevision.participants?.pricingParty.companyId ?? quotation.quotation.requesterCompanyId;
    currentRevision.lines = await Promise.all(
      currentRevision.lines.map(async (line, index) => {
        if (line.pricingBasisSnapshot) {
          return this.restoreAwardedPricingLine(
            line,
            currentRevision.currencyCode,
          );
        }
        if (line.requiresExplicitPrice || (line.marginBand === null && !line.costPrice)) {
          return { ...line, lineTotal: this.quotationLineTotal(this.parseAmount(line.unitPrice), line.quantity, currentRevision.currencyCode) };
        }
        // Use stored costPrice if available, otherwise re-estimate raw cost
        const costPrice = line.costPrice
          ? this.parseAmount(line.costPrice)
          : this.calculateUnitPrice(
              line.productName,
              line.requestedText,
              line.quantity,
              index,
            );
        const overriddenPrice = line.overridePrice
          ? this.parseAmount(line.overridePrice)
          : null;
        const calc =
          overriddenPrice !== null
            ? {
                sellingPrice: overriddenPrice,
                ...this.pricingService.getMarginForPrice(
                  costPrice,
                  overriddenPrice,
                  minimumMarginPct,
                ),
              }
            : await this.pricingService.getPricingForLine(
                costPrice,
                undefined,
                undefined,
                clientCompanyId,
                minimumMarginPct,
              );

        return {
          ...line,
          costPrice: this.formatAmount(costPrice, currentRevision.currencyCode),
          unitPrice: this.formatAmount(
            calc.sellingPrice,
            currentRevision.currencyCode,
          ),
          lineTotal: this.quotationLineTotal(calc.sellingPrice, line.quantity, currentRevision.currencyCode),
          marginBand:
            calc.marginPct <= 12
              ? 'thin'
              : calc.marginPct <= 20
                ? 'watch'
                : 'healthy',
          marginPct: calc.marginPct,
          floorBreached: calc.belowMinMargin,
        };
      }),
    );
    currentRevision.subtotal = this.sumLines(
      currentRevision.lines,
      currentRevision.currencyCode,
    );
    currentRevision.totalAmount = currentRevision.subtotal;
    quotation.quotation.totalAmount = currentRevision.totalAmount;
    quotation.quotation.validUntil = currentRevision.validUntil;
    quotation.timeline.unshift({
      at: new Date().toISOString(),
      label: `Pricing recalculated for revision ${currentRevision.revisionNo}`,
      actor: actor.displayName,
    });

    const breachedFloors = await this.applyMarginFloors(currentRevision.lines, minimumMarginPct);
    this.applyPricingState(quotation);
    currentRevision.status = 'draft';
    quotation.quotation.status = 'draft';
    quotation.quotation.approvalState = quotation.quotation.approvalRequired
      ? 'required'
      : 'not required';
    return {
      breachedFloors,
      revisionNo: currentRevision.revisionNo,
    };
  }

  private async applyMarginFloors(
    lines: QuotationLine[], minimumMarginPct = this.pricingService.getMinimumMarginPct(),
    db: Pick<Prisma.TransactionClient, 'supplierMarginFloor' | 'systemSettings'> = this.prismaService,
  ): Promise<number[]> {
    const breaches = await quotationMarginBreaches(this.prismaService.connectionEnabled ? db : null,
      this.tenantContext.getTenantId(), lines, minimumMarginPct);
    markQuotationMarginBreaches(lines, breaches);
    return [...new Set(breaches.values())].sort((a, b) => a - b);
  }

  private createLowMarginAlert(quotation: QuotationRecord, breachedFloors: number[]): Promise<unknown> {
    return this.alertsService.createAlert({
      severity: 'attention',
      category: 'low_margin_warning',
      title: `Low margin detected in ${quotation.quotation.quotationNo}`,
      detail:
        `One or more lines have margin below the applicable margin floor (${breachedFloors.map((pct) => pct + '%').join(', ')}).`,
      entityType: 'quotation',
      entityId: quotation.quotation.id,
      entityLabel: quotation.quotation.quotationNo,
    });
  }

  private auditPricingRecalculation(
    quotation: QuotationRecord,
    actor: AuthUser,
    revisionNo: number,
  ): Promise<unknown> {
    return this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'quotation.pricing_recalculated',
      entityType: 'quotation',
      entityId: quotation.quotation.id,
      entityLabel: quotation.quotation.quotationNo,
      detail: { revisionNo },
    });
  }

  async requestApproval(
    quotationId: string,
    command: RequestQuotationApprovalDto,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<QuotationWorkspace> {
    return this.runApprovalTransition(
      'request',
      quotationId,
      command,
      actor,
      idempotencyKey,
    );
  }

  async approveQuotation(
    quotationId: string,
    command: DecideQuotationApprovalDto,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<QuotationWorkspace> {
    return this.runApprovalTransition(
      'approve',
      quotationId,
      command,
      actor,
      idempotencyKey,
    );
  }

  async rejectQuotationApproval(
    quotationId: string,
    command: DecideQuotationApprovalDto,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<QuotationWorkspace> {
    return this.runApprovalTransition(
      'reject',
      quotationId,
      command,
      actor,
      idempotencyKey,
    );
  }

  private async runApprovalTransition(
    action: QuotationApprovalAction,
    quotationId: string,
    command: RequestQuotationApprovalDto | DecideQuotationApprovalDto,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<QuotationWorkspace> {
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) {
      throw noIdempotencyEffect(new ForbiddenException('Actor is outside the active tenant'));
    }
    if (
      action !== 'request' &&
      !actor.permissions.includes('quotation.approve')
    ) {
      throw noIdempotencyEffect(new ForbiddenException('Quotation approval authority is required'));
    }
    this.assertApprovalCommand(action, command);
    const operationKey = this.requireApprovalIdempotencyKey(idempotencyKey);
    const operationKeyHash = this.hashApprovalValue(operationKey);
    const requestHash = this.hashApprovalValue(
      stableStringify({ action, quotationId, ...command }),
    );

    if (this.prismaService.connectionEnabled) {
      return this.runApprovalTransitionInDatabase(
        action,
        quotationId,
        command,
        actor,
        operationKeyHash,
        requestHash,
      );
    }

    const queueKey = `${tenantId}:${quotationId}`;
    const previous = this.approvalTransitionsInFlight.get(queueKey);
    const operation = (
      previous ? previous.catch(() => undefined) : Promise.resolve()
    )
      .then(() =>
        this.runApprovalTransitionInMemory(
          action,
          quotationId,
          command,
          actor,
          operationKeyHash,
          requestHash,
        ),
      )
      .finally(() => {
        if (this.approvalTransitionsInFlight.get(queueKey) === operation) {
          this.approvalTransitionsInFlight.delete(queueKey);
        }
      });
    this.approvalTransitionsInFlight.set(queueKey, operation);
    return operation;
  }

  private async runApprovalTransitionInMemory(
    action: QuotationApprovalAction,
    quotationId: string,
    command: RequestQuotationApprovalDto | DecideQuotationApprovalDto,
    actor: AuthUser,
    operationKeyHash: string,
    requestHash: string,
  ): Promise<QuotationWorkspace> {
    const tenantId = this.tenantContext.getTenantId();
    const memoryKey = `${tenantId}:${actor.id}:${operationKeyHash}`;
    const existing = this.approvalOperationsInMemory.get(memoryKey);
    if (existing) {
      if (existing.requestHash !== requestHash) {
        throw noIdempotencyEffect(new ConflictException({
          code: 'IDEMPOTENCY_CONFLICT',
          message: 'Idempotency-Key was already used with a different request',
        }));
      }
      return JSON.parse(
        JSON.stringify(existing.response),
      ) as QuotationWorkspace;
    }

    const mutation = await this.getQuotationMutationDraft(quotationId);
    const approval = await this.applyApprovalAction(
      action,
      mutation.draft,
      command,
      actor,
    );
    await this.writeQuotation(mutation.draft);
    await this.auditService.recordEvent(
      this.buildApprovalAuditInput(action, mutation.draft, approval, actor),
    );
    mutation.bucket[mutation.index] = mutation.draft;
    const response = await this.getQuotationWorkspace(quotationId, actor);
    this.approvalOperationsInMemory.set(memoryKey, {
      requestHash,
      response: JSON.parse(JSON.stringify(response)) as QuotationWorkspace,
    });
    return response;
  }

  private async runApprovalTransitionInDatabase(
    action: QuotationApprovalAction,
    quotationId: string,
    command: RequestQuotationApprovalDto | DecideQuotationApprovalDto,
    actor: AuthUser,
    operationKeyHash: string,
    requestHash: string,
  ): Promise<QuotationWorkspace> {
    const tenantId = this.tenantContext.getTenantId();
    const outcome = await this.retryApprovalSerialization(() =>
      this.prismaService.$transaction(
        async (transaction) => {
          await transaction.$executeRaw(
            Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`quotation-approval-key:${tenantId}:${actor.id}:${operationKeyHash}`}))`,
          );
          await transaction.$executeRaw(
            Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`quotation-approval:${tenantId}:${quotationId}`}))`,
          );

          const existingOperation =
            await transaction.salesQuotationApprovalOperation.findUnique({
              where: {
                tenantId_actorUserId_operationKeyHash: {
                  tenantId,
                  actorUserId: actor.id,
                  operationKeyHash,
                },
              },
            });
          if (existingOperation) {
            if (existingOperation.requestHash !== requestHash) {
              throw noIdempotencyEffect(new ConflictException({
                code: 'IDEMPOTENCY_CONFLICT',
                message:
                  'Idempotency-Key was already used with a different request',
              }));
            }
            return {
              record: null,
              response:
                existingOperation.responseJson as unknown as QuotationWorkspace,
              audit: null,
            };
          }

          const row = await transaction.salesQuotation.findFirst({
            where: { id: quotationId, tenantId },
          });
          if (!row) throw noIdempotencyEffect(new NotFoundException('Quotation not found'));
          const draft = this.mapPersistedQuotation(row);
          const approval = await this.applyApprovalAction(
            action,
            draft,
            command,
            actor,
            transaction,
          );
          const operationId = randomUUID();
          const auditEventId = randomUUID();
          const written = await this.writeQuotationWith(transaction, draft);
          if (written !== 1) {
            throw new ConflictException(
              'Quotation changed while approval action was being applied',
            );
          }
          const audit = await this.auditService.recordEventDurably(
            this.buildApprovalAuditInput(action, draft, approval, actor),
            auditEventId,
            transaction,
          );
          const linkedRfq = draft.quotation.linkedRfqId
            ? await transaction.salesRfq.findFirst({
                where: {
                  id: draft.quotation.linkedRfqId,
                  tenantId,
                },
                select: { id: true, rfqNo: true, status: true },
              })
            : null;
          const response = this.buildWorkspaceFromRecord(
            draft,
            actor,
            linkedRfq,
          );
          await transaction.salesQuotationApprovalOperation.create({
            data: {
              id: operationId,
              tenantId,
              quotationId,
              revisionId: command.revisionId,
              revisionNo: command.revisionNo,
              revisionSnapshotHash: approval.revisionSnapshotHash,
              actorUserId: actor.id,
              action,
              operationKeyHash,
              requestHash,
              responseJson: response as unknown as Prisma.InputJsonValue,
              auditEventId,
            },
          });
          return { record: draft, response, audit };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );

    const bucketPromise = this.quotationsByTenant.get(tenantId);
    if (outcome.record && bucketPromise) {
      const bucket = await bucketPromise;
      const index = bucket.findIndex(
        (entry) => entry.quotation.id === quotationId,
      );
      if (index === -1) bucket.unshift(outcome.record);
      else bucket[index] = outcome.record;
    } else if (outcome.record) {
      await this.loadBucket(tenantId);
    }
    if (outcome.audit) this.auditService.rememberEvent(outcome.audit);
    return JSON.parse(JSON.stringify(outcome.response)) as QuotationWorkspace;
  }

  private async applyApprovalAction(
    action: QuotationApprovalAction,
    quotation: QuotationRecord,
    command: RequestQuotationApprovalDto | DecideQuotationApprovalDto,
    actor: AuthUser,
    db: Pick<Prisma.TransactionClient, 'supplierMarginFloor' | 'systemSettings'> = this.prismaService,
  ): Promise<QuotationApprovalContext> {
    const currentRevision = this.getCurrentRevision(quotation);
    if (
      currentRevision.revisionId !== command.revisionId ||
      currentRevision.revisionNo !== command.revisionNo ||
      quotation.quotation.currentRevisionNo !== command.revisionNo
    ) {
      throw noIdempotencyEffect(new ConflictException({
        code: 'QUOTATION_APPROVAL_STALE_REVISION',
        message: 'Approval action targets a stale quotation revision',
      }));
    }

    if (action !== 'reject') assertQuotationReadyForIssue(currentRevision.lines);
    const now = new Date().toISOString();
    if (action === 'request') {
      const requestCommand = command as RequestQuotationApprovalDto;
      const currentRevisionSnapshotHash =
        this.revisionSnapshotHash(currentRevision);
      if (requestCommand.revisionSnapshotHash !== currentRevisionSnapshotHash) {
        throw noIdempotencyEffect(new ConflictException({
          code: 'QUOTATION_APPROVAL_STALE_SNAPSHOT',
          message:
            'Quotation content changed after it was loaded; reload before requesting approval',
          suggestedActions: ['reload_quotation_workspace'],
        }));
      }
      if (
        quotation.quotation.status === 'sent' ||
        quotation.quotation.status === 'accepted' ||
        quotation.quotation.status === 'expired' ||
        currentRevision.status === 'sent'
      ) {
        throw noIdempotencyEffect(new ConflictException(
          'This quotation revision can no longer be submitted for approval',
        ));
      }
      if (
        quotation.quotation.approvalState === 'requested' ||
        quotation.quotation.approvalState === 'approved'
      ) {
        throw noIdempotencyEffect(new ConflictException(
          'This quotation revision already has an active approval state',
        ));
      }
      const policyRevision = quotationRevisionWorkspaceView(currentRevision);
      await this.applyMarginFloors(policyRevision.lines, this.pricingService.getMinimumMarginPct(), db);
      const pricingPreview = this.buildPricingPreview(policyRevision);
      const reasonSnapshot =
        command.reason?.trim() || pricingPreview.approvalReason;
      const approval: QuotationApprovalContext = {
        revisionId: currentRevision.revisionId,
        revisionNo: currentRevision.revisionNo,
        revisionSnapshotHash: this.revisionSnapshotHash(currentRevision),
        state: 'requested',
        requestedBy: {
          userId: actor.id,
          login: actor.login,
          displayName: actor.displayName,
        },
        requestedAt: now,
        reasonSnapshot,
        policySnapshot: {
          approvalRequired:
            quotation.quotation.approvalRequired ||
            pricingPreview.approvalRequired,
          approvalReason: pricingPreview.approvalReason,
          currencyCode: currentRevision.currencyCode,
          totalAmount: currentRevision.totalAmount,
          watchLinesCount: pricingPreview.watchLinesCount,
          thinLinesCount: pricingPreview.thinLinesCount,
        },
      };
      quotation.quotation.approvalRequired = true;
      quotation.quotation.approvalState = 'requested';
      quotation.quotation.approval = approval;
      quotation.quotation.status = 'pending_approval';
      currentRevision.status = 'pending_approval';
      quotation.timeline.unshift({
        at: now,
        label: `Approval requested for revision ${currentRevision.revisionNo}: ${reasonSnapshot}`,
        actor: actor.displayName,
      });
      return approval;
    }

    const requested = quotation.quotation.approval;
    if (
      !requested ||
      requested.state !== 'requested' ||
      quotation.quotation.approvalState !== 'requested' ||
      requested.revisionId !== command.revisionId ||
      requested.revisionNo !== command.revisionNo
    ) {
      throw noIdempotencyEffect(new ConflictException(
        'No pending approval exists for this exact quotation revision',
      ));
    }
    if (requested.requestedBy.userId === actor.id) {
      throw noIdempotencyEffect(new ConflictException(
        'A requester cannot approve or reject their own quotation revision',
      ));
    }
    if (
      requested.revisionSnapshotHash !==
      this.revisionSnapshotHash(currentRevision)
    ) {
      throw noIdempotencyEffect(new ConflictException({
        code: 'QUOTATION_APPROVAL_CONTENT_CHANGED',
        message: 'Quotation revision changed after approval was requested',
      }));
    }

    const reason = command.reason?.trim();
    if (action === 'reject' && !reason) {
      throw noIdempotencyEffect(new BadRequestException(
        'A reason is required when rejecting quotation approval',
      ));
    }
    const decided: QuotationApprovalContext = {
      ...requested,
      state: action === 'approve' ? 'approved' : 'rejected',
      decidedBy: {
        userId: actor.id,
        login: actor.login,
        displayName: actor.displayName,
      },
      decidedAt: now,
      ...(reason ? { decisionReason: reason } : {}),
    };
    quotation.quotation.approval = decided;
    quotation.quotation.approvalState = decided.state;
    quotation.quotation.status = action === 'approve' ? 'approved' : 'draft';
    currentRevision.status = action === 'approve' ? 'approved' : 'draft';
    quotation.timeline.unshift({
      at: now,
      label:
        action === 'approve'
          ? `Revision ${currentRevision.revisionNo} approved for send`
          : `Revision ${currentRevision.revisionNo} approval rejected: ${reason}`,
      actor: actor.displayName,
    });
    return decided;
  }

  private buildApprovalAuditInput(
    action: QuotationApprovalAction,
    quotation: QuotationRecord,
    approval: QuotationApprovalContext,
    actor: AuthUser,
  ) {
    return {
      actorUserId: actor.id,
      actorLogin: actor.login,
      action:
        action === 'request'
          ? 'quotation.approval_requested'
          : action === 'approve'
            ? 'quotation.approved'
            : 'quotation.approval_rejected',
      entityType: 'quotation',
      entityId: quotation.quotation.id,
      entityLabel: quotation.quotation.quotationNo,
      detail: {
        revisionId: approval.revisionId,
        revisionNo: approval.revisionNo,
        revisionSnapshotHash: approval.revisionSnapshotHash,
        requesterUserId: approval.requestedBy.userId,
        decisionUserId: approval.decidedBy?.userId ?? null,
        reasonSnapshot: approval.reasonSnapshot,
        decisionReason: approval.decisionReason ?? null,
        policySnapshot: approval.policySnapshot,
      },
    };
  }

  private assertApprovalCommand(
    action: QuotationApprovalAction,
    command: RequestQuotationApprovalDto | DecideQuotationApprovalDto,
  ): void {
    if (
      !command ||
      typeof command.revisionId !== 'string' ||
      !command.revisionId.trim() ||
      !Number.isInteger(command.revisionNo) ||
      command.revisionNo < 1
    ) {
      throw noIdempotencyEffect(new BadRequestException(
        'revisionId and positive integer revisionNo are required',
      ));
    }
    if (command.reason !== undefined) {
      const reason = command.reason;
      const containsForbiddenCharacter =
        typeof reason === 'string' &&
        [...reason].some((character) => {
          const code = character.charCodeAt(0);
          return (
            character === '<' || character === '>' || code < 32 || code === 127
          );
        });
      if (
        typeof reason !== 'string' ||
        reason.trim().length === 0 ||
        reason.length > MAX_APPROVAL_REASON_LENGTH ||
        containsForbiddenCharacter
      ) {
        throw noIdempotencyEffect(new BadRequestException({
          code: 'QUOTATION_APPROVAL_REASON_INVALID',
          message: `Approval reason must be plain text up to ${MAX_APPROVAL_REASON_LENGTH} characters`,
        }));
      }
    }
    if (action === 'request') {
      const allowed = new Set([
        'revisionId',
        'revisionNo',
        'revisionSnapshotHash',
        'reason',
      ]);
      const request = command as RequestQuotationApprovalDto;
      if (
        Object.keys(command).some((key) => !allowed.has(key)) ||
        typeof request.revisionSnapshotHash !== 'string' ||
        !/^[0-9a-f]{64}$/i.test(request.revisionSnapshotHash)
      ) {
        throw noIdempotencyEffect(new BadRequestException({
          code: 'QUOTATION_APPROVAL_REQUEST_INVALID',
          message:
            'Approval request requires only revisionId, revisionNo, revisionSnapshotHash, and optional reason',
        }));
      }
    }
  }

  private requireApprovalIdempotencyKey(value?: string): string {
    const key = value?.trim();
    if (!key) {
      throw noIdempotencyEffect(new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'Idempotency-Key is required for quotation approval actions',
      }));
    }
    if (key.length > 160) {
      throw noIdempotencyEffect(new BadRequestException({
        code: 'IDEMPOTENCY_KEY_INVALID',
        message: 'Idempotency-Key must be 160 characters or less',
      }));
    }
    return key;
  }

  private hashApprovalValue(value: string): string {
    return createHash('sha256').update(value, 'utf8').digest('hex');
  }

  private revisionSnapshotHash(revision: QuotationRevision): string {
    return quotationRevisionSnapshotHash(revision);
  }

  private async retryApprovalSerialization<T>(
    operation: () => Promise<T>,
  ): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await operation();
      } catch (error) {
        lastError = error;
        if (
          typeof error !== 'object' ||
          error === null ||
          !('code' in error) ||
          (error as { code?: string }).code !== 'P2034' ||
          attempt === 2
        ) {
          throw error;
        }
      }
    }
    throw lastError;
  }

  async getConversionPreview(quotationId: string) {
    const source = await this.getConversionSource(quotationId);
    const revision = source.currentRevision;
    return { revisionId: revision.revisionId, revisionNo: revision.revisionNo, revisionSnapshotHash: source.currentRevisionSnapshotHash,
      participants: revision.participants ?? null, currencyCode: revision.currencyCode, totalAmount: revision.totalAmount, validUntil: revision.validUntil };
  }

  async getConversionSource(quotationId: string, portal = false, tx?: Prisma.TransactionClient): Promise<QuotationWorkspace> {
    if (!this.prismaService.connectionEnabled) return this.getQuotationWorkspace(quotationId);
    const row = await (tx ?? this.prismaService).salesQuotation.findFirst({ where: { id: quotationId, tenantId: this.tenantContext.getTenantId() } });
    if (!row) throw new NotFoundException('Quotation not found');
    const record = this.mapPersistedQuotation(row);
    const workspace = this.buildWorkspaceFromRecord(record, undefined, row.linkedRfqId ? { id: row.linkedRfqId, rfqNo: row.linkedRfqNo ?? '', status: 'quoted' } : null);
    const accepted = row.acceptedRevisionJson as unknown as { revision: QuotationRevision; hash: string; acceptance?: DocumentLegalStatusInfo } | null;
    if (!workspace.currentRevision.participants && !accepted) return workspace;
    if (portal) {
      if (row.status !== 'sent') throw new ConflictException('Quotation is not currently offered for acceptance');
      return workspace;
    }
    if (!accepted || quotationRevisionSnapshotHash(accepted.revision) !== accepted.hash) throw new ConflictException('This quotation has no verified accepted revision');
    return { ...workspace, currentRevision: structuredClone(accepted.revision), currentRevisionSnapshotHash: accepted.hash,
      quotation: { ...workspace.quotation, status: 'accepted', documentLegalStatus: accepted.acceptance ?? workspace.quotation.documentLegalStatus } };
  }

  async updateParticipants(quotationId: string, command: { revisionId: string; revisionNo: number; baseSnapshotHash: string; participants: ParticipantsInput }, actor: AuthUser) {
    if (!this.prismaService.connectionEnabled) throw noIdempotencyEffect(new ConflictException('Participant changes require database storage'));
    const tenantId = this.tenantContext.getTenantId();
    if (tenantId !== actor.tenantId) throw noIdempotencyEffect(new ForbiddenException('Tenant mismatch'));
    if (!command || Object.keys(command).some(key => !['revisionId', 'revisionNo', 'baseSnapshotHash', 'participants'].includes(key))) throw noIdempotencyEffect(new BadRequestException('Invalid participant command'));
    const event = await this.prismaService.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM sales_quotations WHERE "tenantId"=${tenantId} AND id=${quotationId}::uuid FOR UPDATE`;
      const saved = await tx.salesQuotation.findFirst({ where: { id: quotationId, tenantId } });
      if (!saved) throw noIdempotencyEffect(new NotFoundException('Quotation not found'));
      const draft = this.mapPersistedQuotation(saved), revision = this.getCurrentRevision(draft);
      if (command.revisionId !== revision.revisionId || command.revisionNo !== revision.revisionNo || command.baseSnapshotHash !== quotationRevisionSnapshotHash(revision)) throw noIdempotencyEffect(new ConflictException('Quotation revision changed'));
      this.assertRevisionNotReleased(revision);
      if (revision.status !== 'draft' || !['draft', 'partially_revised'].includes(draft.quotation.status) || ['requested', 'approved'].includes(draft.quotation.approvalState)) throw noIdempotencyEffect(new ConflictException('Create an editable draft revision first'));
      const before = revision.participants ?? null;
      revision.participants = await resolveParticipants(tx, tenantId, command.participants);
      if ((before?.pricingParty.companyId ?? draft.quotation.requesterCompanyId) !== revision.participants.pricingParty.companyId) await this.recalculatePricingDraft(draft, actor);
      draft.quotation.approval = null;
      draft.quotation.approvalState = draft.quotation.approvalRequired ? 'required' : 'not required';
      draft.timeline.unshift({ at: new Date().toISOString(), actor: actor.displayName, label: 'Transaction participants updated' });
      const changed = await tx.salesQuotation.updateMany({ where: { id: quotationId, tenantId, participantsVersion: saved.participantsVersion }, data: {
        revisionsJson: draft.revisions as unknown as Prisma.InputJsonValue,
        participantsVersion: { increment: 1 }, approvalContextJson: Prisma.DbNull, approvalState: draft.quotation.approvalState, approvalRequired: draft.quotation.approvalRequired, totalAmount: draft.quotation.totalAmount,
        requesterCompanyId: revision.participants.quoteRecipient.companyId, requesterCompanyName: revision.participants.quoteRecipient.name,
        timelineJson: draft.timeline as Prisma.InputJsonValue,
      } });
      if (changed.count !== 1) throw new ConflictException('Quotation changed');
      return this.auditService.recordEventDurably({ actorUserId: actor.id, actorLogin: actor.login, action: 'quotation.participants_updated', entityType: 'quotation', entityId: quotationId, entityLabel: saved.quotationNo, detail: { before, after: revision.participants, revisionId: revision.revisionId } }, randomUUID(), tx);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    await this.loadBucket(tenantId);
    this.auditService.rememberEvent(event);
    return this.getQuotationWorkspace(quotationId, actor);
  }
  async createRevision(
    quotationId: string,
    actor: AuthUser,
  ): Promise<QuotationWorkspace> {
    const mutation = await this.getQuotationMutationDraft(quotationId);
    const quotation = mutation.draft;
    const currentRevision = this.getCurrentRevision(quotation);
    const nextRevisionNo = currentRevision.revisionNo + 1;
    const createdAt = new Date().toISOString();
    const clientCompanyId = currentRevision.participants?.pricingParty.companyId ?? quotation.quotation.requesterCompanyId;
    const nextRevision: QuotationRevision = {
      ...currentRevision,
      revisionId: `${quotationId}-r${nextRevisionNo}`,
      revisionNo: nextRevisionNo,
      status: 'draft',
      createdAt,
      sentAt: null,
      exchangeRateAtQuote: await this.currenciesService.getRateForDate(
        currentRevision.currencyCode,
        'ILS',
        createdAt.slice(0, 10),
      ),
      lines: await Promise.all(
        currentRevision.lines.map((line, index) =>
          this.buildPricedLine(
            { ...line },
            index,
            clientCompanyId,
            currentRevision.currencyCode,
          ),
        ),
      ),
      ...(currentRevision.notOfferedLines
        ? {
            notOfferedLines: currentRevision.notOfferedLines.map((line) => ({
              ...line,
            })),
          }
        : {}),
      layoutRows: normalizedQuotationLayoutRows(currentRevision),
    };
    nextRevision.subtotal = this.sumLines(
      nextRevision.lines,
      nextRevision.currencyCode,
    );
    nextRevision.totalAmount = nextRevision.subtotal;

    quotation.revisions.unshift(nextRevision);
    quotation.quotation.currentRevisionNo = nextRevisionNo;
    quotation.quotation.status = 'partially_revised';
    quotation.quotation.approval = null;
    quotation.quotation.approvalState = 'not required';
    quotation.timeline.unshift({
      at: createdAt,
      label: `Revision ${nextRevisionNo} created`,
      actor: quotation.quotation.responsibleUser,
    });
    this.applyPricingState(quotation);
    await this.commitQuotationDraft(mutation);

    if (quotation.quotation.linkedRfqId) {
      await this.rfqsService.registerQuotation(
        quotation.quotation.linkedRfqId,
        {
          id: quotation.quotation.id,
          quotationNo: quotation.quotation.quotationNo,
          status: 'partially_revised',
          currentRevisionNo: nextRevisionNo,
        },
      );
    }
    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'quotation.revision_created',
      entityType: 'quotation',
      entityId: quotation.quotation.id,
      entityLabel: quotation.quotation.quotationNo,
      detail: { revisionNo: nextRevisionNo },
    });

    return this.getQuotationWorkspace(quotationId, actor);
  }

  async registerSalesOrder(
    quotationId: string,
    salesOrder: LinkedSalesOrderSummary,
  ): Promise<QuotationWorkspace> {
    const quotation = await this.getQuotationRecord(quotationId);
    quotation.linkedSalesOrder = salesOrder;
    quotation.quotation.status = 'accepted';
    quotation.timeline.unshift({
      at: new Date().toISOString(),
      label: `Converted to sales order ${salesOrder.orderNo}`,
      actor: quotation.quotation.responsibleUser,
    });
    void this.persistQuotation(quotation);

    return this.getQuotationWorkspace(quotationId);
  }

  // BUG-168: tx-aware half of the quotation→sales-order link. Persists the
  // "converted to sales order" patch on the quotation row using the caller's
  // transaction client, so it commits together with the sales order INSERT. It
  // does NOT mutate the in-memory cache — the caller applies the identical patch
  // via applySalesOrderLinkToCache only AFTER the tx commits, so a rollback can
  // never leave the cache ahead of the DB. A cloned record is serialized so the
  // live cached record is untouched even on the write path.
  async persistSalesOrderLinkTx(
    tx: Prisma.TransactionClient,
    quotationId: string,
    salesOrder: LinkedSalesOrderSummary,
    at: string,
    portalAcceptance?: {
      acceptedAt: string;
      acceptedBy: string;
      acceptanceMethod: 'portal_click';
    },
  ): Promise<void> {
    const saved = await tx.salesQuotation.findFirst({ where: { id: quotationId, tenantId: this.tenantContext.getTenantId() } });
    if (!saved) throw new NotFoundException('Quotation not found');
    const quotation = this.mapPersistedQuotation(saved);
    const patched: QuotationRecord = {
      ...quotation,
      quotation: {
        ...quotation.quotation,
        status: !portalAcceptance && saved.acceptedRevisionJson && this.getCurrentRevision(quotation).revisionId !== (saved.acceptedRevisionJson as unknown as { revision: QuotationRevision }).revision.revisionId ? quotation.quotation.status : 'accepted',
        ...(portalAcceptance
          ? {
              documentLegalStatus: {
                ...(quotation.quotation.documentLegalStatus ?? {
                  documentStatusLegal: 'draft' as const,
                }),
                documentStatusLegal: 'accepted' as const,
                documentAcceptedAt: portalAcceptance.acceptedAt,
                documentAcceptedBy: portalAcceptance.acceptedBy,
                documentAcceptanceMethod: portalAcceptance.acceptanceMethod,
              },
            }
          : {}),
      },
      linkedSalesOrder: salesOrder,
      timeline: [
        {
          at,
          label: `Converted to sales order ${salesOrder.orderNo}`,
          actor: quotation.quotation.responsibleUser,
        },
        ...quotation.timeline,
      ],
    };
    const written = await this.writeQuotationWith(tx, patched);
    // BUG-168: a 0-row UPDATE means the quotation row is missing for this tenant
    // — committing now would leave the sales order linked to a quotation that
    // never recorded the link. Throw so the whole transaction rolls back.
    if (written === 0) {
      throw new Error(
        `Quotation ${quotationId} not found for the current tenant — sales-order conversion rolled back to avoid a silent no-op link write.`,
      );
    }
  }

  // BUG-168: in-memory half — apply the same conversion patch to the cached
  // quotation AFTER the transaction commits (uses the same `at` timestamp the
  // DB row was written with, so cache and DB stay byte-identical). Best-effort:
  // if the quotation isn't in this tenant's cache there is nothing to update.
  async applySalesOrderLinkToCache(
    quotationId: string,
    salesOrder: LinkedSalesOrderSummary,
    at: string,
    portalAcceptance?: {
      acceptedAt: string;
      acceptedBy: string;
      acceptanceMethod: 'portal_click';
    },
  ): Promise<void> {
    let quotation: QuotationRecord;
    try {
      quotation = await this.getQuotationRecord(quotationId);
    } catch {
      return;
    }
    quotation.linkedSalesOrder = salesOrder;
    quotation.quotation.status = 'accepted';
    if (portalAcceptance) {
      quotation.quotation.documentLegalStatus = {
        ...(quotation.quotation.documentLegalStatus ?? {
          documentStatusLegal: 'draft',
        }),
        documentStatusLegal: 'accepted',
        documentAcceptedAt: portalAcceptance.acceptedAt,
        documentAcceptedBy: portalAcceptance.acceptedBy,
        documentAcceptanceMethod: portalAcceptance.acceptanceMethod,
      };
    }
    quotation.timeline.unshift({
      at,
      label: `Converted to sales order ${salesOrder.orderNo}`,
      actor: quotation.quotation.responsibleUser,
    });
  }

  /**
   * Portal: creates an SO from an accepted quotation.
   * Returns the SO summary (orderNo) or null if SO already exists.
   */
  async createSalesOrderFromPortal(
    quotationId: string,
    portalActor: AuthUser,
    proof?: { companyId: string; revisionId: string; revisionNo: number; revisionSnapshotHash: string },
  ): Promise<{ orderNo: string }> {
    const offered = await this.getConversionSource(quotationId, true);
    if (proof && (proof.revisionId !== offered.currentRevision.revisionId || proof.revisionNo !== offered.currentRevision.revisionNo || proof.revisionSnapshotHash !== offered.currentRevisionSnapshotHash || (offered.currentRevision.participants?.quoteRecipient.companyId ?? offered.quotation.requesterCompanyId) !== proof.companyId)) throw new ConflictException('Quotation changed before portal acceptance');
    const acceptance = {
      ...(proof ? { companyId: proof.companyId } : {}),
      revisionId: offered.currentRevision.revisionId, revisionNo: offered.currentRevision.revisionNo, revisionSnapshotHash: offered.currentRevisionSnapshotHash,
      acceptedAt: new Date().toISOString(),
      acceptedBy: portalActor.login,
      acceptanceMethod: 'portal_click' as const,
    };
    const workspace = await this.salesOrdersService.createFromQuotation(
      quotationId,
      portalActor,
      acceptance,
    );
    return { orderNo: workspace.order.orderNo };
  }

  /**
   * Portal: decline a quotation. Sets status to 'rejected' with reason.
   */
  async mutatePortalQuotation(quotationId: string, kind: 'decline' | 'discussion', text: string, email: string, proof: { companyId: string; revisionId: string; revisionNo: number; revisionSnapshotHash: string }) {
    if (!this.prismaService.connectionEnabled) throw noIdempotencyEffect(new ConflictException('Database required'));
    const tenantId = this.tenantContext.getTenantId();
    const event = await this.prismaService.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM sales_quotations WHERE id=${quotationId}::uuid AND "tenantId"=${tenantId} FOR UPDATE`;
      const saved = await tx.salesQuotation.findFirst({ where: { id: quotationId, tenantId } });
      if (!saved) throw noIdempotencyEffect(new NotFoundException('Quotation not found'));
      const draft = this.mapPersistedQuotation(saved), revision = this.getCurrentRevision(draft);
      if (saved.status !== 'sent' || (revision.participants?.quoteRecipient.companyId ?? saved.requesterCompanyId) !== proof.companyId || revision.revisionId !== proof.revisionId || revision.revisionNo !== proof.revisionNo || quotationRevisionSnapshotHash(revision) !== proof.revisionSnapshotHash) throw noIdempotencyEffect(new ConflictException('Quotation changed; reload before deciding'));
      if (kind === 'decline') draft.quotation.status = 'rejected';
      else draft.quotation.customerMessage = text;
      draft.timeline.unshift({ at: new Date().toISOString(), label: kind === 'decline' ? `Declined by customer: ${text}` : `Customer comment: ${text}`, actor: email });
      await this.writeQuotationWith(tx, draft);
      return this.auditService.recordEventDurably({ actorLogin: email, action: `quotation.portal_${kind}`, entityType: 'quotation', entityId: quotationId, entityLabel: saved.quotationNo, detail: { revisionId: revision.revisionId, companyId: proof.companyId } }, randomUUID(), tx);
    });
    this.publishCommittedQuotation();
    this.auditService.rememberEvent(event);
    if (kind === 'discussion') await this.alertsService.createAlert({
      severity: 'info', category: 'customer_discussion_request',
      title: `Customer discussion request on ${event.entityLabel}`, detail: text,
      entityType: 'quotation', entityId: quotationId, entityLabel: event.entityLabel ?? quotationId,
    });
  }

  async declineFromPortal(
    quotationId: string,
    reason: string,
    portalEmail: string,
  ): Promise<void> {
    const quotation = await this.getQuotationRecord(quotationId);
    quotation.quotation.status = 'rejected';
    quotation.timeline.unshift({
      at: new Date().toISOString(),
      label: reason
        ? `Declined by customer (${portalEmail}): ${reason}`
        : `Declined by customer (${portalEmail})`,
      actor: portalEmail,
    });
    await this.persistQuotation(quotation);
  }

  /**
   * Portal: request discussion on a quotation. Adds customer message to timeline.
   */
  async requestDiscussionFromPortal(
    quotationId: string,
    message: string,
    portalEmail: string,
  ): Promise<void> {
    const quotation = await this.getQuotationRecord(quotationId);
    quotation.quotation.customerMessage = message;
    quotation.timeline.unshift({
      at: new Date().toISOString(),
      label: `Customer comment (${portalEmail}): ${message}`,
      actor: portalEmail,
    });
    await this.persistQuotation(quotation);

    // Create alert for the responsible manager
    await this.alertsService.createAlert({
      severity: 'info',
      category: 'customer_discussion_request',
      title: `Customer discussion request on ${quotation.quotation.quotationNo}`,
      detail: message,
      entityType: 'quotation',
      entityId: quotationId,
      entityLabel: quotation.quotation.quotationNo,
    });
  }

  /**
   * BUG-147: extend/edit a quotation's validity date so a manager can rescue an
   * expiring (or already-expired) quotation instead of being permanently blocked
   * from converting it to a sales order. Updates both the quotation header and
   * the current revision; not allowed once accepted.
   */
  async updateValidUntil(
    quotationId: string,
    validUntil: string,
    actor: AuthUser,
  ): Promise<QuotationWorkspace> {
    const quotation = await this.getQuotationRecord(quotationId);
    const date = new Date(validUntil);
    if (Number.isNaN(date.getTime())) {
      throw new BadRequestException(
        'Invalid validUntil date (expected YYYY-MM-DD)',
      );
    }
    if (quotation.quotation.status === 'accepted') {
      throw new BadRequestException(
        'Cannot change validity of an accepted quotation',
      );
    }
    const currentRevision = this.getCurrentRevision(quotation);
    // The validity date is part of what the customer received. The write path
    // refuses to change a released revision, so say so instead of reporting a
    // change that was never saved.
    if (
      currentRevision.sentAt ||
      ['sent', 'accepted', 'rejected', 'expired'].includes(currentRevision.status)
    ) {
      throw new ConflictException(
        'Validity of a sent quotation revision cannot change; create a new revision',
      );
    }

    const normalized = validUntil.slice(0, 10);
    quotation.quotation.validUntil = normalized;
    currentRevision.validUntil = normalized;

    quotation.timeline.unshift({
      at: new Date().toISOString(),
      label: `Validity updated to ${normalized}`,
      actor: actor.displayName,
    });

    await this.persistQuotation(quotation);
    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'quotation.validity_updated',
      entityType: 'quotation',
      entityId: quotationId,
      entityLabel: quotation.quotation.quotationNo,
      detail: { validUntil: normalized },
    });

    return this.getQuotationWorkspace(quotationId, actor);
  }

  async updateDocumentLegalStatus(
    id: string,
    dto: UpdateDocumentLegalStatusDto & { revisionId?: string; revisionNo?: number; revisionSnapshotHash?: string },
    actor: AuthUser,
  ): Promise<DocumentLegalStatusInfo> {
    const quotations = await this.getQuotations();
    const quotationRecord = quotations.find(
      (entry) => entry.quotation.id === id,
    );

    if (!quotationRecord) {
      throw new NotFoundException('Quotation not found');
    }

    const acceptedRevision = this.getCurrentRevision(quotationRecord);
    if (['issued', 'sent', 'accepted'].includes(dto.documentStatusLegal)) {
      assertQuotationReadyForIssue(acceptedRevision.lines);
    }

    // FEAT-138: the two status axes are different facts, but not independent.
    // Refuse a document status that claims the customer already has something
    // this quotation has not yet been approved to send.
    if (
      quotationStatusAxesConflict(
        quotationRecord.quotation.status,
        dto.documentStatusLegal,
      )
    ) {
      throw new ConflictException({
        code: 'QUOTATION_STATUS_AXES_CONFLICT',
        message: quotationStatusAxesConflictMessage(
          quotationRecord.quotation.status,
          dto.documentStatusLegal,
        ),
        quotationStatus: quotationRecord.quotation.status,
        documentStatusLegal: dto.documentStatusLegal,
      });
    }

    const participantAcceptance = acceptedRevision.participants && dto.documentStatusLegal === 'accepted';
    if (participantAcceptance && (dto.revisionId !== acceptedRevision.revisionId || dto.revisionNo !== acceptedRevision.revisionNo || dto.revisionSnapshotHash !== quotationRevisionSnapshotHash(acceptedRevision))) throw new ConflictException('Accept the exact quotation revision and hash');
    const currentStatus =
      quotationRecord.quotation.documentLegalStatus?.documentStatusLegal ??
      'draft';
    const now = new Date().toISOString();

    const existing = quotationRecord.quotation.documentLegalStatus ?? {
      documentStatusLegal: 'draft' as const,
    };
    const updated: DocumentLegalStatusInfo = {
      ...existing,
      documentStatusLegal: dto.documentStatusLegal,
    };

    if (dto.documentStatusLegal === 'issued' && !updated.documentIssuedAt) {
      updated.documentIssuedAt = now;
    }

    if (dto.documentStatusLegal === 'sent' && !updated.documentSentAt) {
      updated.documentSentAt = now;
    }

    if (dto.documentStatusLegal === 'accepted') {
      updated.documentAcceptedAt = now;
    }

    if (dto.documentAcceptedBy !== undefined) {
      updated.documentAcceptedBy = dto.documentAcceptedBy;
    }

    if (dto.documentAcceptanceMethod !== undefined) {
      updated.documentAcceptanceMethod = dto.documentAcceptanceMethod;
    }

    if (participantAcceptance) {
      if (!this.prismaService.connectionEnabled) throw new ConflictException('Revision acceptance requires database storage');
      if (actor.tenantId !== this.tenantContext.getTenantId()) throw new ForbiddenException('Tenant mismatch');
      const event = await this.prismaService.$transaction(async tx => {
        const written = await tx.salesQuotation.updateMany({ where: { id, tenantId: actor.tenantId, participantsVersion: quotationRecord.participantsVersion ?? 0, revisionsJson: { equals: quotationRecord.revisions as unknown as Prisma.InputJsonValue } }, data: {
          acceptedRevisionJson: { revision: acceptedRevision, hash: quotationRevisionSnapshotHash(acceptedRevision), acceptance: updated } as unknown as Prisma.InputJsonValue,
          documentStatusLegal: 'accepted', documentAcceptedAt: new Date(now), documentAcceptedBy: updated.documentAcceptedBy ?? null, documentAcceptanceMethod: updated.documentAcceptanceMethod ?? null,
        } });
        if (written.count !== 1) throw new ConflictException('Quotation changed before acceptance');
        return this.auditService.recordEventDurably({ actorUserId: actor.id, actorLogin: actor.login, action: 'quotation.document_status_updated', entityType: 'sales_quotation', entityId: id, entityLabel: quotationRecord.quotation.quotationNo, detail: { from: currentStatus, to: 'accepted', revisionId: acceptedRevision.revisionId, revisionSnapshotHash: quotationRevisionSnapshotHash(acceptedRevision) } }, randomUUID(), tx);
      });
      this.publishCommittedQuotation();
      this.auditService.rememberEvent(event);
      return updated;
    }

    if (this.prismaService.connectionEnabled) {
      // Tenant-scoped update (BUG-131/U1): foreign-id write affects 0 rows.
      const res = await this.prismaService.salesQuotation.updateMany({
        where: { id, tenantId: this.tenantContext.getTenantId(), ...(acceptedRevision.participants ? { participantsVersion: quotationRecord.participantsVersion ?? 0, revisionsJson: { equals: quotationRecord.revisions as unknown as Prisma.InputJsonValue } } : {}) },
        data: {
          ...(participantAcceptance ? { acceptedRevisionJson: { revision: acceptedRevision, hash: quotationRevisionSnapshotHash(acceptedRevision), acceptance: updated } as unknown as Prisma.InputJsonValue } : {}),
          documentStatusLegal: updated.documentStatusLegal,
          documentIssuedAt: updated.documentIssuedAt
            ? new Date(updated.documentIssuedAt)
            : undefined,
          documentSentAt: updated.documentSentAt
            ? new Date(updated.documentSentAt)
            : undefined,
          documentAcceptedAt: updated.documentAcceptedAt
            ? new Date(updated.documentAcceptedAt)
            : undefined,
          documentAcceptedBy: updated.documentAcceptedBy ?? null,
          documentAcceptanceMethod: updated.documentAcceptanceMethod ?? null,
        },
      });
      // count 0 = foreign-tenant id or missing row; surface it instead of
      // falsely reporting a legal-status change that never persisted (U1).
      if (res.count === 0) {
        throw new NotFoundException('Quotation not found');
      }
    }

    // Persist confirmed (or no-DB mode): only now mutate the in-memory record,
    // so a count=0 failure above never leaves the cache ahead of the DB (U1).
    quotationRecord.quotation.documentLegalStatus = updated;

    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'quotation.document_status_updated',
      entityType: 'sales_quotation',
      entityId: id,
      entityLabel: quotationRecord.quotation.quotationNo,
      detail: { from: currentStatus, to: dto.documentStatusLegal },
    });

    return updated;
  }

  private async findAwardedPricingGroup(
    rfqId: string,
  ): Promise<AwardedPricingGroup | null> {
    if (!this.prismaService.connectionEnabled) {
      return null;
    }

    const tenantId = this.tenantContext.getTenantId();
    return this.prismaService.procDemandGroup.findFirst({
      where: {
        tenantId,
        sourceRfqId: rfqId,
        demandAwards: { some: { tenantId } },
      },
      orderBy: { createdAt: 'desc' },
      include: {
        demandAwards: {
          where: { tenantId },
          orderBy: { createdAt: 'asc' },
          include: {
            demandItem: true,
            offer: {
              include: {
                supplierInquiry: {
                  select: { supplierCompanyId: true },
                },
              },
            },
          },
        },
      },
    });
  }

  private notOfferedLinesFromSourcing(
    rfqLines: Array<{ id: string; requestedText: string }>,
    group: AwardedPricingGroup,
  ): QuotationNotOfferedLine[] {
    const raw = group.excludedRfqLinesJson;
    if (raw == null) return [];
    if (!Array.isArray(raw)) {
      throw new ConflictException('Sourcing exclusion snapshot is invalid');
    }
    const sourceById = new Map(rfqLines.map((line) => [line.id, line]));
    const excludedIds = new Set<string>();
    return raw.map((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new ConflictException('Sourcing exclusion snapshot is invalid');
      }
      const rfqLineId = entry.rfqLineId;
      const requestedText = entry.requestedText;
      const reason = entry.reason;
      const source =
        typeof rfqLineId === 'string' ? sourceById.get(rfqLineId) : undefined;
      if (
        typeof rfqLineId !== 'string' ||
        !source ||
        excludedIds.has(rfqLineId) ||
        typeof requestedText !== 'string' ||
        requestedText !== source.requestedText ||
        typeof reason !== 'string' ||
        !reason.trim() ||
        group.demandAwards.some(
          (award) =>
            award.demandItem.sourceType === 'rfq_line' &&
            award.demandItem.sourceId === rfqLineId,
        )
      ) {
        throw new ConflictException(
          'Sourcing exclusion does not match RFQ lines and awards',
        );
      }
      excludedIds.add(rfqLineId);
      return { rfqLineId, requestedText, reason: reason.trim() };
    });
  }

  private async buildLinesFromAwardedBasis(
    rfqLines: Array<{
      id: string;
      requestedText: string;
      productName: string | null;
      quantity: number | null;
      uom: string;
    }>,
    group: AwardedPricingGroup,
    capturedAt: string,
    clientCompanyId?: string,
  ): Promise<{ lines: QuotationLine[]; validUntil: string }> {
    const quotationCurrency = group.baseCurrency.toUpperCase();
    if (!/^[A-Z]{3}$/.test(quotationCurrency)) {
      throw new ConflictException(
        `Awarded pricing basis has invalid quotation currency ${group.baseCurrency}`,
      );
    }

    const now = Date.now();
    let quotationValidUntilMs = Number.POSITIVE_INFINITY;
    assertQuotationQuantities(rfqLines);
    const validated = rfqLines.map((rfqLine) => {
      const quantity = rfqLine.quantity;
      const awards = group.demandAwards.filter(
        (award) =>
          award.demandItem.sourceType === 'rfq_line' &&
          award.demandItem.sourceId === rfqLine.id,
      );
      if (awards.length === 0) {
        throw new ConflictException(
          `Awarded pricing basis is missing for RFQ line ${rfqLine.id}`,
        );
      }

      const totalAwarded = awards.reduce(
        (sum, award) => sum.plus(new Prisma.Decimal(award.quantity.toString())),
        new Prisma.Decimal(0),
      );
      const requestedQuantity = new Prisma.Decimal(quantity);
      if (
        !totalAwarded.isFinite() ||
        totalAwarded.minus(requestedQuantity).abs().greaterThan('0.000001')
      ) {
        throw new ConflictException(
          `Awarded pricing basis is incomplete for RFQ line ${rfqLine.id}: awarded ${totalAwarded.toString()} of ${this.decimalSnapshot(quantity)}`,
        );
      }

      let weightedBaseCost = new Prisma.Decimal(0);
      const awardSnapshots: SupplierAwardPricingSnapshot[] = awards.map(
        (award) => {
          const tierBasis = award.tierPricingBasis as SupplierTierBasis | null;
          const awardedQuantity = Number(award.quantity);
          const nativeUnitCost = Number(award.unitPrice);
          const baseUnitCostSnapshot = award.unitPriceBase;
          const baseUnitCost =
            baseUnitCostSnapshot === null
              ? Number.NaN
              : Number(baseUnitCostSnapshot);
          const nativeCurrency = award.currency.toUpperCase();
          const baseCurrency = award.baseCurrency.toUpperCase();
          const supplierCompanyId =
            award.offer.supplierInquiry?.supplierCompanyId ?? null;

          if (!supplierCompanyId) {
            throw new ConflictException(
              `Supplier provenance is missing for awarded offer ${award.offerId}`,
            );
          }
          if (!/^[A-Z]{3}$/.test(nativeCurrency)) {
            throw new ConflictException(
              `Awarded offer line ${award.offerLineId} has invalid native currency`,
            );
          }
          if (baseCurrency !== quotationCurrency) {
            throw new ConflictException(
              `Awarded offer line ${award.offerLineId} has ${baseCurrency} base currency but quotation basis is ${quotationCurrency}`,
            );
          }
          if (
            baseUnitCostSnapshot === null ||
            !Number.isFinite(nativeUnitCost) ||
            nativeUnitCost <= 0 ||
            !Number.isFinite(baseUnitCost) ||
            baseUnitCost <= 0
          ) {
            throw new ConflictException(
              `Awarded offer line ${award.offerLineId} has no safe cost snapshot`,
            );
          }
          if (!award.validUntil) {
            throw new ConflictException(
              `Supplier validity is missing for awarded offer line ${award.offerLineId}`,
            );
          }
          const supplierValidUntilMs = award.validUntil.getTime();
          if (supplierValidUntilMs <= now) {
            throw new ConflictException(
              `Supplier pricing basis expired for awarded offer line ${award.offerLineId} at ${award.validUntil.toISOString()}`,
            );
          }

          quotationValidUntilMs = Math.min(
            quotationValidUntilMs,
            supplierValidUntilMs,
          );
          weightedBaseCost = weightedBaseCost.plus(
            tierBasis?.baseLineTotal ?? new Prisma.Decimal(baseUnitCostSnapshot.toString()).times(
              new Prisma.Decimal(award.quantity.toString()),
            ),
          );
          const nativeToBaseFxRate = tierBasis ? new Prisma.Decimal(tierBasis.fxRate) : baseUnitCost / nativeUnitCost;
          const fxCapturedAt = award.createdAt.toISOString();

          return {
            ...(tierBasis ? { tierPricingBasis: tierBasis } : {}),
            awardId: award.id,
            demandGroupId: award.demandGroupId,
            demandItemId: award.demandItemId,
            offerId: award.offerId,
            offerNo: award.offer.offerNo,
            offerLineId: award.offerLineId,
            supplierCompanyId,
            supplierName: award.supplierName,
            supplierReference: award.offer.supplierReference,
            awardedQuantity: this.decimalSnapshot(awardedQuantity),
            nativeCurrency,
            nativeUnitCost: this.decimalSnapshot(nativeUnitCost),
            baseCurrency,
            baseUnitCost: this.decimalSnapshot(baseUnitCost),
            quotationCurrency,
            quotationUnitCost: this.decimalSnapshot(baseUnitCost),
            nativeToBaseFxRate: nativeToBaseFxRate.toFixed(8),
            nativeToBaseFxSource:
              nativeCurrency === baseCurrency
                ? 'identity'
                : 'proc_demand_award.unitPriceBase',
            nativeToBaseFxCapturedAt: fxCapturedAt,
            baseToQuotationFxRate: '1.00000000',
            baseToQuotationFxSource: 'identity',
            baseToQuotationFxCapturedAt: capturedAt,
            supplierValidUntil: award.validUntil.toISOString(),
          };
        },
      );

      return {
        rfqLine,
        awardSnapshots,
        weightedBaseCost,
        quotationUnitCost: weightedBaseCost
          .dividedBy(totalAwarded)
          .toDecimalPlaces(6, Prisma.Decimal.ROUND_HALF_UP)
          .toFixed(),
      };
    });
    const lines = await Promise.all(
      validated.map(async ({ rfqLine, awardSnapshots, quotationUnitCost, weightedBaseCost }) => {
        const calculation = await this.pricingService.getPricingForLine(
          awardSnapshots.some(award => award.tierPricingBasis) ? quotationUnitCost : Number(quotationUnitCost),
          undefined,
          undefined,
          clientCompanyId,
        );
        const sellingPrice = new Prisma.Decimal(calculation.sellingPriceDecimal ?? calculation.sellingPrice);
        const sellingTotal = sellingPrice.times(rfqLine.quantity);
        const plannedMarginAmount = sellingTotal.minus(weightedBaseCost);

        return {
          id: `qt-${rfqLine.id}`,
          rfqLineId: rfqLine.id,
          requestedText: rfqLine.requestedText,
          productName: rfqLine.productName,
          quantity: rfqLine.quantity,
          uom: rfqLine.uom,
          costPrice: this.formatAmount(new Prisma.Decimal(quotationUnitCost), quotationCurrency),
          unitPrice: this.formatAmount(
            sellingPrice,
            quotationCurrency,
          ),
          lineTotal: this.formatAmount(
            sellingTotal,
            quotationCurrency,
          ),
          marginBand:
            calculation.marginPct <= 12
              ? ('thin' as const)
              : calculation.marginPct <= 20
                ? ('watch' as const)
                : ('healthy' as const),
          marginPct: calculation.marginPct,
          floorBreached: calculation.belowMinMargin,
          pricingBasisSnapshot: {
            source: 'proc_demand_award' as const,
            capturedAt,
            quotationCurrency,
            quotationUnitCost,
            plannedUnitPrice: sellingPrice.toFixed(),
            quotedQuantity: this.decimalSnapshot(rfqLine.quantity),
            uom: rfqLine.uom,
            productName: rfqLine.productName,
            appliedRule: calculation.appliedRule
              ? { ...calculation.appliedRule }
              : null,
            appliedMarkupPct: calculation.markupPct,
            plannedMarginPct: calculation.marginPct,
            plannedMarginAmount: this.formatAmount(
              plannedMarginAmount,
              quotationCurrency,
            ),
            awards: awardSnapshots,
          },
        };
      }),
    );

    if (!Number.isFinite(quotationValidUntilMs)) {
      throw new ConflictException(
        'Awarded pricing basis has no supplier validity',
      );
    }

    return {
      lines,
      validUntil: new Date(quotationValidUntilMs).toISOString(),
    };
  }

  private async buildPricedLine(
    line: QuotationLine,
    index: number,
    clientCompanyId?: string,
    currencyCode = 'USD',
  ): Promise<QuotationLine> {
    if (line.requiresExplicitPrice || (line.marginBand === null && !line.costPrice)) {
      return { ...line, lineTotal: this.quotationLineTotal(this.parseAmount(line.unitPrice), line.quantity, currencyCode) };
    }
    if (line.pricingBasisSnapshot) {
      return this.restoreAwardedPricingLine(line, currencyCode);
    }

    // BUG-148: respect a manager-entered selling price. The pricing engine is the
    // DEFAULT for lines with no price (e.g. RFQ-derived lines), NOT an override
    // — previously the entered unitPrice was thrown away and replaced by a
    // demo heuristic (`drill`→169, else 25+index*5), so the customer received a
    // made-up amount. Also propagate the quotation currency instead of hardcoding
    // USD in formatAmount.
    const enteredUnitPrice = this.parseAmount(line.unitPrice);
    const enteredCost = this.parseAmount(line.costPrice);

    if (Number.isFinite(enteredUnitPrice) && enteredUnitPrice > 0) {
      const cost =
        Number.isFinite(enteredCost) && enteredCost > 0 ? enteredCost : 0;
      const marginPct =
        enteredUnitPrice > 0
          ? ((enteredUnitPrice - cost) / enteredUnitPrice) * 100
          : 0;
      return {
        ...line,
        id: line.id,
        ...(line.productId ? { productId: line.productId } : {}),
        requestedText: line.requestedText,
        productName: line.productName,
        quantity: line.quantity,
        uom: line.uom,
        costPrice: this.formatAmount(cost, currencyCode),
        unitPrice: this.formatAmount(enteredUnitPrice, currencyCode),
        lineTotal: this.quotationLineTotal(enteredUnitPrice, line.quantity, currencyCode),
        marginBand:
          marginPct <= 12 ? 'thin' : marginPct <= 20 ? 'watch' : 'healthy',
        marginPct,
        ...(line.pricingBasisSource
          ? { pricingBasisSource: line.pricingBasisSource }
          : {}),
      };
    }

    if (!knownQuotationQuantity(line.quantity)) return {
      ...line, costPrice: '', unitPrice: '', lineTotal: '', marginBand: null, requiresExplicitPrice: true,
    };

    // No price entered → pricing-engine default.
    // cost = raw estimated supplier/catalog price; engine applies markup to produce selling price
    const cost = this.calculateUnitPrice(
      line.productName,
      line.requestedText,
      line.quantity,
      index,
    );
    const calc = await this.pricingService.getPricingForLine(
      cost,
      undefined,
      undefined,
      clientCompanyId,
    );
    return {
      id: line.id,
      ...(line.productId ? { productId: line.productId } : {}),
      requestedText: line.requestedText,
      productName: line.productName,
      quantity: line.quantity,
      uom: line.uom,
      costPrice: this.formatAmount(cost, currencyCode),
      unitPrice: this.formatAmount(calc.sellingPrice, currencyCode),
      lineTotal: this.quotationLineTotal(calc.sellingPrice, line.quantity, currencyCode),
      marginBand:
        calc.marginPct <= 12
          ? 'thin'
          : calc.marginPct <= 20
            ? 'watch'
            : 'healthy',
      marginPct: calc.marginPct,
      floorBreached: calc.belowMinMargin,
      ...(line.pricingBasisSource
        ? { pricingBasisSource: line.pricingBasisSource }
        : {}),
    };
  }

  private restoreAwardedPricingLine(
    line: QuotationLine,
    currencyCode: string,
  ): QuotationLine {
    const snapshot = line.pricingBasisSnapshot;
    if (!snapshot) return line;
    if (snapshot.quotationCurrency !== currencyCode) {
      throw new ConflictException(
        `Awarded pricing snapshot for quotation line ${line.id} is locked to ${snapshot.quotationCurrency}, not ${currencyCode}`,
      );
    }

    const quotationUnitCost = Number(snapshot.quotationUnitCost);
    const plannedUnitPrice = Number(snapshot.plannedUnitPrice);
    const quotedQuantity = Number(snapshot.quotedQuantity);
    if (
      !Number.isFinite(quotationUnitCost) ||
      quotationUnitCost <= 0 ||
      !Number.isFinite(plannedUnitPrice) ||
      plannedUnitPrice <= 0 ||
      !Number.isFinite(quotedQuantity) ||
      !knownQuotationQuantity(line.quantity) ||
      Math.abs(line.quantity - quotedQuantity) > 0.000001 ||
      line.uom !== snapshot.uom ||
      line.productName !== snapshot.productName
    ) {
      throw new ConflictException(
        `Awarded pricing snapshot for quotation line ${line.id} is incomplete`,
      );
    }

    return {
      ...line,
      costPrice: this.formatAmount(quotationUnitCost, currencyCode),
      unitPrice: this.formatAmount(plannedUnitPrice, currencyCode),
      lineTotal: this.formatAmount(
        new Prisma.Decimal(snapshot.plannedUnitPrice).times(line.quantity),
        currencyCode,
      ),
      marginBand:
        snapshot.plannedMarginPct <= 12
          ? 'thin'
          : snapshot.plannedMarginPct <= 20
            ? 'watch'
            : 'healthy',
      marginPct: snapshot.plannedMarginPct,
    };
  }

  private buildPricingPreview(
    revision: QuotationRevision,
  ): QuotationPricingPreview {
    const lines = revision.lines.map((line) => {
      const unitPrice = this.parseAmount(line.unitPrice);
      const storedCost = this.parseAmount(line.costPrice);
      const hasCost = Number.isFinite(storedCost);
      const marginPercent = unitPrice > 0 && hasCost
        ? line.marginPct ?? ((unitPrice - storedCost) / unitPrice) * 100
        : null;

      return {
        lineId: line.id,
        requestedText: line.requestedText,
        unitPrice: line.unitPrice,
        lineTotal: line.lineTotal,
        marginBand: marginPercent === null ? null : line.marginBand,
        costBaseline: hasCost ? this.formatAmount(storedCost, revision.currencyCode) : null,
        marginPercent,
      };
    });

    const watchLinesCount = lines.filter(
      (line) => line.marginBand === 'watch',
    ).length;
    const thinLinesCount = lines.filter(
      (line) => line.marginBand === 'thin',
    ).length;
    const totalAmount = this.sumLines(revision.lines, revision.currencyCode);
    const totalNumeric = this.parseAmount(totalAmount);
    const belowFloor = revision.lines.some((line) => line.floorBreached);
    const approvalRequired =
      belowFloor || thinLinesCount > 0 || totalNumeric >= 1000 || watchLinesCount >= 2;
    const reasons: string[] = [];

    if (belowFloor) reasons.push('margin below the applicable minimum');
    if (thinLinesCount > 0) {
      reasons.push('thin margin lines detected');
    }

    if (watchLinesCount >= 2) {
      reasons.push('multiple watch-margin lines need review');
    }

    if (totalNumeric >= 1000) {
      reasons.push('quotation total exceeds approval threshold');
    }

    // FEAT-141: the rate is pinned on the revision, the amount follows the
    // lines. A revision written before this existed has no position yet, and
    // says so rather than presenting itself as zero-rated.
    const vat = revision.vat ?? UNRESOLVED_QUOTATION_VAT;
    const vatAmountNumeric = quotationVatAmount(totalNumeric, vat.ratePct);

    return {
      subtotal: totalAmount,
      totalAmount,
      vat,
      vatAmount: totalAmount ? this.formatAmount(vatAmountNumeric, revision.currencyCode) : '',
      grandTotal: totalAmount ? this.formatAmount(totalNumeric + vatAmountNumeric, revision.currencyCode) : '',
      watchLinesCount,
      thinLinesCount,
      approvalRequired,
      approvalReason: approvalRequired
        ? reasons.join('; ')
        : 'standard margin and amount thresholds are within policy',
      recommendedAction: !totalAmount
        ? 'Complete the missing quantities and prices before issuing this quotation.'
        : approvalRequired
          ? 'Request approval before sending this quotation.'
          : 'Quotation can be sent directly after operator review.',
      lines,
    };
  }

  private estimateUnitPrice(productName: string | null, index: number): number {
    const normalizedName = productName?.toLowerCase() ?? '';

    if (normalizedName.includes('drill')) {
      return 169;
    }

    if (normalizedName.includes('disc')) {
      return 0.9;
    }

    if (normalizedName.includes('battery')) {
      return 42;
    }

    return 25 + index * 5;
  }

  private calculateUnitPrice(
    productName: string | null,
    requestedText: string,
    quantity: number | null,
    index: number,
  ): number {
    let price = this.estimateUnitPrice(productName, index);

    if (quantity !== null && quantity >= 1000) {
      price *= 0.95;
    } else if (quantity !== null && quantity >= 500) {
      price *= 0.97;
    } else if (quantity !== null && quantity >= 100) {
      price *= 0.99;
    }

    if (requestedText.toLowerCase().includes('private label')) {
      price *= 1.03;
    }

    return Number(price.toFixed(2));
  }

  private calculateMarginPercent(
    productName: string | null,
    requestedText: string,
  ): number {
    const normalizedProduct = productName?.toLowerCase() ?? '';
    const normalizedText = requestedText.toLowerCase();

    if (normalizedProduct.includes('drill')) {
      return 10;
    }

    if (
      normalizedProduct.includes('disc') ||
      normalizedText.includes('private label')
    ) {
      return 16;
    }

    if (normalizedProduct.includes('battery')) {
      return 24;
    }

    return 22;
  }

  private normalizeQuotationQuantity(raw: unknown): number | null {
    if (raw == null) return null;
    if (!knownQuotationQuantity(raw) || raw > 1_000_000_000 || raw !== Math.round(raw * 1_000_000) / 1_000_000)
      throw noIdempotencyEffect(new BadRequestException({
        code: 'QUOTATION_QUANTITY_INVALID',
        message: 'Product quantity must be positive with at most 6 decimals',
      }));
    return raw;
  }

  private quotationLineTotal(unitPrice: number, quantity: number | null, currency: string): string {
    return Number.isFinite(unitPrice) && knownQuotationQuantity(quantity)
      ? this.formatAmount(unitPrice * quantity, currency)
      : '';
  }

  private sumLines(lines: QuotationLine[], currency = 'USD'): string {
    if (hasUnresolvedQuotationQuantity(lines) || hasUnpricedRequestLines(lines)) return '';
    if (lines.some(line => line.pricingBasisSnapshot?.awards.some(award => award.tierPricingBasis))) {
      const total = lines.reduce((sum, line) => sum.plus(line.lineTotal.replace(/[A-Z\s]/g, '')), new Prisma.Decimal(0));
      return this.formatAmount(total, currency);
    }
    const total = lines.reduce((sum, line) => {
      const numeric = this.parseAmount(line.lineTotal);
      return sum + numeric;
    }, 0);

    return this.formatAmount(total, currency);
  }

  // Formats `<currency> <amount>` for storage/display. Currency defaults
  // to USD only as a back-compat for legacy callers that didn't pass one
  // — every real call site has access to the quotation's currencyCode
  // and SHOULD pass it. Hardcoding USD here was the BUG-111 currency
  // display root cause: an EUR quotation rendered "USD 0.00" in summary.
  private formatAmount(value: number | Prisma.Decimal, currency = 'USD'): string {
    return `${currency} ${value.toFixed(2)}`;
  }

  private decimalSnapshot(value: number): string {
    if (!Number.isFinite(value)) return String(value);
    return value.toFixed(8).replace(/\.?0+$/, '');
  }

  private parseAmount(value: string): number {
    return Number.parseFloat(value.replace(/[A-Z\s]/g, ''));
  }

  private mapRevisionSummaries(
    revisions: QuotationRevision[],
  ): QuotationRevisionSummary[] {
    return revisions.map((revision) => ({
      revisionId: revision.revisionId,
      revisionNo: revision.revisionNo,
      status: revision.status,
      createdAt: revision.createdAt,
      sentAt: revision.sentAt,
    }));
  }

  private async buildLinkedRfq(rfqId: string | null) {
    if (!rfqId) return null;
    try {
      const rfq = await this.rfqsService.getRfqWorkspace(rfqId);
      return {
        id: rfq.rfq.id,
        rfqNo: rfq.rfq.rfqNo,
        status: rfq.rfq.status,
      };
    } catch {
      return null;
    }
  }

  private getCurrentRevision(quotation: QuotationRecord): QuotationRevision {
    const revision = quotation.revisions.find(
      (item) => item.revisionNo === quotation.quotation.currentRevisionNo,
    );

    if (!revision) {
      throw new NotFoundException('Quotation revision not found');
    }

    return revision;
  }

  private getLastSentRevision(
    quotation: QuotationRecord,
  ): QuotationRevision | null {
    const lastSent = quotation.revisions
      .filter(
        (revision) =>
          revision.status === 'sent' &&
          !!revision.sentAt &&
          Number.isFinite(Date.parse(revision.sentAt)),
      )
      .reduce<QuotationRevision | null>(
        (latest, revision) =>
          !latest || revision.revisionNo > latest.revisionNo
            ? revision
            : latest,
        null,
      );

    if (!lastSent) return null;

    // Keep this read projection's canonical revision shape byte-for-byte
    // equivalent under quotationRevisionSnapshotHash. In particular, do not
    // synthesize rfqLineId=null or normalized layoutRows on historical data:
    // an absent line id means unknown and must not change prior approval or
    // delivery snapshot hashes.
    return {
      ...lastSent,
      lines: lastSent.lines.map((line) => ({ ...line })),
    };
  }

  /**
   * Computes the next quotation number based on max existing number across the in-memory list.
   * Format: QT-YYYY-NNNN. Using array length is unsafe because deletions would cause collisions
   * and the DB has a UNIQUE constraint on quotationNo — duplicates cause silent persist errors
   * and in-memory/DB divergence.
   */
  private nextQuotationNo(quotations: QuotationRecord[]): string {
    const year = new Date().getFullYear();
    const prefix = `QT-${year}-`;
    let maxSeq = 0;
    for (const entry of quotations) {
      const no = entry.quotation.quotationNo;
      if (!no.startsWith(prefix)) continue;
      const tail = parseInt(no.slice(prefix.length), 10);
      if (Number.isFinite(tail) && tail > maxSeq) maxSeq = tail;
    }
    return `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;
  }

  private async getQuotationRecord(
    quotationId: string,
  ): Promise<QuotationRecord> {
    const quotations = await this.getQuotations();
    const quotation = quotations.find(
      (entry) => entry.quotation.id === quotationId,
    );

    if (!quotation) {
      throw new NotFoundException('Quotation not found');
    }

    return quotation;
  }

  private async getQuotationMutationDraft(quotationId: string): Promise<{
    bucket: QuotationRecord[];
    index: number;
    draft: QuotationRecord;
  }> {
    const bucket = await this.getQuotations();
    const index = bucket.findIndex(
      (entry) => entry.quotation.id === quotationId,
    );
    if (index === -1) {
      throw new NotFoundException('Quotation not found');
    }

    return {
      bucket,
      index,
      draft: JSON.parse(JSON.stringify(bucket[index])) as QuotationRecord,
    };
  }

  private async commitQuotationDraft(mutation: {
    bucket: QuotationRecord[];
    index: number;
    draft: QuotationRecord;
  }): Promise<void> {
    await this.writeQuotation(mutation.draft);
    mutation.bucket[mutation.index] = mutation.draft;
  }

  async seedIfNeeded(force = false): Promise<void> {
    const existingCount = await this.prismaService.salesQuotation.count();

    if (
      !force &&
      process.env.DATABASE_BASELINE_SEED !== 'force' &&
      (existingCount > 0 || process.env.DATABASE_BASELINE_SEED === 'false')
    ) {
      return;
    }

    for (const entry of DEFAULT_QUOTATIONS) {
      await this.prismaService.salesQuotation.upsert({
        where: { id: entry.quotation.id },
        update: {
          quotationNo: entry.quotation.quotationNo,
          status: entry.quotation.status,
          currentRevisionNo: entry.quotation.currentRevisionNo,
          requesterCompanyName: entry.quotation.requesterCompanyName,
          responsibleUserName: entry.quotation.responsibleUser,
          currencyCode: entry.quotation.currencyCode,
          totalAmount: entry.quotation.totalAmount,
          validUntil: entry.quotation.validUntil,
          linkedRfqNo: entry.quotation.linkedRfqNo,
          linkedRfqId: entry.quotation.linkedRfqId,
          notes: entry.quotation.notes,
          approvalRequired: entry.quotation.approvalRequired,
          approvalState: entry.quotation.approvalState,
          approvalContextJson: (entry.quotation.approval ??
            null) as unknown as Prisma.InputJsonValue,
          customerMessage: entry.quotation.customerMessage,
          revisionsJson: entry.revisions as unknown as Prisma.InputJsonValue,
          linkedSalesOrderJson:
            entry.linkedSalesOrder as unknown as Prisma.InputJsonValue,
          timelineJson: entry.timeline as Prisma.InputJsonValue,
        },
        create: {
          id: entry.quotation.id,
          tenantId: this.tenantContext.getTenantId(),
          quotationNo: entry.quotation.quotationNo,
          status: entry.quotation.status,
          currentRevisionNo: entry.quotation.currentRevisionNo,
          requesterCompanyName: entry.quotation.requesterCompanyName,
          responsibleUserName: entry.quotation.responsibleUser,
          currencyCode: entry.quotation.currencyCode,
          totalAmount: entry.quotation.totalAmount,
          validUntil: entry.quotation.validUntil,
          linkedRfqNo: entry.quotation.linkedRfqNo,
          linkedRfqId: entry.quotation.linkedRfqId,
          notes: entry.quotation.notes,
          approvalRequired: entry.quotation.approvalRequired,
          approvalState: entry.quotation.approvalState,
          approvalContextJson: (entry.quotation.approval ??
            null) as unknown as Prisma.InputJsonValue,
          customerMessage: entry.quotation.customerMessage,
          revisionsJson: entry.revisions as unknown as Prisma.InputJsonValue,
          linkedSalesOrderJson:
            entry.linkedSalesOrder as unknown as Prisma.InputJsonValue,
          timelineJson: entry.timeline as Prisma.InputJsonValue,
        },
      });
    }
  }

  async clearSeedData(): Promise<void> {
    const ids = DEFAULT_QUOTATIONS.map((e) => e.quotation.id);
    await this.prismaService.salesQuotation.deleteMany({
      where: { id: { in: ids } },
    });
    // Reload the current tenant's bucket via the shared helper (catch-on-failure
    // so a rejected reload is not left cached) and AWAIT it so callers see a fresh
    // cache when clearSeedData resolves.
    await this.loadBucket(this.tenantContext.getTenantId());
  }

  /** Reload the active tenant after a cross-module durable transaction commits. */
  async reloadFromDb(): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;
    await this.loadBucket(this.tenantContext.getTenantId());
  }

  private async loadFromPrisma(): Promise<QuotationRecord[]> {
    const quotations = await this.prismaService.salesQuotation.findMany({
      where: { tenantId: this.tenantContext.getTenantId() },
      orderBy: { quotationNo: 'desc' },
    });

    return quotations.map((entry) => this.mapPersistedQuotation(entry));
  }

  private mapPersistedQuotation(
    entry: Prisma.SalesQuotationGetPayload<Record<string, never>>,
  ): QuotationRecord {
    const documentLegalStatus: DocumentLegalStatusInfo = {
      documentStatusLegal: (entry.documentStatusLegal ??
        'draft') as DocumentLegalStatusInfo['documentStatusLegal'],
      ...(entry.documentIssuedAt
        ? { documentIssuedAt: entry.documentIssuedAt.toISOString() }
        : {}),
      ...(entry.documentSentAt
        ? { documentSentAt: entry.documentSentAt.toISOString() }
        : {}),
      ...(entry.documentAcceptedAt
        ? { documentAcceptedAt: entry.documentAcceptedAt.toISOString() }
        : {}),
      ...(entry.documentAcceptedBy
        ? { documentAcceptedBy: entry.documentAcceptedBy }
        : {}),
      ...(entry.documentAcceptanceMethod
        ? {
            documentAcceptanceMethod:
              entry.documentAcceptanceMethod as DocumentLegalStatusInfo['documentAcceptanceMethod'],
          }
        : {}),
    };

    return {
      participantsVersion: entry.participantsVersion,
      quotation: {
        id: entry.id,
        quotationNo: entry.quotationNo,
        status: entry.status as QuotationWorkspace['quotation']['status'],
        currentRevisionNo: entry.currentRevisionNo,
        vatRuleId: entry.vatRuleId,
        requesterCompanyName: entry.requesterCompanyName,
        ...(entry.requesterCompanyId
          ? { requesterCompanyId: entry.requesterCompanyId }
          : {}),
        ...(entry.createdByServiceUserId
          ? { createdByServiceUserId: entry.createdByServiceUserId }
          : {}),
        responsibleUser: entry.responsibleUserName,
        currencyCode: entry.currencyCode,
        totalAmount: entry.totalAmount,
        validUntil: entry.validUntil,
        linkedRfqNo: entry.linkedRfqNo,
        linkedRfqId: entry.linkedRfqId,
        notes: entry.notes ?? '',
        approvalRequired: entry.approvalRequired,
        approvalState: entry.approvalState ?? '',
        approval:
          (entry.approvalContextJson as unknown as QuotationApprovalContext | null) ??
          null,
        customerMessage: entry.customerMessage ?? '',
        documentLegalStatus,
      },
      revisions: (entry.revisionsJson as unknown as QuotationRevision[]).map(
        (revision) => ({
          ...revision,
          exchangeRateAtQuote: revision.exchangeRateAtQuote ?? null,
        }),
      ),
      linkedSalesOrder:
        (entry.linkedSalesOrderJson as unknown as LinkedSalesOrderSummary | null) ??
        null,
      timeline: entry.timelineJson as QuotationWorkspace['timeline'],
    };
  }

  // Fire-and-forget-safe wrapper used by UPDATE paths: swallows + logs so a
  // failed background persist never rejects. CREATE paths call writeQuotation()
  // directly and AWAIT it, so a failed insert surfaces to the user instead of a
  // phantom in-memory quotation that vanishes on the next restart (BUG-137).
  private async persistQuotation(quotation: QuotationRecord): Promise<void> {
    try {
      await this.writeQuotation(quotation);
    } catch (err) {
      // A detached writer may still hold a pre-erasure object. Its version CAS
      // rejects persistence; evict that object from ordinary reads as well.
      if (err instanceof ConflictException) await this.reloadFromDb();
      this.logger.error(
        `Failed to persist quotation ${quotation.quotation.quotationNo}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async writeQuotation(quotation: QuotationRecord): Promise<void> {
    const written = await this.writeQuotationWith(
      this.prismaService,
      quotation,
    );
    if (written === 0) {
      throw new NotFoundException('Quotation not found');
    }
  }

  // BUG-168: client-injectable core write. Accepts the root PrismaService or an
  // interactive-transaction client so a conversion (e.g. quotation→sales order)
  // can persist the quotation and its counterpart aggregate atomically inside a
  // single DB transaction.
  // Returns the number of rows actually written (UPDATE → updateMany count,
  // CREATE → 1). Callers that persist a counterpart aggregate inside a
  // transaction use this to detect a silent no-op UPDATE (count 0 → the row is
  // missing for this tenant) and roll the conversion back instead of committing
  // a half-done link write (BUG-168).
  private async writeQuotationWith(
    client: Prisma.TransactionClient,
    quotation: QuotationRecord,
  ): Promise<number> {
    if (!this.prismaService.connectionEnabled) {
      return 1;
    }

    const commonFields = {
      status: quotation.quotation.status,
      currentRevisionNo: quotation.quotation.currentRevisionNo,
      vatRuleId: quotation.quotation.vatRuleId ?? null,
      totalAmount: quotation.quotation.totalAmount,
      validUntil: quotation.quotation.validUntil,
      notes: quotation.quotation.notes,
      approvalRequired: quotation.quotation.approvalRequired,
      approvalState: quotation.quotation.approvalState,
      approvalContextJson: (quotation.quotation.approval ??
        Prisma.JsonNull) as unknown as Prisma.InputJsonValue,
      customerMessage: quotation.quotation.customerMessage,
      revisionsJson: quotation.revisions as unknown as Prisma.InputJsonValue,
      linkedSalesOrderJson:
        quotation.linkedSalesOrder as unknown as Prisma.InputJsonValue,
      timelineJson: quotation.timeline as Prisma.InputJsonValue,
      // Legal status fields: included here so persistQuotation callers don't silently
      // overwrite values set by updateDocumentLegalStatus with stale undefined.
      // Prisma only updates specified fields, so undefined values are omitted.
      ...(quotation.quotation.documentLegalStatus && {
        documentStatusLegal:
          quotation.quotation.documentLegalStatus.documentStatusLegal,
        documentIssuedAt: quotation.quotation.documentLegalStatus
          .documentIssuedAt
          ? new Date(quotation.quotation.documentLegalStatus.documentIssuedAt)
          : undefined,
        documentSentAt: quotation.quotation.documentLegalStatus.documentSentAt
          ? new Date(quotation.quotation.documentLegalStatus.documentSentAt)
          : undefined,
        documentAcceptedAt: quotation.quotation.documentLegalStatus
          .documentAcceptedAt
          ? new Date(quotation.quotation.documentLegalStatus.documentAcceptedAt)
          : undefined,
        documentAcceptedBy:
          quotation.quotation.documentLegalStatus.documentAcceptedBy ?? null,
        documentAcceptanceMethod:
          quotation.quotation.documentLegalStatus.documentAcceptanceMethod ??
          null,
      }),
    };

    const tenantId = this.tenantContext.getTenantId();
    const existing = await client.salesQuotation.findUnique({
      where: { id: quotation.quotation.id },
      select: { id: true, revisionsJson: true },
    });
    if (existing) {
      // Recheck persisted release evidence, not only the draft loaded before an await.
      // The JSON CAS also fences a send committed after this read.
      const persisted = Array.isArray(existing.revisionsJson) ? existing.revisionsJson as unknown as QuotationRevision[] : [];
      for (const released of persisted) {
        if (!released.sentAt && !['sent', 'accepted', 'rejected', 'expired'].includes(released.status)) continue;
        const next = quotation.revisions.find(revision => revision.revisionId === released.revisionId && revision.revisionNo === released.revisionNo);
        if (!next || quotationRevisionSnapshotHash(next) !== quotationRevisionSnapshotHash(released) || next.sentAt !== released.sentAt || (next.status === 'draft' && released.status !== 'draft')) {
          throw new ConflictException('Released quotation revisions are immutable; create a new revision');
        }
      }
      // UPDATE path scoped by tenantId (BUG-131/U1): a foreign-id write is a
      // no-op (updateMany count 0) instead of overwriting another tenant's row.
      const res = await client.salesQuotation.updateMany({
        where: { id: quotation.quotation.id, tenantId, participantsVersion: quotation.participantsVersion ?? 0, revisionsJson: { equals: existing.revisionsJson === null ? Prisma.JsonNull : existing.revisionsJson } },
        data: { ...commonFields, ...(quotation.revisions.some(revision => revision.participants) ? { participantsVersion: { increment: 1 } } : {}) },
      });
      if (res.count !== 1) throw new ConflictException('Quotation participants changed; reload before editing');
      if (quotation.revisions.some(revision => revision.participants)) quotation.participantsVersion = (quotation.participantsVersion ?? 0) + 1;
      return res.count;
    }
    await client.salesQuotation.create({
      data: {
        id: quotation.quotation.id,
        tenantId,
        quotationNo: quotation.quotation.quotationNo,
        requesterCompanyName: quotation.quotation.requesterCompanyName,
        requesterCompanyId: quotation.quotation.requesterCompanyId ?? null,
        responsibleUserName: quotation.quotation.responsibleUser,
        currencyCode: quotation.quotation.currencyCode,
        linkedRfqNo: quotation.quotation.linkedRfqNo,
        linkedRfqId: quotation.quotation.linkedRfqId,
        createdByServiceUserId: quotation.quotation.createdByServiceUserId ?? null,
        ...commonFields,
      },
    });
    return 1;
  }

  /**
   * Works out the VAT position of a quotation (FEAT-141).
   *
   * Reading never writes: the revision snapshot hash covers everything a
   * customer can see, VAT included, and a pending approval is bound to that
   * hash. Pinning the position during a GET would silently invalidate an
   * approval somebody had already given. So this returns the position, and the
   * write paths pin it.
   */
  private async resolveVatSnapshot(
    quotation: QuotationRecord,
    transaction?: Prisma.TransactionClient,
  ): Promise<QuotationVatSnapshot> {
    const tenantId = this.tenantContext.getTenantId();
    let tenantCountry: string | null = null;
    let customerCountry: string | null = null;
    let counterpartyRule: VatRuleDto | null = null;
    let countryRule: VatRuleDto | null = null;

    if (quotation.quotation.vatRuleId) {
      try {
        const override = await this.findActiveVatRule(
          quotation.quotation.vatRuleId,
          tenantId,
          transaction,
        );
        if (override) return this.vatRuleSnapshot(override);
      } catch (error) {
        this.logger.warn(
          `Could not resolve saved VAT override for quotation ${quotation.quotation.id}: ${error instanceof Error ? error.message : 'unknown error'}`,
        );
        return { ...UNRESOLVED_QUOTATION_VAT };
      }
      // Never silently replace a saved explicit choice with a different tax
      // position if its rule was deactivated or removed.
      this.logger.warn(
        `Saved VAT override is unavailable for quotation ${quotation.quotation.id}`,
      );
      return { ...UNRESOLVED_QUOTATION_VAT };
    }

    if (this.prismaService.connectionEnabled) {
      try {
        const database = transaction ?? this.prismaService;
        const tenant = await database.tenant.findUnique({
          where: { id: tenantId },
          select: { country: true },
        });
        tenantCountry = tenant?.country ?? null;

        const customerId = quotation.quotation.requesterCompanyId;
        if (customerId) {
          const company = await database.crmCompany.findFirst({
            where: { id: customerId, tenantId },
            select: { countryCode: true, vatRuleId: true },
          });
          customerCountry = company?.countryCode ?? null;
          if (company?.vatRuleId) {
            counterpartyRule = await this.findActiveVatRule(
              company.vatRuleId,
              tenantId,
              transaction,
            );
            if (!counterpartyRule) {
              // A configured customer rule is an explicit business choice.
              // Do not silently replace it with the country default if it has
              // been removed, deactivated, or belongs to another tenant.
              this.logger.warn(
                `Configured customer VAT rule is unavailable for quotation ${quotation.quotation.id}`,
              );
              return { ...UNRESOLVED_QUOTATION_VAT };
            }
          }
        }

        if (customerCountry) {
          // Not getDefaultForCountry: that falls back to the wildcard zero
          // rule, which would quietly present a domestic sale as exempt.
          const wanted = customerCountry.trim().toUpperCase();
          const rules = transaction
            ? (
                await transaction.vatRule.findMany({
                  where: { tenantId, isActive: true },
                  select: {
                    id: true,
                    countryCode: true,
                    ruleType: true,
                    rate: true,
                    label: true,
                    isDefault: true,
                    isActive: true,
                  },
                })
              ).map((rule) => ({
                ...rule,
                ruleType: rule.ruleType as VatRuleDto['ruleType'],
                rate: Number(rule.rate),
              }))
            : await this.vatService.list(tenantId);
          const forCountry = rules.filter(
            (rule) =>
              rule.isActive && rule.countryCode.trim().toUpperCase() === wanted,
          );
          countryRule =
            forCountry.find((rule) => rule.isDefault) ??
            forCountry.find((rule) => rule.ruleType === 'standard') ??
            forCountry[0] ??
            null;
        }
      } catch (error) {
        // A position we could not look up is reported as undetermined rather
        // than guessed at. The screen says so; nothing is invented.
        this.logger.warn(
          `Could not resolve VAT basis for quotation ${quotation.quotation.id}: ${
            error instanceof Error ? error.message : 'unknown error'
          }`,
        );
        return { ...UNRESOLVED_QUOTATION_VAT };
      }
    }

    const resolved = resolveQuotationVatBasis({
      tenantCountry,
      customerCountry,
      counterpartyRule,
      customerCountryRule: countryRule,
    });

    return {
      basis: resolved.basis,
      ruleId: resolved.rule?.id ?? null,
      label: resolved.rule?.label ?? '',
      ratePct: resolved.ratePct,
      resolvedAt: new Date().toISOString(),
    };
  }

  /**
   * Pins the position onto a newly written revision, so a later change to the
   * tenant's rates does not reach back into a quotation already given out.
   * Only ever called where the revision is being written anyway.
   */
  private async pinVatBasis(quotation: QuotationRecord): Promise<void> {
    const revision = this.getCurrentRevision(quotation);
    if (revision.vat) return;
    revision.vat = await this.resolveVatSnapshot(quotation);
  }

  private applyPricingState(quotation: QuotationRecord): void {
    const currentRevision = this.getCurrentRevision(quotation);
    const pricingPreview = this.buildPricingPreview(currentRevision);

    currentRevision.subtotal = pricingPreview.subtotal;
    currentRevision.totalAmount = pricingPreview.totalAmount;
    quotation.quotation.totalAmount = pricingPreview.totalAmount;
    quotation.quotation.approvalRequired = pricingPreview.approvalRequired;

    const approval = quotation.quotation.approval;
    if (
      approval &&
      (approval.revisionId !== currentRevision.revisionId ||
        approval.revisionNo !== currentRevision.revisionNo ||
        approval.revisionSnapshotHash !==
          this.revisionSnapshotHash(currentRevision))
    ) {
      quotation.quotation.approval = null;
      quotation.quotation.approvalState = pricingPreview.approvalRequired
        ? 'required'
        : 'not required';
    }

    if (!pricingPreview.approvalRequired) {
      quotation.quotation.approvalState = 'not required';
      quotation.quotation.approval = null;
      if (
        quotation.quotation.status === 'pending_approval' ||
        quotation.quotation.status === 'approved'
      ) {
        quotation.quotation.status =
          currentRevision.status === 'sent' ? 'sent' : 'draft';
      }
      if (
        currentRevision.status === 'pending_approval' ||
        currentRevision.status === 'approved'
      ) {
        this.assertRevisionNotReleased(currentRevision);
        currentRevision.status = 'draft';
      }
    } else if (quotation.quotation.approvalState === 'not required') {
      quotation.quotation.approvalState = 'required';
    }
  }

  private assertRevisionNotReleased(revision: QuotationRevision): void {
    if (revision.sentAt || ['sent', 'accepted', 'rejected', 'expired'].includes(revision.status)) {
      throw new ConflictException('Released quotation revisions are immutable; create a new revision');
    }
  }
}
