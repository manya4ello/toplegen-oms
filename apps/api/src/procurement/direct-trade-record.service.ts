import { noIdempotencyEffect } from '../common/idempotency-retention';
import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { normalizeSourceReference } from '../sales-orders/sales-order-source-reference';
import type { AuthUser } from '../auth/auth.types';
import { getPricingPermissions } from '../auth/sensitive-pricing';
import {
  IdempotencyService,
  stableStringify,
} from '../common/idempotency.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { normalizeDirectTradeDetails, type UpdateDirectTradeDetailsRequest } from './direct-trade-details';
import { financialMoneyFields, financialSnapshot, normalizeFinancialCorrection, type FinancialCorrection, type FinancialCorrectionReceipt } from './direct-trade-financial-correction';
import type {
  CreateDirectTradeRecordRequest,
  DirectTradeRecordItem,
  DirectTradeRecordLineInput,
  DirectTradeRecordMode,
  DirectTradeRecordPage,
  RestoreDirectTradeRecordRequest,
  VoidDirectTradeRecordRequest,
} from './direct-trade-record.types';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODES = new Set<DirectTradeRecordMode>([
  'historical_completed',
  'direct_active',
]);

type SupplierIdentity = { id: string | null; name: string };

@Injectable()
export class DirectTradeRecordService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
  ) {}

  async list(
    query?: string,
    mode?: string,
    includeVoided = false,
    sort?: string,
    actor?: AuthUser,
  ): Promise<DirectTradeRecordItem[]> {
    this.requireDatabase();
    const tenantId = this.tenantContext.getTenantId();
    const rows = await this.prisma.procDirectTradeRecord.findMany({
      where: this.buildListWhere(tenantId, query, mode, includeVoided,
        actor?.principalType === 'service', getPricingPermissions(actor).cost),
      orderBy: this.listOrderBy(sort),
    });
    return rows.map((row) => this.toItem(row));
  }

  /**
   * Return one database-backed page and the totals needed to render the
   * register. `list()` remains the unpaged compatibility path for existing
   * callers, while this method prevents the UI from loading the register a
   * second time just to count hidden voided evidence.
   */
  async listPage(
    query?: string,
    mode?: string,
    includeVoided = false,
    sort?: string,
    limit = 50,
    offset = 0,
    tracking?: { stage?: string; arrival?: string; customerFacingSearch?: boolean },
    actor?: AuthUser,
  ): Promise<DirectTradeRecordPage> {
    this.requireDatabase();
    const tenantId = this.tenantContext.getTenantId();
    const safeLimit = Number.isFinite(limit)
      ? Math.min(Math.max(Math.trunc(limit), 1), 200)
      : 50;
    const safeOffset = Number.isFinite(offset)
      ? Math.max(Math.trunc(offset), 0)
      : 0;
    // Actor comes from authenticated server context, never a query flag. A
    // service principal remains customer-only even if it also has cost rights.
    const customerFacingSearch = actor?.principalType === 'service' || tracking?.customerFacingSearch === true;
    const baseWhere = this.buildListWhere(tenantId, query, mode, true,
      customerFacingSearch, getPricingPermissions(actor).cost);
    if (tracking?.stage) {
      const stages = ['quoted', 'client_confirmed', 'supplier_ordered', 'shipped', 'delivered', 'closed'];
      if (!stages.includes(tracking.stage)) throw new BadRequestException('Unsupported direct trade tracking stage');
      baseWhere.trackingStage = tracking.stage;
    }
    if (tracking?.arrival) {
      if (!['overdue', 'due_week'].includes(tracking.arrival)) throw new BadRequestException('Unsupported arrival filter');
      const today = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z');
      baseWhere.expectedArrivalDate = tracking.arrival === 'overdue'
        ? { lt: today }
        : { gte: today, lt: new Date(today.getTime() + 7 * 86400000) };
      baseWhere.AND = [{ OR: [{ trackingStage: null }, { trackingStage: { notIn: ['delivered', 'closed'] } }] }];
    }
    const liveWhere = { ...baseWhere, status: { not: 'voided' } };
    const voidedWhere = { ...baseWhere, status: 'voided' };
    const orderBy = this.listOrderBy(sort);
    return this.prisma.$transaction(
      async (tx) => {
        const [liveTotal, voidedTotal] = await Promise.all([
          tx.procDirectTradeRecord.count({ where: liveWhere }),
          tx.procDirectTradeRecord.count({ where: voidedWhere }),
        ]);
        const total = includeVoided ? liveTotal + voidedTotal : liveTotal;

        let rows;
        if (!includeVoided) {
          rows = await tx.procDirectTradeRecord.findMany({
            where: liveWhere,
            orderBy,
            skip: safeOffset,
            take: safeLimit,
          });
        } else {
          // The mixed register is globally partitioned: every live record
          // precedes every voided record, while the requested stable sort is
          // retained inside each partition, including across page boundaries.
          const liveSkip = Math.min(safeOffset, liveTotal);
          const liveTake = Math.min(
            safeLimit,
            Math.max(liveTotal - safeOffset, 0),
          );
          const voidedSkip = Math.max(safeOffset - liveTotal, 0);
          const voidedTake = safeLimit - liveTake;
          const [liveRows, voidedRows] = await Promise.all([
            liveTake > 0
              ? tx.procDirectTradeRecord.findMany({
                  where: liveWhere,
                  orderBy,
                  skip: liveSkip,
                  take: liveTake,
                })
              : Promise.resolve([]),
            voidedTake > 0
              ? tx.procDirectTradeRecord.findMany({
                  where: voidedWhere,
                  orderBy,
                  skip: voidedSkip,
                  take: voidedTake,
                })
              : Promise.resolve([]),
          ]);
          rows = [...liveRows, ...voidedRows];
        }

        return {
          items: rows.map((row) => this.toItem(row)),
          total,
          limit: safeLimit,
          offset: safeOffset,
          hasMore: safeOffset + rows.length < total,
          nextOffset: safeOffset + rows.length < total ? safeOffset + rows.length : null,
          voidedTotal,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  /**
   * A supplier invoice already recorded may not be recorded a second time.
   *
   * This is how the wrong record came to be voided. The operator entered a
   * trade, could not find it again because the register was not searchable by
   * invoice number, entered it a second time, and was then left with two
   * identical rows and nothing on screen saying which was the original — so the
   * void landed on the first and the duplicate stayed live.
   *
   * Making the second entry impossible removes the question entirely: there is
   * never a pair to choose between. The refusal names the record that already
   * exists, so the operator lands on it instead of guessing.
   *
   * Scoped by supplier, not by number alone: two suppliers can each issue an
   * invoice 001, and those are different documents.
   *
   * Normalization is the same rule the sales-order boundary uses (BUG-205):
   * trim, collapse inner whitespace, case-fold, and nothing else. Hyphens and
   * prefixes stay — `96-043-195` is not `96043195`.
   */
  private async resolveSupplierIdentity(
    tx: Prisma.TransactionClient,
    tenantId: string,
    input: Pick<
      CreateDirectTradeRecordRequest,
      'supplierCompanyId' | 'supplierCompanyName'
    >,
    allowAmbiguousName = false,
  ): Promise<SupplierIdentity> {
    if (input.supplierCompanyId) {
      return this.resolveCompany(
        tx,
        tenantId,
        input.supplierCompanyId,
        input.supplierCompanyName,
        'supplier',
      );
    }

    const name = input.supplierCompanyName;
    if (!name) {
      throw new BadRequestException(
        'supplierCompanyId or supplierCompanyName is required',
      );
    }
    const companies = await this.findSuppliersByNormalizedName(
      tx,
      tenantId,
      name,
    );
    if (companies.length > 1) {
      if (allowAmbiguousName) return { id: null, name };
      throw new ConflictException({
        code: 'DIRECT_TRADE_SUPPLIER_AMBIGUOUS',
        message:
          'Supplier name matches multiple companies. Select the intended supplier before recording this invoice.',
      });
    }
    const company = companies[0];
    return company
      ? { id: company.id, name: company.displayName }
      : { id: null, name };
  }

  private async findSuppliersByNormalizedName(
    tx: Prisma.TransactionClient,
    tenantId: string,
    name: string,
  ): Promise<Array<{ id: string; displayName: string }>> {
    const normalizedName = normalizeSourceReference(name);
    if (!normalizedName) return [];

    // Keep supplier identity normalization identical to the invoice boundary.
    // PostgreSQL lower/whitespace rules are not equivalent to JS for all Unicode.
    const companies = await tx.crmCompany.findMany({
      where: { tenantId },
      select: { id: true, displayName: true },
    });
    return this.matchSuppliersByNormalizedName(companies, name);
  }

  private matchSuppliersByNormalizedName(
    companies: Array<{ id: string; displayName: string }>,
    name: string,
  ): Array<{ id: string; displayName: string }> {
    const normalizedName = normalizeSourceReference(name);
    if (!normalizedName) return [];

    const matches: Array<{ id: string; displayName: string }> = [];
    for (const company of companies) {
      if (normalizeSourceReference(company.displayName) !== normalizedName) {
        continue;
      }
      matches.push(company);
      if (matches.length === 2) break;
    }
    return matches;
  }

  private indexSuppliersByNormalizedName(
    companies: Array<{ id: string; displayName: string }>,
  ): Map<string, Array<{ id: string; displayName: string }>> {
    const byNormalizedName = new Map<
      string,
      Array<{ id: string; displayName: string }>
    >();
    for (const company of companies) {
      const normalizedName = normalizeSourceReference(company.displayName);
      if (!normalizedName) continue;

      const matches = byNormalizedName.get(normalizedName) ?? [];
      if (matches.length < 2) {
        matches.push(company);
        byNormalizedName.set(normalizedName, matches);
      }
    }
    return byNormalizedName;
  }

  private async assertNoLiveTwin(
    tx: Prisma.TransactionClient,
    tenantId: string,
    input: Pick<CreateDirectTradeRecordRequest, 'purchaseReference' | 'supplierCompanyId' | 'supplierCompanyName'>,
    excludeId?: string,
    resolvedSupplier?: SupplierIdentity,
  ): Promise<void> {
    const reference = normalizeSourceReference(input.purchaseReference);
    if (!reference) return;

    const supplier =
      resolvedSupplier ??
      (await this.resolveSupplierIdentity(tx, tenantId, input));
    const normalizedSupplierName = normalizeSourceReference(supplier.name);

    // A tenant+invoice lock deliberately also serializes identity transitions
    // when a name-only legacy snapshot no longer matches the renamed CRM row.
    // Supplier scoping is enforced against the candidates below.
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`direct-trade-invoice:${tenantId}:${reference}`}, 0::bigint))`,
    );

    const candidates = await tx.procDirectTradeRecord.findMany({
      where: {
        tenantId,
        status: { not: 'voided' },
        purchaseReference: { not: null },
        ...(supplier.id
          ? {
              OR: [
                { supplierCompanyId: supplier.id },
                { supplierCompanyId: null },
              ],
            }
          : {}),
      },
      select: {
        id: true,
        recordNo: true,
        supplierCompanyId: true,
        supplierCompanyName: true,
        purchaseReference: true,
      },
    });

    const isSameInvoice = (row: (typeof candidates)[number]) =>
      row.id !== excludeId &&
      normalizeSourceReference(row.purchaseReference) === reference;
    const invoiceCandidates = candidates.filter(isSameInvoice);
    const nameTwins = invoiceCandidates.filter(
      (row) =>
        normalizeSourceReference(row.supplierCompanyName) ===
        normalizedSupplierName,
    );

    let twin: (typeof candidates)[number] | undefined;
    if (supplier.id) {
      twin = invoiceCandidates.find(
        (row) => row.supplierCompanyId === supplier.id,
      );
      if (!twin) {
        const legacyRows = invoiceCandidates.filter(
          (row) => !row.supplierCompanyId,
        );
        if (legacyRows.length > 0) {
          // PostgreSQL name matching cannot safely reproduce JS whitespace
          // and Unicode case normalization. Fetch once and index here instead
          // of rescanning the tenant's CRM companies for every legacy row.
          const companies = await tx.crmCompany.findMany({
            where: { tenantId },
            select: { id: true, displayName: true },
          });
          const suppliersByName = this.indexSuppliersByNormalizedName(companies);
          for (const legacyRow of legacyRows) {
            const legacyName = normalizeSourceReference(
              legacyRow.supplierCompanyName,
            );
            const possibleSuppliers =
              suppliersByName.get(legacyName ?? '') ?? [];
            if (possibleSuppliers.length > 1) {
              throw new ConflictException({
                code: 'DIRECT_TRADE_SUPPLIER_IDENTITY_AMBIGUOUS',
                message:
                  'A legacy direct-trade record uses a supplier name shared by multiple CRM companies. Link the legacy record to the intended supplier before entering or restoring this invoice.',
              });
            }
            if (possibleSuppliers.length === 0) {
              throw new ConflictException({
                code: 'DIRECT_TRADE_SUPPLIER_IDENTITY_AMBIGUOUS',
                message:
                  'An unlinked live invoice uses a supplier name that cannot be uniquely matched to CRM. Resolve that record’s supplier before entering or restoring this invoice.',
              });
            }
            if (possibleSuppliers[0]!.id === supplier.id) {
              twin = legacyRow;
              break;
            }
            // The saved legacy name resolves uniquely to a different CRM
            // company, so the shared invoice number is valid for this supplier.
            if (legacyName === normalizedSupplierName) {
              throw new ConflictException({
                code: 'DIRECT_TRADE_SUPPLIER_IDENTITY_AMBIGUOUS',
                message:
                  'A legacy direct-trade record shares this supplier name with a different CRM company. Link the legacy record to the intended supplier before entering or restoring this invoice.',
              });
            }
          }
        }
      }
    } else {
      const linkedSupplierIds = new Set(
        nameTwins
          .map((row) => row.supplierCompanyId)
          .filter((id): id is string => Boolean(id)),
      );
      const hasUnlinkedTwin = nameTwins.some(
        (row) => !row.supplierCompanyId,
      );
      if (
        linkedSupplierIds.size > 1 ||
        (linkedSupplierIds.size === 1 && hasUnlinkedTwin) ||
        (linkedSupplierIds.size === 0 && nameTwins.length > 1)
      ) {
        throw new ConflictException({
          code: 'DIRECT_TRADE_SUPPLIER_IDENTITY_AMBIGUOUS',
          message:
            'This legacy supplier name cannot be uniquely tied to one live direct-trade record. Select or resolve the supplier company before entering or restoring this invoice.',
        });
      }
      twin =
        nameTwins.find((row) => row.supplierCompanyId !== null) ??
        nameTwins[0];
      if (!twin && invoiceCandidates.length > 0) {
        throw new ConflictException({
          code: 'DIRECT_TRADE_SUPPLIER_IDENTITY_AMBIGUOUS',
          message:
            'This supplier name does not resolve to a current CRM company, while this invoice number is already live for another unresolved supplier identity. Select the intended supplier company before continuing.',
        });
      }
    }

    if (!twin) return;

    throw new ConflictException({
      code: 'DIRECT_TRADE_INVOICE_DUPLICATE',
      message: `Invoice ${input.purchaseReference} is already recorded for this supplier as ${twin.recordNo}. Open that record instead of entering it again.`,
      existingRecordId: twin.id,
      existingRecordNo: twin.recordNo,
    });
  }

  private buildListWhere(
    tenantId: string,
    query?: string,
    mode?: string,
    includeVoided = false,
    customerFacingSearch = false,
    includeCostSearch = false,
  ): Prisma.ProcDirectTradeRecordWhereInput {
    if (mode && !MODES.has(mode as DirectTradeRecordMode)) {
      throw new BadRequestException('Unsupported direct trade record mode');
    }
    const q = this.clean(query, 200);
    return {
      tenantId,
      ...(!includeVoided ? { status: { not: 'voided' } } : {}),
      ...(mode ? { mode } : {}),
      ...(q ? { OR: customerFacingSearch ? [
        { recordNo: { contains: q, mode: 'insensitive' as const } },
        { customerCompanyName: { contains: q, mode: 'insensitive' as const } },
        { saleReference: { contains: q, mode: 'insensitive' as const } },
        { trackingRef: { contains: q, mode: 'insensitive' as const } },
      ] : this.searchClauses(q, includeCostSearch) } : {}),
    };
  }

  /**
   * Skip-if-exists depends on this: an operator looking for a trade already in
   * the register searches by the invoice number or by the document total, and a
   * miss makes them create a duplicate (FEAT-134).
   */
  private searchClauses(q: string, includeCostSearch: boolean): Prisma.ProcDirectTradeRecordWhereInput[] {
    const text: Prisma.ProcDirectTradeRecordWhereInput[] = [
      { recordNo: { contains: q, mode: 'insensitive' } },
      { supplierCompanyName: { contains: q, mode: 'insensitive' } },
      { customerCompanyName: { contains: q, mode: 'insensitive' } },
      { purchaseReference: { contains: q, mode: 'insensitive' } },
      { saleReference: { contains: q, mode: 'insensitive' } },
      { trackingRef: { contains: q, mode: 'insensitive' } },
    ];
    const amount = this.searchAmount(q);
    if (!amount) return text;
    return [
      ...text,
      ...(includeCostSearch ? [{ purchaseTotalAmount: amount }, { purchaseGoodsAmount: amount }] : []),
      { saleTotalAmount: amount },
    ];
  }

  private searchAmount(q: string): Prisma.Decimal | null {
    // Accept "6623.14" and "6 623,14" as the same document total.
    const normalized = q.replace(/\s/g, '').replace(',', '.');
    if (!/^\d+(\.\d+)?$/.test(normalized)) return null;
    try {
      return new Prisma.Decimal(normalized);
    } catch {
      return null;
    }
  }

  private listOrderBy(
    sort?: string,
  ): Prisma.ProcDirectTradeRecordOrderByWithRelationInput[] {
    switch (this.clean(sort, 40)) {
      case 'record_asc':
        return [{ recordNo: 'asc' }, { id: 'asc' }];
      case 'record_desc':
        return [{ recordNo: 'desc' }, { id: 'desc' }];
      case 'purchase_date_asc':
        return [{ purchaseDate: 'asc' }, { id: 'asc' }];
      case 'purchase_date_desc':
        return [{ purchaseDate: 'desc' }, { id: 'desc' }];
      case 'supplier_asc':
        return [{ supplierCompanyName: 'asc' }, { id: 'asc' }];
      case 'arrival_asc':
        return [{ expectedArrivalDate: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }];
      case 'arrival_desc':
        return [{ expectedArrivalDate: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }];
      case 'created_asc':
        return [{ createdAt: 'asc' }, { id: 'asc' }];
      case 'created_desc':
      case undefined:
      case '':
        return [{ createdAt: 'desc' }, { id: 'desc' }];
      default:
        throw new BadRequestException('Unsupported direct trade record sort');
    }
  }

  async get(id: string): Promise<DirectTradeRecordItem> {
    this.requireDatabase();
    this.requireUuid(id, 'id');
    const row = await this.prisma.procDirectTradeRecord.findFirst({
      where: { id, tenantId: this.tenantContext.getTenantId() },
    });
    if (!row) throw new NotFoundException('Direct trade record not found');
    return this.toItem(row);
  }

  async findCreateOutcome(
    raw: CreateDirectTradeRecordRequest,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<DirectTradeRecordItem> {
    this.requireDatabase();
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) {
      throw new ForbiddenException('Actor tenant does not match active tenant');
    }
    const key = this.clean(idempotencyKey, 160);
    if (!key) throw new BadRequestException('Idempotency-Key is required');
    const input = this.normalize(raw);
    const operationKeyHash = this.hash(key);
    const requestHash = this.hash(stableStringify(input));

    return this.prisma.$transaction(async (tx) => {
      // A create may still hold this key. An immediately unavailable lock is
      // an unknown outcome, never proof that the original POST was not sent.
      const locks = await tx.$queryRaw<Array<{ acquired: boolean }>>(
        Prisma.sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${`direct-trade:${tenantId}:${actor.id}:${operationKeyHash}`}, 0::bigint)) AS acquired`,
      );
      if (!locks[0]?.acquired) {
        throw new ServiceUnavailableException('Direct trade operation is still pending');
      }
      const row = await tx.procDirectTradeRecord.findUnique({
        where: {
          tenantId_createdByUserId_operationKeyHash: {
            tenantId,
            createdByUserId: actor.id,
            operationKeyHash,
          },
        },
      });
      if (!row) throw new NotFoundException('Direct trade operation not found');
      if (row.requestHash !== requestHash) {
        throw new ConflictException('Idempotency-Key was already used for a different direct trade record');
      }
      return this.toItem(row);
    });
  }

  async create(
    raw: CreateDirectTradeRecordRequest,
    actor: AuthUser,
    idempotencyKey?: string,
    expectedOwner?: { tenantId: string; userId: string },
  ): Promise<DirectTradeRecordItem> {
    this.requireDatabase();
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) {
      throw new ForbiddenException('Actor tenant does not match active tenant');
    }
    if (expectedOwner && (
      expectedOwner.tenantId !== tenantId || expectedOwner.userId !== actor.id
    )) {
      throw new ForbiddenException('Direct trade operation owner changed');
    }
    const key = this.clean(idempotencyKey, 160);
    if (!key) throw new BadRequestException('Idempotency-Key is required');
    const input = this.normalize(raw);
    const operationKeyHash = this.hash(key);
    const requestHash = this.hash(stableStringify(input));
    let rememberedAudit: Awaited<
      ReturnType<AuditService['recordEventDurably']>
    > | null = null;

    const item = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`direct-trade:${tenantId}:${actor.id}:${operationKeyHash}`}, 0::bigint))`,
      );
      const existing = await tx.procDirectTradeRecord.findUnique({
        where: {
          tenantId_createdByUserId_operationKeyHash: {
            tenantId,
            createdByUserId: actor.id,
            operationKeyHash,
          },
        },
      });
      if (existing) {
        if (existing.requestHash !== requestHash) {
          throw new ConflictException(
            'Idempotency-Key was already used for a different direct trade record',
          );
        }
        return this.toItem(existing);
      }

      const supplierIdentity = await this.resolveSupplierIdentity(
        tx,
        tenantId,
        input,
        !normalizeSourceReference(input.purchaseReference),
      );
      await this.assertNoLiveTwin(
        tx,
        tenantId,
        input,
        undefined,
        supplierIdentity,
      );

      const supplier = await this.resolveCompany(
        tx,
        tenantId,
        supplierIdentity.id ?? undefined,
        supplierIdentity.name,
        'supplier',
      );
      const customer =
        input.customerCompanyId || input.customerCompanyName
          ? await this.resolveCompany(
              tx,
              tenantId,
              input.customerCompanyId,
              input.customerCompanyName,
              'customer',
            )
          : null;
      let sourceThreadId = input.sourceThreadId ?? null;
      if (input.sourceMessageId) {
        const message = await tx.salesIntakeMessage.findFirst({
          where: {
            id: input.sourceMessageId,
            thread: { tenantId },
            ...(sourceThreadId ? { threadId: sourceThreadId } : {}),
          },
          select: { id: true, threadId: true },
        });
        if (!message) throw new NotFoundException('Source message not found');
        sourceThreadId = message.threadId;
      } else if (sourceThreadId) {
        const thread = await tx.salesIntakeThread.findFirst({
          where: { id: sourceThreadId, tenantId },
          select: { id: true },
        });
        if (!thread) throw new NotFoundException('Source thread not found');
      }
      if (input.sourceActivityId) {
        const activity = await tx.crmActivity.findFirst({
          where: { id: input.sourceActivityId, tenantId },
          select: { id: true },
        });
        if (!activity) throw new NotFoundException('Source activity not found');
      }
      const productIds = [
        ...new Set(
          input.lines
            .map((line) => line.productId)
            .filter((id): id is string => Boolean(id)),
        ),
      ];
      if (productIds.length) {
        const products = await tx.catalogProduct.findMany({
          where: { tenantId, id: { in: productIds } },
          select: { id: true },
        });
        if (products.length !== productIds.length) {
          throw new NotFoundException(
            'One or more trade line products were not found',
          );
        }
      }

      const year = (
        input.purchaseDate ? new Date(input.purchaseDate) : new Date()
      ).getUTCFullYear();
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`direct-trade-number:${tenantId}:${year}`}))`,
      );
      const prefix = `TRD-${year}-`;
      const latest = await tx.procDirectTradeRecord.findFirst({
        where: { tenantId, recordNo: { startsWith: prefix } },
        orderBy: { recordNo: 'desc' },
        select: { recordNo: true },
      });
      const next = latest
        ? (Number.parseInt(latest.recordNo.slice(prefix.length), 10) || 0) + 1
        : 1;
      const recordNo = `${prefix}${String(next).padStart(4, '0')}`;
      const id = randomUUID();
      const row = await tx.procDirectTradeRecord.create({
        data: {
          id,
          tenantId,
          recordNo,
          mode: input.mode,
          status:
            input.mode === 'historical_completed'
              ? 'recorded'
              : 'needs_follow_up',
          supplierCompanyId: supplier.id,
          supplierCompanyName: supplier.name,
          customerCompanyId: customer?.id ?? null,
          customerCompanyName: customer?.name ?? null,
          purchaseReference: input.purchaseReference,
          purchaseDate: input.purchaseDate
            ? new Date(input.purchaseDate)
            : null,
          purchaseCurrencyCode: input.purchaseCurrencyCode,
          purchaseGoodsAmount: this.decimal(input.purchaseGoodsAmount),
          purchaseAdditionalCost: this.decimal(input.purchaseAdditionalCost),
          purchaseTotalAmount: this.decimal(input.purchaseTotalAmount),
          saleReference: input.saleReference,
          saleDate: input.saleDate ? new Date(input.saleDate) : null,
          saleCurrencyCode: input.saleCurrencyCode,
          saleTotalAmount: this.decimal(input.saleTotalAmount),
          incoterm: input.incoterm,
          carrierName: input.carrierName,
          trackingRef: input.trackingRef,
          linesJson: JSON.parse(
            JSON.stringify(input.lines),
          ) as Prisma.InputJsonValue,
          notes: input.notes,
          sourceThreadId,
          sourceMessageId: input.sourceMessageId,
          sourceActivityId: input.sourceActivityId,
          createdByUserId: actor.id,
          createdByName: actor.displayName,
          operationKeyHash,
          requestHash,
        },
      });
      if (input.sourceMessageId && sourceThreadId) {
        await tx.communicationMessageLink.create({
          data: {
            id: randomUUID(),
            tenantId,
            threadId: sourceThreadId,
            messageId: input.sourceMessageId,
            entityType: 'direct_trade_record',
            entityId: id,
            entityRef: recordNo,
            role: 'source',
          },
        });
      }
      rememberedAudit = await this.audit.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'procurement.direct_trade_record_created',
          entityType: 'direct_trade_record',
          entityId: id,
          entityLabel: recordNo,
          detail: {
            mode: input.mode,
            supplierCompanyName: supplier.name,
            customerCompanyName: customer?.name ?? null,
            carrierName: input.carrierName,
            trackingRef: input.trackingRef,
            lineCount: input.lines.length,
            sideEffects: 'none',
          },
        },
        randomUUID(),
        tx,
      );
      return this.toItem(row);
    });
    if (rememberedAudit) this.audit.rememberEvent(rememberedAudit);
    return item;
  }

  async updateDetails(
    id: string, raw: UpdateDirectTradeDetailsRequest, actor: AuthUser, idempotencyKey?: string,
  ): Promise<DirectTradeRecordItem> {
    this.requireDatabase();
    this.requireUuid(id, 'id');
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) throw new ForbiddenException('Actor tenant does not match active tenant');
    if (typeof idempotencyKey !== 'string' || !idempotencyKey.trim() || idempotencyKey.length > 160) throw new BadRequestException('Idempotency-Key is required (max 160 characters)');
    const key = idempotencyKey.trim();
    const input = normalizeDirectTradeDetails(raw);
    const operationKeyHash = this.hash(key);
    const requestHash = this.hash(stableStringify(input));
    const result = await this.idempotency.run<DirectTradeRecordItem>({
      tenantId, userId: actor.id, key, method: 'PATCH', path: `/direct-trade-records/${id}/details`, requestBody: input,
    }, async () => {
      let rememberedAudit: Awaited<ReturnType<AuditService['recordEventDurably']>> | null = null;
      const item = await this.prisma.$transaction(async tx => {
        // Share the void/restore lock: evidence cannot change while being voided.
        await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`direct-trade-void:${tenantId}:${id}`}, 0::bigint))`);
        const existing = await tx.procDirectTradeRecord.findFirst({ where: { id, tenantId } });
        if (!existing) throw noIdempotencyEffect(new NotFoundException('Direct trade record not found'));
        const previous = await tx.authAuditEvent.findFirst({ where: {
          tenantId, actorUserId: actor.id, entityId: id, action: 'procurement.direct_trade_details_updated',
          detailJson: { path: ['operationKeyHash'], equals: operationKeyHash },
        } });
        if (previous) {
          if ((previous.detailJson as Record<string, unknown>).requestHash !== requestHash) throw noIdempotencyEffect(new ConflictException({ code: 'DIRECT_TRADE_OPERATION_CONFLICT', message: 'This operation key was used for a different correction.' }));
          return this.toItem(existing);
        }
        if (existing.status === 'voided' || existing.status === 'cancelled') throw noIdempotencyEffect(new ConflictException({ code: 'DIRECT_TRADE_READ_ONLY', message: 'This record is read-only.' }));
        if (existing.updatedAt.toISOString() !== input.expectedUpdatedAt) throw noIdempotencyEffect(new ConflictException({ code: 'DIRECT_TRADE_CHANGED', message: 'The record changed. Reload and review the correction.' }));
        const completingSale = input.details.saleTotalAmount !== undefined;
        if (completingSale) {
          if (existing.mode !== 'historical_completed' || existing.status !== 'recorded' || existing.saleTotalAmount !== null) {
            throw noIdempotencyEffect(new ConflictException({ code: 'DIRECT_TRADE_SALE_COMPLETION_UNAVAILABLE', message: 'Only an empty historical sale can be completed.' }));
          }
          if (!(input.details.saleDate === undefined ? existing.saleDate : input.details.saleDate)) {
            throw noIdempotencyEffect(new BadRequestException({ code: 'DIRECT_TRADE_SALE_FACTS_REQUIRED', message: 'A sale date is required to complete the sale.' }));
          }
          const finalCurrency = input.details.saleCurrencyCode ?? existing.saleCurrencyCode;
          if (!finalCurrency || !/^[A-Z]{3}$/.test(finalCurrency)) {
            throw noIdempotencyEffect(new BadRequestException({ code: 'DIRECT_TRADE_SALE_FACTS_REQUIRED', message: 'A sale currency is required to complete the sale.' }));
          }
          if (input.details.saleCurrencyCode && existing.saleCurrencyCode && input.details.saleCurrencyCode !== existing.saleCurrencyCode) {
            throw noIdempotencyEffect(new ConflictException({ code: 'DIRECT_TRADE_SALE_CURRENCY_LOCKED', message: 'The existing sale currency cannot be replaced.' }));
          }
        }
        if (input.details.purchaseReference !== undefined) await this.assertNoLiveTwin(tx, tenantId, {
          purchaseReference: input.details.purchaseReference ?? undefined,
          supplierCompanyId: existing.supplierCompanyId ?? undefined, supplierCompanyName: existing.supplierCompanyName,
        }, id);
        const { purchaseDate, saleDate, expectedArrivalDate, saleTotalAmount, saleCurrencyCode, ...textFields } = input.details;
        const data: Prisma.ProcDirectTradeRecordUpdateManyMutationInput = { ...textFields,
          updatedAt: new Date(Math.max(Date.now(), existing.updatedAt.getTime() + 1)),
          ...(purchaseDate !== undefined ? { purchaseDate: purchaseDate ? new Date(`${purchaseDate}T00:00:00.000Z`) : null } : {}),
          ...(saleDate !== undefined ? { saleDate: saleDate ? new Date(`${saleDate}T00:00:00.000Z`) : null } : {}),
          ...(expectedArrivalDate !== undefined ? { expectedArrivalDate: expectedArrivalDate ? new Date(`${expectedArrivalDate}T00:00:00.000Z`) : null } : {}),
          ...(saleTotalAmount !== undefined ? { saleTotalAmount: new Prisma.Decimal(saleTotalAmount) } : {}),
          ...(saleCurrencyCode !== undefined ? { saleCurrencyCode } : {}),
        };
        const written = await tx.procDirectTradeRecord.updateMany({ where: { id, tenantId, updatedAt: existing.updatedAt }, data });
        if (written.count !== 1) throw new ConflictException({ code: 'DIRECT_TRADE_CHANGED', message: 'The record changed. Reload and review the correction.' });
        const row = await tx.procDirectTradeRecord.findFirstOrThrow({ where: { id, tenantId } });
        const before = this.toItem(existing), after = this.toItem(row);
        rememberedAudit = await this.audit.recordEventDurably({
          actorUserId: actor.id, actorLogin: actor.login, action: 'procurement.direct_trade_details_updated',
          entityType: 'direct_trade_record', entityId: id, entityLabel: existing.recordNo,
          detail: { reason: input.reason, operationKeyHash, requestHash, sideEffects: 'none',
            changes: Object.keys(input.details).map(field => ({ field,
              before: before[field as keyof typeof input.details], after: after[field as keyof typeof input.details] })) },
        }, randomUUID(), tx);
        return after;
      });
      if (rememberedAudit) this.audit.rememberEvent(rememberedAudit);
      return item;
    });
    return result.response;
  }

  private financialIdentity(id: string, actor: AuthUser, key: string | undefined) {
    this.requireDatabase(); this.requireUuid(id, 'id');
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId || !actor.permissions.includes('purchase_order.write')) throw new ForbiddenException('Financial correction requires tenant purchase_order.write');
    if (!key?.trim() || key.length > 160 || /[\u0000-\u001f\u007f]/.test(key)) throw new BadRequestException('Idempotency-Key is required (max 160 characters)');
    return { tenantId, operationKeyHash: this.hash(key.trim()) };
  }

  async getFinancialCorrection(id: string, actor: AuthUser, key?: string): Promise<{ status: 'committed'; receipt: FinancialCorrectionReceipt } | { status: 'not_observed' }> {
    const { tenantId, operationKeyHash } = this.financialIdentity(id, actor, key);
    const record = await this.prisma.procDirectTradeRecord.findFirst({ where: { tenantId, id }, select: { id: true } });
    if (!record) throw new NotFoundException('Direct trade record not found');
    const event = await this.prisma.authAuditEvent.findFirst({ where: { tenantId, actorUserId: actor.id, entityId: id, action: 'procurement.direct_trade_financial_corrected', detailJson: { path: ['operationKeyHash'], equals: operationKeyHash } } });
    if (!event) return { status: 'not_observed' };
    const detail = event.detailJson as unknown as { receipt: FinancialCorrectionReceipt };
    return { status: 'committed', receipt: detail.receipt };
  }

  async correctFinancialFacts(id: string, raw: FinancialCorrection, actor: AuthUser, key?: string): Promise<FinancialCorrectionReceipt> {
    const { tenantId, operationKeyHash } = this.financialIdentity(id, actor, key);
    const input = normalizeFinancialCorrection(raw);
    const requestHash = this.hash(stableStringify(input));
    let auditEvent: Awaited<ReturnType<AuditService['recordEventDurably']>> | null = null;
    const receipt = await this.prisma.$transaction(async tx => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`direct-trade-void:${tenantId}:${id}`}, 0::bigint))`);
      const row = await tx.procDirectTradeRecord.findFirst({ where: { id, tenantId } });
      if (!row) throw new NotFoundException('Direct trade record not found');
      const previous = await tx.authAuditEvent.findFirst({ where: { tenantId, actorUserId: actor.id, entityId: id, action: 'procurement.direct_trade_financial_corrected', detailJson: { path: ['operationKeyHash'], equals: operationKeyHash } } });
      if (previous) {
        const detail = previous.detailJson as unknown as { requestHash: string; receipt: FinancialCorrectionReceipt };
        if (detail.requestHash !== requestHash) throw new ConflictException({ code: 'DIRECT_TRADE_OPERATION_CONFLICT', message: 'This operation key belongs to a different correction.' });
        return detail.receipt;
      }
      if (row.mode !== 'historical_completed' || row.status !== 'recorded') throw new ConflictException({ code: 'DIRECT_TRADE_FINANCIAL_READ_ONLY', message: 'Only recorded completed historical evidence can be corrected.' });
      if (row.updatedAt.toISOString() !== input.expectedUpdatedAt) throw new ConflictException({ code: 'DIRECT_TRADE_CHANGED', message: 'Reload and review the changed record.' });
      const facts = input.facts;
      const data: Prisma.ProcDirectTradeRecordUpdateManyMutationInput = {};
      for (const field of financialMoneyFields) { const value = facts[field]; if (value !== undefined) data[field] = new Prisma.Decimal(value); }
      for (const field of ['purchaseCurrencyCode', 'saleCurrencyCode'] as const) if (facts[field] !== undefined) data[field] = facts[field];
      const saleAmount = facts.saleTotalAmount ?? row.saleTotalAmount;
      const saleCurrency = facts.saleCurrencyCode ?? row.saleCurrencyCode;
      if ((facts.saleTotalAmount !== undefined || facts.saleCurrencyCode !== undefined) && (saleAmount === null || !saleCurrency || !row.saleDate)) throw new BadRequestException('Final sale requires amount, currency and an existing sale date; correct source metadata first.');
      const party = async (role: 'supplier' | 'customer') => {
        const idField = role === 'supplier' ? 'supplierCompanyId' : 'customerCompanyId';
        const nameField = role === 'supplier' ? 'supplierCompanyName' : 'customerCompanyName';
        const finalId = facts[idField] ?? row[idField];
        let finalName = facts[nameField] ?? row[nameField];
        if (facts[idField] === undefined && facts[nameField] !== undefined && finalId !== null) throw new BadRequestException('A linked company cannot be renamed by name-only correction.');
        if (facts[idField] !== undefined) {
          const company = await tx.crmCompany.findFirst({ where: { id: finalId!, tenantId }, select: { id: true, displayName: true } });
          if (!company) throw new NotFoundException('Company not found in tenant');
          if (facts[nameField] !== undefined && facts[nameField] !== company.displayName) throw new BadRequestException('Company ID and name conflict.');
          finalName = company.displayName;
        }
        if (facts[idField] !== undefined || facts[nameField] !== undefined) {
          if (role === 'supplier') { data.supplierCompanyId = finalId; data.supplierCompanyName = finalName!; }
          else { data.customerCompanyId = finalId; data.customerCompanyName = finalName; }
        }
        return { id: finalId, name: finalName };
      };
      const supplier = await party('supplier'); await party('customer');
      if (facts.lines !== undefined) {
        for (const productId of new Set(facts.lines.flatMap(line => line.productId ? [line.productId] : []))) {
          if (!await tx.catalogProduct.findFirst({ where: { id: productId, tenantId }, select: { id: true } })) throw new NotFoundException('Product not found in tenant');
        }
        data.linesJson = facts.lines as unknown as Prisma.InputJsonValue;
      }
      await this.assertNoLiveTwin(tx, tenantId, { purchaseReference: row.purchaseReference ?? undefined }, id, { id: supplier.id, name: supplier.name! });
      // Force a distinct CAS version even for two accepted writes in one millisecond.
      data.updatedAt = new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1));
      const updated = await tx.procDirectTradeRecord.updateMany({ where: { id, tenantId, updatedAt: row.updatedAt, mode: 'historical_completed', status: 'recorded' }, data });
      if (updated.count !== 1) throw new ConflictException('Direct trade record changed');
      const after = await tx.procDirectTradeRecord.findFirstOrThrow({ where: { id, tenantId } });
      const saved: FinancialCorrectionReceipt = { operationKeyHash, recordId: id, reason: input.reason, sideEffects: 'none', before: financialSnapshot(this.toItem(row)), after: financialSnapshot(this.toItem(after)) };
      auditEvent = await this.audit.recordEventDurably({ actorUserId: actor.id, actorLogin: actor.login, action: 'procurement.direct_trade_financial_corrected', entityType: 'direct_trade_record', entityId: id, entityLabel: row.recordNo, detail: { operationKeyHash, requestHash, receipt: saved } }, randomUUID(), tx);
      return saved;
    });
    if (auditEvent) this.audit.rememberEvent(auditEvent);
    return receipt;
  }

  async void(
    id: string,
    raw: VoidDirectTradeRecordRequest,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<DirectTradeRecordItem> {
    this.requireDatabase();
    this.requireUuid(id, 'id');
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) {
      throw new ForbiddenException('Actor tenant does not match active tenant');
    }
    const key = this.clean(idempotencyKey, 160);
    if (!key) throw new BadRequestException('Idempotency-Key is required');
    const operationKeyHash = this.hash(key);
    const reason = this.clean(raw?.reason, 1000);
    if (!reason || reason.length < 5) {
      throw new BadRequestException('Void reason must contain at least 5 characters');
    }
    const result = await this.idempotency.run<DirectTradeRecordItem>(
      {
        tenantId,
        userId: actor.id,
        key,
        method: 'PATCH',
        path: '/direct-trade-records/void',
        requestBody: { recordId: id, reason },
      },
      () => this.performVoid(id, reason, actor, tenantId, operationKeyHash),
    );
    return result.response;
  }

  async restore(
    id: string,
    raw: RestoreDirectTradeRecordRequest,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<DirectTradeRecordItem> {
    this.requireDatabase();
    this.requireUuid(id, 'id');
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) {
      throw new ForbiddenException('Actor tenant does not match active tenant');
    }
    const key = this.clean(idempotencyKey, 160);
    if (!key) throw new BadRequestException('Idempotency-Key is required');
    const operationKeyHash = this.hash(key);
    const reason = this.clean(raw?.reason, 1000);
    if (!reason || reason.length < 5) {
      throw new BadRequestException(
        'Restore reason must contain at least 5 characters',
      );
    }
    const result = await this.idempotency.run<DirectTradeRecordItem>(
      {
        tenantId,
        userId: actor.id,
        key,
        method: 'PATCH',
        path: '/direct-trade-records/restore',
        requestBody: { recordId: id, reason },
      },
      () => this.performRestore(id, reason, actor, tenantId, operationKeyHash),
    );
    return result.response;
  }

  private async performRestore(
    id: string,
    reason: string,
    actor: AuthUser,
    tenantId: string,
    operationKeyHash: string,
  ): Promise<DirectTradeRecordItem> {
    let rememberedAudit: Awaited<
      ReturnType<AuditService['recordEventDurably']>
    > | null = null;
    const item = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`direct-trade-void:${tenantId}:${id}`}, 0::bigint))`,
      );
      const existing = await tx.procDirectTradeRecord.findFirst({
        where: { id, tenantId },
      });
      if (!existing)
        throw noIdempotencyEffect(new NotFoundException('Direct trade record not found'));
      if (existing.status !== 'voided') {
        // Already live: restoring again is a no-op, not an error, so a retried
        // request cannot fail after the first one succeeded.
        return this.toItem(existing);
      }

      // Creation is the only other writer of `status`, and it derives the value
      // from `mode` — so the pre-void status is recoverable without storing it.
      await this.assertNoLiveTwin(
        tx,
        tenantId,
        {
          purchaseReference: existing.purchaseReference ?? undefined,
          supplierCompanyId: existing.supplierCompanyId ?? undefined,
          supplierCompanyName: existing.supplierCompanyName,
        },
        id,
      );
      const restoredStatus =
        existing.mode === 'historical_completed' ? 'recorded' : 'needs_follow_up';
      const row = await tx.procDirectTradeRecord.update({
        where: { id },
        data: {
          status: restoredStatus,
          voidedAt: null,
          voidedByUserId: null,
          voidedByName: null,
          voidReason: null,
        },
      });
      rememberedAudit = await this.audit.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'procurement.direct_trade_record_restored',
          entityType: 'direct_trade_record',
          entityId: id,
          entityLabel: existing.recordNo,
          detail: {
            reason,
            previousVoidReason: existing.voidReason,
            previousVoidedByName: existing.voidedByName,
            previousVoidedAt: existing.voidedAt?.toISOString() ?? null,
            restoredStatus,
            operationKeyHash,
            sideEffects: 'none',
          },
        },
        randomUUID(),
        tx,
      );
      return this.toItem(row);
    });
    if (rememberedAudit) this.audit.rememberEvent(rememberedAudit);
    return item;
  }

  private async performVoid(
    id: string,
    reason: string,
    actor: AuthUser,
    tenantId: string,
    operationKeyHash: string,
  ): Promise<DirectTradeRecordItem> {
    let rememberedAudit: Awaited<
      ReturnType<AuditService['recordEventDurably']>
    > | null = null;
    const item = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`direct-trade-void:${tenantId}:${id}`}, 0::bigint))`,
      );
      const existing = await tx.procDirectTradeRecord.findFirst({
        where: { id, tenantId },
      });
      if (!existing) throw noIdempotencyEffect(new NotFoundException('Direct trade record not found'));
      if (existing.status === 'voided') {
        if (existing.voidReason !== reason) {
          throw noIdempotencyEffect(new ConflictException(
            'Direct trade record is already voided with a different reason',
          ));
        }
        return this.toItem(existing);
      }

      const voidedAt = new Date();
      const row = await tx.procDirectTradeRecord.update({
        where: { id },
        data: {
          status: 'voided',
          voidedAt,
          voidedByUserId: actor.id,
          voidedByName: actor.displayName,
          voidReason: reason,
        },
      });
      rememberedAudit = await this.audit.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'procurement.direct_trade_record_voided',
          entityType: 'direct_trade_record',
          entityId: id,
          entityLabel: existing.recordNo,
          detail: {
            reason,
            previousStatus: existing.status,
            operationKeyHash,
            evidencePreserved: true,
            sideEffects: 'none',
          },
        },
        randomUUID(),
        tx,
      );
      return this.toItem(row);
    });
    if (rememberedAudit) this.audit.rememberEvent(rememberedAudit);
    return item;
  }

  private normalize(
    raw: CreateDirectTradeRecordRequest,
  ): CreateDirectTradeRecordRequest {
    if (!raw || !MODES.has(raw.mode)) {
      throw new BadRequestException(
        'mode must be historical_completed or direct_active',
      );
    }
    const supplierCompanyId = this.optionalUuid(
      raw.supplierCompanyId,
      'supplierCompanyId',
    );
    const supplierCompanyName = this.clean(raw.supplierCompanyName, 300);
    if (!supplierCompanyId && !supplierCompanyName) {
      throw new BadRequestException(
        'supplierCompanyId or supplierCompanyName is required',
      );
    }
    const lines = Array.isArray(raw.lines)
      ? raw.lines.map((line, index) => this.normalizeLine(line, index))
      : [];
    if (lines.length < 1 || lines.length > 200) {
      throw new BadRequestException('lines must contain 1 to 200 items');
    }
    const purchaseCurrencyCode = this.currency(
      raw.purchaseCurrencyCode,
      'purchaseCurrencyCode',
    );
    const purchaseGoodsAmount = this.money(
      raw.purchaseGoodsAmount,
      'purchaseGoodsAmount',
    );
    const purchaseAdditionalCost = this.money(
      raw.purchaseAdditionalCost,
      'purchaseAdditionalCost',
    );
    let purchaseTotalAmount = this.money(
      raw.purchaseTotalAmount,
      'purchaseTotalAmount',
    );
    if (purchaseTotalAmount === undefined) {
      const complete = lines.length > 0 && lines.every((line) => line.purchaseUnitPrice !== undefined);
      const goods = purchaseGoodsAmount !== undefined ? new Prisma.Decimal(purchaseGoodsAmount)
        : complete ? lines.reduce((sum, line) => sum.add(new Prisma.Decimal(line.purchaseUnitPrice!).mul(line.quantity)), new Prisma.Decimal(0))
        : null;
      if (goods !== null) {
        purchaseTotalAmount = goods.add(purchaseAdditionalCost ?? 0).toDecimalPlaces(2).toNumber();
      }
    }
    return {
      mode: raw.mode,
      supplierCompanyId,
      supplierCompanyName,
      customerCompanyId: this.optionalUuid(
        raw.customerCompanyId,
        'customerCompanyId',
      ),
      customerCompanyName: this.clean(raw.customerCompanyName, 300),
      purchaseReference: this.clean(raw.purchaseReference, 200),
      purchaseDate: this.date(raw.purchaseDate, 'purchaseDate'),
      purchaseCurrencyCode,
      purchaseGoodsAmount,
      purchaseAdditionalCost,
      purchaseTotalAmount,
      saleReference: this.clean(raw.saleReference, 200),
      saleDate: this.date(raw.saleDate, 'saleDate'),
      saleCurrencyCode: raw.saleCurrencyCode
        ? this.currency(raw.saleCurrencyCode, 'saleCurrencyCode')
        : undefined,
      saleTotalAmount: this.money(raw.saleTotalAmount, 'saleTotalAmount'),
      incoterm: this.clean(raw.incoterm, 100),
      carrierName: this.clean(raw.carrierName, 150),
      trackingRef: this.clean(raw.trackingRef, 200),
      lines,
      notes: this.clean(raw.notes, 30000),
      sourceThreadId: this.optionalUuid(raw.sourceThreadId, 'sourceThreadId'),
      sourceMessageId: this.optionalUuid(
        raw.sourceMessageId,
        'sourceMessageId',
      ),
      sourceActivityId: this.optionalUuid(
        raw.sourceActivityId,
        'sourceActivityId',
      ),
    };
  }

  private normalizeLine(
    raw: DirectTradeRecordLineInput,
    index: number,
  ): DirectTradeRecordLineInput {
    if (!raw || typeof raw !== 'object') {
      throw new BadRequestException(`lines[${index}] is invalid`);
    }
    const description = this.clean(raw.description, 1000);
    const uom = this.clean(raw.uom, 50);
    if (!description || !uom) {
      throw new BadRequestException(
        `lines[${index}] requires description and uom`,
      );
    }
    const quantity = Number(raw.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new BadRequestException(
        `lines[${index}].quantity must be positive`,
      );
    }
    return {
      productId: this.optionalUuid(raw.productId, `lines[${index}].productId`),
      description,
      quantity,
      uom,
      supplierSku: this.clean(raw.supplierSku, 200),
      customerSku: this.clean(raw.customerSku, 200),
      purchaseUnitPrice: this.money(
        raw.purchaseUnitPrice,
        `lines[${index}].purchaseUnitPrice`,
      ),
      saleUnitPrice: this.money(
        raw.saleUnitPrice,
        `lines[${index}].saleUnitPrice`,
      ),
    };
  }

  private async resolveCompany(
    tx: Prisma.TransactionClient,
    tenantId: string,
    id: string | undefined,
    fallbackName: string | undefined,
    label: string,
  ): Promise<{ id: string | null; name: string }> {
    if (!id) return { id: null, name: fallbackName! };
    const company = await tx.crmCompany.findFirst({
      where: { id, tenantId },
      select: { id: true, displayName: true },
    });
    if (!company) throw new NotFoundException(`${label} company not found`);
    return { id: company.id, name: company.displayName };
  }

  private toItem(row: {
    id: string;
    recordNo: string;
    mode: string;
    status: string;
    supplierCompanyId: string | null;
    supplierCompanyName: string;
    customerCompanyId: string | null;
    customerCompanyName: string | null;
    purchaseReference: string | null;
    purchaseDate: Date | null;
    purchaseCurrencyCode: string;
    purchaseGoodsAmount: Prisma.Decimal | null;
    purchaseAdditionalCost: Prisma.Decimal | null;
    purchaseTotalAmount: Prisma.Decimal | null;
    saleReference: string | null;
    saleDate: Date | null;
    saleCurrencyCode: string | null;
    saleTotalAmount: Prisma.Decimal | null;
    incoterm: string | null;
    carrierName: string | null;
    trackingRef: string | null;
    expectedArrivalDate?: Date | null;
    trackingStage?: string | null;
    linesJson: Prisma.JsonValue;
    notes: string | null;
    sourceThreadId: string | null;
    sourceMessageId: string | null;
    sourceActivityId: string | null;
    createdByUserId: string;
    createdByName: string;
    voidedAt: Date | null;
    voidedByUserId: string | null;
    voidedByName: string | null;
    voidReason: string | null;
    createdAt: Date;
    updatedAt: Date;
  }): DirectTradeRecordItem {
    return {
      id: row.id,
      recordNo: row.recordNo,
      mode: row.mode as DirectTradeRecordItem['mode'],
      status: row.status as DirectTradeRecordItem['status'],
      supplierCompanyId: row.supplierCompanyId,
      supplierCompanyName: row.supplierCompanyName,
      customerCompanyId: row.customerCompanyId,
      customerCompanyName: row.customerCompanyName,
      purchaseReference: row.purchaseReference,
      purchaseDate: row.purchaseDate?.toISOString() ?? null,
      purchaseCurrencyCode: row.purchaseCurrencyCode,
      purchaseGoodsAmount: row.purchaseGoodsAmount?.toString() ?? null,
      purchaseAdditionalCost: row.purchaseAdditionalCost?.toString() ?? null,
      purchaseTotalAmount: row.purchaseTotalAmount?.toString() ?? null,
      saleReference: row.saleReference,
      saleDate: row.saleDate?.toISOString() ?? null,
      saleCurrencyCode: row.saleCurrencyCode,
      saleTotalAmount: row.saleTotalAmount?.toString() ?? null,
      incoterm: row.incoterm,
      carrierName: row.carrierName,
      trackingRef: row.trackingRef,
      expectedArrivalDate: row.expectedArrivalDate?.toISOString() ?? null,
      trackingStage: (row.trackingStage as DirectTradeRecordItem['trackingStage']) ?? null,
      lines: row.linesJson as unknown as DirectTradeRecordLineInput[],
      notes: row.notes,
      sourceThreadId: row.sourceThreadId,
      sourceMessageId: row.sourceMessageId,
      sourceActivityId: row.sourceActivityId,
      createdByUserId: row.createdByUserId,
      createdByName: row.createdByName,
      voidedAt: row.voidedAt?.toISOString() ?? null,
      voidedByUserId: row.voidedByUserId ?? null,
      voidedByName: row.voidedByName ?? null,
      voidReason: row.voidReason ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private requireDatabase(): void {
    if (!this.prisma.connectionEnabled) {
      throw new ServiceUnavailableException(
        'Direct trade records require PostgreSQL',
      );
    }
  }

  private clean(value: unknown, max: number): string | undefined {
    if (typeof value !== 'string') return undefined;
    const result = value.trim();
    if (!result) return undefined;
    if (result.length > max) {
      throw new BadRequestException(`Text value exceeds ${max} characters`);
    }
    return result;
  }

  private optionalUuid(value: unknown, field: string): string | undefined {
    const cleaned = this.clean(value, 100);
    if (!cleaned) return undefined;
    this.requireUuid(cleaned, field);
    return cleaned;
  }

  private requireUuid(value: string, field: string): void {
    if (!UUID_PATTERN.test(value)) {
      throw new BadRequestException(`${field} must be a UUID`);
    }
  }

  private date(value: unknown, field: string): string | undefined {
    const cleaned = this.clean(value, 100);
    if (!cleaned) return undefined;
    const parsed = new Date(cleaned);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`${field} must be a valid date`);
    }
    return parsed.toISOString();
  }

  private currency(value: unknown, field: string): string {
    const cleaned = this.clean(value, 3)?.toUpperCase();
    if (!cleaned || !/^[A-Z]{3}$/.test(cleaned)) {
      throw new BadRequestException(`${field} must be a 3-letter currency`);
    }
    return cleaned;
  }

  private money(value: unknown, field: string): number | undefined {
    if (value === undefined || value === null || value === '') return undefined;
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new BadRequestException(`${field} must be a non-negative number`);
    }
    return new Prisma.Decimal(parsed).toDecimalPlaces(2).toNumber();
  }

  private decimal(value: number | undefined): Prisma.Decimal | null {
    return value === undefined ? null : new Prisma.Decimal(value);
  }

  private hash(value: string): string {
    return createHash('sha256').update(value, 'utf8').digest('hex');
  }
}
