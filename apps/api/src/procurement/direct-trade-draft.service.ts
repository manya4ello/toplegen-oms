import { contractSelect, visibleContract } from './direct-trade-contract';
import { createHash, randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type ProcDirectTradeDraft } from '@prisma/client';
import { isHumanPrincipal, type AuthUser } from '../auth/auth.types';
import { getPricingPermissions } from '../auth/sensitive-pricing';
import { noIdempotencyEffect } from '../common/idempotency-retention';
import { withDirectTradeCostVisibility } from './direct-trade-cost-visibility';
import { IdempotencyService, stableStringify } from '../common/idempotency.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { DirectTradeRecordService, type StoredSource } from './direct-trade-record.service';
import type { DirectTradeDraftInput } from './direct-trade-record.types';
import { DirectTradeSourceMailService } from './direct-trade-source-mail';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const draftNumber = (id: string) => `DRAFT-${id}`;
const payloadOf = (row: ProcDirectTradeDraft) => row.payload as unknown as DirectTradeDraftInput;
const patchFields = new Set(['expectedUpdatedAt', 'supplierCompanyId', 'supplierCompanyName', 'purchaseCurrencyCode',
  'purchaseGoodsAmount', 'purchaseAdditionalCost', 'purchaseTotalAmount', 'lines', 'contractId', 'shipmentIds']);

function keyOf(value: string | undefined) {
  const key = value?.trim();
  if (!key || key.length > 160) throw new BadRequestException('Idempotency-Key is required (max 160 characters)');
  return key;
}

function revision(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new BadRequestException('expectedUpdatedAt must be the revision from the open draft.');
  }
  return value;
}

function hasPurchasePrices(input: DirectTradeDraftInput) {
  return [input.purchaseGoodsAmount, input.purchaseAdditionalCost, input.purchaseTotalAmount,
    ...input.lines.map(line => line.purchaseUnitPrice)].some(value => value != null);
}

function storedSource(row: ProcDirectTradeDraft): StoredSource {
  return { sourceThreadId: row.sourceThreadId, sourceMessageId: row.sourceMessageId,
    ...(row.sourceMailJson != null && { sourceMailJson: row.sourceMailJson as Prisma.InputJsonValue }) };
}

@Injectable()
export class DirectTradeDraftService {
  constructor(
    private readonly db: PrismaService, private readonly context: TenantContextService,
    private readonly records: DirectTradeRecordService, private readonly mail: DirectTradeSourceMailService,
    private readonly audit: AuditService, private readonly idempotency: IdempotencyService,
  ) {}

  private tenant(actor: AuthUser) {
    const tenantId = this.context.getTenantId();
    if (actor.tenantId !== tenantId || !isHumanPrincipal(actor.principalType) || actor.portalCompanyId || actor.portalRole) {
      throw new ForbiddenException('Trade drafts require a staff member of the active organization');
    }
    return tenantId;
  }

