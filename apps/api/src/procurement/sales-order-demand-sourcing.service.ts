import { assertOperationalSalesOrder } from '../sales-orders/sales-order-history';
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
import type {
  CreateDemandSourcingInquiriesRequest,
  CreateSourcingInquiriesResult,
  EligibleDemandSuppliersResult,
} from './sourcing.types';

const TERMINAL_DEMAND_CYCLE_INQUIRY_STATUSES = [
  'answered',
  'partially_answered',
  'closed',
  'cancelled',
];

interface SalesOrderDemandItemRow {
  id: string;
  sourceId: string | null;
  productId: string | null;
  sku: string | null;
  description: string;
  needQty: Prisma.Decimal | number | string;
  awardedQty: Prisma.Decimal | number | string;
  uom: string;
  dueDate: Date | null;
}

interface SalesOrderDemandGroupRow {
  id: string;
  tenantId: string;
  label: string;
  status: string;
  sourcingOperationId: string | null;
  sourceSalesOrderId: string | null;
  sourceSalesOrderNoSnapshot: string | null;
  sourceSalesOrder: {
    id: string;
    orderNo: string;
    companyId: string | null;
    status: string;
  } | null;
  items: SalesOrderDemandItemRow[];
}

interface DemandSourcingDbClient {
  $executeRaw(query: Prisma.Sql): Promise<number>;
  catalogSupplierProductLink: {
    findMany(args: unknown): Promise<SupplierLinkRow[]>;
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
    findFirst(args: unknown): Promise<SalesOrderDemandGroupRow | null>;
    updateMany(args: unknown): Promise<{ count: number }>;
  };
}

interface DemandEligibilitySnapshot {
  group: SalesOrderDemandGroupRow;
  result: EligibleDemandSuppliersResult;
  linkBySupplierAndLine: Map<string, SupplierLinkRow>;
}

