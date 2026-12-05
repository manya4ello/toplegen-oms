import { vatOnNet } from './vat-amount';
import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { purchaseOrderInboundLockKey } from '../procurement/purchase-order-inbound-lock';
import { AuditService } from '../users/audit.service';
import type {
  UpsertVatRecoveryDto,
  UpsertVatRuleDto,
  VatCalculation,
  VatRuleDto,
} from './vat.types';

/**
 * Per-country built-in VAT defaults (BUG-108).
 *
 * Used as a fallback when a tenant has no persisted rules — we surface
 * only the rules that match the tenant's `country`, so a Russian tenant
 * doesn't get a "VAT 18%" Israeli rule cluttering the list (and vice
 * versa). Wildcard zero is always included.
 *
 * Rates as of 2026:
 *   - IL: 18% standard (Israeli VAT, set by the Knesset; raised from 17%
 *     on Jan 1 2025). This is only the built-in fallback for a tenant with
 *     no persisted rules — a tenant that has its own row in `VatRule` keeps
 *     whatever it configured, and changes it under Settings -> VAT.
 *   - RU: 22% standard (raised from 20% effective Jan 1 2026), 10%
 *     reduced (food/medical/children's goods), 0% export.
 *
 * Other countries get only the wildcard zero rule — admin must add
 * standard rate manually with the correct percentage for that country.
 */
const COUNTRY_VAT_DEFAULTS: Record<string, ReadonlyArray<VatRuleDto>> = {
  IL: [
    { id: 'default-il', countryCode: 'IL', ruleType: 'standard', rate: 0.18, label: 'VAT 18%', isDefault: true, isActive: true },
  ],
  RU: [
    { id: 'default-ru-22', countryCode: 'RU', ruleType: 'standard', rate: 0.22, label: 'НДС 22%', isDefault: true, isActive: true },
    { id: 'default-ru-10', countryCode: 'RU', ruleType: 'reduced', rate: 0.10, label: 'НДС 10%', isDefault: false, isActive: true },
  ],
};

const WILDCARD_ZERO_RULE: VatRuleDto = {
  id: 'default-zero', countryCode: '*', ruleType: 'zero', rate: 0, label: 'VAT 0% / Exempt', isDefault: false, isActive: true,
};

function defaultsForCountry(country: string | null | undefined): VatRuleDto[] {
  const upper = (country ?? '').trim().toUpperCase();
  const countrySpecific = COUNTRY_VAT_DEFAULTS[upper] ?? [];
  return [...countrySpecific, WILDCARD_ZERO_RULE];
}

@Injectable()
export class VatService implements OnModuleInit {
  // In-memory store per tenant (keyed by tenantId)
  private rulesByTenant: Map<string, VatRuleDto[]> = new Map();

  constructor(
    private readonly prismaService: PrismaService,
    private readonly tenantContext: TenantContextService,
    @Optional()
    private readonly auditService?: AuditService,
  ) {}

  async onModuleInit(): Promise<void> {
    // Rules are loaded lazily per-tenant on first access
  }

  private async resolveTenantCountry(tenantId: string): Promise<string | null> {
    if (!this.prismaService.connectionEnabled) return null;
    const tenant = await this.prismaService.tenant.findUnique({
      where: { id: tenantId },
      select: { country: true },
    });
    return tenant?.country ?? null;
  }

  private async loadRulesForTenant(tenantId: string): Promise<VatRuleDto[]> {
    if (this.rulesByTenant.has(tenantId)) {
      return this.rulesByTenant.get(tenantId)!;
    }

    if (!this.prismaService.connectionEnabled) {
      return [];
    }

    const rows = await this.prismaService.vatRule.findMany({
      where: { tenantId, isActive: true },
      orderBy: [{ countryCode: 'asc' }, { ruleType: 'asc' }],
    });

    const rules: VatRuleDto[] = rows.map((r) => ({
      id: r.id,
      countryCode: r.countryCode,
      ruleType: r.ruleType as VatRuleDto['ruleType'],
      rate: Number(r.rate),
      label: r.label,
      isDefault: r.isDefault,
      isActive: r.isActive,
    }));

    this.rulesByTenant.set(tenantId, rules);
    return rules;
  }

