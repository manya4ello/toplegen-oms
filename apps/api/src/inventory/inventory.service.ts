import { lockDirectTrade } from '../procurement/direct-trade-lock';
import { assertLegacyPurchaseOrder, assertOperationalShipment } from '../procurement/purchase-order-origin';
import { assertExecutableSalesOrder } from '../sales-orders/sales-order-history';
import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  forwardRef,
  Inject,
  Injectable,
  NotFoundException,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { LogisticsService } from '../logistics/logistics.service';
import { ProcurementService } from '../procurement/procurement.service';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import { AuditService } from '../users/audit.service';
import { TenantContextService } from '../common/tenant-context.service';
import {
  cloneDefaultInventoryMovements,
  DEFAULT_INVENTORY_MOVEMENTS,
  type InventoryMovementRecord,
} from './inventory.seed';
import type {
  CreateClaimInventoryMovementInput,
  CreateManualMovementRequest,
  CreateShipmentInventoryMovementInput,
  CreateTrialInventoryMovementInput,
  InventoryBalanceIdentity,
  InventoryBalanceItem,
  InventoryMovementListItem,
  InventoryMovementsWorkspace,
  InventoryMovementSummary,
  InventoryMovementType,
  InventoryMovementWorkspace,
} from './inventory.types';
import { inventoryQuantity } from './inventory-quantity';
import {
  assertDispositionReplay, dispositionInput, dispositionMovementId, isQuarantineReceipt,
  remainingQuarantine, type DispositionRequest,
} from './quarantine-disposition';
import {
  inventoryBalanceEffect,
  ON_HAND_BUCKET,
} from './inventory-balance-rule';
import { productPosition, type StockIdentity } from './product-position';
import { lockInventoryStock, assertFreeInventory } from './inventory-stock-lock';
import { purchaseOrderInboundLockKey } from '../procurement/purchase-order-inbound-lock';
import {
  assertSerialNotAlreadyHeld,
  identityLabel,
  requireTrackedIdentity,
} from './tracked-identity';

