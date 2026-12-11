import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { stableStringify } from '../common/idempotency.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { SalesOrderDemandSourcingService } from './sales-order-demand-sourcing.service';
import {
  type ActiveInquiryRow,
  assertSourcingActorTenant,
  assertSourcingUuid,
  retrySourcingTransaction,
  sourcingCandidate,
  sourcingTierView,
  sourcingCriteriaFor,
  sourcingHash,
  sourcingInquiryNumber,
  sourcingPairKey,
  type SourcingOperationRow,
  type SourcingTransactionOutcome,
  type SupplierLinkRow,
} from './sourcing.shared';
import { isRoutableLine } from './sourcing.types';
import { findSuppliersNamedInText } from './supplier-suggestions';
import type {
  CreateDemandSourcingInquiriesRequest,
  CreateRfqSourcingInquiriesResult,
  CreateSourcingInquiriesRequest,
  CreateSourcingInquiriesResult,
  ExcludedRfqLineSnapshot,
  EligibleDemandSuppliersResult,
  EligibleSupplierLine,
  EligibleSuppliersResult,
  SupplierSuggestion,
} from './sourcing.types';

const TERMINAL_RFQ_STATUSES = new Set([
  'converted',
  'lost',
  'closed',
  'cancelled',
]);
const MAX_EXCLUDED_LINES = 500;
const MAX_EXCLUSION_REASON_CODE_POINTS = 500;

function readExcludedRfqLineSnapshots(
  value: unknown,
): ExcludedRfqLineSnapshot[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): ExcludedRfqLineSnapshot[] => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
    const snapshot = entry as Record<string, unknown>;
    if (
      typeof snapshot.rfqLineId !== 'string' ||
      typeof snapshot.requestedText !== 'string' ||
      typeof snapshot.reason !== 'string'
    ) {
      return [];
    }
    return [
      {
        rfqLineId: snapshot.rfqLineId,
        requestedText: snapshot.requestedText,
        reason: snapshot.reason,
      },
    ];
  });
}

interface RfqLineRow {
  id: string;
  lineNo: number;
  requestedText: string;
  productId: string | null;
  productName: string | null;
  quantity: Prisma.Decimal | number | string;
  uomCode: string;
  requestedDueDate: Date | null;
  product: { id: string; internalCode: string | null } | null;
}

interface RfqRow {
  id: string;
  tenantId: string;
  rfqNo: string;
  status: string;
  requesterCompanyId: string | null;
  dealerCompanyId: string | null;
  endCustomerCompanyId: string | null;
  requesterCompanyName: string;
  /** The covering note. Often names the supplier outright (FEAT-139). */
  notes: string | null;
  lines: RfqLineRow[];
}

interface DemandItemRow {
  id: string;
  sourceId: string | null;
}

interface SourcingDbClient {
  $executeRaw(query: Prisma.Sql): Promise<number>;
  salesRfq: {
    findFirst(args: unknown): Promise<RfqRow | null>;
  };
  tenant: {
    findUnique(args: unknown): Promise<{ defaultCurrency: string } | null>;
  };
  catalogSupplierProductLink: {
    findMany(args: unknown): Promise<SupplierLinkRow[]>;
  };
  crmCompany: {
    findMany(args: unknown): Promise<
      Array<NamedSupplierRow & Partial<Pick<SuggestableSupplierRow, 'aliases'>>>
    >;
  };
  procSourcingOperation: {
    findUnique(args: unknown): Promise<SourcingOperationRow | null>;
    create(args: unknown): Promise<SourcingOperationRow>;
    update(args: unknown): Promise<SourcingOperationRow>;
  };
  procSupplierInquiry: {
    findMany(args: unknown): Promise<ActiveInquiryRow[]>;
    create(args: unknown): Promise<{ id: string }>;
  };
  procDemandGroup: {
    findUnique(args: unknown): Promise<{
      excludedRfqLinesJson: Prisma.JsonValue | null;
    } | null>;
    create(args: unknown): Promise<{
      id: string;
      items: DemandItemRow[];
    }>;
  };
}

interface NamedSupplierRow {
  id: string;
  displayName: string;
}

interface SuggestableSupplierRow extends NamedSupplierRow {
  aliases: string[];
}