  private async view(row: ProcDirectTradeDraft, actor: AuthUser) {
    const common = { id: row.id, recordNo: row.confirmedRecordNo ?? draftNumber(row.id),
      createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
    if (row.confirmedRecordNo) return { ...common, status: 'confirmed' as const };
    const sourceMail = await this.mail.view(actor, row);
    const { contractId, shipmentIds, ...facts } = payloadOf(row);
    const contract = contractId && actor.permissions.includes('companies.read')
      ? await this.db.crmContract.findFirst({ where: { ...visibleContract(actor), id: contractId }, select: contractSelect })
      : null;
    return withDirectTradeCostVisibility({ ...facts, ...(contract && { contract, contractId: contract.id,
      ...(actor.permissions.includes('shipment.read') && shipmentIds && { shipmentIds }) }), ...common, status: 'draft' as const, sourceMail,
      sourceThreadId: sourceMail?.threadId ?? null, sourceMessageId: sourceMail?.messageId ?? null }, actor);
  }

  async get(id: string, actor: AuthUser) {
    const row = await this.db.procDirectTradeDraft.findFirst({ where: { id, tenantId: this.tenant(actor) } });
    if (!row) throw new NotFoundException('Trade draft not found');
    return this.view(row, actor);
  }

  async list(actor: AuthUser, query: string | undefined, limit: number, offset: number) {
    const tenantId = this.tenant(actor);
    const q = query?.trim().slice(0, 200);
    const where: Prisma.ProcDirectTradeDraftWhereInput = { tenantId, confirmedRecordNo: null,
      ...(q && { searchText: { contains: q, mode: 'insensitive' } }) };
    const [total, rows] = await this.db.$transaction([
      this.db.procDirectTradeDraft.count({ where }),
      this.db.procDirectTradeDraft.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: limit, skip: offset }),
    ], { isolationLevel: 'RepeatableRead' });
    const items = await Promise.all(rows.map(row => this.view(row, actor)));
    const hasMore = offset + items.length < total;
    return { items, total, limit, offset, hasMore, nextOffset: hasMore ? offset + items.length : null };
  }

  private async facts(tx: Prisma.TransactionClient, actor: AuthUser, input: DirectTradeDraftInput, id: string, source?: StoredSource) {
    if (input.saleTotalAmount !== undefined && !input.saleCurrencyCode) throw new BadRequestException('Sale amount requires a currency');
    const supplier = await this.records.draftSupplier(tx, actor.tenantId, input);
    const { customer, sourceData } = await this.records.relatedFacts(tx, input, actor, supplier?.id ?? null, source);
    // Mailbox evidence is stored separately and projected only with the current reader's permissions.
    const { sourceMail, sourceThreadId, sourceMessageId, ...facts } = input;
    const payload = { ...facts, supplierCompanyId: supplier?.id ?? undefined, supplierCompanyName: supplier?.name,
      customerCompanyId: customer?.id ?? undefined, customerCompanyName: customer?.name };
    const searchText = [draftNumber(id), supplier?.name, customer?.name, input.purchaseReference, input.saleReference,
      input.trackingRef, ...input.lines.flatMap(line => [line.description, line.supplierSku, line.customerSku])].filter(Boolean).join('\n');
    return { payload: JSON.parse(JSON.stringify(payload)) as Prisma.InputJsonValue, searchText, ...sourceData };
  }

  async create(raw: DirectTradeDraftInput, actor: AuthUser, idempotencyKey?: string, lookup = false,
    expectedTenant?: string, expectedUser?: string) {
    const tenantId = this.tenant(actor);
    if ((expectedTenant !== undefined || expectedUser !== undefined) && (expectedTenant !== tenantId || expectedUser !== actor.id)) {
      throw new ForbiddenException('Direct trade operation owner changed');
    }
    const keyHash = hash(keyOf(idempotencyKey));
    const input = this.records.normalize(raw, true);
    const requestHash = hash(stableStringify(input));
    const { row, auditEvent } = await this.db.$transaction(async tx => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${'trade-draft-create:' + tenantId + ':' + actor.id + ':' + keyHash}, 0))`);
      const found = await tx.procDirectTradeDraft.findFirst({ where: { tenantId, createdByUserId: actor.id, operationKeyHash: keyHash } });
      if (found) {
        if (found.requestHash !== requestHash) throw new ConflictException('Idempotency-Key was used for another trade draft');
        return { row: found, auditEvent: null };
      }
      if (lookup) throw new NotFoundException('Trade draft operation not found');
      if (hasPurchasePrices(input) && !getPricingPermissions(actor).cost) {
        throw new ForbiddenException('Entering purchase prices requires pricing.cost.read');
      }
      const id = randomUUID();
      const facts = await this.facts(tx, actor, input, id);
      const created = await tx.procDirectTradeDraft.create({ data: { id, tenantId, createdByUserId: actor.id, operationKeyHash: keyHash, requestHash, ...facts } });
      const event = await this.audit.recordEventDurably({ actorUserId: actor.id, actorLogin: actor.login,
        action: 'procurement.direct_trade_draft_created', entityType: 'direct_trade_draft', entityId: id,
        entityLabel: draftNumber(id), detail: { mode: input.mode, lineCount: input.lines.length } }, randomUUID(), tx);
      return { row: created, auditEvent: event };
    });
    if (auditEvent) this.audit.rememberEvent(auditEvent);
    return this.view(row, actor);
  }

  private async lock(tx: Prisma.TransactionClient, tenantId: string, id: string) {
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${'trade-draft:' + tenantId + ':' + id}, 0))`);
    const row = await tx.procDirectTradeDraft.findFirst({ where: { tenantId, id } });
    if (!row) throw new NotFoundException('Trade draft not found');
    return row;
  }

  async update(id: string, body: Record<string, unknown>, actor: AuthUser, key?: string) {
    const tenantId = this.tenant(actor);
    if (!body || Object.keys(body).some(name => !patchFields.has(name))) throw new BadRequestException('Unsupported draft patch');
    const expected = revision(body.expectedUpdatedAt);
    const { expectedUpdatedAt, ...changes } = body;
    if (!Object.keys(changes).length) throw new BadRequestException('Supply at least one draft change');
    if (!getPricingPermissions(actor).cost && ['purchaseGoodsAmount', 'purchaseAdditionalCost', 'purchaseTotalAmount'].some(k => k in changes)) {
      throw new ForbiddenException('Editing purchase prices requires pricing.cost.read');
    }
    await this.idempotency.run({ tenantId, userId: actor.id, key: keyOf(key), method: 'PATCH', path: '/direct-trade-drafts/' + id, requestBody: body }, async () => {
      const auditEvent = await this.db.$transaction(async tx => {
        const row = await this.lock(tx, tenantId, id);
        if (row.confirmedRecordNo || row.updatedAt.toISOString() !== expected) throw noIdempotencyEffect(new ConflictException({ code: 'DIRECT_TRADE_DRAFT_CHANGED', message: 'Trade draft changed; reopen it before saving' }));
        const original = payloadOf(row);
        if (!getPricingPermissions(actor).cost && 'purchaseCurrencyCode' in changes &&
          changes.purchaseCurrencyCode !== original.purchaseCurrencyCode && hasPurchasePrices(original)) {
          throw noIdempotencyEffect(new ForbiddenException('Changing the currency of priced purchases requires pricing.cost.read'));
        }
        const values = { ...original, ...changes } as DirectTradeDraftInput;
        if ('contractId' in changes || 'shipmentIds' in changes) {
          if (!actor.permissions.includes('companies.read') ||
              (original.shipmentIds?.length && !actor.permissions.includes('shipment.read'))) {
            throw noIdempotencyEffect(new ForbiddenException('Insufficient permission to change the draft contract link'));
          }
          if (original.contractId && !await tx.crmContract.findFirst({
            where: { ...visibleContract(actor), id: original.contractId }, select: { id: true },
          })) {
            throw noIdempotencyEffect(new NotFoundException('Contract not found'));
          }
          if (changes.contractId === null) {
            if ('shipmentIds' in changes && (!Array.isArray(changes.shipmentIds) || changes.shipmentIds.length)) {
              throw noIdempotencyEffect(new BadRequestException('Clear all shipment links when removing the contract'));
            }
            delete values.contractId;
            delete values.shipmentIds;
          } else if ('contractId' in changes && changes.contractId !== original.contractId && !('shipmentIds' in changes)) {
            delete values.shipmentIds;
          }
        }
        // Clearing/replacing a selected company must not silently retain its former fallback label.
        if ('supplierCompanyId' in changes && !('supplierCompanyName' in changes)) delete values.supplierCompanyName;
        if ('supplierCompanyName' in changes && !('supplierCompanyId' in changes)) delete values.supplierCompanyId;
        // All validation, reference resolution and permission checks precede the first write.
        let facts: Awaited<ReturnType<DirectTradeDraftService['facts']>>;
        try {
          const normalized = this.records.normalize(values, true);
          if (!getPricingPermissions(actor).cost && 'lines' in changes &&
            [...original.lines, ...normalized.lines].some(line => line.purchaseUnitPrice != null)) {
            throw noIdempotencyEffect(new ForbiddenException('Editing priced purchase lines requires pricing.cost.read'));
          }
          facts = await this.facts(tx, actor, normalized, id, storedSource(row));
        } catch (err) {
          if (err instanceof BadRequestException || err instanceof ForbiddenException || err instanceof NotFoundException || err instanceof ConflictException) {
            throw noIdempotencyEffect(err);
          }
          throw err;
        }
        const updatedAt = new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1));
        await tx.procDirectTradeDraft.update({ where: { id, tenantId }, data: { ...facts, updatedAt } });
        return this.audit.recordEventDurably({ actorUserId: actor.id, actorLogin: actor.login,
          action: 'procurement.direct_trade_draft_updated', entityType: 'direct_trade_draft', entityId: id,
          entityLabel: draftNumber(id), detail: { changedFields: Object.keys(changes) } }, randomUUID(), tx);
      });
      this.audit.rememberEvent(auditEvent);
      return { id };
    });
    return this.get(id, actor);
  }

  async confirm(id: string, expectedUpdatedAt: unknown, actor: AuthUser, key?: string) {
    const tenantId = this.tenant(actor);
    const expected = revision(expectedUpdatedAt);
    keyOf(key);
    const auditEvent = await this.db.$transaction(async tx => {
      const row = await this.lock(tx, tenantId, id);
      // This draft's stable ID is itself a permanent confirmation fence.
      if (row.confirmedRecordNo) return null;
      if (row.updatedAt.toISOString() !== expected) throw new ConflictException({ code: 'DIRECT_TRADE_DRAFT_CHANGED', message: 'Trade draft changed; reopen it before confirming' });
      const facts = payloadOf(row);
      if (hasPurchasePrices(facts) && !getPricingPermissions(actor).cost) {
        throw new ForbiddenException('Confirming a priced draft requires pricing.cost.read');
      }
      const input = this.records.normalize(facts);
      const inserted = await this.records.insertRecord(tx, input, actor, id, null, null, storedSource(row));
      await tx.procDirectTradeDraft.update({ where: { tenantId, id }, data: { confirmedRecordNo: inserted.row.recordNo,
        payload: {}, searchText: '', sourceMailJson: Prisma.DbNull, sourceThreadId: null, sourceMessageId: null } });
      return inserted.auditEvent;
    });
    if (auditEvent) this.audit.rememberEvent(auditEvent);
    return withDirectTradeCostVisibility(await this.records.get(id, actor), actor);
  }
}
