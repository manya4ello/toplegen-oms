import { canReadSupplierTiers } from '../auth/supplier-tier-visibility';
import { readSupplierPriceSchedule } from '../procurement/supplier-price-tiers';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { DEFAULT_COMPANIES } from '../companies/companies.seed';
import { isCompanyVisibleTo } from '../companies/company-visibility';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import {
  ProductListItem,
  ProductWorkspace,
  UpsertProductRequest,
  UpsertSupplierProductLinkRequest,
} from './products.types';
import { TenantContextService } from '../common/tenant-context.service';
import { stableStringify } from '../common/idempotency.service';
import type { PagedResponse } from '../common/pagination';
import { cloneDefaultProducts, DEFAULT_PRODUCTS } from './products.seed';
import { normalizeCreateProductInput, normalizeUpdateProductInput } from './products.input';
import { productStockProjection, unavailableStock } from './product-stock-projection';
import { lockInventoryStock } from '../inventory/inventory-stock-lock';
import {
  heldQuantities,
  productPosition,
} from '../inventory/product-position';

const PRODUCT_WORKSPACE_INCLUDE = {
  identifiers: {
    include: { company: true },
    orderBy: [{ isPrimary: 'desc' }, { identifierValue: 'asc' }],
  },
  supplierLinks: {
    include: { supplierCompany: true },
    orderBy: [{ preferredFlag: 'desc' }, { supplierProductCode: 'asc' }],
  },
} as const satisfies Prisma.CatalogProductInclude;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PRODUCT_LIST_SELECT = {
  id: true,
  internalCode: true,
  defaultName: true,
  manufacturerPartNumber: true,
  brandName: true,
  manufacturerName: true,
  categoryName: true,
  baseUomCode: true,
  lifecycleStatus: true,
  completenessScore: true,
  costPrice: true,
  costCurrencyCode: true,
  msrpPrice: true,
  msrpCurrencyCode: true,
  isActive: true,
  tracksSerial: true,
  tracksBatch: true,
  identifiers: {
    include: { company: true },
    orderBy: [{ isPrimary: 'desc' }, { identifierValue: 'asc' }],
  },
  _count: { select: { supplierLinks: true } },
} as const satisfies Prisma.CatalogProductSelect;

type CatalogProductWorkspaceRow = Prisma.CatalogProductGetPayload<{
  include: typeof PRODUCT_WORKSPACE_INCLUDE;
}>;

type CatalogProductListRow = Prisma.CatalogProductGetPayload<{
  select: typeof PRODUCT_LIST_SELECT;
}>;

export interface ProductPageQuery {
  query?: string;
  status?: string;
  sort?: string;
  limit: number;
  offset: number;
}

export interface ReviewedSupplierPriceCommand {
  productId: string;
  supplierCompanyId: string;
  target: { id: string; updatedAt: string; lastKnownPrice: string | null; currencyCode: string | null };
  price: string;
  currencyCode: string;
  reason: string;
}
const supplierLinkVersion = (row: unknown) => createHash('sha256').update(JSON.stringify(row)).digest('hex');

@Injectable()
export class ProductsService implements OnModuleInit {
  private products = cloneDefaultProducts();
  private cachedTenantId: string | null = null;

  constructor(
    private readonly prismaService: PrismaService,
    private readonly auditService: AuditService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async onModuleInit(): Promise<void> {
    const isConnected = await this.prismaService.connectIfConfigured();

    if (!isConnected) {
      return;
    }

    await this.seedIfNeeded();
  }

  private async ensureCache(): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;
    const tid = this.tenantContext.getTenantId();
    if (tid !== this.cachedTenantId) {
      this.products = await this.loadFromPrisma();
      this.cachedTenantId = tid;
    }
  }

  async listProducts(query?: string): Promise<ProductListItem[]> {
    if (this.prismaService.connectionEnabled) {
      return (
        await this.listProductPage({
          query,
          limit: 200,
          offset: 0,
        })
      ).items;
    }

    await this.ensureCache();
    const normalizedQuery = query?.trim().toLowerCase();

    return this.products
      .filter(({ product, supplierLinks }) => {
        if (!normalizedQuery) {
          return true;
        }

        return [
          product.internalCode,
          product.defaultName,
          product.manufacturerPartNumber ?? '',
          product.brand,
          product.manufacturer,
          product.category,
          ...product.identifiers.map((identifier) => identifier.value),
          ...supplierLinks.map((link) => link.supplierProductCode),
        ]
          .join(' ')
          .toLowerCase()
          .includes(normalizedQuery);
      })
      .map(({ product }) => product);
  }

  async listProductPage(
    input: ProductPageQuery,
  ): Promise<PagedResponse<ProductListItem>> {
    const limit = Math.min(Math.max(input.limit, 1), 200);
    const offset = Math.max(input.offset, 0);
    const normalizedQuery = input.query?.trim();

    if (!this.prismaService.connectionEnabled) {
      const filtered = (await this.listProducts(normalizedQuery)).filter(
        (product) =>
          input.status === 'active'
            ? product.isActive
            : input.status === 'inactive'
              ? !product.isActive
              : true,
      );
      const sorted = sortFallbackProducts(filtered, input.sort);
      return {
        items: sorted.slice(offset, offset + limit),
        total: sorted.length,
        limit,
        offset,
      };
    }

    const tenantId = this.tenantContext.getTenantId();
    const where: Prisma.CatalogProductWhereInput = {
      tenantId,
      ...(input.status === 'active'
        ? { isActive: true }
        : input.status === 'inactive'
          ? { isActive: false }
          : {}),
      ...(normalizedQuery
        ? {
            OR: [
              textContains('internalCode', normalizedQuery),
              textContains('defaultName', normalizedQuery),
              textContains('manufacturerPartNumber', normalizedQuery),
              textContains('brandName', normalizedQuery),
              textContains('manufacturerName', normalizedQuery),
              textContains('categoryName', normalizedQuery),
              {
                identifiers: {
                  some: {
                    identifierValue: {
                      contains: normalizedQuery,
                      mode: 'insensitive',
                    },
                  },
                },
              },
              {
                supplierLinks: {
                  some: {
                    supplierProductCode: {
                      contains: normalizedQuery,
                      mode: 'insensitive',
                    },
                  },
                },
              },
            ],
          }
        : {}),
    };

    const [total, rows] = await Promise.all([
      this.prismaService.catalogProduct.count({ where }),
      this.prismaService.catalogProduct.findMany({
        where,
        select: PRODUCT_LIST_SELECT,
        orderBy: productOrderBy(input.sort),
        skip: offset,
        take: limit,
      }),
    ]);

    return {
      items: rows.map((row) => this.toProductListItem(row)),
      total,
      limit,
      offset,
    };
  }