interface EligibilitySnapshot {
  rfq: RfqRow;
  result: EligibleSuppliersResult;
  linkBySupplierAndLine: Map<string, SupplierLinkRow>;
  /** Companies this RFQ may not be routed to — it is their own request. */
  excludedCompanyIds: Set<string>;
}

@Injectable()
export class ProcurementSourcingService {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly auditService: AuditService,
    private readonly demandSourcingService: SalesOrderDemandSourcingService,
  ) {}

  async getEligibleSuppliers(
    rfqId: string,
    actor: AuthUser,
  ): Promise<EligibleSuppliersResult> {
    const tenantId = this.tenantContext.getTenantId();
    assertSourcingActorTenant(actor, tenantId);
    assertSourcingUuid(actor.id, 'actor.id');
    assertSourcingUuid(rfqId, 'rfqId');
    if (!this.prismaService.connectionEnabled) {
      throw new BadRequestException(
        'Database connection required for supplier sourcing',
      );
    }

    const snapshot = await this.loadEligibility(
      this.prismaService as unknown as SourcingDbClient,
      tenantId,
      rfqId,
      { withSuggestions: true },
    );
    return sourcingTierView(snapshot.result, actor);
  }

  async getEligibleDemandSuppliers(
    demandGroupId: string,
    actor: AuthUser,
  ): Promise<EligibleDemandSuppliersResult> {
    return this.demandSourcingService.getEligibleSuppliers(
      demandGroupId,
      actor,
    );
  }

  async createInquiries(
    rfqId: string,
    body: CreateSourcingInquiriesRequest,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<CreateRfqSourcingInquiriesResult> {
    const tenantId = this.tenantContext.getTenantId();
    assertSourcingActorTenant(actor, tenantId);
    assertSourcingUuid(actor.id, 'actor.id');
    assertSourcingUuid(rfqId, 'rfqId');
    const operationKey = idempotencyKey?.trim();
    if (!operationKey) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'Idempotency-Key is required for supplier inquiry creation',
      });
    }
    if (operationKey.length > 160) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_INVALID',
        message: 'Idempotency-Key must be 160 characters or less',
      });
    }
    if (!this.prismaService.connectionEnabled) {
      throw new BadRequestException(
        'Database connection required for supplier sourcing',
      );
    }

    const normalized = this.normalizeCommand(body);
    const operationKeyHash = sourcingHash(operationKey);
    const requestHash = sourcingHash(stableStringify({ rfqId, ...normalized }));
    const outcome = await retrySourcingTransaction(() =>
      this.prismaService.$transaction(
        async (
          transaction,
        ): Promise<
          Omit<SourcingTransactionOutcome, 'response'> & {
            response: CreateRfqSourcingInquiriesResult;
          }
        > => {
          const tx = transaction as unknown as SourcingDbClient;
          await tx.$executeRaw(
            Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`sourcing-key:${tenantId}:${actor.id}:${operationKeyHash}`}))`,
          );
          await tx.$executeRaw(
            Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`sourcing-rfq:${tenantId}:${rfqId}`}))`,
          );

          const existingOperation = await tx.procSourcingOperation.findUnique({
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
              throw new ConflictException({
                code: 'IDEMPOTENCY_CONFLICT',
                message:
                  'Idempotency-Key was already used with a different request',
              });
            }
            const persistedResponse =
              existingOperation.responseJson as CreateRfqSourcingInquiriesResult;
            return {
              response: {
                ...persistedResponse,
                excludedLines: Array.isArray(persistedResponse.excludedLines)
                  ? persistedResponse.excludedLines
                  : [],
              },
              audit: null,
            };
          }

          const snapshot = await this.loadEligibility(tx, tenantId, rfqId);
          if (snapshot.result.activeCycle) {
            throw new ConflictException({
              code: 'RFQ_ALREADY_ROUTED',
              message: 'This RFQ already has an active supplier sourcing cycle',
              demandGroupId: snapshot.result.activeCycle.demandGroupId,
            });
          }
          this.assertReadyAndCovered(
            snapshot.result,
            normalized.selections,
            normalized.excludedLines ?? [],
          );

          // A supplier the catalog does not link to this line is not thereby
          // wrong — the buyer may know it carries the item, or be asking
          // precisely in order to find out (FEAT-139). We still verify the
          // company is a real, active supplier of this tenant, and never one of
          // the parties this RFQ came from.
          const namedSupplierIds = normalized.selections
            .filter((selection) =>
              selection.rfqLineIds.some(
                (rfqLineId) =>
                  !snapshot.linkBySupplierAndLine.has(
                    sourcingPairKey(selection.supplierCompanyId, rfqLineId),
                  ),
              ),
            )
            .map((selection) => selection.supplierCompanyId);
          const namedSuppliers = namedSupplierIds.length
            ? await tx.crmCompany.findMany({
                where: {
                  tenantId,
                  id: { in: namedSupplierIds },
                  isActive: true,
                  roles: { some: { roleType: 'supplier' } },
                },
                select: { id: true, displayName: true },
              })
            : [];
          const namedSupplierById = new Map(
            namedSuppliers.map((company) => [company.id, company]),
          );

          const selectedLinks = normalized.selections.flatMap((selection) =>
            selection.rfqLineIds.map((rfqLineId) => {
              const link =
                snapshot.linkBySupplierAndLine.get(
                  sourcingPairKey(selection.supplierCompanyId, rfqLineId),
                ) ?? null;
              if (link) return { selection, rfqLineId, link };

              const named = namedSupplierById.get(selection.supplierCompanyId);
              if (!named) {
                throw new ConflictException({
                  code: 'SUPPLIER_NOT_ELIGIBLE',
                  message: `Company ${selection.supplierCompanyId} is not an active supplier of this tenant`,
                });
              }
              if (snapshot.excludedCompanyIds.has(named.id)) {
                throw new ConflictException({
                  code: 'SUPPLIER_NOT_ELIGIBLE',
                  message: `Company ${named.id} is a party to this RFQ and cannot be asked to quote it`,
                });
              }
              return { selection, rfqLineId, link, named };
            }),
          );

          const operationId = randomUUID();
          await tx.procSourcingOperation.create({
            data: {
              id: operationId,
              tenantId,
              rfqId,
              actorUserId: actor.id,
              operationKeyHash,
              requestHash,
              responseJson: Prisma.JsonNull,
            },
          });

          const tenant = await tx.tenant.findUnique({
            where: { id: tenantId },
            select: { defaultCurrency: true },
          });
          if (!tenant) {
            throw new ConflictException(
              'Active tenant configuration is missing',
            );
          }

          const excludedLineIds = new Set(
            (normalized.excludedLines ?? []).map((line) => line.rfqLineId),
          );
          const excludedLineSnapshots: ExcludedRfqLineSnapshot[] =
            (normalized.excludedLines ?? []).map(({ rfqLineId, reason }) => {
              const rfqLine = snapshot.rfq.lines.find(
                (line) => line.id === rfqLineId,
              );
              if (!rfqLine) {
                throw new BadRequestException(
                  `RFQ line ${rfqLineId} does not belong to this RFQ`,
                );
              }
              return {
                rfqLineId,
                requestedText: rfqLine.requestedText,
                reason,
              };
            });

          const createdGroup = await tx.procDemandGroup.create({
            data: {
              tenantId,
              label: `${snapshot.rfq.rfqNo} supplier sourcing`,
              status: 'open',
              baseCurrency: tenant.defaultCurrency,
              deadlineAt: normalized.deadlineAt
                ? new Date(normalized.deadlineAt)
                : null,
              notes: normalized.notes || null,
              sourceRfqId: rfqId,
              sourcingOperationId: operationId,
              sourceRfqNoSnapshot: snapshot.rfq.rfqNo,
              sourceRequesterCompanyNameSnapshot:
                snapshot.rfq.requesterCompanyName,
              excludedRfqLinesJson:
                excludedLineSnapshots as unknown as Prisma.InputJsonValue,
              sourceRfqIdsJson: [rfqId],
              sourceOrderLineIdsJson: [],
              items: {
                create: snapshot.rfq.lines
                  .filter((line) => !excludedLineIds.has(line.id))
                  .map((line) => ({
                    productId: line.productId,
                    sku: line.product?.internalCode ?? null,
                    description: line.requestedText,
                    needQty: line.quantity,
                    uom: line.uomCode,
                    dueDate: line.requestedDueDate,
                    sourceType: 'rfq_line',
                    sourceId: line.id,
                  })),
              },
            },
            include: { items: true },
          });
          const demandItemByRfqLine = new Map(
            createdGroup.items.map((item) => [item.sourceId, item.id]),
          );
          const rfqLineById = new Map(
            snapshot.rfq.lines.map((line) => [line.id, line]),
          );
          const inquiries: CreateSourcingInquiriesResult['inquiries'] = [];
          const now = new Date();

          for (const selection of normalized.selections) {
            const inquiryId = randomUUID();
            const inquiryNo = sourcingInquiryNumber(inquiryId, now);
            const linesForSupplier = selectedLinks.filter(
              (selected) =>
                selected.selection.supplierCompanyId ===
                selection.supplierCompanyId,
            );
            const firstSelectedLine = linesForSupplier[0];
            if (!firstSelectedLine) {
              throw new ConflictException(
                'Supplier selection has no eligible lines',
              );
            }
            const supplierName =
              firstSelectedLine.link?.supplierCompany.displayName ??
              firstSelectedLine.named?.displayName ??
              linesForSupplier.find((entry) => entry.link)?.link
                ?.supplierCompany.displayName ??
              linesForSupplier.find((entry) => entry.named)?.named
                ?.displayName ??
              '';
            // The snapshot records why each line went to this supplier, so an
            // audit can tell a catalog match from a buyer's own call.
            const criteria = linesForSupplier.map(({ rfqLineId, link }) => ({
              rfqLineId,
              supplierProductLinkId: link?.id ?? null,
              criteria: link
                ? sourcingCriteriaFor(link)
                : (['OPERATOR_ASSIGNED'] as const),
            }));

            await tx.procSupplierInquiry.create({
              data: {
                id: inquiryId,
                tenantId,
                inquiryNo,
                status: 'draft',
                supplierCompanyId: selection.supplierCompanyId,
                supplierCompanyName: supplierName,
                sourceRfqId: rfqId,
                demandGroupId: createdGroup.id,
                sourcingOperationId: operationId,
                selectionCriteriaJson:
                  criteria as unknown as Prisma.InputJsonValue,
                notes: normalized.notes || null,
                linkedOrderNo: snapshot.rfq.rfqNo,
                responsibleUser:
                  normalized.responsibleUser ||
                  actor.displayName ||
                  actor.login,
                requestedAt: now,
                linesCount: linesForSupplier.length,
                lines: {
                  create: linesForSupplier.map(({ rfqLineId, link }, index) => {
                    const rfqLine = rfqLineById.get(rfqLineId);
                    const demandItemId = demandItemByRfqLine.get(rfqLineId);
                    if (!rfqLine || !demandItemId) {
                      throw new ConflictException(
                        'RFQ sourcing snapshot changed',
                      );
                    }
                    return {
                      tenantId,
                      lineNo: index + 1,
                      demandItemId,
                      sourceRfqLineId: rfqLineId,
                      productId: rfqLine.productId,
                      requestedText: rfqLine.requestedText,
                      quantity: rfqLine.quantity,
                      uom: rfqLine.uomCode,
                      requestedDueDate: rfqLine.requestedDueDate,
                      // Without a catalog link there is no supplier code, MOQ,
                      // lead time or last price to snapshot. Leaving them null
                      // is the truth — inventing them would put numbers we
                      // never had into a procurement record.
                      supplierProductLinkId: link?.id ?? null,
                      supplierProductCode: link?.supplierProductCode ?? null,
                      moq: link?.moq ?? null,
                      qtyMultiple: link?.qtyMultiple ?? null,
                      leadTimeDays: link?.leadTimeDays ?? null,
                      ...(link?.priceSchedule ? { priceSchedule: link.priceSchedule } : {}),
                      lastKnownPrice: link?.priceSchedule ? sourcingCandidate(link, rfqLine.quantity?.toString() ?? null).tierPricingBasis?.effectiveUnitPrice ?? null : link?.lastKnownPrice ?? null,
                      currency: link?.lastPriceCurrencyCode ?? null,
                      effectiveFrom: link?.effectiveFrom ?? null,
                      effectiveUntil: link?.effectiveUntil ?? null,
                      eligibilityCriteriaJson: (link
                        ? sourcingCriteriaFor(link)
                        : ['OPERATOR_ASSIGNED']) as unknown as Prisma.InputJsonValue,
                    };
                  }),
                },
              },
            });

            inquiries.push({
              inquiryId,
              inquiryNo,
              supplierCompanyId: selection.supplierCompanyId,
              linesCount: linesForSupplier.length,
              status: 'draft',
            });
          }

          const result: CreateRfqSourcingInquiriesResult = {
            operationId,
            demandGroupId: createdGroup.id,
            excludedLines: excludedLineSnapshots,
            inquiries,
          };
          await tx.procSourcingOperation.update({
            where: { id: operationId },
            data: {
              responseJson: result as unknown as Prisma.InputJsonValue,
            },
          });
          const audit = await this.auditService.recordEventDurably(
            {
              actorUserId: actor.id,
              actorLogin: actor.login,
              action: 'procurement.sourcing_inquiries_created',
              entityType: 'rfq',
              entityId: rfqId,
              entityLabel: snapshot.rfq.rfqNo,
              detail: {
                operationId,
                demandGroupId: createdGroup.id,
                excludedLines: excludedLineSnapshots,
                inquiryIds: inquiries.map((item) => item.inquiryId),
                suppliers: inquiries.map((item) => ({
                  supplierCompanyId: item.supplierCompanyId,
                  linesCount: item.linesCount,
                })),
              },
            },
            randomUUID(),
            transaction,
          );
          return { response: result, audit };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );

    if (outcome.audit) this.auditService.rememberEvent(outcome.audit);
    return outcome.response as CreateRfqSourcingInquiriesResult;
  }

  async createDemandInquiries(
    demandGroupId: string,
    body: CreateDemandSourcingInquiriesRequest,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<CreateSourcingInquiriesResult> {
    return this.demandSourcingService.createInquiries(
      demandGroupId,
      body,
      actor,
      idempotencyKey,
    );
  }

  private async loadEligibility(
    client: SourcingDbClient,
    tenantId: string,
    rfqId: string,
    options: { withSuggestions?: boolean } = {},
  ): Promise<EligibilitySnapshot> {
    const rfq = await client.salesRfq.findFirst({
      where: { id: rfqId, tenantId },
      include: {
        lines: {
          orderBy: { lineNo: 'asc' },
          include: {
            product: { select: { id: true, internalCode: true } },
          },
        },
      },
    });
    if (!rfq) throw new NotFoundException('RFQ not found');
    if (TERMINAL_RFQ_STATUSES.has(rfq.status)) {
      throw new ConflictException('Terminal RFQ cannot be routed to suppliers');
    }
    if (rfq.lines.length === 0) {
      throw new ConflictException('RFQ has no demand lines');
    }

    const productIds = [
      ...new Set(
        rfq.lines.flatMap((line) => (line.productId ? [line.productId] : [])),
      ),
    ];
    const now = new Date();
    const links = productIds.length
      ? await client.catalogSupplierProductLink.findMany({
          where: {
            productId: { in: productIds },
            product: { tenantId, isActive: true },
            supplierCompany: {
              tenantId,
              isActive: true,
              roles: { some: { roleType: 'supplier' } },
            },
            AND: [
              {
                OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: now } }],
              },
              {
                OR: [
                  { effectiveUntil: null },
                  { effectiveUntil: { gte: now } },
                ],
              },
            ],
          },
          include: {
            supplierCompany: {
              select: { id: true, displayName: true },
            },
          },
        })
      : [];
    const activeInquiryRows = await client.procSupplierInquiry.findMany({
      where: {
        tenantId,
        sourceRfqId: rfqId,
        supplierCompanyId: { not: null },
        demandGroupId: { not: null },
        status: { notIn: ['closed', 'cancelled'] },
      },
      orderBy: [{ createdAt: 'desc' }, { inquiryNo: 'asc' }],
      select: {
        id: true,
        inquiryNo: true,
        supplierCompanyId: true,
        supplierCompanyName: true,
        linesCount: true,
        status: true,
        demandGroupId: true,
      },
    });
    const activeDemandGroupId = activeInquiryRows[0]?.demandGroupId ?? null;
    const activeDemandGroup = activeDemandGroupId
      ? await client.procDemandGroup.findUnique({
          where: { id: activeDemandGroupId, tenantId },
          select: { excludedRfqLinesJson: true },
        })
      : null;
    const activeExcludedLines = readExcludedRfqLineSnapshots(
      activeDemandGroup?.excludedRfqLinesJson,
    );
    const activeExcludedLineIds = new Set(
      activeExcludedLines.map((line) => line.rfqLineId),
    );
    const activeCycle = activeDemandGroupId
      ? {
          demandGroupId: activeDemandGroupId,
          excludedLines: activeExcludedLines,
          inquiries: activeInquiryRows
            .filter((inquiry) => inquiry.demandGroupId === activeDemandGroupId)
            .map((inquiry) => ({
              inquiryId: inquiry.id,
              inquiryNo: inquiry.inquiryNo,
              supplierCompanyId: inquiry.supplierCompanyId,
              supplierCompanyName: inquiry.supplierCompanyName,
              linesCount: inquiry.linesCount,
              status: inquiry.status,
            })),
        }
      : null;
    const excludedCompanyIds = new Set(
      [
        rfq.requesterCompanyId,
        rfq.dealerCompanyId,
        rfq.endCustomerCompanyId,
      ].filter((id): id is string => Boolean(id)),
    );
    const eligibleLinks = links.filter(
      (link) => !excludedCompanyIds.has(link.supplierCompanyId),
    );
    const lineByProduct = new Map<string, RfqLineRow[]>();
    for (const line of rfq.lines) {
      if (!line.productId) continue;
      const productLines = lineByProduct.get(line.productId) ?? [];
      productLines.push(line);
      lineByProduct.set(line.productId, productLines);
    }
    const linkBySupplierAndLine = new Map<string, SupplierLinkRow>();
    for (const link of eligibleLinks) {
      for (const line of lineByProduct.get(link.productId) ?? []) {
        linkBySupplierAndLine.set(
          sourcingPairKey(link.supplierCompanyId, line.id),
          link,
        );
      }
    }

    const lines: EligibleSupplierLine[] = rfq.lines.map((line) => {
      const candidates = eligibleLinks
        .filter((link) => link.productId === line.productId)
        .map(link => sourcingCandidate(link, line.quantity?.toString() ?? null))
        .sort(
          (left, right) =>
            Number(right.preferred) - Number(left.preferred) ||
            left.supplierCompanyName.localeCompare(right.supplierCompanyName),
        );
      const blockers: EligibleSupplierLine['blockers'] = [];
      if (!line.productId || !line.product) blockers.push('PRODUCT_UNRESOLVED');
      if (Number(line.quantity) <= 0 || !line.uomCode.trim()) {
        blockers.push('INVALID_DEMAND');
      }
      if (line.productId && line.product && candidates.length === 0) {
        blockers.push('NO_ELIGIBLE_SUPPLIER');
      }
      return {
        rfqLineId: line.id,
        productId: line.productId,
        requestedText: line.requestedText,
        quantity: line.quantity === null ? null : Number(line.quantity),
        uom: line.uomCode,
        dueDate: line.requestedDueDate?.toISOString() ?? null,
        blockers,
        candidates,
      };
    });
    const suggestions = options.withSuggestions
      ? await this.buildSuggestions(
          client,
          tenantId,
          rfq,
          lines,
          excludedCompanyIds,
        )
      : [];

    return {
      rfq,
      result: {
        rfqId: rfq.id,
        rfqNo: rfq.rfqNo,
        // Routable unless the demand itself cannot be asked for. A line the
        // catalog cannot answer is still a question a buyer may put to a
        // supplier by naming one (FEAT-139).
        readiness: lines
          .filter((line) => !activeExcludedLineIds.has(line.rfqLineId))
          .every((line) => isRoutableLine(line.blockers))
          ? 'ready'
          : 'blocked',
        catalogCoverage: {
          linesWithCandidates: lines.filter(
            (line) =>
              !activeExcludedLineIds.has(line.rfqLineId) &&
              line.candidates.length > 0,
          ).length,
          totalLines: lines.filter(
            (line) => !activeExcludedLineIds.has(line.rfqLineId),
          ).length,
        },
        suggestions,
        activeCycle,
        lines,
      },
      linkBySupplierAndLine,
      excludedCompanyIds,
    };
  }

  /**
   * Proposals for the whole list, each carrying its own reason (FEAT-139).
   *
   * Two sources, deliberately kept apart so the screen can say which is which:
   * suppliers the catalog already links to these products, and suppliers the
   * request itself names. Neither is applied — the buyer accepts or ignores.
   */
  private async buildSuggestions(
    client: SourcingDbClient,
    tenantId: string,
    rfq: RfqRow,
    lines: EligibleSupplierLine[],
    excludedCompanyIds: Set<string>,
  ): Promise<SupplierSuggestion[]> {
    const byCatalog = new Map<string, SupplierSuggestion>();
    for (const line of lines) {
      for (const candidate of line.candidates) {
        const existing = byCatalog.get(candidate.supplierCompanyId);
        if (existing) {
          existing.rfqLineIds.push(line.rfqLineId);
          continue;
        }
        byCatalog.set(candidate.supplierCompanyId, {
          supplierCompanyId: candidate.supplierCompanyId,
          supplierCompanyName: candidate.supplierCompanyName,
          reason: 'CATALOG_LINK',
          rfqLineIds: [line.rfqLineId],
          matchedTerm: null,
        });
      }
    }

    // Everything a person would have read before deciding: the covering note
    // and the requested text of every line.
    const corpus = [
      rfq.notes ?? '',
      ...rfq.lines.map((line) => line.requestedText),
    ].join(' ');
    const suppliers = await client.crmCompany.findMany({
      where: {
        tenantId,
        isActive: true,
        roles: { some: { roleType: 'supplier' } },
      },
      select: { id: true, displayName: true, aliases: true },
    });
    const routableLineIds = lines
      .filter((line) => isRoutableLine(line.blockers))
      .map((line) => line.rfqLineId);
    const named = findSuppliersNamedInText(
      corpus,
      suppliers.map((supplier) => ({
        id: supplier.id,
        displayName: supplier.displayName,
        aliases: supplier.aliases ?? [],
      })),
    )
      .filter((match) => !excludedCompanyIds.has(match.supplierCompanyId))
      // A supplier the catalog already proposes needs no second entry; the
      // catalog reason is the stronger evidence of the two.
      .filter((match) => !byCatalog.has(match.supplierCompanyId))
      .map<SupplierSuggestion>((match) => ({
        supplierCompanyId: match.supplierCompanyId,
        supplierCompanyName: match.supplierCompanyName,
        reason: 'NAMED_IN_REQUEST',
        rfqLineIds: routableLineIds,
        matchedTerm: match.matchedTerm,
      }));

    return [...named, ...byCatalog.values()];
  }

  private normalizeCommand(body: CreateSourcingInquiriesRequest) {
    if (!body || typeof body !== 'object') {
      throw new BadRequestException('Supplier sourcing request is required');
    }
    if (!Array.isArray(body.selections) || body.selections.length === 0) {
      throw new BadRequestException(
        'At least one supplier selection is required',
      );
    }
    const seenSuppliers = new Set<string>();
    const selections = body.selections.map((selection) => {
      const supplierCompanyId = selection.supplierCompanyId?.trim();
      assertSourcingUuid(supplierCompanyId, 'supplierCompanyId');
      if (seenSuppliers.has(supplierCompanyId)) {
        throw new BadRequestException('Duplicate supplier selection');
      }
      seenSuppliers.add(supplierCompanyId);
      if (
        !Array.isArray(selection.rfqLineIds) ||
        selection.rfqLineIds.length === 0
      ) {
        throw new BadRequestException(
          'Each supplier requires at least one RFQ line',
        );
      }
      const rfqLineIds = selection.rfqLineIds.map((id) => id?.trim());
      for (const id of rfqLineIds) assertSourcingUuid(id, 'rfqLineId');
      if (new Set(rfqLineIds).size !== rfqLineIds.length) {
        throw new BadRequestException(
          'Duplicate RFQ line in supplier selection',
        );
      }
      return { supplierCompanyId, rfqLineIds: rfqLineIds.sort() };
    });
    const rawExcludedLines = body.excludedLines ?? [];
    if (!Array.isArray(rawExcludedLines)) {
      throw new BadRequestException('excludedLines must be an array');
    }
    if (rawExcludedLines.length > MAX_EXCLUDED_LINES) {
      throw new BadRequestException(
        `excludedLines must contain at most ${MAX_EXCLUDED_LINES} RFQ lines`,
      );
    }
    const seenExcludedLines = new Set<string>();
    const excludedLines = rawExcludedLines.map((entry) => {
      if (!entry || typeof entry !== 'object') {
        throw new BadRequestException('Each excluded line must be an object');
      }
      if (typeof entry.rfqLineId !== 'string') {
        throw new BadRequestException(
          'Each excluded line requires an RFQ line id',
        );
      }
      const rfqLineId = entry.rfqLineId.trim();
      assertSourcingUuid(rfqLineId, 'rfqLineId');
      if (seenExcludedLines.has(rfqLineId)) {
        throw new BadRequestException('Duplicate excluded RFQ line');
      }
      seenExcludedLines.add(rfqLineId);

      if (typeof entry.reason !== 'string' || !entry.reason.trim()) {
        throw new BadRequestException(
          'Each excluded RFQ line requires a reason',
        );
      }
      const reason = Array.from(entry.reason.trim())
        .slice(0, MAX_EXCLUSION_REASON_CODE_POINTS)
        .join('')
        .trimEnd();
      return { rfqLineId, reason };
    });
    const selectedLineIds = new Set(
      selections.flatMap((selection) => selection.rfqLineIds),
    );
    if (excludedLines.some((line) => selectedLineIds.has(line.rfqLineId))) {
      throw new BadRequestException({
        code: 'RFQ_LINE_INCLUDED_AND_EXCLUDED',
        message: 'An RFQ line cannot be selected and excluded at the same time',
      });
    }
    const deadlineAt = body.deadlineAt?.trim() || undefined;
    if (deadlineAt && Number.isNaN(new Date(deadlineAt).getTime())) {
      throw new BadRequestException('deadlineAt must be a valid date');
    }
    return {
      selections: selections.sort((a, b) =>
        a.supplierCompanyId.localeCompare(b.supplierCompanyId),
      ),
      ...(excludedLines.length
        ? {
            excludedLines: excludedLines.sort((a, b) =>
              a.rfqLineId.localeCompare(b.rfqLineId),
            ),
          }
        : {}),
      responsibleUser: body.responsibleUser?.trim() || undefined,
      deadlineAt,
      notes: body.notes?.trim() || undefined,
    };
  }

  private assertReadyAndCovered(
    eligibility: EligibleSuppliersResult,
    selections: CreateSourcingInquiriesRequest['selections'],
    excludedLines: CreateSourcingInquiriesRequest['excludedLines'] = [],
  ): void {
    const rfqLineIds = new Set(eligibility.lines.map((line) => line.rfqLineId));
    const excludedLineIds = new Set(
      (excludedLines ?? []).map((line) => line.rfqLineId),
    );
    for (const excludedLine of excludedLines ?? []) {
      if (!rfqLineIds.has(excludedLine.rfqLineId)) {
        throw new BadRequestException(
          `RFQ line ${excludedLine.rfqLineId} does not belong to this RFQ`,
        );
      }
    }
    const includedLines = eligibility.lines.filter(
      (line) => !excludedLineIds.has(line.rfqLineId),
    );
    if (includedLines.length === 0) {
      throw new BadRequestException({
        code: 'RFQ_NO_INCLUDED_LINES',
        message: 'At least one RFQ line must remain included',
      });
    }

    for (const selection of selections) {
      for (const lineId of selection.rfqLineIds) {
        if (!rfqLineIds.has(lineId)) {
          throw new BadRequestException(
            `RFQ line ${lineId} does not belong to this RFQ`,
          );
        }
        if (excludedLineIds.has(lineId)) {
          throw new BadRequestException({
            code: 'RFQ_LINE_INCLUDED_AND_EXCLUDED',
            message:
              'An RFQ line cannot be selected and excluded at the same time',
            rfqLineId: lineId,
          });
        }
      }
    }

    const invalidIncludedLines = includedLines.filter(
      (line) => !isRoutableLine(line.blockers),
    );
    if (invalidIncludedLines.length > 0) {
      throw new ConflictException({
        code: 'RFQ_SOURCING_BLOCKED',
        message:
          'Every included RFQ line must have a positive quantity and a unit of measure',
        rfqLineIds: invalidIncludedLines.map((line) => line.rfqLineId),
      });
    }
    const covered = new Set<string>();
    for (const selection of selections) {
      for (const lineId of selection.rfqLineIds) {
        covered.add(lineId);
      }
    }
    const uncovered = includedLines
      .map((line) => line.rfqLineId)
      .filter((lineId) => !covered.has(lineId));
    if (uncovered.length > 0) {
      throw new BadRequestException({
        code: 'RFQ_LINES_UNCOVERED',
        message:
          'Every included RFQ line must be assigned to at least one supplier',
        rfqLineIds: uncovered,
      });
    }
  }
}