  private invalidateCache(tenantId: string): void {
    this.rulesByTenant.delete(tenantId);
  }

  async list(tenantId: string): Promise<VatRuleDto[]> {
    const persisted = await this.loadRulesForTenant(tenantId);

    if (!this.prismaService.connectionEnabled || persisted.length === 0) {
      // Return defaults merged with any in-memory changes
      const cached = this.rulesByTenant.get(tenantId) ?? [];
      if (cached.length > 0) return cached;
      const country = await this.resolveTenantCountry(tenantId);
      return defaultsForCountry(country);
    }

    return persisted;
  }

  async getDefaultForCountry(tenantId: string, countryCode: string): Promise<VatRuleDto | null> {
    const rules = await this.list(tenantId);
    const active = rules.filter((r) => r.isActive);

    const wanted = countryCode.trim().toUpperCase();
    const forCountry = active.filter((r) => r.countryCode.trim().toUpperCase() === wanted);
    const exact = forCountry.find((r) => r.isDefault);
    if (exact) return exact;

    // Second: any active rule for this country (prefer standard)
    const standard = forCountry.find((r) => r.ruleType === 'standard');
    if (standard) return standard;
    if (forCountry.length > 0) return forCountry[0]!;

    // Third: wildcard
    const wildcard = active.find((r) => r.countryCode === '*' && r.isDefault);
    if (wildcard) return wildcard;
    const anyWildcard = active.find((r) => r.countryCode === '*');
    if (anyWildcard) return anyWildcard;

    return null;
  }

  async upsert(tenantId: string, dto: UpsertVatRuleDto): Promise<VatRuleDto> {
    const now = new Date();

    if (this.prismaService.connectionEnabled) {
      if (dto.id && !dto.id.startsWith('default-')) {
        const result = await this.prismaService.vatRule.updateMany({
          where: { id: dto.id, tenantId },
          data: {
            countryCode: dto.countryCode,
            ruleType: dto.ruleType,
            rate: dto.rate,
            label: dto.label,
            isDefault: dto.isDefault ?? false,
            updatedAt: now,
          },
        });
        if (result.count === 0) throw new NotFoundException('VAT rule not found');
        this.invalidateCache(tenantId);
        const updated = await this.prismaService.vatRule.findFirst({ where: { id: dto.id, tenantId } });
        return {
          id: updated!.id,
          countryCode: updated!.countryCode,
          ruleType: updated!.ruleType as VatRuleDto['ruleType'],
          rate: Number(updated!.rate),
          label: updated!.label,
          isDefault: updated!.isDefault,
          isActive: updated!.isActive,
        };
      } else {
        const created = await this.prismaService.vatRule.create({
          data: {
            tenantId,
            countryCode: dto.countryCode,
            ruleType: dto.ruleType,
            rate: dto.rate,
            label: dto.label,
            isDefault: dto.isDefault ?? false,
            isActive: true,
            updatedAt: now,
          },
        });
        this.invalidateCache(tenantId);
        return {
          id: created.id,
          countryCode: created.countryCode,
          ruleType: created.ruleType as VatRuleDto['ruleType'],
          rate: Number(created.rate),
          label: created.label,
          isDefault: created.isDefault,
          isActive: created.isActive,
        };
      }
    }

    // In-memory fallback. We don't know the tenant's country here without
    // a DB lookup (which is unavailable when prisma is disconnected), so
    // start from an empty cache and let the caller's upsert seed whatever
    // rules they want. This path is only used in dev / tests.
    const cached = this.rulesByTenant.get(tenantId) ?? [];
    const rule: VatRuleDto = {
      id: dto.id ?? `mem-${Date.now()}`,
      countryCode: dto.countryCode,
      ruleType: dto.ruleType,
      rate: dto.rate,
      label: dto.label,
      isDefault: dto.isDefault ?? false,
      isActive: true,
    };

    const idx = cached.findIndex((r) => r.id === rule.id);
    if (idx !== -1) {
      cached[idx] = rule;
    } else {
      cached.push(rule);
    }
    this.rulesByTenant.set(tenantId, cached);
    return rule;
  }