  /**
   * Bulk fuzzy match for paste-from-Excel (FEAT-080).
   *
   * Each query string is matched against internal code, MPN, default name,
   * brand, identifiers, and supplier-product-codes. Returns the best-scored
   * candidate per query plus the next two runner-ups so the UI can offer
   * "did you mean…" when the auto-pick is wrong.
   *
   * Scoring is intentionally simple — exact match on a code-shaped field
   * scores higher than a substring match in the name. We don't pull a full
   * tokeniser because the calling surface is bounded (user pasted ≤200 rows)
   * and the in-memory cache keeps everything O(N×M) tractable.
   */
  async matchBulk(queries: string[]): Promise<
    Array<{
      query: string;
      best: {
        id: string;
        internalCode: string;
        defaultName: string;
        score: number;
      } | null;
      runnersUp: Array<{
        id: string;
        internalCode: string;
        defaultName: string;
        score: number;
      }>;
    }>
  > {
    await this.ensureCache();
    const products = this.products;

    return queries.map((rawQuery) => {
      const query = rawQuery.trim();
      if (!query) {
        return { query: rawQuery, best: null, runnersUp: [] };
      }
      const normalised = query.toLowerCase();
      const scored = products
        .map(({ product, supplierLinks }) => {
          const score = scoreMatch(product, supplierLinks, query, normalised);
          return { product, score };
        })
        .filter((s) => s.score > 0)
        .sort((a, b) => b.score - a.score);

      const top = scored[0];
      const runnersUp = scored.slice(1, 3);
      return {
        query: rawQuery,
        best: top
          ? {
              id: top.product.id,
              internalCode: top.product.internalCode,
              defaultName: top.product.defaultName,
              score: top.score,
            }
          : null,
        runnersUp: runnersUp.map((s) => ({
          id: s.product.id,
          internalCode: s.product.internalCode,
          defaultName: s.product.defaultName,
          score: s.score,
        })),
      };
    });
  }

  async getProductWorkspace(productId: string, actor?: AuthUser): Promise<ProductWorkspace> {
    if (this.prismaService.connectionEnabled) {
      const product = await this.prismaService.catalogProduct.findFirst({
        where: {
          id: productId,
          tenantId: this.tenantContext.getTenantId(),
        },
        include: PRODUCT_WORKSPACE_INCLUDE,
      });
      if (!product) {
        throw new NotFoundException('Product not found');
      }
      const workspace = this.toProductWorkspace(product, actor);
      const {availability,openPurchaseOrders} = await productStockProjection(this.prismaService,product.tenantId,productId,actor);
      return {...workspace,availability,procurementContext:{...workspace.procurementContext, openPurchaseOrders}};
    }

    await this.ensureCache();
    const product = this.products.find(
      (entry) => entry.product.id === productId,
    );

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    const supplierLinks = actor && !canReadSupplierTiers(actor)
      ? product.supplierLinks.map(({ priceSchedule: _schedule, ...link }) => link) : product.supplierLinks;
    return {...product,supplierLinks,availability:unavailableStock(),procurementContext:{...product.procurementContext,openPurchaseOrders:null}};
  }

  async findProductsByBarcode(barcode: string): Promise<
    Array<{
      id: string;
      defaultName: string;
      matchedIdentifierType: string;
      matchedIdentifierValue: string;
    }>
  > {
    await this.ensureCache();
    const normalizedBarcode = barcode.trim().toUpperCase();

    if (!normalizedBarcode) {
      return [];
    }

    return this.products.flatMap((entry) =>
      entry.product.identifiers
        .filter(
          (identifier) =>
            identifier.type.toLowerCase().includes('barcode') &&
            identifier.value.trim().toUpperCase() === normalizedBarcode,
        )
        .map((identifier) => ({
          id: entry.product.id,
          defaultName: entry.product.defaultName,
          matchedIdentifierType: identifier.type,
          matchedIdentifierValue: identifier.value,
        })),
    );
  }

  async createProduct(
    input: unknown,
    actor: AuthUser,
  ): Promise<ProductWorkspace> {
    const workspace = this.buildProductWorkspace(
      randomUUID(),
      normalizeCreateProductInput(input),
    );
    await this.persistProduct(workspace);
    await this.publishCreatedProduct(workspace, actor);
    return workspace;
  }

  async createProductInTransaction(
    input: unknown,
    client: Prisma.TransactionClient,
  ): Promise<ProductWorkspace> {
    const workspace = this.buildProductWorkspace(
      randomUUID(),
      normalizeCreateProductInput(input),
    );
    await this.persistProduct(workspace, client);
    return workspace;
  }

