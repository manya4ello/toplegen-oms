import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { stableStringify } from '../common/idempotency.service';
import { TenantContextService } from '../common/tenant-context.service';
import { CurrenciesService } from '../currencies/currencies.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import type { RecordLiquiditySnapshotRequest } from './balances.types';

type Tx = Prisma.TransactionClient;

@Injectable()
export class FinanceSnapshotService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly currencies: CurrenciesService,
    private readonly auditService: AuditService,
  ) {}

  async recordLiquiditySnapshot(
    input: RecordLiquiditySnapshotRequest,
    actor: AuthUser,
    operationKey?: string,
  ) {
    const tenantId = this.assertActor(actor);
    const key = this.operationKey(operationKey);
    const sourceSnapshotKey = this.requiredText(
      input.sourceSnapshotKey,
      'sourceSnapshotKey',
    );
    const accountKey = this.requiredText(input.accountKey, 'accountKey');
    const accountName = this.requiredText(input.accountName, 'accountName');
    const source = this.requiredText(input.source, 'source');
    if (!['bank', 'cash'].includes(input.accountType)) {
      throw new BadRequestException('accountType must be bank or cash');
    }
    if (!['available', 'unavailable'].includes(input.status)) {
      throw new BadRequestException('Invalid liquidity status');
    }
    const currencyCode = input.currencyCode.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currencyCode)) {
      throw new BadRequestException('currencyCode must be a 3-letter code');
    }
    const capturedAt = this.dateTime(input.capturedAt, 'capturedAt');
    const sourceFreshAt = input.sourceFreshAt
      ? this.dateTime(input.sourceFreshAt, 'sourceFreshAt')
      : null;
    let balanceAmount: Prisma.Decimal | null = null;
    if (input.status === 'available') {
      balanceAmount = this.signedMoney(input.balanceAmount, 'balanceAmount');
    } else if (!input.unavailableReason?.trim()) {
      throw new BadRequestException(
        'unavailableReason is required when liquidity is unavailable',
      );
    }
    const rateEvidence =
      balanceAmount === null
        ? null
        : await this.currencies.getRateEvidenceForDate(
            currencyCode,
            'ILS',
            capturedAt.toISOString().slice(0, 10),
          );
    const baseAmount =
      balanceAmount !== null && rateEvidence
        ? balanceAmount
            .mul(new Prisma.Decimal(rateEvidence.rate))
            .toDecimalPlaces(2)
        : null;
    const requestHash = this.hash(stableStringify(input));
    const operationKeyHash = this.hash(key);
    const outcome = await this.serializable(async (tx) => {
      await this.lock(
        tx,
        `liquidity-snapshot:${tenantId}:${source}:${sourceSnapshotKey}`,
      );
      const existing = await tx.finLiquiditySnapshot.findUnique({
        where: {
          tenantId_source_sourceSnapshotKey: {
            tenantId,
            source,
            sourceSnapshotKey,
          },
        },
      });
      if (existing) {
        const evidence = this.object(existing.evidenceJson);
        if (evidence.requestHash !== requestHash) {
          throw new ConflictException(
            'Liquidity source snapshot key was reused with different data',
          );
        }
        return { snapshot: existing, audit: null };
      }
      const snapshot = await tx.finLiquiditySnapshot.create({
        data: {
          id: randomUUID(),
          tenantId,
          sourceSnapshotKey,
          accountKey,
          accountName,
          accountType: input.accountType,
          currencyCode,
          balanceAmount,
          baseAmount,
          baseCurrencyCode: 'ILS',
          status: input.status,
          source,
          capturedAt,
          sourceFreshAt,
          unavailableReason:
            input.status === 'unavailable'
              ? input.unavailableReason!.trim()
              : rateEvidence
                ? null
                : `base_fx_unavailable:${currencyCode}/ILS`,
          evidenceJson: {
            ...(input.evidence ?? {}),
            requestHash,
            operationKeyHash,
            rateEvidence,
          },
        },
      });
      const audit = await this.auditService.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'liquidity.snapshot_recorded',
          entityType: 'liquidity_snapshot',
          entityId: snapshot.id,
          entityLabel: accountName,
          detail: {
            source,
            sourceSnapshotKey,
            accountKey,
            currencyCode,
            status: input.status,
            balanceAmount: balanceAmount?.toFixed(2) ?? null,
            baseAmount: baseAmount?.toFixed(2) ?? null,
            capturedAt: capturedAt.toISOString(),
          },
        },
        randomUUID(),
        tx,
      );
      return { snapshot, audit };
    });
    if (outcome.audit) this.auditService.rememberEvent(outcome.audit);
    return this.toLiquiditySnapshot(outcome.snapshot);
  }

  async getLiquidityPicture() {
    const tenantId = this.tenantContext.getTenantId();
    const rows = await this.prisma.finLiquiditySnapshot.findMany({
      where: { tenantId },
      orderBy: [{ capturedAt: 'desc' }, { createdAt: 'desc' }],
    });
    const latest = new Map<string, (typeof rows)[number]>();
    for (const row of rows) {
      if (!latest.has(row.accountKey)) latest.set(row.accountKey, row);
    }
    const accounts = Array.from(latest.values()).map((row) =>
      this.toLiquiditySnapshot(row),
    );
    const totalBaseAmount = accounts.every(
      (account) => account.status === 'available' && account.baseAmount !== null,
    )
      ? accounts
          .reduce(
            (sum, account) => sum.add(account.baseAmount!),
            new Prisma.Decimal(0),
          )
          .toFixed(2)
      : null;
    return {
      baseCurrencyCode: 'ILS',
      totalBaseAmount,
      state:
        accounts.length === 0
          ? 'unavailable'
          : totalBaseAmount === null
            ? 'partial'
            : 'available',
      accounts,
      generatedAt: new Date().toISOString(),
    };
  }

  private toLiquiditySnapshot(row: {
    id: string;
    sourceSnapshotKey: string;
    accountKey: string;
    accountName: string;
    accountType: string;
    currencyCode: string;
    balanceAmount: Prisma.Decimal | null;
    baseAmount: Prisma.Decimal | null;
    baseCurrencyCode: string;
    status: string;
    source: string;
    capturedAt: Date;
    sourceFreshAt: Date | null;
    unavailableReason: string | null;
    evidenceJson: Prisma.JsonValue | null;
    createdAt: Date;
  }) {
    const freshnessAt = row.sourceFreshAt ?? row.capturedAt;
    const ageSeconds = Math.max(
      0,
      Math.floor((Date.now() - freshnessAt.getTime()) / 1000),
    );
    return {
      id: row.id,
      sourceSnapshotKey: row.sourceSnapshotKey,
      accountKey: row.accountKey,
      accountName: row.accountName,
      accountType: row.accountType as 'bank' | 'cash',
      currencyCode: row.currencyCode,
      balanceAmount: row.balanceAmount?.toFixed(2) ?? null,
      baseAmount: row.baseAmount?.toFixed(2) ?? null,
      baseCurrencyCode: row.baseCurrencyCode,
      status: row.status as 'available' | 'unavailable',
      source: row.source,
      capturedAt: row.capturedAt.toISOString(),
      sourceFreshAt: row.sourceFreshAt?.toISOString() ?? null,
      freshness: {
        at: freshnessAt.toISOString(),
        ageSeconds,
        stale: ageSeconds > 86_400,
      },
      unavailableReason: row.unavailableReason,
      evidence: this.object(row.evidenceJson),
    };
  }

  private assertActor(actor: AuthUser): string {
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) {
      throw new ForbiddenException('Actor tenant does not match active tenant');
    }
    if (!this.isUuid(actor.id)) {
      throw new BadRequestException('actor.id must be a UUID');
    }
    return tenantId;
  }

  private signedMoney(value: unknown, field: string): Prisma.Decimal {
    const normalized = String(value ?? '').trim().replace(/,/g, '');
    if (!/^-?\d+(\.\d{1,2})?$/.test(normalized)) {
      throw new BadRequestException(
        `${field} must be an amount with at most 2 decimal places`,
      );
    }
    return new Prisma.Decimal(normalized);
  }

  private dateTime(value: unknown, field: string): Date {
    if (typeof value !== 'string' || !value.trim()) {
      throw new BadRequestException(`${field} is required`);
    }
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`${field} must be an ISO date-time`);
    }
    return parsed;
  }

  private requiredText(value: unknown, field: string): string {
    if (typeof value !== 'string' || !value.trim()) {
      throw new BadRequestException(`${field} is required`);
    }
    return value.trim();
  }

  private operationKey(value?: string): string {
    const key = value?.trim();
    if (!key || key.length < 8 || key.length > 200) {
      throw new BadRequestException(
        'Idempotency-Key header must contain 8-200 characters',
      );
    }
    return key;
  }

  private async serializable<T>(handler: (tx: Tx) => Promise<T>): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        return await this.prisma.$transaction(handler, {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        });
      } catch (error) {
        lastError = error;
        const retryable =
          error instanceof Prisma.PrismaClientKnownRequestError &&
          (error.code === 'P2034' || error.code === 'P2002');
        if (!retryable || attempt === 3) throw error;
      }
    }
    throw lastError;
  }

  private async lock(tx: Tx, key: string): Promise<void> {
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`,
    );
  }

  private object(value: unknown): Record<string, any> {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, any>)
      : {};
  }

  private hash(value: string): string {
    return createHash('sha256').update(value, 'utf8').digest('hex');
  }

  private isUuid(value: unknown): value is string {
    return (
      typeof value === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        value,
      )
    );
  }
}
