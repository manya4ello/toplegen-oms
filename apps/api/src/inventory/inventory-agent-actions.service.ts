import { ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { InventoryAgentAction, Prisma } from '@prisma/client';
import type { AuthUser, PermissionCode } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { ProductsService } from '../products/products.service';
import { AuditService } from '../users/audit.service';
import { InventoryService } from './inventory.service';
import { lockInventoryStock } from './inventory-stock-lock';
import { positionFromMovements } from './product-position';
import { actionHash, actionKind, AgentActionKind, parseConfirm, parsePrepare, PrepareInput, uuid } from './inventory-agent-actions.contract';

type Db = Prisma.TransactionClient;
type Preview = { blockers: Array<{ code: string; field?: string; productId?: string }>; lines: Array<{
  productId: string; productName: string; uom: string; before: number; countedQuantity: number; delta: number; snapshot: string;
}>; candidates?: Array<{ id: string; internalCode: string | null; defaultName: string }>; product?: unknown };
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonObject;

@Injectable()
export class InventoryAgentActionsService {
  constructor(private readonly prisma: PrismaService, private readonly context: TenantContextService,
    private readonly products: ProductsService, private readonly inventory: InventoryService, private readonly audit: AuditService) {}

  requirePermissions(actor: AuthUser, kind: AgentActionKind, write: boolean): void {
    if (actor.tenantId !== this.context.getTenantId() || actor.portalCompanyId || actor.portalRole || actor.roles.includes('portal')) {
      throw new ForbiddenException({ code: 'INVENTORY_ACTION_PRINCIPAL_DENIED' });
    }
    const required: PermissionCode[] = kind === 'product.create'
      ? ['products.read', ...(write ? ['products.write' as const] : [])]
      : ['inventory.read', ...(write ? ['inventory.write' as const, 'products.read' as const] : [])];
    const missingPermissions = required.filter((permission) => !actor.permissions.includes(permission));
    if (missingPermissions.length) throw new ForbiddenException({ code: 'MISSING_PERMISSION', missingPermissions });
    if (!this.prisma.connectionEnabled) throw new ServiceUnavailableException({ code: 'INVENTORY_ACTION_DATABASE_REQUIRED' });
  }

  async prepare(actor: AuthUser, raw: unknown) {
    const input = parsePrepare(raw);
    this.requirePermissions(actor, input.kind, true);
    const requestHash = actionHash(input);
    const action = await this.prisma.$transaction(async (tx) => {
      await this.operationLock(tx, actor, input.kind, input.operationId);
      const previous = await tx.inventoryAgentAction.findFirst({ where: { tenantId: actor.tenantId, kind: input.kind, prepareKey: input.operationId } });
      if (previous) {
        this.owner(previous, actor);
        if (previous.requestHash !== requestHash) this.conflict('INVENTORY_ACTION_KEY_CONFLICT');
        return previous;
      }
      const now = await this.now(tx);
      if (input.kind === 'inventory.current_balance') await lockInventoryStock(tx, actor.tenantId, input.lines);
      const preview = await this.preview(tx, actor, input, now);
      return tx.inventoryAgentAction.create({ data: {
        id: randomUUID(), tenantId: actor.tenantId, actorUserId: actor.id, kind: input.kind,
        prepareKey: input.operationId, requestHash, inputJson: json(input), previewJson: json(preview),
        previewHash: actionHash({ input, preview }), expiresAt: new Date(now.getTime() + 15 * 60_000),
      } });
    });
    return this.project(action);
  }

  async confirm(actor: AuthUser, actionIdRaw: string, raw: unknown) {
    const id = uuid(actionIdRaw, 'actionId'), command = parseConfirm(raw);
    const observed = await this.prisma.inventoryAgentAction.findFirst({ where: { id, tenantId: actor.tenantId, actorUserId: actor.id } });
    if (!observed) throw new NotFoundException({ code: 'INVENTORY_ACTION_NOT_FOUND' });
    const kind = actionKind(observed.kind);
    this.requirePermissions(actor, kind, true);
    const confirmHash = actionHash({ actionId: id, ...command });
    let result: InventoryAgentAction;
    try {
      result = await this.prisma.$transaction(async (tx) => {
        await this.operationLock(tx, actor, kind, command.operationId);
        await tx.$queryRaw`SELECT id FROM inventory_agent_actions WHERE id = ${id}::uuid AND "tenantId" = ${actor.tenantId} FOR UPDATE`;
        const action = await tx.inventoryAgentAction.findFirst({ where: { id, tenantId: actor.tenantId } });
        if (!action) throw new NotFoundException({ code: 'INVENTORY_ACTION_NOT_FOUND' });
        this.owner(action, actor);
        const bound = await tx.inventoryAgentAction.findFirst({ where: { tenantId: actor.tenantId, kind, confirmKey: command.operationId } });
        if (bound && bound.id !== id) this.conflict('INVENTORY_ACTION_KEY_CONFLICT');
        if (action.previewHash !== command.previewHash) this.conflict('INVENTORY_ACTION_PREVIEW_MISMATCH');
        if (action.committedAt) {
          if (action.confirmKey !== command.operationId || action.confirmHash !== confirmHash) this.conflict('INVENTORY_ACTION_ALREADY_COMMITTED');
          return action;
        }
        const now = await this.now(tx);
        if (action.expiresAt <= now) this.conflict('INVENTORY_ACTION_EXPIRED');
        const input = parsePrepare(action.inputJson);
        const prepared = action.previewJson as unknown as Preview;
        if (prepared.blockers.length) this.conflict('INVENTORY_ACTION_PREVIEW_BLOCKED');
        if (input.kind === 'inventory.current_balance') await lockInventoryStock(tx, actor.tenantId, input.lines);
        else await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`inventory-agent-product:${input.product.internalCode}`}, 0))`;
        const current = await this.preview(tx, actor, input, now);
        if (current.blockers.length || actionHash(current) !== actionHash(prepared)) this.conflict('INVENTORY_ACTION_STATE_CHANGED');
        const effects: Array<Record<string, unknown>> = [];
        if (input.kind === 'product.create') {
          const workspace = await this.products.createProductInTransaction(input.product, tx);
          const product = workspace.product;
          const event = await this.audit.recordEventDurably({ actorUserId: actor.id, actorLogin: actor.login,
            action: 'product.created', entityType: 'product', entityId: product.id, entityLabel: product.defaultName,
            detail: { actionId: id, operationId: command.operationId, internalCode: product.internalCode, source: 'inventory_agent' } }, randomUUID(), tx);
          effects.push({ entityType: 'product', id: product.id, internalCode: product.internalCode, auditEventId: event.id });
        } else {
          for (const [index, line] of input.lines.entries()) {
            const effect = current.lines[index];
            if (!effect || effect.productId !== line.productId) this.conflict('INVENTORY_ACTION_STATE_CHANGED');
            if (effect.delta === 0) continue;
            const movement = await this.inventory.createManualMovementInTransaction({
              productId: line.productId, productName: effect.productName, uom: effect.uom, movementType: 'stock_count',
              quantity: Math.abs(effect.delta), countedQuantity: line.countedQuantity,
              serialNumber: line.serialNumber, batchNumber: line.batchNumber,
              note: `Current balance observed ${input.observedAt}; source: ${input.sourceReference}; action: ${id}`,
            }, actor, tx);
            effects.push({ entityType: 'inventory_movement', id: movement.movement.id, ...effect });
          }
        }
        const receipt = { schemaVersion: 1, actionId: id, kind, operationId: command.operationId,
          previewHash: action.previewHash, committedAt: now.toISOString(), effects,
          ...(input.kind === 'inventory.current_balance' ? { sourceReference: input.sourceReference, observedAt: input.observedAt,
            lines: current.lines, excludedProductIds: input.excludedProductIds, kits: input.kits } : {}) };
        await this.audit.recordEventDurably({ actorUserId: actor.id, actorLogin: actor.login,
          action: 'inventory_agent.confirmed', entityType: 'inventory_agent_action', entityId: id, entityLabel: kind,
          detail: receipt }, randomUUID(), tx);
        return tx.inventoryAgentAction.update({ where: { id }, data: { confirmKey: command.operationId, confirmHash,
          committedAt: now, receiptJson: json(receipt) } });
      }, { timeout: 30_000 });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') this.conflict('INVENTORY_ACTION_CONCURRENT_CONFLICT');
      throw error;
    }
    this.products.publishCommittedProduct();
    this.inventory.invalidateCache();
    this.audit.invalidateCache();
    return this.project(result);
  }

  async lookup(actor: AuthUser, kindRaw: unknown, operationIdRaw: string, by: 'prepare' | 'confirm' | 'action' = 'prepare') {
    const kind = actionKind(kindRaw), operationId = uuid(operationIdRaw, 'operationId');
    this.requirePermissions(actor, kind, false);
    const where = { tenantId: actor.tenantId, actorUserId: actor.id, kind,
      ...(by === 'action' ? { id: operationId } : by === 'confirm' ? { confirmKey: operationId } : { prepareKey: operationId }) };
    const action = await this.prisma.inventoryAgentAction.findFirst({ where });
    return action ? this.project(action) : { status: 'missing' as const };
  }

  private async preview(tx: Db, actor: AuthUser, input: PrepareInput, now: Date): Promise<Preview> {
    const preview: Preview = { blockers: [], lines: [] };
    const block = (code: string, productId?: string) => preview.blockers.push({ code, ...(productId ? { productId } : {}) });
    if (input.kind === 'product.create') {
      const candidates = await tx.catalogProduct.findMany({ where: { tenantId: actor.tenantId, OR: [
        { internalCode: { equals: input.product.internalCode, mode: 'insensitive' } },
        ...(input.product.manufacturerPartNumber ? [{ manufacturerPartNumber: input.product.manufacturerPartNumber }] : []),
      ] }, select: { id: true, internalCode: true, defaultName: true }, orderBy: { id: 'asc' } });
      if (candidates.length) block('PRODUCT_ALREADY_EXISTS');
      return { ...preview, candidates, product: input.product };
    }
    if (input.mode !== 'current_balance') block('HISTORICAL_RECONSTRUCTION_UNSUPPORTED');
    if (Date.parse(input.observedAt) > now.getTime()) block('OBSERVATION_IN_FUTURE');
    const mentioned = new Set(input.lines.map((line) => line.productId));
    for (const productId of input.excludedProductIds) if (mentioned.has(productId)) block('EXCLUDED_PRODUCT_INCLUDED', productId);
    for (const kit of input.kits) {
      if (!kit.compositionConfirmed || !kit.componentProductIds.length) block('KIT_COMPOSITION_UNCONFIRMED', kit.kitProductId);
      if ((!kit.complete && mentioned.has(kit.kitProductId)) || (mentioned.has(kit.kitProductId) && kit.componentProductIds.some((id) => mentioned.has(id)))) block('KIT_COMPONENT_DOUBLE_COUNT', kit.kitProductId);
      for (const id of kit.componentProductIds) if (!kit.complete && !mentioned.has(id) && !input.excludedProductIds.includes(id)) block('KIT_COMPONENT_UNACCOUNTED', id);
    }
    const identities = new Set<string>();
    for (const line of input.lines) {
      const identity = `${line.productId}:${line.serialNumber ?? ''}:${line.batchNumber ?? ''}`;
      if (identities.has(identity)) block('DUPLICATE_STOCK_IDENTITY', line.productId);
      identities.add(identity);
      const product = await tx.catalogProduct.findFirst({ where: { tenantId: actor.tenantId, id: line.productId } });
      if (!product) { block('PRODUCT_NOT_FOUND', line.productId); continue; }
      if (line.uom !== product.baseUomCode) block('PRODUCT_UNIT_MISMATCH', line.productId);
      if (!product.tracksSerial && !product.tracksBatch && (!line.wholeProductAcknowledged || line.serialNumber || line.batchNumber)) block('WHOLE_PRODUCT_ACKNOWLEDGEMENT_REQUIRED', line.productId);
      if ((product.tracksSerial !== Boolean(line.serialNumber)) || (product.tracksBatch !== Boolean(line.batchNumber))) block('PRODUCT_TRACKING_IDENTITY_REQUIRED', line.productId);
      if (product.tracksSerial && line.countedQuantity !== 0 && line.countedQuantity !== 1) block('SERIAL_QUANTITY_INVALID', line.productId);
      if (line.countedQuantity === 0 && !line.serialNumber && !line.batchNumber) block('ZERO_COUNT_REQUIRES_TRACKED_IDENTITY', line.productId);
      const movements = await tx.logInventoryMovement.findMany({ where: { tenantId: actor.tenantId, productId: line.productId }, orderBy: { id: 'asc' } });
      const allocations = await tx.logInventoryAllocation.findMany({ where: { tenantId: actor.tenantId, productId: line.productId }, orderBy: { id: 'asc' } });
      const relevant = movements.filter((row) => (!line.serialNumber || row.serialNumber === line.serialNumber) && (!line.batchNumber || row.batchNumber === line.batchNumber));
      if (relevant.some((row) => row.effectiveAt.getTime() > Date.parse(input.observedAt))) block('OBSERVATION_PRECEDES_MOVEMENT', line.productId);
      const before = positionFromMovements(relevant).onHand, delta = new Prisma.Decimal(line.countedQuantity).sub(before);
      const snapshot = actionHash({ product: { id: product.id, name: product.defaultName, unit: product.baseUomCode, serial: product.tracksSerial, batch: product.tracksBatch },
        movements: json(movements), allocations: json(allocations) });
      preview.lines.push({ productId: product.id, productName: product.defaultName, uom: product.baseUomCode,
        before: before.toNumber(), countedQuantity: line.countedQuantity, delta: delta.toNumber(), snapshot });
    }
    return preview;
  }

  private project(action: InventoryAgentAction) {
    const preview = action.previewJson as unknown as Preview;
    return { actionId: action.id, kind: action.kind, operationId: action.prepareKey, previewHash: action.previewHash,
      status: action.committedAt ? 'committed' : preview.blockers.length ? 'blocked' : action.expiresAt.getTime() <= Date.now() ? 'expired' : 'prepared',
      expiresAt: action.expiresAt.toISOString(), preview, receipt: action.receiptJson };
  }
  private owner(action: InventoryAgentAction, actor: AuthUser) {
    if (action.tenantId !== actor.tenantId || action.actorUserId !== actor.id) throw new NotFoundException({ code: 'INVENTORY_ACTION_NOT_FOUND' });
  }
  private conflict(code: string): never { throw new ConflictException({ code }); }
  private async now(tx: Db): Promise<Date> {
    const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp()::timestamp(3) AS now`;
    if (!clock) throw new ServiceUnavailableException({ code: 'INVENTORY_ACTION_CLOCK_UNAVAILABLE' });
    return clock.now;
  }
  private async operationLock(tx: Db, actor: AuthUser, kind: AgentActionKind, key: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`inventory-agent:${actor.tenantId}:${kind}:${key}`}, 0))`;
  }
}