  async publishCreatedProduct(
    workspace: ProductWorkspace,
    actor: AuthUser,
  ): Promise<void> {
    this.publishCommittedProduct(workspace);
    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'product.created',
      entityType: 'product',
      entityId: workspace.product.id,
      entityLabel: workspace.product.defaultName,
      detail: { internalCode: workspace.product.internalCode },
    });
  }

  /** Caller has already committed the native row and its durable audit. */
  publishCommittedProduct(workspace?: ProductWorkspace): void {
    if (!this.prismaService.connectionEnabled) {
      if (!workspace) return;
      if (
        !this.products.some(
          (entry) => entry.product.id === workspace.product.id,
        )
      ) {
        this.products.unshift(workspace);
      }
    } else {
      this.cachedTenantId = null;
    }
  }

  async updateProduct(
    productId: string,
    input: unknown,
    actor: AuthUser,
  ): Promise<ProductWorkspace> {
    const patch = normalizeUpdateProductInput(input);
    const existing = await this.getProductWorkspace(productId);
    if (Object.keys(patch).length === 0) return existing;
    const candidate = structuredClone(existing);
    Object.assign(candidate.product, patch);

    if (!this.prismaService.connectionEnabled && (
      candidate.product.tracksSerial !== existing.product.tracksSerial ||
      candidate.product.tracksBatch !== existing.product.tracksBatch
    )) {
      await this.assertTrackingMayChange(productId);
    }

    const auditInput = {
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'product.updated',
      entityType: 'product',
      entityId: productId,
      entityLabel: candidate.product.defaultName,
      detail: {
        internalCode: candidate.product.internalCode,
        isActive: candidate.product.isActive,
        tracksSerial: candidate.product.tracksSerial,
        tracksBatch: candidate.product.tracksBatch,
      },
    };

    if (this.prismaService.connectionEnabled) {
      // Never write workspace projections: they round prices and may be stale.
      const data: Prisma.CatalogProductUpdateManyMutationInput = {};
      if (patch.internalCode !== undefined) data.internalCode = patch.internalCode || null;
      if (patch.defaultName !== undefined) data.defaultName = patch.defaultName;
      if (patch.description !== undefined) data.description = patch.description;
      if (patch.brand !== undefined) data.brandName = patch.brand;
      if (patch.manufacturer !== undefined) data.manufacturerName = patch.manufacturer;
      if (patch.category !== undefined) data.categoryName = patch.category;
      if (patch.baseUom !== undefined) data.baseUomCode = patch.baseUom;
      if (patch.isActive !== undefined) data.isActive = patch.isActive;
      if (patch.tracksSerial !== undefined) data.tracksSerial = patch.tracksSerial;
      if (patch.tracksBatch !== undefined) data.tracksBatch = patch.tracksBatch;
      const tenantId = this.tenantContext.getTenantId();
      const event = await this.prismaService.$transaction(async (tx) => {
        if (patch.baseUom !== undefined || patch.tracksSerial !== undefined || patch.tracksBatch !== undefined) {
          await lockInventoryStock(tx, tenantId, [{ productId }]);
          const current = await tx.catalogProduct.findFirst({ where: { id: productId, tenantId } });
          if (!current) throw new NotFoundException('Product not found');
          const unitChanged = patch.baseUom !== undefined && patch.baseUom !== current.baseUomCode;
          const trackingChanged = (patch.tracksSerial !== undefined && patch.tracksSerial !== current.tracksSerial) ||
            (patch.tracksBatch !== undefined && patch.tracksBatch !== current.tracksBatch);
          if (unitChanged || trackingChanged) await this.assertTrackingMayChange(productId, tx, unitChanged);
        }
        const updated = await tx.catalogProduct.updateMany({
          where: { id: productId, tenantId }, data,
        });
        if (updated.count !== 1) throw new NotFoundException('Product not found');
        return this.auditService.recordEventDurably(auditInput, randomUUID(), tx);
      });
      this.cachedTenantId = null;
      this.auditService.rememberEvent(event);
      return this.getProductWorkspace(productId);
    }

    await this.auditService.recordEvent(auditInput);
    this.products = this.products.map((entry) => entry.product.id === productId ? candidate : entry);
    return candidate;
  }

  /**
   * Tracking may only be switched while the product holds nothing (FEAT-041).
   *
   * Turning it on under stock that has no serial or batch would create stock
   * that can never be attributed to either — every unit already on the shelf
   * would be an exception the moment the flag flips. Turning it off under
   * tracked stock throws the attribution away and leaves a ledger that
   * contradicts itself, because the movements below still name units the
   * product no longer claims to have.
   *
   * There is deliberately no back-fill offered. A unit received before this
   * feature has no batch, and writing one in would be an invented record in an
   * append-only ledger the accounts are derived from.
   *
   * Quarantined and in-transit quantities count as stock. They are untracked
   * units too, and letting them through would leave exactly the hole this
   * guard exists to close.
   */
  private async assertTrackingMayChange(productId: string, tx?: Prisma.TransactionClient, unitChanged = false): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;

    const position = await productPosition(
      tx ?? this.prismaService,
      this.tenantContext.getTenantId(),
      productId,
    );
    const held = heldQuantities(position);
    const allocations = await (tx ?? this.prismaService).logInventoryAllocation.findMany({
      where: { tenantId: this.tenantContext.getTenantId(), productId },
    });
    const allocated = allocations.reduce((sum, row) => sum.add(Prisma.Decimal.max(0, row.quantity.sub(row.releasedQty).sub(row.dispatchedQty))), new Prisma.Decimal(0));
    if (allocated.gt(0)) held.push({ bucket: 'reserved', quantity: allocated.toString() });
    if (held.length === 0) return;

    throw new ConflictException({
      code: unitChanged ? 'PRODUCT_UNIT_LOCKED_BY_STOCK' : 'PRODUCT_TRACKING_LOCKED_BY_STOCK',
      message:
        'Unit, serial and batch tracking can only be changed while the product holds no stock or allocations. ' +
        `In the way: ${held.map((entry) => `${entry.bucket} ${entry.quantity}`).join(', ')}.`,
      held,
    });
  }

  async createSupplierLink(
    productId: string,
    input: UpsertSupplierProductLinkRequest,
    actor: AuthUser,
  ): Promise<{ supplierLink: ProductWorkspace['supplierLinks'][number] }> {
    if (input.priceSchedule != null && !canReadSupplierTiers(actor)) throw new ForbiddenException('Supplier price schedule permissions are required');
    if (this.prismaService.connectionEnabled)
      return this.writeSupplierLinkDurably(productId, null, input, actor);
    const product = await this.getProductWorkspace(productId);
    const link = await this.buildSupplierLink(input);

    if (
      product.supplierLinks.some(
        (entry) => entry.supplierCompanyId === link.supplierCompanyId,
      )
    ) {
      throw new BadRequestException(
        'Supplier link already exists for this company',
      );
    }

    if (link.preferred) {
      product.supplierLinks.forEach((entry) => {
        entry.preferred = false;
      });
    }

    product.supplierLinks.unshift(link);
    product.product.supplierLinksCount = product.supplierLinks.length;


    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'supplier_link.created',
      entityType: 'supplier_product_link',
      entityId: product.product.id,
      entityLabel: link.supplierCompanyName,
      detail: {
        productId,
        productName: product.product.defaultName,
        supplierCompanyId: link.supplierCompanyId,
      },
    });

    return { supplierLink: link };
  }

  async updateSupplierLink(
    productId: string,
    supplierCompanyId: string,
    input: UpsertSupplierProductLinkRequest,
    actor: AuthUser,
  ): Promise<{ supplierLink: ProductWorkspace['supplierLinks'][number] }> {
    if (input.priceSchedule != null && !canReadSupplierTiers(actor)) throw new ForbiddenException('Supplier price schedule permissions are required');
    if (this.prismaService.connectionEnabled)
      return this.writeSupplierLinkDurably(productId, supplierCompanyId, input, actor);
    const product = await this.getProductWorkspace(productId);
    const existing = product.supplierLinks.find(
      (entry) => entry.supplierCompanyId === supplierCompanyId,
    );

    if (!existing) {
      throw new NotFoundException('Supplier link not found');
    }

    const updated = await this.buildSupplierLink(input);
    if (existing.priceSchedule && updated.priceSchedule === null && !canReadSupplierTiers(actor)) throw new ForbiddenException('Supplier price schedule permissions are required');
    if (existing.priceSchedule && updated.priceSchedule === undefined && (existing.lastKnownPrice !== updated.lastKnownPrice || existing.supplierCompanyId !== updated.supplierCompanyId))
      throw new ConflictException('Explicitly replace or clear the current supplier price schedule');

    if (
      updated.supplierCompanyId !== supplierCompanyId &&
      product.supplierLinks.some(
        (entry) => entry.supplierCompanyId === updated.supplierCompanyId,
      )
    ) {
      throw new BadRequestException(
        'Supplier link already exists for this company',
      );
    }

    const start = updated.effectiveFrom === undefined ? existing.effectiveFrom : updated.effectiveFrom;
    const end = updated.effectiveUntil === undefined ? existing.effectiveUntil : updated.effectiveUntil;
    if (start && end && start > end) throw new BadRequestException('Supplier price validity ends before it starts');
    existing.effectiveFrom = start;
    existing.effectiveUntil = end;
    if (updated.preferred) {
      product.supplierLinks.forEach((entry) => {
        entry.preferred = entry.supplierCompanyId === supplierCompanyId;
      });
    }

    existing.supplierCompanyId = updated.supplierCompanyId;
    existing.supplierCompanyName = updated.supplierCompanyName;
    existing.supplierProductCode = updated.supplierProductCode;
    existing.moq = updated.moq;
    existing.qtyMultiple = updated.qtyMultiple;
    existing.leadTimeDays = updated.leadTimeDays;
    existing.preferred = updated.preferred;
    existing.lastKnownPrice = updated.lastKnownPrice;
    if (updated.priceSchedule !== undefined) existing.priceSchedule = updated.priceSchedule;


    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'supplier_link.updated',
      entityType: 'supplier_product_link',
      entityId: product.product.id,
      entityLabel: existing.supplierCompanyName,
      detail: {
        productId,
        productName: product.product.defaultName,
        supplierCompanyId: existing.supplierCompanyId,
      },
    });

    return { supplierLink: existing };
  }

  private async lockSupplierLinks(tx: Prisma.TransactionClient, tenantId: string, productId: string, supplierIds: string[]) {
    // Same parent order as reviewed Inbox actions. No native lock precedes an Inbox fence.
    for (const id of [...new Set(supplierIds)].sort()) {
      await tx.$queryRaw`SELECT id FROM crm_companies WHERE "tenantId"=${tenantId} AND id=${id}::uuid FOR UPDATE`;
      if (!await tx.crmCompany.findFirst({ where: { tenantId, id, isActive: true, roles: { some: { roleType: 'supplier' } } } }))
        throw new NotFoundException('Active supplier not found');
    }
    await tx.$queryRaw`SELECT id FROM catalog_products WHERE "tenantId"=${tenantId} AND id=${productId}::uuid FOR SHARE`;
    if (!await tx.catalogProduct.findFirst({ where: { tenantId, id: productId, isActive: true } }))
      throw new NotFoundException('Active product not found');
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'supplier-links:' + tenantId + ':' + productId},0))`;
  }

  async prepareReviewedSupplierPriceInTransaction(command: ReviewedSupplierPriceCommand, actor: AuthUser, tx: Prisma.TransactionClient) {
    await this.lockSupplierLinks(tx, actor.tenantId, command.productId, [command.supplierCompanyId]);
    await tx.$queryRaw`SELECT id FROM catalog_supplier_product_links WHERE id=${command.target.id}::uuid AND "productId"=${command.productId}::uuid FOR UPDATE`;
    const link = await tx.catalogSupplierProductLink.findFirst({ where: { id: command.target.id,
      productId: command.productId, supplierCompanyId: command.supplierCompanyId,
      product: { tenantId: actor.tenantId }, supplierCompany: { tenantId: actor.tenantId } } });
    if (!link) throw new NotFoundException('Supplier product link not found');
    const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
    if (link.priceSchedule != null) throw new ConflictException('Use a complete price schedule when replacing tiered supplier terms');
    if (!clock || (link.effectiveFrom && link.effectiveFrom > clock.now) || (link.effectiveUntil && link.effectiveUntil <= clock.now))
      throw new ConflictException('Supplier product link is not effective');
    if (link.updatedAt.toISOString() !== command.target.updatedAt ||
      (link.lastKnownPrice?.toString() ?? null) !== (command.target.lastKnownPrice === null ? null : new Prisma.Decimal(command.target.lastKnownPrice).toString()) ||
      link.lastPriceCurrencyCode !== command.target.currencyCode)
      throw new ConflictException('Supplier product link changed');
    if (!/^\d{1,12}(\.\d{1,6})?$/.test(command.price) || new Prisma.Decimal(command.price).isNegative() ||
      !command.reason.trim() || !await tx.refCurrency.findUnique({ where: { code: command.currencyCode } }))
      throw new BadRequestException('Exact supplier price, currency and reason required');
    return { target: command.target, version: supplierLinkVersion(link),
      before: { price: link.lastKnownPrice?.toString() ?? null, currencyCode: link.lastPriceCurrencyCode },
      after: { price: new Prisma.Decimal(command.price).toString(), currencyCode: command.currencyCode } };
  }

  async applyReviewedSupplierPriceInTransaction(command: ReviewedSupplierPriceCommand,
    expected: Awaited<ReturnType<ProductsService['prepareReviewedSupplierPriceInTransaction']>>,
    actor: AuthUser, tx: Prisma.TransactionClient, source: Record<string, unknown>) {
    const current = await this.prepareReviewedSupplierPriceInTransaction(command, actor, tx);
    if (stableStringify(current) !== stableStringify(expected)) throw new ConflictException('Supplier price preview changed');
    const after = await tx.catalogSupplierProductLink.update({ where: { id: command.target.id },
      data: { lastKnownPrice: new Prisma.Decimal(command.price), lastPriceCurrencyCode: command.currencyCode } });
    const event = await this.auditService.recordEventDurably({ actorUserId: actor.id, actorLogin: actor.login,
      action: 'supplier_link.price_updated', entityType: 'supplier_product_link', entityId: after.id,
      detail: { ...source, productId: command.productId, supplierCompanyId: command.supplierCompanyId,
        reason: command.reason, before: current.before, after: current.after } }, randomUUID(), tx);
    const product = await tx.catalogProduct.findFirstOrThrow({ where: { tenantId: actor.tenantId, id: command.productId }, include: PRODUCT_WORKSPACE_INCLUDE });
    return { workspace: this.toProductWorkspace(product), event, linkId: after.id,
      beforeVersion: current.version, afterVersion: supplierLinkVersion(after), before: current.before, after: current.after };
  }

  private async writeSupplierLinkDurably(productId: string, oldSupplierId: string | null,
    input: UpsertSupplierProductLinkRequest, actor: AuthUser) {
    const tenantId = this.tenantContext.getTenantId();
    const normalized = await this.buildSupplierLink(input);
    // Observe before waiting. A concurrent reviewed price cannot be overwritten by this stale editor.
    const observed = oldSupplierId ? await this.prismaService.catalogSupplierProductLink.findFirst({ where: {
      productId, supplierCompanyId: oldSupplierId, product: { tenantId }, supplierCompany: { tenantId } } }) : null;
    if (oldSupplierId && !observed) throw new NotFoundException('Supplier link not found');
    const match = /^(?:([A-Z]{3})\s+)?(\d{1,12}(?:\.\d{1,6})?)$/.exec(normalized.lastKnownPrice);
    if (normalized.lastKnownPrice && !match?.[2]) throw new BadRequestException('Supplier price must be an exact decimal with optional currency');
    const amount = match?.[2] ?? null;
    const currencyCode = match?.[1] ?? null;
    const committed = await this.prismaService.$transaction(async tx => {
      await this.lockSupplierLinks(tx, tenantId, productId, [normalized.supplierCompanyId, ...(oldSupplierId ? [oldSupplierId] : [])]);
      const links = await tx.catalogSupplierProductLink.findMany({ where: { productId, product: { tenantId } } });
      const current = observed ? links.find(link => link.id === observed.id) : null;
      if (observed && (!current || supplierLinkVersion(current) !== supplierLinkVersion(observed)))
        throw new ConflictException('Supplier link changed; reload before editing');
      if (links.some(link => link.supplierCompanyId === normalized.supplierCompanyId && link.id !== current?.id))
        throw new BadRequestException('Supplier link already exists for this company');
      if (currencyCode && !await tx.refCurrency.findUnique({ where: { code: currencyCode } })) throw new BadRequestException('Unknown currency');
      if (normalized.preferred) await tx.catalogSupplierProductLink.updateMany({ where: { productId, preferredFlag: true,
        ...(current ? { id: { not: current.id } } : {}) }, data: { preferredFlag: false } });
      if (current?.priceSchedule != null && normalized.priceSchedule === null && !canReadSupplierTiers(actor)) throw new ForbiddenException('Supplier price schedule permissions are required');
      if (current?.priceSchedule != null && normalized.priceSchedule === undefined &&
        (normalized.supplierCompanyId !== current.supplierCompanyId || currencyCode !== current.lastPriceCurrencyCode || amount == null || !current.lastKnownPrice?.eq(amount))) {
        throw new ConflictException('Explicitly replace or clear the current supplier price schedule');
      }
      const start = normalized.effectiveFrom === undefined ? current?.effectiveFrom : normalized.effectiveFrom && new Date(normalized.effectiveFrom);
      const end = normalized.effectiveUntil === undefined ? current?.effectiveUntil : normalized.effectiveUntil && new Date(normalized.effectiveUntil);
      if (start && end && start > end) throw new BadRequestException('Supplier price validity ends before it starts');
      const data = { ...(normalized.effectiveFrom !== undefined && { effectiveFrom: start || null }),
        ...(normalized.effectiveUntil !== undefined && { effectiveUntil: end || null }), ...(normalized.priceSchedule === undefined ? {} : { priceSchedule: normalized.priceSchedule ?? Prisma.DbNull }), supplierCompanyId: normalized.supplierCompanyId, supplierProductCode: normalized.supplierProductCode || null,
        moq: normalized.moq, qtyMultiple: normalized.qtyMultiple, leadTimeDays: normalized.leadTimeDays,
        preferredFlag: normalized.preferred, lastKnownPrice: amount === null ? null : new Prisma.Decimal(amount), lastPriceCurrencyCode: currencyCode };
      const link = current ? await tx.catalogSupplierProductLink.update({ where: { id: current.id }, data })
        : await tx.catalogSupplierProductLink.create({ data: { ...data, productId } });
      const event = await this.auditService.recordEventDurably({ actorUserId: actor.id, actorLogin: actor.login,
        action: oldSupplierId ? 'supplier_link.updated' : 'supplier_link.created', entityType: 'supplier_product_link',
        entityId: productId, entityLabel: normalized.supplierCompanyName,
        detail: { productId, supplierCompanyId: link.supplierCompanyId } }, randomUUID(), tx);
      return { event };
    });
    this.publishCommittedProduct();
    this.auditService.rememberEvent(committed.event);
    return { supplierLink: normalized };
  }

  async seedIfNeeded(force = false): Promise<void> {
    const tenantId = this.tenantContext.getTenantId();
    const existingCount = await this.prismaService.catalogProduct.count({
      where: { tenantId },
    });

    if (
      !force &&
      process.env.DATABASE_BASELINE_SEED !== 'force' &&
      (existingCount > 0 || process.env.DATABASE_BASELINE_SEED === 'false')
    ) {
      return;
    }

    const seedIds = DEFAULT_PRODUCTS.map((entry) => entry.product.id);
    const existingSeedRows = await this.prismaService.catalogProduct.findMany({
      where: { id: { in: seedIds } },
      select: { id: true, tenantId: true },
    });
    const foreignSeedRows = existingSeedRows.filter(
      (row) => row.tenantId !== tenantId,
    );
    if (foreignSeedRows.length > 0) {
      const conflicts = foreignSeedRows
        .map((row) => `${row.id} (${row.tenantId})`)
        .join(', ');
      throw new Error(
        `Baseline product seed refused: fixed seed IDs are owned by another tenant: ${conflicts}`,
      );
    }

    for (const entry of DEFAULT_PRODUCTS) {
      await this.prismaService.catalogProduct.upsert({
        where: { id: entry.product.id },
        update: {
          internalCode: entry.product.internalCode,
          defaultName: entry.product.defaultName,
          description: entry.product.description,
          brandName: entry.product.brand,
          manufacturerName: entry.product.manufacturer,
          categoryName: entry.product.category,
          baseUomCode: entry.product.baseUom,
          packagingJson: entry.product.packaging as Prisma.InputJsonValue,
          availabilityJson: entry.availability as Prisma.InputJsonValue,
          procurementContextJson:
            entry.procurementContext as Prisma.InputJsonValue,
          isActive: entry.product.isActive,
        },
        create: {
          id: entry.product.id,
          tenantId,
          internalCode: entry.product.internalCode,
          defaultName: entry.product.defaultName,
          description: entry.product.description,
          brandName: entry.product.brand,
          manufacturerName: entry.product.manufacturer,
          categoryName: entry.product.category,
          baseUomCode: entry.product.baseUom,
          packagingJson: entry.product.packaging as Prisma.InputJsonValue,
          availabilityJson: entry.availability as Prisma.InputJsonValue,
          procurementContextJson:
            entry.procurementContext as Prisma.InputJsonValue,
          isActive: entry.product.isActive,
          identifiers: {
            create: entry.product.identifiers.map((identifier) => ({
              identifierType: identifier.type,
              identifierValue: identifier.value,
              companyId:
                DEFAULT_COMPANIES.find(
                  (company: (typeof DEFAULT_COMPANIES)[number]) =>
                    company.company.displayName === identifier.companyScope,
                )?.company.id ?? null,
              isPrimary: identifier.isPrimary,
            })),
          },
          supplierLinks: {
            create: entry.supplierLinks.map((link) => ({
              supplierCompanyId: link.supplierCompanyId,
              supplierProductCode: link.supplierProductCode,
              moq: link.moq,
              qtyMultiple: link.qtyMultiple,
              leadTimeDays: link.leadTimeDays,
              preferredFlag: link.preferred,
              lastKnownPrice: Number.parseFloat(
                link.lastKnownPrice.replace(/[A-Z\s,]/g, ''),
              ),
              lastPriceCurrencyCode: link.lastKnownPrice.split(' ')[0] ?? null,
            })),
          },
        },
      });
    }
  }

  async clearSeedData(): Promise<void> {
    const ids = DEFAULT_PRODUCTS.map((e) => e.product.id);
    await this.prismaService.catalogProduct.deleteMany({
      where: {
        id: { in: ids },
        tenantId: this.tenantContext.getTenantId(),
      },
    });
    this.products = [];
    this.cachedTenantId = null;
  }

  private async loadFromPrisma(): Promise<ProductWorkspace[]> {
    const products = await this.prismaService.catalogProduct.findMany({
      where: { tenantId: this.tenantContext.getTenantId() },
      include: PRODUCT_WORKSPACE_INCLUDE,
      orderBy: { defaultName: 'asc' },
    });

    return products.map((product) => this.toProductWorkspace(product));
  }

  private toProductListItem(product: CatalogProductListRow): ProductListItem {
    return {
      id: product.id,
      internalCode: product.internalCode ?? '',
      defaultName: product.defaultName,
      manufacturerPartNumber: product.manufacturerPartNumber ?? null,
      brand: product.brandName ?? '',
      manufacturer: product.manufacturerName ?? '',
      category: product.categoryName ?? '',
      baseUom: product.baseUomCode,
      lifecycleStatus: (product.lifecycleStatus ??
        'active') as ProductListItem['lifecycleStatus'],
      completenessScore: product.completenessScore ?? 0,
      costPrice:
        product.costPrice != null ? product.costPrice.toFixed(2) : null,
      costCurrencyCode: product.costCurrencyCode ?? null,
      msrpPrice:
        product.msrpPrice != null ? product.msrpPrice.toFixed(2) : null,
      msrpCurrencyCode: product.msrpCurrencyCode ?? null,
      isActive: product.isActive,
      tracksSerial: product.tracksSerial,
      tracksBatch: product.tracksBatch,
      identifiers: product.identifiers.map((identifier) => ({
        type: identifier.identifierType,
        value: identifier.identifierValue,
        isPrimary: identifier.isPrimary,
        companyScope: identifier.company?.displayName,
      })),
      supplierLinksCount: product._count.supplierLinks,
    };
  }

  private toProductWorkspace(
    product: CatalogProductWorkspaceRow,
    actor?: AuthUser,
  ): ProductWorkspace {
    return {
      product: {
        id: product.id,
        internalCode: product.internalCode ?? '',
        defaultName: product.defaultName,
        manufacturerPartNumber: product.manufacturerPartNumber ?? null,
        brand: product.brandName ?? '',
        manufacturer: product.manufacturerName ?? '',
        category: product.categoryName ?? '',
        baseUom: product.baseUomCode,
        lifecycleStatus: (product.lifecycleStatus ??
          'active') as ProductListItem['lifecycleStatus'],
        completenessScore: product.completenessScore ?? 0,
        costPrice:
          product.costPrice != null ? product.costPrice.toFixed(2) : null,
        costCurrencyCode: product.costCurrencyCode ?? null,
        msrpPrice:
          product.msrpPrice != null ? product.msrpPrice.toFixed(2) : null,
        msrpCurrencyCode: product.msrpCurrencyCode ?? null,
        isActive: product.isActive,
        tracksSerial: product.tracksSerial,
        tracksBatch: product.tracksBatch,
        identifiers: product.identifiers.map((identifier) => ({
          type: identifier.identifierType,
          value: identifier.identifierValue,
          isPrimary: identifier.isPrimary,
          companyScope: identifier.company?.displayName,
        })),
        supplierLinksCount: product.supplierLinks.length,
        description: product.description ?? '',
        packaging:
          (product.packagingJson as
            | ProductWorkspace['product']['packaging']
            | null) ?? [],
      },
      supplierLinks: product.supplierLinks.map((link) => ({
        effectiveFrom: link.effectiveFrom?.toISOString() ?? null, effectiveUntil: link.effectiveUntil?.toISOString() ?? null,
        ...(actor && canReadSupplierTiers(actor) && actor.tenantId === product.tenantId &&
          link.supplierCompany.tenantId === actor.tenantId && isCompanyVisibleTo(link.supplierCompany, actor) && link.priceSchedule != null ? { priceSchedule: readSupplierPriceSchedule(link.priceSchedule) } : {}),
        ...(actor && actor.tenantId === product.tenantId &&
          ['products.read', 'companies.read', 'pricing.cost.read', 'pricing.supplier_terms.read']
            .every(permission => actor.permissions.includes(permission as typeof actor.permissions[number])) &&
          link.supplierCompany.tenantId === actor.tenantId && isCompanyVisibleTo(link.supplierCompany, actor)
          ? { reviewedPriceTarget: { id: link.id, updatedAt: link.updatedAt.toISOString(),
            lastKnownPrice: link.lastKnownPrice?.toString() ?? null, currencyCode: link.lastPriceCurrencyCode } }
          : {}),
        supplierCompanyId: link.supplierCompanyId,
        supplierCompanyName: link.supplierCompany.displayName,
        supplierProductCode: link.supplierProductCode ?? '',
        moq: Number(link.moq ?? 0),
        qtyMultiple: Number(link.qtyMultiple ?? 0),
        leadTimeDays: link.leadTimeDays ?? 0,
        preferred: link.preferredFlag,
        lastKnownPrice: link.lastKnownPrice
          ? `${link.lastPriceCurrencyCode ?? ''} ${link.lastKnownPrice.toString()}`.trim()
          : '',
      })),
      availability: unavailableStock(),
      procurementContext: {
        activeRfqs: 0,
        pendingSupplierOffers: 0,
        ...(product.procurementContextJson as Partial<ProductWorkspace['procurementContext']> | null),
        openPurchaseOrders: null,
      },
    };
  }

  private buildProductWorkspace(
    productId: string,
    input: UpsertProductRequest,
  ): ProductWorkspace {
    const defaultName = input.defaultName.trim();
    const baseUom = input.baseUom.trim().toLowerCase();

    if (!defaultName || !baseUom) {
      throw new BadRequestException('Default name and base UOM are required');
    }

    const product = {
      id: productId,
      internalCode: input.internalCode.trim().toUpperCase(),
      defaultName,
      manufacturerPartNumber:
        ((input as unknown as Record<string, unknown>)
          .manufacturerPartNumber as string | null) ?? null,
      brand: input.brand.trim(),
      manufacturer: input.manufacturer.trim(),
      category: input.category.trim(),
      baseUom,
      lifecycleStatus: 'candidate' as const,
      completenessScore: 0,
      costPrice: null as string | null,
      costCurrencyCode: null as string | null,
      msrpPrice: null as string | null,
      msrpCurrencyCode: null as string | null,
      isActive: input.isActive,
      tracksSerial: input.tracksSerial ?? false,
      tracksBatch: input.tracksBatch ?? false,
      identifiers: [],
      supplierLinksCount: 0,
      description: input.description?.trim() ?? '',
      packaging: [],
    };
    product.completenessScore = this.calculateCompleteness(product);

    return {
      product,
      supplierLinks: [],
      availability: {
        onHand: 0,
        reserved: 0,
        available: 0,
      },
      procurementContext: {
        activeRfqs: 0,
        openPurchaseOrders: 0,
        pendingSupplierOffers: 0,
      },
    };
  }

  private calculateCompleteness(
    product: ProductListItem & { description?: string },
  ): number {
    let score = 0;
    const total = 10;
    if (product.defaultName) score++;
    if (product.internalCode) score++;
    if (product.manufacturerPartNumber) score++;
    if (product.brand) score++;
    if (product.manufacturer) score++;
    if (product.category) score++;
    if (product.baseUom) score++;
    if (product.description) score++;
    if (product.costPrice) score++;
    if (product.msrpPrice) score++;
    return Math.round((score / total) * 100);
  }

  private async persistProduct(
    product: ProductWorkspace,
    client: Prisma.TransactionClient | PrismaService = this.prismaService,
  ): Promise<void> {
    if (!this.prismaService.connectionEnabled) {
      return;
    }

    await client.catalogProduct.upsert({
      where: { id: product.product.id },
      update: {
        internalCode: product.product.internalCode || null,
        defaultName: product.product.defaultName,
        manufacturerPartNumber: product.product.manufacturerPartNumber || null,
        description: product.product.description,
        brandName: product.product.brand,
        manufacturerName: product.product.manufacturer,
        categoryName: product.product.category,
        baseUomCode: product.product.baseUom,
        costPrice: product.product.costPrice
          ? parseFloat(product.product.costPrice)
          : null,
        costCurrencyCode: product.product.costCurrencyCode || null,
        msrpPrice: product.product.msrpPrice
          ? parseFloat(product.product.msrpPrice)
          : null,
        msrpCurrencyCode: product.product.msrpCurrencyCode || null,
        lifecycleStatus: product.product.lifecycleStatus,
        completenessScore: product.product.completenessScore,
        packagingJson: product.product.packaging as Prisma.InputJsonValue,
        availabilityJson: product.availability as Prisma.InputJsonValue,
        procurementContextJson:
          product.procurementContext as Prisma.InputJsonValue,
        isActive: product.product.isActive,
        tracksSerial: product.product.tracksSerial,
        tracksBatch: product.product.tracksBatch,
      },
      create: {
        id: product.product.id,
        tenantId: this.tenantContext.getTenantId(),
        internalCode: product.product.internalCode || null,
        defaultName: product.product.defaultName,
        manufacturerPartNumber: product.product.manufacturerPartNumber || null,
        description: product.product.description,
        brandName: product.product.brand,
        manufacturerName: product.product.manufacturer,
        categoryName: product.product.category,
        baseUomCode: product.product.baseUom,
        costPrice: product.product.costPrice
          ? parseFloat(product.product.costPrice)
          : null,
        costCurrencyCode: product.product.costCurrencyCode || null,
        msrpPrice: product.product.msrpPrice
          ? parseFloat(product.product.msrpPrice)
          : null,
        msrpCurrencyCode: product.product.msrpCurrencyCode || null,
        lifecycleStatus: product.product.lifecycleStatus,
        completenessScore: product.product.completenessScore,
        packagingJson: product.product.packaging as Prisma.InputJsonValue,
        availabilityJson: product.availability as Prisma.InputJsonValue,
        procurementContextJson:
          product.procurementContext as Prisma.InputJsonValue,
        isActive: product.product.isActive,
        tracksSerial: product.product.tracksSerial,
        tracksBatch: product.product.tracksBatch,
      },
    });
  }

  private async buildSupplierLink(
    input: UpsertSupplierProductLinkRequest,
  ): Promise<ProductWorkspace['supplierLinks'][number]> {
    const supplierCompanyId = input.supplierCompanyId.trim();
    if (!UUID_PATTERN.test(supplierCompanyId)) {
      throw new BadRequestException('Supplier company id must be a valid UUID');
    }
    const supplierCompany = this.prismaService.connectionEnabled
      ? await this.prismaService.crmCompany.findFirst({
          where: {
            id: supplierCompanyId,
            tenantId: this.tenantContext.getTenantId(),
            isActive: true,
            roles: { some: { roleType: 'supplier' } },
          },
          select: { id: true, displayName: true },
        })
      : DEFAULT_COMPANIES.find(
          (company) => company.company.id === supplierCompanyId,
        )?.company;

    if (!supplierCompany) {
      throw new BadRequestException(
        'Active supplier company not found in the current organization',
      );
    }

    const validity = (value: string | null | undefined, until: boolean) => {
      if (value == null) return value;
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new BadRequestException('Supplier price validity requires an ISO calendar date');
      const day = new Date(value + (until ? 'T23:59:59.999Z' : 'T00:00:00.000Z'));
      if (!Number.isFinite(day.getTime()) || !day.toISOString().startsWith(value)) throw new BadRequestException('Invalid supplier price validity date');
      return day.toISOString();
    };
    const effectiveFrom = validity(input.effectiveFrom, false);
    const effectiveUntil = validity(input.effectiveUntil, true);
    if (effectiveFrom && effectiveUntil && effectiveFrom > effectiveUntil) throw new BadRequestException('Supplier price validity ends before it starts');
    const schedule = input.priceSchedule == null ? input.priceSchedule : readSupplierPriceSchedule(input.priceSchedule);
    if (schedule) {
      const firstPrice = /^([A-Z]{3})\s+(\d{1,12}(?:\.\d{1,6})?)$/.exec(input.lastKnownPrice.trim());
      if (!firstPrice || !new Prisma.Decimal(firstPrice[2]!).eq(schedule.tiers[0]!.unitPrice)) {
        throw new BadRequestException('Enter the currency and first tier unit price as the supplier price');
      }
    }
    return {
      effectiveFrom, effectiveUntil,
      ...(schedule === undefined ? {} : { priceSchedule: schedule }),
      supplierCompanyId,
      supplierCompanyName: supplierCompany.displayName,
      supplierProductCode: input.supplierProductCode.trim(),
      moq: input.moq,
      qtyMultiple: input.qtyMultiple,
      leadTimeDays: input.leadTimeDays,
      preferred: input.preferred,
      lastKnownPrice: input.lastKnownPrice.trim(),
    };
  }


}

type ProductTextSearchField =
  | 'internalCode'
  | 'defaultName'
  | 'manufacturerPartNumber'
  | 'brandName'
  | 'manufacturerName'
  | 'categoryName';

function textContains(
  field: ProductTextSearchField,
  value: string,
): Prisma.CatalogProductWhereInput {
  return {
    [field]: { contains: value, mode: 'insensitive' },
  } as Prisma.CatalogProductWhereInput;
}

function productOrderBy(
  sort?: string,
): Prisma.CatalogProductOrderByWithRelationInput[] {
  const [field, rawDirection] = sort?.split(':') ?? [];
  const direction: Prisma.SortOrder =
    rawDirection === 'desc' ? 'desc' : 'asc';
  const primary: Prisma.CatalogProductOrderByWithRelationInput | null = (() => {
    switch (field) {
      case 'name':
      case 'defaultName':
        return { defaultName: direction };
      case 'lifecycle':
        return { lifecycleStatus: direction };
      case 'active':
        return { isActive: direction };
      case 'code':
      case 'internalCode':
        return { internalCode: direction };
      case 'brand':
        return { brandName: direction };
      case 'category':
        return { categoryName: direction };
      case 'suppliers':
        return { supplierLinks: { _count: direction } };
      default:
        return null;
    }
  })();

  return primary
    ? [primary, { id: 'asc' }]
    : [{ defaultName: 'asc' }, { id: 'asc' }];
}

function sortFallbackProducts(
  products: ProductListItem[],
  sort?: string,
): ProductListItem[] {
  const [field, rawDirection] = sort?.split(':') ?? [];
  const direction = rawDirection === 'desc' ? -1 : 1;
  const value = (product: ProductListItem): string | number => {
    switch (field) {
      case 'lifecycle':
        return product.lifecycleStatus;
      case 'active':
        return product.isActive ? 1 : 0;
      case 'code':
      case 'internalCode':
        return product.internalCode;
      case 'brand':
        return product.brand;
      case 'category':
        return product.category;
      case 'suppliers':
        return product.supplierLinksCount;
      case 'name':
      case 'defaultName':
      default:
        return product.defaultName;
    }
  };

  return [...products].sort((left, right) => {
    const leftValue = value(left);
    const rightValue = value(right);
    const comparison =
      typeof leftValue === 'number' && typeof rightValue === 'number'
        ? leftValue - rightValue
        : String(leftValue).localeCompare(String(rightValue));
    return comparison === 0
      ? left.id.localeCompare(right.id)
      : comparison * direction;
  });
}

/**
 * Lightweight string-similarity score for matchBulk (FEAT-080).
 *
 * 100 — exact match on internalCode / MPN / supplier-product-code (case-insensitive)
 *  90 — exact match on a product identifier value (EAN, UPC, etc.)
 *  70 — query is a prefix of internalCode / MPN
 *  60 — query is a prefix of defaultName
 *  40 — query appears as a substring of defaultName
 *  20 — query appears in brand / category / manufacturer
 *
 * Scores stack with `max()` semantics — the highest-tier hit wins, no
 * additive double-counting that would unfairly boost a long generic name.
 */
function scoreMatch(
  product: ProductListItem,
  supplierLinks: Array<{ supplierProductCode: string }>,
  rawQuery: string,
  normalised: string,
): number {
  const code = product.internalCode.toLowerCase();
  const mpn = (product.manufacturerPartNumber ?? '').toLowerCase();
  const name = product.defaultName.toLowerCase();
  const brand = product.brand.toLowerCase();
  const manufacturer = product.manufacturer.toLowerCase();
  const category = product.category.toLowerCase();

  if (code === normalised || mpn === normalised) return 100;
  for (const link of supplierLinks) {
    if ((link.supplierProductCode ?? '').toLowerCase() === normalised)
      return 100;
  }
  for (const id of product.identifiers) {
    if ((id.value ?? '').toLowerCase() === normalised) return 90;
  }
  if (code.startsWith(normalised) || mpn.startsWith(normalised)) return 70;
  if (name.startsWith(normalised)) return 60;
  if (name.includes(normalised)) return 40;
  if (
    brand.includes(normalised) ||
    manufacturer.includes(normalised) ||
    category.includes(normalised)
  )
    return 20;
  void rawQuery; // reserved for future tokenised score
  return 0;
}