  async delete(tenantId: string, ruleId: string): Promise<void> {
    if (ruleId.startsWith('default-')) {
      throw new BadRequestException('Cannot delete built-in default VAT rules');
    }

    if (this.prismaService.connectionEnabled) {
      const result = await this.prismaService.vatRule.updateMany({
        where: { id: ruleId, tenantId },
        data: { isActive: false, updatedAt: new Date() },
      });
      if (result.count === 0) throw new NotFoundException('VAT rule not found');
      this.invalidateCache(tenantId);
      return;
    }

    // In-memory fallback
    const cached = this.rulesByTenant.get(tenantId) ?? [];
    const idx = cached.findIndex((r) => r.id === ruleId);
    if (idx !== -1) {
      cached.splice(idx, 1);
      this.rulesByTenant.set(tenantId, cached);
    }
  }

  async listRecoveries() {
    const tenantId = this.tenantContext.getTenantId();
    const [rows, availableSources] = await Promise.all([
      this.prismaService.finVatRecovery.findMany({
        where: { tenantId },
        include: {
          sourceFiscalDocument: {
            select: { docNo: true, docType: true, issuedAt: true },
          },
          sourcePurchaseOrder: { select: { poNo: true } },
        },
        orderBy: { updatedAt: 'desc' },
      }),
      this.prismaService.fiscalDocument.findMany({
        where: {
          tenantId,
          vatAmount: { not: null },
          vatRecovery: { is: null },
          OR: [
            { entityType: 'supplier_invoice' },
            {
              entityType: null,
              docType: { startsWith: 'supplier_' },
            },
          ],
        },
        select: {
          id: true,
          docNo: true,
          docType: true,
          companyName: true,
          currencyCode: true,
          vatAmount: true,
          provider: true,
          issuedAt: true,
        },
        orderBy: { issuedAt: 'desc' },
        take: 100,
      }),
    ]);
    return {
      items: rows.map((row) => this.toRecovery(row)),
      availableSources: availableSources.map((source) => ({
        id: source.id,
        docNo: source.docNo,
        docType: source.docType,
        companyName: source.companyName,
        currencyCode: source.currencyCode,
        vatAmount: source.vatAmount?.toFixed(2) ?? null,
        provider: source.provider,
        issuedAt: source.issuedAt.toISOString(),
      })),
      generatedAt: new Date().toISOString(),
    };
  }