@Injectable()
export class SalesOrderDemandSourcingService {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly auditService: AuditService,
  ) {}

  async getEligibleSuppliers(
    demandGroupId: string,
    actor: AuthUser,
  ): Promise<EligibleDemandSuppliersResult> {
    const tenantId = this.tenantContext.getTenantId();
    assertSourcingActorTenant(actor, tenantId);
    assertSourcingUuid(actor.id, 'actor.id');
    assertSourcingUuid(demandGroupId, 'demandGroupId');
    if (!this.prismaService.connectionEnabled) {
      throw new BadRequestException(
        'Database connection required for supplier sourcing',
      );
    }
    const snapshot = await this.loadEligibility(
        this.prismaService as unknown as DemandSourcingDbClient,
        tenantId,
        demandGroupId,
      );
    return sourcingTierView(snapshot.result, actor);
  }

  async createInquiries(
    demandGroupId: string,
    body: CreateDemandSourcingInquiriesRequest,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<CreateSourcingInquiriesResult> {
    const tenantId = this.tenantContext.getTenantId();
    assertSourcingActorTenant(actor, tenantId);
    assertSourcingUuid(actor.id, 'actor.id');
    assertSourcingUuid(demandGroupId, 'demandGroupId');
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
    const requestHash = sourcingHash(
      stableStringify({ demandGroupId, ...normalized }),
    );
    const outcome = await retrySourcingTransaction(() =>
      this.prismaService.$transaction(
        async (transaction): Promise<SourcingTransactionOutcome> => {
          const tx = transaction as unknown as DemandSourcingDbClient;
          await tx.$executeRaw(
            Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`sourcing-key:${tenantId}:${actor.id}:${operationKeyHash}`}))`,
          );
          await tx.$executeRaw(
            Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`sourcing-demand:${tenantId}:${demandGroupId}`}))`,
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
            return {
              response:
                existingOperation.responseJson as CreateSourcingInquiriesResult,
              audit: null,
            };
          }

          const snapshot = await this.loadEligibility(
            tx,
            tenantId,
            demandGroupId,
          );
          if (snapshot.result.activeCycle) {
            throw new ConflictException({
              code: 'DEMAND_ALREADY_ROUTED',
              message:
                'This sales-order demand already has an active supplier sourcing cycle',
              demandGroupId,
            });
          }
          this.assertReadyAndCovered(
            snapshot.result,
            normalized.selections,
          );

          const selectedLinks = normalized.selections.flatMap((selection) =>
            selection.demandItemIds.map((demandItemId) => {
              const link = snapshot.linkBySupplierAndLine.get(
                sourcingPairKey(selection.supplierCompanyId, demandItemId),
              );
              if (!link) {
                throw new ConflictException({
                  code: 'SUPPLIER_NOT_ELIGIBLE',
                  message: `Supplier ${selection.supplierCompanyId} is not eligible for demand item ${demandItemId}`,
                });
              }
              return { selection, demandItemId, link };
            }),
          );

          const operationId = randomUUID();
          if (normalized.deadlineAt) {
            const updated = await tx.procDemandGroup.updateMany({
              where: { id: demandGroupId, tenantId },
              data: { deadlineAt: new Date(normalized.deadlineAt) },
            });
            if (updated.count !== 1) {
              throw new ConflictException(
                'Sales-order demand snapshot changed',
              );
            }
          }
          await tx.procSourcingOperation.create({
            data: {
              id: operationId,
              tenantId,
              rfqId: null,
              demandGroupId,
              actorUserId: actor.id,
              operationKeyHash,
              requestHash,
              responseJson: Prisma.JsonNull,
            },
          });
          const demandItemById = new Map(
            snapshot.group.items.map((item) => [item.id, item]),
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
              firstSelectedLine.link.supplierCompany.displayName;
            const criteria = linesForSupplier.map(
              ({ demandItemId, link }) => ({
                demandItemId,
                supplierProductLinkId: link.id,
                criteria: sourcingCriteriaFor(link),
              }),
            );

            await tx.procSupplierInquiry.create({
              data: {
                id: inquiryId,
                tenantId,
                inquiryNo,
                status: 'draft',
                supplierCompanyId: selection.supplierCompanyId,
                supplierCompanyName: supplierName,
                sourceRfqId: null,
                demandGroupId,
                sourcingOperationId: operationId,
                selectionCriteriaJson:
                  criteria as unknown as Prisma.InputJsonValue,
                notes: normalized.notes || null,
                linkedOrderNo: snapshot.result.sourceSalesOrderNo,
                responsibleUser:
                  normalized.responsibleUser ||
                  actor.displayName ||
                  actor.login,
                requestedAt: now,
                linesCount: linesForSupplier.length,
                lines: {
                  create: linesForSupplier.map(
                    ({ demandItemId, link }, index) => {
                      const demandItem = demandItemById.get(demandItemId);
                      if (!demandItem) {
                        throw new ConflictException(
                          'Sales-order demand snapshot changed',
                        );
                      }
                      return {
                        tenantId,
                        lineNo: index + 1,
                        demandItemId,
                        sourceRfqLineId: null,
                        productId: demandItem.productId,
                        requestedText: demandItem.description,
                        quantity: new Prisma.Decimal(demandItem.needQty).minus(
                          demandItem.awardedQty,
                        ),
                        uom: demandItem.uom,
                        requestedDueDate: demandItem.dueDate,
                        supplierProductLinkId: link.id,
                        supplierProductCode: link.supplierProductCode,
                        moq: link.moq,
                        qtyMultiple: link.qtyMultiple,
                        leadTimeDays: link.leadTimeDays,
                        ...(link.priceSchedule ? { priceSchedule: link.priceSchedule } : {}),
                      lastKnownPrice: link?.priceSchedule ? sourcingCandidate(link, new Prisma.Decimal(demandItem.needQty).minus(demandItem.awardedQty).toFixed()).tierPricingBasis?.effectiveUnitPrice ?? null : link.lastKnownPrice,
                        currency: link.lastPriceCurrencyCode,
                        effectiveFrom: link.effectiveFrom,
                        effectiveUntil: link.effectiveUntil,
                        eligibilityCriteriaJson: sourcingCriteriaFor(
                          link,
                        ) as unknown as Prisma.InputJsonValue,
                      };
                    },
                  ),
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

          const result: CreateSourcingInquiriesResult = {
            operationId,
            demandGroupId,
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
              action: 'procurement.sales_order_inquiries_created',
              entityType: 'sales_order',
              entityId: snapshot.result.sourceSalesOrderId,
              entityLabel: snapshot.result.sourceSalesOrderNo,
              detail: {
                operationId,
                demandGroupId,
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
    return outcome.response;
  }

  private async loadEligibility(
    client: DemandSourcingDbClient,
    tenantId: string,
    demandGroupId: string,
  ): Promise<DemandEligibilitySnapshot> {
    const group = await client.procDemandGroup.findFirst({
      where: { id: demandGroupId, tenantId },
      include: {
        sourceSalesOrder: {
          select: { id: true, orderNo: true, companyId: true, status: true, origin: true },
        },
        items: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!group) throw new NotFoundException('Demand group not found');
    if (
      !group.sourceSalesOrderId ||
      !group.sourceSalesOrder ||
      !group.sourceSalesOrderNoSnapshot
    ) {
      throw new ConflictException({
        code: 'SALES_ORDER_DEMAND_REQUIRED',
        message:
          'Supplier sourcing from this screen requires the demand group created by a confirmed sales order',
      });
    }
    assertOperationalSalesOrder(group.sourceSalesOrder);
    if (group.sourceSalesOrder.status !== 'confirmed') {
      throw new ConflictException(
        'Only confirmed sales-order demand can be routed to suppliers',
      );
    }
    if (group.status !== 'open') {
      throw new ConflictException(
        `Only open sales-order demand can be routed (current status: ${group.status})`,
      );
    }

    const openItems = group.items.filter((item) =>
      new Prisma.Decimal(item.needQty).greaterThan(item.awardedQty),
    );
    if (openItems.length === 0) {
      throw new ConflictException('Sales-order demand has no open quantity');
    }
    const productIds = [
      ...new Set(
        openItems.flatMap((item) => (item.productId ? [item.productId] : [])),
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
            supplierCompany: { select: { id: true, displayName: true } },
          },
        })
      : [];
    const eligibleLinks = links.filter(
      (link) => link.supplierCompanyId !== group.sourceSalesOrder?.companyId,
    );
    const activeInquiryRows = await client.procSupplierInquiry.findMany({
      where: {
        tenantId,
        demandGroupId,
        supplierCompanyId: { not: null },
        // Reviewed answers finish their inquiry cycle even when they are
        // no-bid or insufficient. The demand group remains authoritative and
        // a later cycle may source only needQty - awardedQty. Draft/sent work
        // still blocks a competing cycle under the demand advisory lock.
        status: { notIn: TERMINAL_DEMAND_CYCLE_INQUIRY_STATUSES },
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
    const activeCycle =
      activeInquiryRows.length > 0
        ? {
            demandGroupId,
            inquiries: activeInquiryRows.map((inquiry) => ({
              inquiryId: inquiry.id,
              inquiryNo: inquiry.inquiryNo,
              supplierCompanyId: inquiry.supplierCompanyId,
              supplierCompanyName: inquiry.supplierCompanyName,
              linesCount: inquiry.linesCount,
              status: inquiry.status,
            })),
          }
        : null;
    const linkBySupplierAndLine = new Map<string, SupplierLinkRow>();
    for (const link of eligibleLinks) {
      for (const item of openItems) {
        if (item.productId === link.productId) {
          linkBySupplierAndLine.set(
            sourcingPairKey(link.supplierCompanyId, item.id),
            link,
          );
        }
      }
    }
    const lines = openItems.map((item) => {
      const quantity = new Prisma.Decimal(item.needQty)
        .minus(item.awardedQty)
        .toNumber();
      const candidates = eligibleLinks
        .filter((link) => link.productId === item.productId)
        .map(link => sourcingCandidate(link, new Prisma.Decimal(item.needQty).minus(item.awardedQty).toFixed()))
        .sort(
          (left, right) =>
            Number(right.preferred) - Number(left.preferred) ||
            left.supplierCompanyName.localeCompare(right.supplierCompanyName),
        );
      const blockers: EligibleDemandSuppliersResult['lines'][number]['blockers'] = [];
      if (!item.productId) blockers.push('PRODUCT_UNRESOLVED');
      if (quantity <= 0 || !item.uom.trim()) blockers.push('INVALID_DEMAND');
      if (item.productId && candidates.length === 0) {
        blockers.push('NO_ELIGIBLE_SUPPLIER');
      }
      return {
        demandItemId: item.id,
        productId: item.productId,
        requestedText: item.description,
        quantity,
        uom: item.uom,
        dueDate: item.dueDate?.toISOString() ?? null,
        blockers,
        candidates,
      };
    });
    return {
      group,
      result: {
        demandGroupId,
        demandGroupLabel: group.label,
        sourceSalesOrderId: group.sourceSalesOrder.id,
        sourceSalesOrderNo: group.sourceSalesOrderNoSnapshot,
        readiness: lines.every((line) => line.blockers.length === 0)
          ? 'ready'
          : 'blocked',
        activeCycle,
        lines,
      },
      linkBySupplierAndLine,
    };
  }

  private normalizeCommand(body: CreateDemandSourcingInquiriesRequest) {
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
        !Array.isArray(selection.demandItemIds) ||
        selection.demandItemIds.length === 0
      ) {
        throw new BadRequestException(
          'Each supplier requires at least one demand item',
        );
      }
      const demandItemIds = selection.demandItemIds.map((id) => id?.trim());
      for (const id of demandItemIds) {
        assertSourcingUuid(id, 'demandItemId');
      }
      if (new Set(demandItemIds).size !== demandItemIds.length) {
        throw new BadRequestException(
          'Duplicate demand item in supplier selection',
        );
      }
      return { supplierCompanyId, demandItemIds: demandItemIds.sort() };
    });
    const deadlineAtInput = body.deadlineAt?.trim() || undefined;
    const deadlineAt = deadlineAtInput
      ? new Date(deadlineAtInput)
      : undefined;
    if (deadlineAt && Number.isNaN(deadlineAt.getTime())) {
      throw new BadRequestException('deadlineAt must be a valid date');
    }
    return {
      selections: selections.sort((a, b) =>
        a.supplierCompanyId.localeCompare(b.supplierCompanyId),
      ),
      responsibleUser: body.responsibleUser?.trim() || undefined,
      deadlineAt: deadlineAt?.toISOString(),
      notes: body.notes?.trim() || undefined,
    };
  }

  private assertReadyAndCovered(
    eligibility: EligibleDemandSuppliersResult,
    selections: CreateDemandSourcingInquiriesRequest['selections'],
  ): void {
    if (eligibility.readiness !== 'ready') {
      throw new ConflictException({
        code: 'SALES_ORDER_SOURCING_BLOCKED',
        message:
          'Every sales-order demand line must have a canonical product and eligible supplier',
      });
    }
    const demandItemIds = new Set(
      eligibility.lines.map((line) => line.demandItemId),
    );
    const covered = new Set<string>();
    for (const selection of selections) {
      for (const itemId of selection.demandItemIds) {
        if (!demandItemIds.has(itemId)) {
          throw new BadRequestException(
            `Demand item ${itemId} does not belong to this sales-order demand group`,
          );
        }
        covered.add(itemId);
      }
    }
    const uncovered = [...demandItemIds].filter(
      (itemId) => !covered.has(itemId),
    );
    if (uncovered.length > 0) {
      throw new BadRequestException({
        code: 'DEMAND_ITEMS_UNCOVERED',
        message: 'Every open demand item must be assigned to a supplier',
        demandItemIds: uncovered,
      });
    }
  }
}
