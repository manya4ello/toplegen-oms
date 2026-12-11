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
import type { AuthUser } from '../auth/auth.types';
import {
  IdempotencyService,
  stableStringify,
} from '../common/idempotency.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import type {
  BalanceAdjustmentDirection,
  BalanceAdjustmentItem,
  BalanceAdjustmentTotal,
  BalanceAdjustmentsResponse,
  CreateBalanceAdjustmentRequest,
  VoidBalanceAdjustmentRequest,
} from './balance-adjustment.types';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DIRECTIONS = new Set<BalanceAdjustmentDirection>([
  'reduces_receivable',
  'reduces_payable',
]);

/**
 * FEAT-135 step 1 — reconciliation-act corrections.
 *
 * A counterparty reconciliation act produces small write-offs that had nowhere
 * to go; the only workaround was faking a Historical Direct Trade, which the
 * entry policy forbids. An adjustment is recorded *beside* the balance: it
 * never touches FinBalanceEntry.openAmount and never enters the AR/AP roll-up,
 * so that roll-up remains a snapshot of issued documents and open orders.
 * The owner confirmed that reconciliation adjustments remain separate from AR/AP.
 * An opening balance source and the approval of both parties are still needed for the full act.
 */
@Injectable()
export class BalanceAdjustmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
  ) {}

  async list(companyId?: string): Promise<BalanceAdjustmentsResponse> {
    this.requireDatabase();
    const tenantId = this.tenantContext.getTenantId();
    const scopedCompanyId = this.optionalUuid(companyId, 'companyId');
    const rows = await this.prisma.finBalanceAdjustment.findMany({
      where: {
        tenantId,
        ...(scopedCompanyId ? { companyId: scopedCompanyId } : {}),
      },
      orderBy: [{ documentDate: 'desc' }, { createdAt: 'desc' }],
    });
    const items = rows.map((row) => this.toItem(row));
    return { items, totals: this.totals(items) };
  }

  async create(
    raw: CreateBalanceAdjustmentRequest,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<BalanceAdjustmentItem> {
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
    let rememberedAudit: Awaited<
      ReturnType<AuditService['recordEventDurably']>
    > | null = null;

    const item = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.finBalanceAdjustment.findUnique({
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
            'Idempotency-Key was already used for a different balance adjustment',
          );
        }
        return this.toItem(existing);
      }

      const company = await tx.crmCompany.findFirst({
        where: { id: input.companyId, tenantId },
        select: { id: true, displayName: true },
      });
      if (!company) throw new NotFoundException('Company not found');

      const row = await tx.finBalanceAdjustment.create({
        data: {
          id: randomUUID(),
          tenantId,
          companyId: company.id,
          companyName: company.displayName,
          direction: input.direction,
          currencyCode: input.currencyCode,
          amount: new Prisma.Decimal(input.amount.toFixed(2)),
          documentDate: input.documentDate,
          documentRef: input.documentRef ?? null,
          reason: input.reason,
          createdByUserId: actor.id,
          createdByName: actor.displayName,
          operationKeyHash,
          requestHash,
        },
      });
      rememberedAudit = await this.audit.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'balances.adjustment_recorded',
          entityType: 'balance_adjustment',
          entityId: row.id,
          entityLabel: `${company.displayName} · ${input.amount.toFixed(2)} ${input.currencyCode}`,
          detail: {
            companyId: company.id,
            direction: input.direction,
            currencyCode: input.currencyCode,
            amount: input.amount.toFixed(2),
            documentDate: input.documentDate,
            documentRef: input.documentRef ?? null,
            reason: input.reason,
            // Stated explicitly so a later reader is not left guessing whether
            // this moved money anywhere.
            sideEffects: 'none: reported beside the balance, roll-up unchanged',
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

  async void(
    id: string,
    raw: VoidBalanceAdjustmentRequest,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<BalanceAdjustmentItem> {
    this.requireDatabase();
    this.requireUuid(id, 'id');
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) {
      throw new ForbiddenException('Actor tenant does not match active tenant');
    }
    const key = this.clean(idempotencyKey, 160);
    if (!key) throw new BadRequestException('Idempotency-Key is required');
    const reason = this.clean(raw?.reason, 1000);
    if (!reason || reason.length < 5) {
      throw new BadRequestException(
        'Void reason must contain at least 5 characters',
      );
    }
    const result = await this.idempotency.run<BalanceAdjustmentItem>(
      {
        tenantId,
        userId: actor.id,
        key,
        method: 'PATCH',
        path: '/balances/adjustments/void',
        requestBody: { adjustmentId: id, reason },
      },
      () => this.performVoid(id, reason, actor, tenantId),
    );
    return result.response;
  }

  private async performVoid(
    id: string,
    reason: string,
    actor: AuthUser,
    tenantId: string,
  ): Promise<BalanceAdjustmentItem> {
    let rememberedAudit: Awaited<
      ReturnType<AuditService['recordEventDurably']>
    > | null = null;
    const item = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.finBalanceAdjustment.findFirst({
        where: { id, tenantId },
      });
      if (!existing) throw noIdempotencyEffect(new NotFoundException('Balance adjustment not found'));
      if (existing.status === 'voided') {
        // Already voided: a retry is a no-op rather than an error, so a second
        // confirm cannot fail after the first one succeeded.
        return this.toItem(existing);
      }
      const row = await tx.finBalanceAdjustment.update({
        where: { id },
        data: {
          status: 'voided',
          voidedAt: new Date(),
          voidedByUserId: actor.id,
          voidedByName: actor.displayName,
          voidReason: reason,
        },
      });
      rememberedAudit = await this.audit.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'balances.adjustment_voided',
          entityType: 'balance_adjustment',
          entityId: id,
          entityLabel: `${existing.companyName} · ${existing.amount.toFixed(2)} ${existing.currencyCode}`,
          detail: { reason, sideEffects: 'none' },
        },
        randomUUID(),
        tx,
      );
      return this.toItem(row);
    });
    if (rememberedAudit) this.audit.rememberEvent(rememberedAudit);
    return item;
  }

  /** Live adjustments only: a voided correction must not keep reducing anything. */
  private totals(items: BalanceAdjustmentItem[]): BalanceAdjustmentTotal[] {
    const byCurrency = new Map<
      string,
      { reducesReceivable: Prisma.Decimal; reducesPayable: Prisma.Decimal }
    >();
    for (const item of items) {
      if (item.status !== 'recorded') continue;
      const bucket = byCurrency.get(item.currencyCode) ?? {
        reducesReceivable: new Prisma.Decimal(0),
        reducesPayable: new Prisma.Decimal(0),
      };
      const amount = new Prisma.Decimal(item.amount);
      if (item.direction === 'reduces_receivable') {
        bucket.reducesReceivable = bucket.reducesReceivable.plus(amount);
      } else {
        bucket.reducesPayable = bucket.reducesPayable.plus(amount);
      }
      byCurrency.set(item.currencyCode, bucket);
    }
    return [...byCurrency.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currencyCode, bucket]) => ({
        currencyCode,
        reducesReceivable: bucket.reducesReceivable.toFixed(2),
        reducesPayable: bucket.reducesPayable.toFixed(2),
      }));
  }

  private normalize(
    raw: CreateBalanceAdjustmentRequest,
  ): Required<Pick<
    CreateBalanceAdjustmentRequest,
    'companyId' | 'direction' | 'currencyCode' | 'amount' | 'documentDate' | 'reason'
  >> & { documentRef?: string } {
    if (!raw) throw new BadRequestException('Request body is required');
    const companyId = this.clean(raw.companyId, 60);
    if (!companyId || !UUID_PATTERN.test(companyId)) {
      throw new BadRequestException('companyId must be a UUID');
    }
    if (!DIRECTIONS.has(raw.direction)) {
      throw new BadRequestException(
        'direction must be reduces_receivable or reduces_payable',
      );
    }
    const currencyCode = this.clean(raw.currencyCode, 3)?.toUpperCase();
    if (!currencyCode || !/^[A-Z]{3}$/.test(currencyCode)) {
      throw new BadRequestException('currencyCode must be a 3-letter code');
    }
    const amount = Number(raw.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException('amount must be a positive number');
    }
    if (amount > 1_000_000_000) {
      throw new BadRequestException('amount is out of range');
    }
    const documentDate = this.clean(raw.documentDate, 10);
    if (!documentDate || !DATE_PATTERN.test(documentDate)) {
      throw new BadRequestException('documentDate must be YYYY-MM-DD');
    }
    // A correction without a stated reason is indistinguishable from a mistake
    // when someone reads it a quarter later.
    const reason = this.clean(raw.reason, 1000);
    if (!reason || reason.length < 5) {
      throw new BadRequestException(
        'reason must contain at least 5 characters',
      );
    }
    const documentRef = this.clean(raw.documentRef, 120);
    return {
      companyId,
      direction: raw.direction,
      currencyCode,
      amount,
      documentDate,
      reason,
      ...(documentRef ? { documentRef } : {}),
    };
  }

  private toItem(row: {
    id: string;
    companyId: string;
    companyName: string;
    direction: string;
    currencyCode: string;
    amount: Prisma.Decimal;
    documentDate: string;
    documentRef: string | null;
    reason: string;
    status: string;
    voidedAt: Date | null;
    voidedByName: string | null;
    voidReason: string | null;
    createdByName: string;
    createdAt: Date;
  }): BalanceAdjustmentItem {
    return {
      id: row.id,
      companyId: row.companyId,
      companyName: row.companyName,
      direction: row.direction as BalanceAdjustmentItem['direction'],
      currencyCode: row.currencyCode,
      amount: row.amount.toFixed(2),
      documentDate: row.documentDate,
      documentRef: row.documentRef,
      reason: row.reason,
      status: row.status as BalanceAdjustmentItem['status'],
      voidedAt: row.voidedAt?.toISOString() ?? null,
      voidedByName: row.voidedByName,
      voidReason: row.voidReason,
      createdByName: row.createdByName,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private requireDatabase(): void {
    if (!this.prisma.connectionEnabled) {
      throw new ServiceUnavailableException(
        'Balance adjustments require the database',
      );
    }
  }

  private requireUuid(value: string, field: string): void {
    if (!UUID_PATTERN.test(value)) {
      throw new BadRequestException(`${field} must be a UUID`);
    }
  }

  private optionalUuid(
    value: string | undefined,
    field: string,
  ): string | undefined {
    const clean = this.clean(value, 60);
    if (!clean) return undefined;
    if (!UUID_PATTERN.test(clean)) {
      throw new BadRequestException(`${field} must be a UUID`);
    }
    return clean;
  }

  private clean(value: string | undefined, max: number): string | undefined {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    return trimmed.slice(0, max);
  }

  private hash(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }
}