const CATALOG_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class InventoryService implements OnModuleInit {
  private inventoryMovements = cloneDefaultInventoryMovements();
  private cachedTenantId: string | null = null;

  invalidateCache(): void {
    this.cachedTenantId = null;
  }

  constructor(
    @Inject(forwardRef(() => LogisticsService))
    private readonly logisticsService: LogisticsService,
    private readonly procurementService: ProcurementService,
    private readonly salesOrdersService: SalesOrdersService,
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
    this.inventoryMovements = await this.loadFromPrisma();
  }

  private async ensureCache(): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;
    const tid = this.tenantContext.getTenantId();
    if (tid !== this.cachedTenantId) {
      this.inventoryMovements = await this.loadFromPrisma();
      this.cachedTenantId = tid;
    }
  }

  async getInventoryWorkspace(query?: string): Promise<InventoryMovementsWorkspace> {
    await this.ensureCache();
    const balances = this.getBalances();
    const names = await this.currentCatalogNames(balances.map((balance) => balance.productId));
    return {
      balances: balances.map((balance) => ({
        ...balance,
        productName: names.get(balance.productId.toLowerCase()) || balance.productId,
      })),
      movements: await this.listMovements(query),
    };
  }

  async listMovements(query?: string): Promise<InventoryMovementListItem[]> {
    await this.ensureCache();
    const normalizedQuery = query?.trim().toLowerCase();

    return this.inventoryMovements
      .filter(({ movement }) => {
        if (!normalizedQuery) {
          return true;
        }

        return [
          movement.movementNo,
          movement.productName,
          movement.referenceLabel,
          // Searching the register by the serial a customer quoted is the
          // reason the serial is recorded at all (FEAT-041).
          movement.serialNumber ?? '',
          movement.batchNumber ?? '',
          movement.fromBucket ?? '',
          movement.toBucket ?? '',
        ]
          .join(' ')
          .toLowerCase()
          .includes(normalizedQuery);
      })
      .map(({ movement }) => movement);
  }

  async getMovementWorkspace(movementId: string): Promise<InventoryMovementWorkspace> {
    await this.ensureCache();
    const movement = this.inventoryMovements.find(
      (entry) => entry.movement.id === movementId,
    );

    if (!movement) {
      throw new NotFoundException('Inventory movement not found');
    }

    const productId = movement.movement.productId;
    const names = await this.currentCatalogNames([productId]);
    let quarantineDisposition: InventoryMovementWorkspace['quarantineDisposition'];
    if (this.prismaService.connectionEnabled && isQuarantineReceipt(movement.movement)) {
      const tenantId = this.tenantContext.getTenantId();
      quarantineDisposition = await this.prismaService.$transaction(async (tx) => {
        const source = await tx.logInventoryMovement.findFirst({
          where: { tenantId, id: movementId },
          include: { dispositions: { where: { tenantId }, orderBy: [{ effectiveAt: 'asc' }, { movementNo: 'asc' }] } },
        });
        if (!source) throw new NotFoundException('Inventory movement not found');
        return {
          remainingQuantity: (await remainingQuarantine(tx, tenantId, source)).toNumber(),
          history: source.dispositions.map(row => ({
            id: row.id, movementNo: row.movementNo, movementType: row.movementType, quantity: row.quantity.toNumber(),
            actor: row.actor, reason: row.note, at: row.effectiveAt.toISOString(),
          })),
        };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    }
    return {
      ...movement,
      ...(quarantineDisposition ? { quarantineDisposition } : {}),
      productBalance: {
        ...movement.productBalance,
        productName: names.get(productId.toLowerCase()) || productId,
      },
    };
  }

  private async currentCatalogNames(productIds: string[]): Promise<Map<string, string>> {
    const catalogIds = productIds.filter((id) => CATALOG_UUID_PATTERN.test(id)).map((id) => id.toLowerCase());
    if (!this.prismaService.connectionEnabled || catalogIds.length === 0) return new Map();
    const products = await this.prismaService.catalogProduct.findMany({
      where: { tenantId: this.tenantContext.getTenantId(), id: { in: catalogIds } },
      select: { id: true, defaultName: true },
    });
    return new Map(products.map((product) => [product.id.toLowerCase(), product.defaultName]));
  }

  async disposeQuarantine(sourceMovementId: string, body: DispositionRequest, actor: AuthUser) {
    if (!actor.permissions.includes('inventory.read') || !actor.permissions.includes('inventory.write') ||
      !actor.permissions.includes('inventory.dispose_quarantine')) {
      throw new ForbiddenException('Permission to dispose of quarantined stock is required');
    }
    const input = dispositionInput(sourceMovementId, body);
    if (!this.prismaService.connectionEnabled) throw new ServiceUnavailableException('Quarantine inspection requires the warehouse database');
    const tenantId = this.tenantContext.getTenantId();
    const id = dispositionMovementId(tenantId, body.operationId);
    if (actor.tenantId !== tenantId) throw new NotFoundException('Source movement not found');
    const receipt = await this.prismaService.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${'quarantine-operation:' + id}))`);
      const previous = await tx.logInventoryMovement.findFirst({ where: { tenantId, id } });
      if (previous) {
        assertDispositionReplay(previous, sourceMovementId, input);
        return previous;
      }
      const source = await tx.logInventoryMovement.findFirst({ where: { tenantId, id: sourceMovementId } });
      if (!source) throw new NotFoundException('Source movement not found');
      if (!isQuarantineReceipt(source)) throw new ConflictException('Source movement did not receive stock into quarantine');
      await lockInventoryStock(tx, tenantId, [source]);
      await requireTrackedIdentity(tx, tenantId, source.productId, source, { quantity: input.quantity });
      const remaining = await remainingQuarantine(tx, tenantId, source);
      if (remaining.lt(input.quantity)) throw new ConflictException({
        code: 'QUARANTINE_QUANTITY_UNAVAILABLE', remainingQuantity: remaining.toString(),
        message: 'Insufficient quarantined quantity from this movement',
      });
      const movementNo = await this.nextStockMovementNo(tx);
      const at = new Date();
      const actorName = actor.displayName || actor.login;
      const row = await tx.logInventoryMovement.create({ data: {
        id, movementNo, tenantId, movementType: input.type, sourceMovementId,
        productId: source.productId, productName: source.productName, uom: source.uom,
        quantity: input.quantity, serialNumber: source.serialNumber, batchNumber: source.batchNumber,
        fromBucket: 'quarantine', toBucket: input.destination, effectiveAt: at,
        referenceLabel: source.movementNo, note: input.reason, actor: actorName,
        inventoryEffect: `Quarantine → ${input.destination}`, productBalanceJson: {},
        timelineJson: [{ at: at.toISOString(), label: input.reason, actor: actorName }],
      } });
      await this.auditService.recordEventDurably({
        actorUserId: actor.id, actorLogin: actor.login, action: 'inventory.quarantine_disposition',
        entityType: 'inventory_movement', entityId: id, entityLabel: movementNo,
        detail: { sourceMovementId, decision: body.decision, quantity: input.quantity.toString(), reason: input.reason },
      }, randomUUID(), tx);
      return row;
    });
    this.invalidateCache();
    this.auditService.invalidateCache();
    return { id, movementNo: receipt.movementNo, sourceMovementId, decision: body.decision, quantity: receipt.quantity.toNumber() };
  }

  async listMovementSummariesForShipment(
    shipmentId: string,
  ): Promise<InventoryMovementSummary[]> {
    await this.ensureCache();
    return this.inventoryMovements
      .filter((entry) => entry.linkedShipment?.id === shipmentId)
      .map(({ movement }) => ({
        id: movement.id,
        movementNo: movement.movementNo,
        movementType: movement.movementType,
        quantity: movement.quantity,
        uom: movement.uom,
        effectiveAt: movement.effectiveAt,
      }));
  }

  /**
   * What a manual correction actually does to the balance.
   *
   * The owner's rule: an adjustment moves the balance by the amount stated, and
   * a stock count levels it to the figure counted. A count is therefore written
   * as the correction it implies — the difference between what was counted and
   * what the ledger held — so the ledger stays a pure sum and no reader has to
   * know that some rows mean "set" rather than "add". The counted figure is
   * kept as the reason for the correction rather than thrown away.
   *
   * Direction travels in the buckets, the way every other movement says where a
   * quantity came from and went, so the shared balance rule reads it without a
   * special case (`inventory-balance-rule.ts`).
   */
  private async resolveCorrection(input: CreateManualMovementRequest, tx?: Prisma.TransactionClient): Promise<{
    quantity: Prisma.Decimal;
    fromBucket: string | null;
    toBucket: string | null;
    referenceLabel: string;
  }> {
    const note = input.note?.trim();
    if (input.fromBucket === 'quarantine' || input.toBucket === 'quarantine' ||
      ['quarantine_release', 'quarantine_write_off', 'quarantine_return_to_supplier'].includes(input.movementType)) {
      throw new BadRequestException('Quarantined stock requires an inspection decision');
    }
    if (input.movementType === 'write_off') {
      return {
        quantity: inventoryQuantity(input.quantity),
        fromBucket: ON_HAND_BUCKET,
        toBucket: null,
        referenceLabel: note || 'Manual write-off',
      };
    }

    if (input.movementType === 'manual_adjustment') {
      // Not defaulted. An adjustment with no direction is an unanswered
      // question, and guessing "add" would put stock on the shelf that nobody
      // said had arrived.
      if (input.direction !== 'increase' && input.direction !== 'decrease') {
        throw new BadRequestException(
          'An adjustment must say whether it adds or removes stock',
        );
      }
      const decrease = input.direction === 'decrease';
      return {
        quantity: inventoryQuantity(input.quantity),
        fromBucket: decrease ? ON_HAND_BUCKET : null,
        toBucket: decrease ? null : ON_HAND_BUCKET,
        referenceLabel: note || 'Manual adjustment',
      };
    }

    if (input.movementType !== 'stock_count') {
      // Everything the seed and the other in-process writers post keeps the
      // shape it always had; only the three operator-facing corrections have
      // a direction of their own to work out.
      return {
        quantity: inventoryQuantity(input.quantity),
        fromBucket: input.fromBucket ?? null,
        toBucket: input.toBucket ?? null,
        referenceLabel:
          note || `Manual ${String(input.movementType).replace(/_/g, ' ')}`,
      };
    }

    const counted = this.countedQuantityValue(input);
    const onHand = await this.onHandFor(input, tx);
    const delta = counted.sub(onHand);
    return {
      quantity: delta.abs(),
      fromBucket: delta.isNegative() ? ON_HAND_BUCKET : null,
      toBucket: delta.isNegative() ? null : ON_HAND_BUCKET,
      referenceLabel:
        note ||
        `Stock count: counted ${counted.toString()}, ledger held ${onHand.toString()}`,
    };
  }

  /**
   * What the ledger says is on hand for exactly the units being counted.
   *
   * Read from the cache the rest of this service reads, so a count reconciles
   * against the same number the operator was looking at. The count is a
   * statement about a moment; racing it against a concurrent movement is a
   * pre-existing property of this path (BUG-212 records it) and is not made
   * worse here.
   */
  private async onHandFor(
    input: CreateManualMovementRequest,
    tx?: Prisma.TransactionClient,
  ): Promise<Prisma.Decimal> {
    if (tx) return (await productPosition(tx, this.tenantContext.getTenantId(), input.productId, input)).onHand;
    await this.ensureCache();
    let onHand = new Prisma.Decimal(0);
    for (const { movement } of this.inventoryMovements) {
      if (movement.productId !== input.productId) continue;
      if (input.serialNumber && movement.serialNumber !== input.serialNumber) continue;
      if (input.batchNumber && movement.batchNumber !== input.batchNumber) continue;
      const effect = inventoryBalanceEffect(movement.movementType, movement);
      onHand = onHand.add(new Prisma.Decimal(movement.quantity).mul(effect.onHand));
    }
    return onHand;
  }

  /**
   * `countedQuantity` for a stock count. Zero is accepted only when the count
   * names a batch or serial (BUG-228): "gone" is a real reading for one
   * identity, but a count with no identity named is a statement about the
   * whole product, and "none of this at all" is not a correction to accept
   * from a single stray zero — `inventoryQuantity` keeps refusing that case.
   */
  private countedQuantityValue(input: CreateManualMovementRequest): Prisma.Decimal {
    const hasIdentity = Boolean(input.serialNumber || input.batchNumber);
    // `countedQuantity` is declared as a number, but the request body it
    // came from was never guaranteed to honour that, the same way
    // `inventoryQuantity` below accepts more than its own declared type —
    // comparing by string catches "0" exactly without re-narrowing typeof.
    const isZero = String(input.countedQuantity ?? '').trim() === '0';
    if (hasIdentity && isZero) return new Prisma.Decimal(0);
    return inventoryQuantity(input.countedQuantity, 'countedQuantity');
  }

  /**
   * D3: a manual correction of a tracked product carries the identity its
   * flags require, through the same `requireTrackedIdentity` /
   * `assertSerialNotAlreadyHeld` the logistics paths call (D4) — one rule,
   * one place, rather than a second copy that could drift from the first.
   *
   * Returns what should actually be written to the ledger. Disconnected, or
   * for any movement type other than the three real corrections (the seed
   * and other writers post other types through this same method), tracking
   * cannot be consulted at all, so whatever the caller sent passes through
   * unchanged — exactly today's behaviour (D3: untracked products, and by
   * extension anything this cannot ask the database about, are unaffected).
   */
  private async assertTrackedCorrection(
    input: CreateManualMovementRequest,
    correction: {
      quantity: Prisma.Decimal;
      fromBucket: string | null;
      toBucket: string | null;
    },
    tx?: Prisma.TransactionClient,
  ): Promise<StockIdentity> {
    const asGiven: StockIdentity = {
      serialNumber: input.serialNumber,
      batchNumber: input.batchNumber,
    };
    if (
      !this.prismaService.connectionEnabled ||
      (input.movementType !== 'write_off' &&
        input.movementType !== 'manual_adjustment' &&
        input.movementType !== 'stock_count')
    ) {
      return asGiven;
    }

    const tenantId = this.tenantContext.getTenantId();
    const identity = await requireTrackedIdentity(
      tx ?? this.prismaService,
      tenantId,
      input.productId,
      asGiven,
      input.movementType === 'stock_count'
        ? { serialCountedQuantity: this.countedQuantityValue(input) }
        : { quantity: correction.quantity },
    );
    if (!identity.serialNumber && !identity.batchNumber) {
      // Untracked, or the product no longer exists: nothing to guard, and
      // nothing sanitized away — same as before this function existed.
      return asGiven;
    }

    const isIncrease = correction.toBucket === ON_HAND_BUCKET && correction.quantity.gt(0);
    if (isIncrease) {
      await assertSerialNotAlreadyHeld(
        tx ?? this.prismaService,
        tenantId,
        input.productId,
        identity,
      );
      return identity;
    }

    // A stock count cannot be "insufficient" — it is not a requested
    // decrease but a level, and levelling can never remove more than the
    // identity holds. Only write-off and a decreasing adjustment name an
    // amount that might.
    if (input.movementType !== 'stock_count' && correction.fromBucket === ON_HAND_BUCKET) {
      const onHand = await this.onHandFor({
        ...input,
        serialNumber: identity.serialNumber ?? undefined,
        batchNumber: identity.batchNumber ?? undefined,
      }, tx);
      if (correction.quantity.gt(onHand)) {
        throw new ConflictException({
          code: 'INVENTORY_IDENTITY_INSUFFICIENT',
          message: `Insufficient stock${identityLabel(identity)}: requested ${correction.quantity.toString()}, available ${onHand.toString()}`,
          available: onHand.toNumber(),
        });
      }
    }
    return identity;
  }

  async createManualMovement(
    input: CreateManualMovementRequest,
    actor: AuthUser,
  ): Promise<InventoryMovementWorkspace> {
    if (this.prismaService.connectionEnabled) {
      const rememberedAudits: Array<Awaited<ReturnType<AuditService['recordEventDurably']>>> = [];
      const record = await this.prismaService.$transaction(async (tx) => {
        const sourceDirectTradeNo = await this.activeTradeSource(input.sourceDirectTradeNo, actor, tx);
        await lockInventoryStock(tx, this.tenantContext.getTenantId(), [{ productId: input.productId, serialNumber: input.serialNumber, batchNumber: input.batchNumber }]);
        return this.createManualMovementWith(input, actor, tx, rememberedAudits, sourceDirectTradeNo);
      });
      rememberedAudits.forEach((event) => this.auditService.rememberEvent(event));
      this.invalidateCache();
      return record;
    }
    if (input.sourceDirectTradeNo !== undefined) throw new ServiceUnavailableException('A linked movement requires PostgreSQL');
    return this.createManualMovementWith(input, actor);
  }

  /** Caller owns the stock fence, transaction and post-commit publication. */
  async createManualMovementInTransaction(input: Omit<CreateManualMovementRequest, 'sourceDirectTradeNo'>, actor: AuthUser, tx: Prisma.TransactionClient): Promise<InventoryMovementWorkspace> {
    return this.createManualMovementWith(input, actor, tx);
  }

  private async activeTradeSource(source: unknown, actor: AuthUser, tx: Prisma.TransactionClient) {
    if (source === undefined) return undefined;
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId || !actor.permissions.includes('purchase_order.read')) throw new ForbiddenException('Reading the source trade requires procurement access.');
    if (typeof source !== 'string' || !source.trim() || source.length > 240) throw new BadRequestException('Invalid source trade number');
    const trade = await tx.procDirectTradeRecord.findFirst({ where: { tenantId, recordNo: source }, select: { id: true } });
    if (!trade) throw new NotFoundException('Source trade not found');
    await lockDirectTrade(tx, tenantId, trade.id);
    const current = await tx.procDirectTradeRecord.findFirst({ where: { tenantId, id: trade.id, mode: 'direct_active', status: 'needs_follow_up' }, select: { recordNo: true } });
    if (!current) throw new ConflictException({ code: 'DIRECT_TRADE_NOT_CURRENT', message: 'The source trade must be Current to post inventory.' });
    return current.recordNo;
  }

  private async createManualMovementWith(input: CreateManualMovementRequest, actor: AuthUser, tx?: Prisma.TransactionClient, rememberedAudits?: Array<Awaited<ReturnType<AuditService['recordEventDurably']>>>, sourceDirectTradeNo?: string): Promise<InventoryMovementWorkspace> {
    const correction = await this.resolveCorrection(input, tx);
    const identity = await this.assertTrackedCorrection(input, correction, tx);
    if (tx && correction.fromBucket === ON_HAND_BUCKET && correction.quantity.gt(0)) await assertFreeInventory(tx, this.tenantContext.getTenantId(), input.productId, correction.quantity, identity.serialNumber || identity.batchNumber ? identity : undefined);
    const quantity = correction.quantity;
    const id = randomUUID();
    // Max-based per-tenant numbering (BUG-138) — array-length reused numbers
    // after deletes/restart and raced under concurrency.
    const invPrefix = `INV-${new Date().getFullYear()}-`;
    let maxInv = 0;
    for (const m of this.inventoryMovements) {
      if (!m.movement.movementNo.startsWith(invPrefix)) continue;
      const n = parseInt(m.movement.movementNo.slice(invPrefix.length), 10);
      if (Number.isFinite(n) && n > maxInv) maxInv = n;
    }
    const movementNo = tx ? await this.nextStockMovementNo(tx) : `${invPrefix}${String(maxInv + 1).padStart(5, '0')}`;
    const now = new Date().toISOString();

    const record: InventoryMovementRecord = {
      movement: {
        id,
        movementNo,
        movementType: input.movementType,
        productId: input.productId ?? '',
        productName: input.productName.trim(),
        quantity: quantity.toNumber(),
        uom: input.uom || 'pcs',
        serialNumber: identity.serialNumber ?? null,
        batchNumber: identity.batchNumber ?? null,
        fromBucket: correction.fromBucket,
        toBucket: correction.toBucket,
        effectiveAt: now,
        referenceLabel: sourceDirectTradeNo ? `${sourceDirectTradeNo} · ${correction.referenceLabel}` : correction.referenceLabel,
        note: input.note?.trim() ?? '',
        actor: actor.displayName || actor.login,
        inventoryEffect: input.movementType === 'write_off' ? 'decrease' : 'adjustment',
      },
      linkedShipment: null,
      linkedPurchaseOrder: null,
      linkedSalesOrder: null,
      productBalance: this.getProductBalance(input.productId ?? input.productName, input.productName),
      timeline: [
        { at: now, label: `${input.movementType.replace(/_/g, ' ')} recorded`, actor: actor.displayName || actor.login },
      ],
    };

    if (tx) {
      await tx.logInventoryMovement.create({
        data: {
          id,
          tenantId: this.tenantContext.getTenantId(),
          movementNo,
          sourceDirectTradeNo,
          movementType: input.movementType,
          productId: input.productId ?? '',
          productName: input.productName.trim(),
          quantity,
          uom: input.uom || 'pcs',
          serialNumber: identity.serialNumber ?? null,
          batchNumber: identity.batchNumber ?? null,
          fromBucket: correction.fromBucket,
          toBucket: correction.toBucket,
          effectiveAt: new Date(),
          createdAt: new Date(),
          referenceLabel: record.movement.referenceLabel,
          note: record.movement.note,
          actor: record.movement.actor,
          inventoryEffect: record.movement.inventoryEffect,
          productBalanceJson: JSON.parse(JSON.stringify(record.productBalance ?? {})),
          timelineJson: [],
        },
      });
    }
    if (!tx) this.inventoryMovements.unshift(record);

    const auditInput = {
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'inventory.manual_movement',
      entityType: 'inventory_movement',
      entityId: id,
      entityLabel: movementNo,
      detail: { movementType: input.movementType, productName: input.productName, quantity: input.quantity, ...(sourceDirectTradeNo && { sourceDirectTradeNo }) },
    };
    if (tx) {
      const event = await this.auditService.recordEventDurably(auditInput, randomUUID(), tx);
      rememberedAudits?.push(event);
    } else {
      void this.auditService.recordEvent(auditInput);
    }

    return record;
  }

  async createShipmentMovement(
    input: CreateShipmentInventoryMovementInput,
    actor: AuthUser,
    outerTx?: Prisma.TransactionClient,
  ): Promise<InventoryMovementWorkspace> {
    if (input.linkedSalesOrder) {
      const sourceOrder = await this.salesOrdersService.getSalesOrderWorkspace(input.linkedSalesOrder.id);
      assertExecutableSalesOrder(sourceOrder.order);
    }
    const quantity = inventoryQuantity(input.quantity);
    const effectiveAt = new Date().toISOString();
    const movementNo = this.getNextMovementNo();
    const movementId = randomUUID();
    const movementType =
      input.eventType === 'dispatch'
        ? 'inbound_in_transit'
        : input.eventType === 'receipt'
          ? 'warehouse_receipt'
          : 'customer_delivery';
    const movement: InventoryMovementRecord = {
      movement: {
        id: movementId,
        movementNo,
        movementType,
        productId: input.product.id,
        productName: input.product.name,
        quantity: quantity.toNumber(),
        uom: input.uom,
        serialNumber: null,
        batchNumber: null,
        fromBucket:
          input.eventType === 'dispatch'
            ? 'supplier_ready'
            : input.eventType === 'receipt'
              ? 'inbound_transit'
              : 'main_warehouse_reserved',
        toBucket:
          input.eventType === 'dispatch'
            ? 'inbound_transit'
            : input.eventType === 'receipt'
              ? 'main_warehouse_on_hand'
              : 'customer_delivered',
        effectiveAt,
        referenceLabel: `${input.shipment.shipmentNo} ${input.eventType}`,
        note: input.note,
        actor: input.actorName,
        inventoryEffect:
          input.eventType === 'dispatch'
            ? `In-transit stock increased by ${input.quantity} ${input.uom} after dispatch from ${input.location}.`
            : input.eventType === 'receipt'
              ? `On-hand increased by ${input.quantity} ${input.uom} after warehouse receipt at ${input.location}.`
              : `On-hand and reserved stock decreased by ${input.quantity} ${input.uom} after customer delivery from ${input.location}.`,
      },
      linkedShipment: input.shipment,
      linkedPurchaseOrder: input.linkedPurchaseOrder,
      linkedSalesOrder: input.linkedSalesOrder,
      productBalance: {
        productId: input.product.id,
        productName: input.product.name,
        onHandQty: 0,
        reservedQty: 0,
        availableQty: 0,
        inboundQty: 0,
        outboundQty: 0,
        quarantineQty: 0,
        identities: [],
        lastMovementAt: effectiveAt,
      },
      timeline: [
        {
          at: effectiveAt,
          label:
            input.eventType === 'dispatch'
              ? `Shipment dispatch posted at ${input.location}`
              : input.eventType === 'receipt'
                ? `Warehouse receipt posted at ${input.location}`
                : `Customer delivery posted at ${input.location}`,
          actor: input.actorName,
        },
      ],
    };

    if (this.prismaService.connectionEnabled) {
      movement.movement.movementNo = await this.persistStockMovement({
        data: {
          id: movement.movement.id,
          tenantId: this.tenantContext.getTenantId(),
          movementNo: movement.movement.movementNo,
          movementType: movement.movement.movementType,
          productId: movement.movement.productId,
          productName: movement.movement.productName,
          quantity,
          uom: movement.movement.uom,
          fromBucket: movement.movement.fromBucket,
          toBucket: movement.movement.toBucket,
          effectiveAt: new Date(movement.movement.effectiveAt),
          referenceLabel: movement.movement.referenceLabel,
          note: movement.movement.note,
          actor: movement.movement.actor,
          inventoryEffect: movement.movement.inventoryEffect,
          linkedShipmentJson:
            movement.linkedShipment as unknown as Prisma.InputJsonValue,
          linkedPurchaseOrderJson:
            movement.linkedPurchaseOrder as unknown as Prisma.InputJsonValue,
          linkedSalesOrderJson:
            movement.linkedSalesOrder as unknown as Prisma.InputJsonValue,
          productBalanceJson:
            movement.productBalance as unknown as Prisma.InputJsonValue,
          timelineJson: movement.timeline as Prisma.InputJsonValue,
        },
      }, outerTx);
    }
    if (outerTx) {
      await this.auditService.recordEventDurably({ actorUserId: actor.id, actorLogin: actor.login,
        action: 'inventory.delivery_posted', entityType: 'inventory_movement', entityId: movementId, entityLabel: movement.movement.movementNo,
        detail: { shipmentId: input.shipment.id, shipmentNo: input.shipment.shipmentNo, quantity: input.quantity, uom: input.uom, location: input.location } },
        randomUUID(), outerTx);
      return movement;
    }
    this.inventoryMovements.push(movement);
    movement.productBalance = this.getProductBalance(
      movement.movement.productId,
      movement.movement.productName,
    );

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action:
        input.eventType === 'dispatch'
          ? 'inventory.dispatch_posted'
          : input.eventType === 'receipt'
            ? 'inventory.receipt_posted'
            : 'inventory.delivery_posted',
      entityType: 'inventory_movement',
      entityId: movement.movement.id,
      entityLabel: movement.movement.movementNo,
      detail: {
        shipmentId: input.shipment.id,
        shipmentNo: input.shipment.shipmentNo,
        quantity: input.quantity,
        uom: input.uom,
        location: input.location,
      },
    });

    return movement;
  }

  async createTrialMovement(input: CreateTrialInventoryMovementInput): Promise<void> {
    const quantity = inventoryQuantity(input.quantity);
    const effectiveAt = new Date().toISOString();
    const movementNo = this.getNextMovementNo();
    const movementId = randomUUID();

    const record: InventoryMovementRecord = {
      movement: {
        id: movementId,
        movementNo,
        movementType: input.eventType,
        productId: input.productId,
        productName: input.productName,
        quantity: quantity.toNumber(),
        uom: input.uomCode,
        serialNumber: null,
        batchNumber: null,
        fromBucket: input.eventType === 'trial_out' ? 'main_warehouse_on_hand' : 'trial_at_client',
        toBucket: input.eventType === 'trial_out' ? 'trial_at_client' : 'main_warehouse_on_hand',
        effectiveAt,
        referenceLabel: `${input.caseNo} ${input.eventType === 'trial_out' ? 'issue' : 'return'}`,
        note:
          input.eventType === 'trial_out'
            ? `Trial tools issued to client — ${input.caseNo}`
            : `Trial tools returned from client — ${input.caseNo}`,
        actor: input.actorName,
        inventoryEffect:
          input.eventType === 'trial_out'
            ? `On-hand decreased by ${input.quantity} ${input.uomCode} — issued for trial ${input.caseNo}.`
            : `On-hand increased by ${input.quantity} ${input.uomCode} — returned from trial ${input.caseNo}.`,
      },
      linkedShipment: null,
      linkedPurchaseOrder: null,
      linkedSalesOrder: null,
      productBalance: {
        productId: input.productId,
        productName: input.productName,
        onHandQty: 0,
        reservedQty: 0,
        availableQty: 0,
        inboundQty: 0,
        outboundQty: 0,
        quarantineQty: 0,
        identities: [],
        lastMovementAt: effectiveAt,
      },
      timeline: [
        {
          at: effectiveAt,
          label:
            input.eventType === 'trial_out'
              ? `Trial issue posted — ${input.caseNo}`
              : `Trial return posted — ${input.caseNo}`,
          actor: input.actorName,
        },
      ],
    };

    if (this.prismaService.connectionEnabled) {
      record.movement.movementNo = await this.persistStockMovement({
        data: {
          id: record.movement.id,
          tenantId: this.tenantContext.getTenantId(),
          movementNo: record.movement.movementNo,
          movementType: record.movement.movementType,
          productId: record.movement.productId,
          productName: record.movement.productName,
          quantity,
          uom: record.movement.uom,
          fromBucket: record.movement.fromBucket,
          toBucket: record.movement.toBucket,
          effectiveAt: new Date(record.movement.effectiveAt),
          referenceLabel: record.movement.referenceLabel,
          note: record.movement.note,
          actor: record.movement.actor,
          inventoryEffect: record.movement.inventoryEffect,
          linkedShipmentJson: Prisma.JsonNull,
          linkedPurchaseOrderJson: Prisma.JsonNull,
          linkedSalesOrderJson: Prisma.JsonNull,
          productBalanceJson: record.productBalance as unknown as Prisma.InputJsonValue,
          timelineJson: record.timeline as Prisma.InputJsonValue,
        },
      });
    }
    this.inventoryMovements.push(record);
    record.productBalance = this.getProductBalance(input.productId, input.productName);
  }

  async createClaimMovement(input: CreateClaimInventoryMovementInput, tx?: Prisma.TransactionClient): Promise<{id: string; movementNo: string}> {
    const quantity = inventoryQuantity(input.quantity);
    if (this.prismaService.connectionEnabled && !tx) {
      const receipt = await this.prismaService.$transaction((client) => this.createClaimMovement(input, client));
      this.invalidateCache();
      return receipt;
    }
    const isFromCustomer = input.eventType === 'return_from_customer';
    const tenantId = this.tenantContext.getTenantId();
    let identity: StockIdentity = { serialNumber: input.serialNumber?.trim(), batchNumber: input.batchNumber?.trim() };
    if (tx) {
      await lockInventoryStock(tx, tenantId, [{ productId: input.productId, ...identity }]);
      identity = await requireTrackedIdentity(tx, tenantId, input.productId, identity, { quantity });
      if (isFromCustomer) await assertSerialNotAlreadyHeld(tx, tenantId, input.productId, identity);
      else await assertFreeInventory(tx, tenantId, input.productId, quantity, identity.serialNumber || identity.batchNumber ? identity : undefined);
    }
    const effectiveAt = new Date().toISOString();
    const movementNo = tx ? await this.nextStockMovementNo(tx) : this.getNextMovementNo();
    const movementId = randomUUID();

    const record: InventoryMovementRecord = {
      movement: {
        id: movementId,
        movementNo,
        movementType: input.eventType,
        productId: input.productId,
        productName: input.productName,
        quantity: quantity.toNumber(),
        uom: input.uomCode,
        serialNumber: identity.serialNumber ?? null,
        batchNumber: identity.batchNumber ?? null,
        fromBucket: isFromCustomer ? 'customer_site' : 'main_warehouse_on_hand',
        toBucket: isFromCustomer ? 'quarantine' : 'supplier_site',
        effectiveAt,
        referenceLabel: `${input.claimNo} ${isFromCustomer ? 'return from customer' : 'return to supplier'}`,
        note: isFromCustomer
          ? `Goods returned from customer — claim ${input.claimNo}`
          : `Goods returned to supplier — claim ${input.claimNo}`,
        actor: input.actorName,
        inventoryEffect: isFromCustomer
          ? `Quarantine increased by ${input.quantity} ${input.uomCode} — customer return on claim ${input.claimNo}.`
          : `On-hand decreased by ${input.quantity} ${input.uomCode} — returned to supplier on claim ${input.claimNo}.`,
      },
      linkedShipment: null,
      linkedPurchaseOrder: null,
      linkedSalesOrder: null,
      productBalance: {
        productId: input.productId,
        productName: input.productName,
        onHandQty: 0,
        reservedQty: 0,
        availableQty: 0,
        inboundQty: 0,
        outboundQty: 0,
        quarantineQty: 0,
        identities: [],
        lastMovementAt: effectiveAt,
      },
      timeline: [
        {
          at: effectiveAt,
          label: isFromCustomer
            ? `Return from customer posted — ${input.claimNo}`
            : `Return to supplier posted — ${input.claimNo}`,
          actor: input.actorName,
          ...(input.claimItemId ? { claimId: input.claimId, claimItemId: input.claimItemId } : {}),
        },
      ],
    };

    if (tx) {
      await tx.logInventoryMovement.create({
        data: {
          id: record.movement.id,
          tenantId,
          movementNo: record.movement.movementNo,
          movementType: record.movement.movementType,
          productId: record.movement.productId,
          productName: record.movement.productName,
          quantity,
          uom: record.movement.uom,
          serialNumber: record.movement.serialNumber,
          batchNumber: record.movement.batchNumber,
          shipmentId: input.sourceShipmentId,
          shipmentLineId: input.sourceShipmentLineId,
          fromBucket: record.movement.fromBucket,
          toBucket: record.movement.toBucket,
          effectiveAt: new Date(record.movement.effectiveAt),
          referenceLabel: record.movement.referenceLabel,
          note: record.movement.note,
          actor: record.movement.actor,
          inventoryEffect: record.movement.inventoryEffect,
          linkedShipmentJson: Prisma.JsonNull,
          linkedPurchaseOrderJson: Prisma.JsonNull,
          linkedSalesOrderJson: Prisma.JsonNull,
          productBalanceJson: record.productBalance as unknown as Prisma.InputJsonValue,
          timelineJson: record.timeline as Prisma.InputJsonValue,
        },
      });
    } else {
      this.inventoryMovements.push(record);
      record.productBalance = this.getProductBalance(input.productId, input.productName);
    }
    return { id: movementId, movementNo };
  }

  private async nextStockMovementNo(tx: Prisma.TransactionClient): Promise<string> {
    const year = new Date().getUTCFullYear();
    const tenantId = this.tenantContext.getTenantId();
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`inventory-number:${tenantId}:${year}`}))`);
    const prefix = `INV-${year}-`;
    const rows = await tx.logInventoryMovement.findMany({ where: { tenantId, movementNo: { startsWith: prefix } }, select: { movementNo: true } });
    const next = rows.reduce((max, row) => Math.max(max, Number.parseInt(row.movementNo.slice(prefix.length), 10) || 0), 0) + 1;
    return `${prefix}${String(next).padStart(5, '0')}`;
  }

  private async persistStockMovement(
    args: { data: Prisma.LogInventoryMovementUncheckedCreateInput },
    outerTx?: Prisma.TransactionClient,
  ): Promise<string> {
    const tenantId = this.tenantContext.getTenantId();
    const write = async (tx: Prisma.TransactionClient): Promise<string> => {
      const data = args.data;
      const poId = data.purchaseOrderId ?? (data.linkedPurchaseOrderJson as Record<string, unknown> | null)?.id;
      const shipmentId = data.shipmentId ?? (data.linkedShipmentJson as Record<string, unknown> | null)?.id;
      const parentIds = new Set<string>();
      if (typeof poId === 'string') parentIds.add(poId.toLowerCase());
      if (typeof shipmentId === 'string') await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`shipment:${tenantId}:${shipmentId}`}))`);
      if (typeof shipmentId === 'string') {
        const shipment = await tx.logShipment.findFirst({ where: { id: shipmentId, tenantId } });
        if (!shipment) throw new NotFoundException('Source shipment not found');
        assertOperationalShipment(shipment);
        const upstreamId = shipment.sourcePurchaseOrderId ?? (shipment.linkedPurchaseOrderJson as { id?: string } | null)?.id;
        if (typeof upstreamId === 'string' && upstreamId) {
          parentIds.add(upstreamId.toLowerCase());
        } else if ((shipment.origin ?? 'sourced') !== 'sourced') {
          throw new NotFoundException('Source purchase order not found');
        }
      }
      for (const id of [...parentIds].sort()) {
        await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${purchaseOrderInboundLockKey(tenantId, id)}))`);
      }
      const inbound = data.movementType === 'inbound_in_transit' || data.movementType === 'warehouse_receipt';
      for (const id of parentIds) {
        const parent = await tx.procPurchaseOrder.findFirst({ where: { id, tenantId } });
        if (!parent) throw new NotFoundException('Source purchase order not found');
        assertLegacyPurchaseOrder(parent);
        if (inbound && parent.status === 'cancelled') {
          throw new ConflictException('Source purchase order is cancelled');
        }
      }
      await lockInventoryStock(tx, tenantId, [data]);
      const quantity = new Prisma.Decimal(data.quantity as Prisma.Decimal);
      if (data.movementType === 'customer_delivery' && !data.shipmentEventId && !data.serialNumber && !data.batchNumber) {
        const product = await tx.catalogProduct.findFirst({where:{id:data.productId,tenantId},select:{tracksBatch:true,tracksSerial:true}});
        if (product?.tracksBatch || product?.tracksSerial) {
          const movements = await tx.logInventoryMovement.findMany({where:{tenantId,productId:data.productId,
            OR:[{toBucket:'quarantine'},{fromBucket:'quarantine'}]}, select:{movementType:true,fromBucket:true,toBucket:true,quantity:true}});
          const held = movements.reduce((sum,row)=>sum.add(row.quantity.mul(inventoryBalanceEffect(row.movementType as InventoryMovementType,row).quarantine)),new Prisma.Decimal(0));
          if (held.gt(0)) throw new ConflictException('Use an outbound allocation with a batch or serial to distinguish quarantined stock');
        }
      }
      const effect = inventoryBalanceEffect(data.movementType as InventoryMovementType, data);
      if (effect.onHand < 0) await assertFreeInventory(tx, tenantId, data.productId, quantity);
      const number = await this.nextStockMovementNo(tx);
      await tx.logInventoryMovement.create({ data: { ...data, tenantId, movementNo: number, createdAt: new Date() } });
      return number;
    };
    const movementNo = outerTx ? await write(outerTx) : await this.prismaService.$transaction(write);
    if (!outerTx) this.invalidateCache();
    return movementNo;
  }

  async validateSeedLinks(): Promise<void> {
    for (const record of this.inventoryMovements) {
      if (record.linkedShipment) {
        await this.logisticsService.getShipmentWorkspace(
          record.linkedShipment.id,
        );
      }

      if (record.linkedPurchaseOrder) {
        await this.procurementService.getPurchaseOrderWorkspace(
          record.linkedPurchaseOrder.id,
        );
      }

      if (record.linkedSalesOrder) {
        await this.salesOrdersService.getSalesOrderWorkspace(
          record.linkedSalesOrder.id,
        );
      }
    }
  }

  private getBalances(): InventoryBalanceItem[] {
    // `identities` is attached at the end from its own grouping, so the
    // intermediate accumulator does not carry it.
    type DecimalBalance = Omit<
      InventoryBalanceItem,
      | 'identities'
      | 'onHandQty'
      | 'reservedQty'
      | 'availableQty'
      | 'inboundQty'
      | 'outboundQty'
      | 'quarantineQty'
    > & {
      onHandQty: Prisma.Decimal;
      reservedQty: Prisma.Decimal;
      availableQty: Prisma.Decimal;
      inboundQty: Prisma.Decimal;
      outboundQty: Prisma.Decimal;
      quarantineQty: Prisma.Decimal;
    };
    const balances = new Map<string, DecimalBalance>();

    for (const record of this.inventoryMovements) {
      const { movement } = record;
      const existing = balances.get(movement.productId) ?? {
        productId: movement.productId,
        productName: movement.productName,
        uom: movement.uom,
        onHandQty: new Prisma.Decimal(0),
        reservedQty: new Prisma.Decimal(0),
        availableQty: new Prisma.Decimal(0),
        inboundQty: new Prisma.Decimal(0),
        outboundQty: new Prisma.Decimal(0),
        quarantineQty: new Prisma.Decimal(0),
        lastMovementAt: movement.effectiveAt,
      };
      const quantity = new Prisma.Decimal(movement.quantity);

      // Shared with the guard that decides whether stock may actually be
      // allocated. Keeping a second copy here is what let a write-off vanish
      // from this screen while the server still counted it (BUG-212).
      const effect = inventoryBalanceEffect(movement.movementType, movement);
      existing.onHandQty = existing.onHandQty.add(quantity.mul(effect.onHand));
      existing.reservedQty = existing.reservedQty.add(
        quantity.mul(effect.reserved),
      );
      existing.inboundQty = existing.inboundQty.add(quantity.mul(effect.inbound));
      existing.outboundQty = existing.outboundQty.add(
        quantity.mul(effect.outbound),
      );
      existing.quarantineQty = existing.quarantineQty.add(
        quantity.mul(effect.quarantine),
      );

      existing.availableQty = existing.onHandQty.sub(existing.reservedQty);
      existing.lastMovementAt =
        existing.lastMovementAt > movement.effectiveAt
          ? existing.lastMovementAt
          : movement.effectiveAt;

      balances.set(movement.productId, existing);
    }

    const identities = this.getIdentityBalances();

    return Array.from(balances.values()).map((balance) => ({
      ...balance,
      onHandQty: balance.onHandQty.toNumber(),
      reservedQty: balance.reservedQty.toNumber(),
      availableQty: balance.availableQty.toNumber(),
      inboundQty: balance.inboundQty.toNumber(),
      outboundQty: balance.outboundQty.toNumber(),
      quarantineQty: balance.quarantineQty.toNumber(),
      identities: identities.get(balance.productId) ?? [],
    }));
  }

  /**
   * The same sum, grouped one level deeper: by the batch or serial a movement
   * names rather than by the product alone.
   *
   * This is what lets somebody choose a batch instead of typing one. It reads
   * the ledger rather than the product's tracking flags on purpose — the flags
   * say what should be recorded from now on, the ledger says what is actually
   * on the shelf, and a person allocating stock needs the second.
   */
  private getIdentityBalances(): Map<string, InventoryBalanceIdentity[]> {
    const groups = new Map<
      string,
      {
        productId: string;
        serialNumber: string | null;
        batchNumber: string | null;
        onHand: Prisma.Decimal;
        reserved: Prisma.Decimal;
        quarantine: Prisma.Decimal;
      }
    >();

    for (const { movement } of this.inventoryMovements) {
      const serialNumber = movement.serialNumber ?? null;
      const batchNumber = movement.batchNumber ?? null;
      if (!serialNumber && !batchNumber) continue;

      const key = `${movement.productId}|${serialNumber ?? ''}|${batchNumber ?? ''}`;
      const group = groups.get(key) ?? {
        productId: movement.productId,
        serialNumber,
        batchNumber,
        onHand: new Prisma.Decimal(0),
        reserved: new Prisma.Decimal(0),
        quarantine: new Prisma.Decimal(0),
      };
      const quantity = new Prisma.Decimal(movement.quantity);
      const effect = inventoryBalanceEffect(movement.movementType, movement);
      group.onHand = group.onHand.add(quantity.mul(effect.onHand));
      group.reserved = group.reserved.add(quantity.mul(effect.reserved));
      group.quarantine = group.quarantine.add(quantity.mul(effect.quarantine));
      groups.set(key, group);
    }

    const byProduct = new Map<string, InventoryBalanceIdentity[]>();
    for (const group of groups.values()) {
      const rows = byProduct.get(group.productId) ?? [];
      rows.push({
        serialNumber: group.serialNumber,
        batchNumber: group.batchNumber,
        onHandQty: group.onHand.toNumber(),
        reservedQty: group.reserved.toNumber(),
        availableQty: group.onHand.sub(group.reserved).toNumber(),
        quarantineQty: group.quarantine.toNumber(),
      });
      byProduct.set(group.productId, rows);
    }
    // A list somebody picks from must not reorder itself between renders, and
    // the ledger's own order is the order movements happened to be cached in.
    for (const rows of byProduct.values()) {
      rows.sort(
        (a, b) =>
          (a.batchNumber ?? '').localeCompare(b.batchNumber ?? '') ||
          (a.serialNumber ?? '').localeCompare(b.serialNumber ?? ''),
      );
    }
    return byProduct;
  }

  private getProductBalance(
    productId: string,
    productName: string,
  ): InventoryBalanceItem {
    return (
      this.getBalances().find((entry) => entry.productId === productId) ?? {
        productId,
        productName,
        uom: '',
        onHandQty: 0,
        reservedQty: 0,
        availableQty: 0,
        inboundQty: 0,
        outboundQty: 0,
        quarantineQty: 0,
        identities: [],
        lastMovementAt: new Date().toISOString(),
      }
    );
  }

  private getNextMovementNo(): string {
    const maxNumeric = this.inventoryMovements.reduce((max, entry) => {
      const match = entry.movement.movementNo.match(/IMV-\d{4}-(\d+)$/);
      const numeric = match?.[1] ? Number.parseInt(match[1], 10) : 0;

      return numeric > max ? numeric : max;
    }, 0);

    return `IMV-2026-${String(maxNumeric + 1).padStart(4, '0')}`;
  }

  async seedIfNeeded(force = false): Promise<void> {
    const existingCount = await this.prismaService.logInventoryMovement.count();

    if (!force && process.env.DATABASE_BASELINE_SEED !== 'force' && (existingCount > 0 || process.env.DATABASE_BASELINE_SEED === 'false')) {
      return;
    }

    const tenantId = this.tenantContext.getTenantId();
    for (const entry of DEFAULT_INVENTORY_MOVEMENTS) {
      await this.prismaService.logInventoryMovement.upsert({
        where: { id: entry.movement.id },
        update: {
          movementNo: entry.movement.movementNo,
          movementType: entry.movement.movementType,
          productId: entry.movement.productId,
          productName: entry.movement.productName,
          quantity: inventoryQuantity(entry.movement.quantity),
          uom: entry.movement.uom,
          fromBucket: entry.movement.fromBucket,
          toBucket: entry.movement.toBucket,
          effectiveAt: new Date(entry.movement.effectiveAt),
          referenceLabel: entry.movement.referenceLabel,
          note: entry.movement.note,
          actor: entry.movement.actor,
          inventoryEffect: entry.movement.inventoryEffect,
          linkedShipmentJson:
            entry.linkedShipment as unknown as Prisma.InputJsonValue,
          linkedPurchaseOrderJson:
            entry.linkedPurchaseOrder as unknown as Prisma.InputJsonValue,
          linkedSalesOrderJson:
            entry.linkedSalesOrder as unknown as Prisma.InputJsonValue,
          productBalanceJson:
            entry.productBalance as unknown as Prisma.InputJsonValue,
          timelineJson: entry.timeline as Prisma.InputJsonValue,
        },
        create: {
          id: entry.movement.id,
          tenantId,
          movementNo: entry.movement.movementNo,
          movementType: entry.movement.movementType,
          productId: entry.movement.productId,
          productName: entry.movement.productName,
          quantity: inventoryQuantity(entry.movement.quantity),
          uom: entry.movement.uom,
          fromBucket: entry.movement.fromBucket,
          toBucket: entry.movement.toBucket,
          effectiveAt: new Date(entry.movement.effectiveAt),
          referenceLabel: entry.movement.referenceLabel,
          note: entry.movement.note,
          actor: entry.movement.actor,
          inventoryEffect: entry.movement.inventoryEffect,
          linkedShipmentJson:
            entry.linkedShipment as unknown as Prisma.InputJsonValue,
          linkedPurchaseOrderJson:
            entry.linkedPurchaseOrder as unknown as Prisma.InputJsonValue,
          linkedSalesOrderJson:
            entry.linkedSalesOrder as unknown as Prisma.InputJsonValue,
          productBalanceJson:
            entry.productBalance as unknown as Prisma.InputJsonValue,
          timelineJson: entry.timeline as Prisma.InputJsonValue,
        },
      });
    }
  }

  async clearSeedData(): Promise<void> {
    const ids = DEFAULT_INVENTORY_MOVEMENTS.map((e) => e.movement.id);
    await this.prismaService.logInventoryMovement.deleteMany({ where: { id: { in: ids } } });
    this.inventoryMovements = await this.loadFromPrisma();
  }

  private async loadFromPrisma(): Promise<InventoryMovementRecord[]> {
    const movements = await this.prismaService.logInventoryMovement.findMany({
      where: { tenantId: this.tenantContext.getTenantId() },
      orderBy: { movementNo: 'asc' },
    });

    return movements.map((entry) => ({
      movement: {
        id: entry.id,
        movementNo: entry.movementNo,
        movementType:
          entry.movementType as InventoryMovementWorkspace['movement']['movementType'],
        productId: entry.productId,
        productName: entry.productName,
        quantity: entry.quantity.toNumber(),
        uom: entry.uom,
        serialNumber: entry.serialNumber,
        batchNumber: entry.batchNumber,
        ...(entry.sourceMovementId ? { sourceMovementId: entry.sourceMovementId } : {}),
        fromBucket: entry.fromBucket,
        toBucket: entry.toBucket,
        effectiveAt: entry.effectiveAt.toISOString(),
        referenceLabel: entry.referenceLabel,
        note: entry.note,
        actor: entry.actor,
        inventoryEffect: entry.inventoryEffect,
      },
      linkedShipment:
        (entry.linkedShipmentJson as unknown as InventoryMovementWorkspace['linkedShipment']) ??
        null,
      linkedPurchaseOrder:
        (entry.linkedPurchaseOrderJson as unknown as InventoryMovementWorkspace['linkedPurchaseOrder']) ??
        null,
      linkedSalesOrder:
        (entry.linkedSalesOrderJson as unknown as InventoryMovementWorkspace['linkedSalesOrder']) ??
        null,
      productBalance:
        entry.productBalanceJson as unknown as InventoryMovementWorkspace['productBalance'],
      timeline: entry.timelineJson as InventoryMovementWorkspace['timeline'],
    }));
  }
}