  async upsertRecovery(input: UpsertVatRecoveryDto, actor: AuthUser) {
    const tenantId = this.assertActor(actor);
    this.assertUuid(input.sourceFiscalDocumentId, 'sourceFiscalDocumentId');
    if (input.sourcePurchaseOrderId) {
      this.assertUuid(input.sourcePurchaseOrderId, 'sourcePurchaseOrderId');
    }
    const statuses = new Set([
      'calculated',
      'claimable',
      'submitted',
      'confirmed',
      'expected',
      'received',
      'unavailable',
    ]);
    if (!statuses.has(input.status)) {
      throw new BadRequestException('Invalid VAT recovery status');
    }
    if (input.status === 'unavailable' && !input.unavailableReason?.trim()) {
      throw new BadRequestException(
        'unavailableReason is required for unavailable VAT recovery',
      );
    }
    const sourceFreshAt = input.sourceFreshAt
      ? this.dateTime(input.sourceFreshAt, 'sourceFreshAt')
      : undefined;
    const expectedAt = input.expectedAt
      ? this.dateTime(input.expectedAt, 'expectedAt')
      : null;
    const outcome = await this.serializable(
      async (tx) => {
        await tx.$executeRaw(
          Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`vat-recovery:${tenantId}:${input.sourceFiscalDocumentId}`}, 0))`,
        );
        const fiscalDocument = await tx.fiscalDocument.findFirst({
          where: { id: input.sourceFiscalDocumentId, tenantId },
        });
        if (!fiscalDocument) {
          throw new NotFoundException('Fiscal document not found');
        }
        const supplierFiscalDocument =
          fiscalDocument.entityType === 'supplier_invoice' ||
          (fiscalDocument.entityType === null &&
            fiscalDocument.docType.toLowerCase().startsWith('supplier_'));
        if (!supplierFiscalDocument) {
          throw new BadRequestException(
            'VAT recovery requires a supplier fiscal document',
          );
        }
        const existing = await tx.finVatRecovery.findUnique({
          where: { sourceFiscalDocumentId: fiscalDocument.id },
        });
        const sourcePurchaseOrderId = input.sourcePurchaseOrderId ?? existing?.sourcePurchaseOrderId ?? null;
        if (sourcePurchaseOrderId) {
          await tx.$executeRaw(
            Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${purchaseOrderInboundLockKey(tenantId, sourcePurchaseOrderId)}))`,
          );
          // A cancellation may commit while this Serializable transaction is
          // waiting on the advisory lock. Lock the row to reject a stale snapshot.
          const [purchaseOrder] = await tx.$queryRaw<Array<{ status: string }>>(
            Prisma.sql`SELECT status FROM proc_purchase_orders
              WHERE id = ${sourcePurchaseOrderId}::uuid AND "tenantId" = ${tenantId} FOR SHARE`,
          );
          if (!purchaseOrder) throw new NotFoundException('Purchase order not found');
          if (purchaseOrder.status === 'cancelled') {
            throw new ConflictException('Purchase order is cancelled');
          }
        }
        if (input.status !== 'unavailable' && fiscalDocument.vatAmount === null) {
          throw new ConflictException(
            'VAT amount is unavailable on the source fiscal document',
          );
        }
        if (existing && input.expectedRevision === undefined) {
          throw new BadRequestException(
            'expectedRevision is required when updating VAT recovery',
          );
        }
        if (
          existing &&
          input.expectedRevision !== undefined &&
          input.expectedRevision !== existing.revision
        ) {
          throw new ConflictException(
            `VAT recovery revision is stale: expected ${input.expectedRevision}, current ${existing.revision}`,
          );
        }
        const now = new Date();
        const timestamps = {
          submittedAt:
            input.status === 'submitted'
              ? existing?.submittedAt ?? now
              : existing?.submittedAt ?? null,
          confirmedAt:
            input.status === 'confirmed'
              ? existing?.confirmedAt ?? now
              : existing?.confirmedAt ?? null,
          expectedAt:
            expectedAt ??
            (input.status === 'expected' ? existing?.expectedAt ?? now : existing?.expectedAt ?? null),
          receivedAt:
            input.status === 'received'
              ? existing?.receivedAt ?? now
              : existing?.receivedAt ?? null,
        };
        const data = {
          tenantId,
          sourcePurchaseOrderId,
          companyId: fiscalDocument.companyId,
          status: input.status,
          currencyCode: fiscalDocument.currencyCode,
          vatAmount:
            input.status === 'unavailable' ? null : fiscalDocument.vatAmount,
          source: fiscalDocument.provider,
          sourceReference: fiscalDocument.docNo,
          sourceFreshAt: sourceFreshAt ?? existing?.sourceFreshAt ?? null,
          unavailableReason:
            input.status === 'unavailable'
              ? input.unavailableReason!.trim()
              : null,
          ...timestamps,
          evidenceJson: {
            ...this.jsonObject(existing?.evidenceJson),
            ...(input.evidence ?? {}),
            fiscalDocumentId: fiscalDocument.id,
            fiscalDocumentNo: fiscalDocument.docNo,
            fiscalDocumentType: fiscalDocument.docType,
          },
        };
        const recovery = existing
          ? await tx.finVatRecovery.update({
              where: { id: existing.id },
              data: { ...data, revision: { increment: 1 } },
              include: {
                sourceFiscalDocument: {
                  select: { docNo: true, docType: true, issuedAt: true },
                },
                sourcePurchaseOrder: { select: { poNo: true } },
              },
            })
          : await tx.finVatRecovery.create({
              data: {
                id: randomUUID(),
                sourceFiscalDocumentId: fiscalDocument.id,
                ...data,
                revision: 1,
              },
              include: {
                sourceFiscalDocument: {
                  select: { docNo: true, docType: true, issuedAt: true },
                },
                sourcePurchaseOrder: { select: { poNo: true } },
              },
            });
        const audit = this.auditService
          ? await this.auditService.recordEventDurably(
              {
                actorUserId: actor.id,
                actorLogin: actor.login,
                action: 'vat_recovery.updated',
                entityType: 'vat_recovery',
                entityId: recovery.id,
                entityLabel: fiscalDocument.docNo,
                detail: {
                  status: recovery.status,
                  revision: recovery.revision,
                  currencyCode: recovery.currencyCode,
                  vatAmount: recovery.vatAmount?.toFixed(2) ?? null,
                  source: recovery.source,
                  sourceFreshAt: recovery.sourceFreshAt?.toISOString() ?? null,
                },
              },
              randomUUID(),
              tx,
            )
          : null;
        return { recovery, audit };
      },
    );
    if (outcome.audit && this.auditService) {
      this.auditService.rememberEvent(outcome.audit);
    }
    return this.toRecovery(outcome.recovery);
  }

  private toRecovery(row: any) {
    const freshnessAt = row.sourceFreshAt ?? row.updatedAt;
    const ageSeconds = Math.max(
      0,
      Math.floor((Date.now() - freshnessAt.getTime()) / 1000),
    );
    return {
      id: row.id,
      sourceFiscalDocumentId: row.sourceFiscalDocumentId,
      sourceFiscalDocumentNo:
        row.sourceFiscalDocument?.docNo ?? row.sourceReference,
      sourceFiscalDocumentType: row.sourceFiscalDocument?.docType ?? null,
      sourcePurchaseOrderId: row.sourcePurchaseOrderId,
      sourcePurchaseOrderNo: row.sourcePurchaseOrder?.poNo ?? null,
      companyId: row.companyId,
      status: row.status,
      currencyCode: row.currencyCode,
      vatAmount: row.vatAmount?.toFixed(2) ?? null,
      source: row.source,
      sourceReference: row.sourceReference,
      sourceFreshAt: row.sourceFreshAt?.toISOString() ?? null,
      freshness: {
        at: freshnessAt.toISOString(),
        ageSeconds,
        stale: ageSeconds > 86_400,
      },
      unavailableReason: row.unavailableReason,
      submittedAt: row.submittedAt?.toISOString() ?? null,
      confirmedAt: row.confirmedAt?.toISOString() ?? null,
      expectedAt: row.expectedAt?.toISOString() ?? null,
      receivedAt: row.receivedAt?.toISOString() ?? null,
      revision: row.revision,
      evidence: row.evidenceJson,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private assertActor(actor: AuthUser): string {
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) {
      throw new ForbiddenException('Actor tenant does not match active tenant');
    }
    this.assertUuid(actor.id, 'actor.id');
    return tenantId;
  }

  private assertUuid(value: unknown, field: string): asserts value is string {
    if (
      typeof value !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        value,
      )
    ) {
      throw new BadRequestException(`${field} must be a UUID`);
    }
  }

  private jsonObject(
    value: Prisma.JsonValue | null | undefined,
  ): Prisma.JsonObject {
    if (!value || Array.isArray(value) || typeof value !== 'object') return {};
    return value as Prisma.JsonObject;
  }

  private dateTime(value: string, field: string): Date {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`${field} must be an ISO date-time`);
    }
    return parsed;
  }

  private async serializable<T>(
    handler: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        return await this.prismaService.$transaction(handler, {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        });
      } catch (error) {
        lastError = error;
        const retryable =
          error instanceof Prisma.PrismaClientKnownRequestError &&
          (error.code === 'P2034' ||
            error.code === 'P2002' ||
            // Prisma exposes serialization failures from raw locking reads as P2010.
            (error.code === 'P2010' && error.meta?.code === '40001'));
        if (!retryable || attempt === 3) throw error;
      }
    }
    throw lastError;
  }

  calculate(amount: number, rateDecimal: number): VatCalculation {
    const net = new Prisma.Decimal(amount).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
    const vat = vatOnNet(net, rateDecimal);
    return { net: net.toNumber(), vat: vat.toNumber(), gross: net.plus(vat).toNumber() };
  }
}
