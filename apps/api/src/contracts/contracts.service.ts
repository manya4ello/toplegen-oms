import { lockTradeContract } from '../procurement/direct-trade-contract';
import { noIdempotencyEffect } from '../common/idempotency-retention';
import { randomUUID } from 'node:crypto';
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
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { CompaniesService } from '../companies/companies.service';
import type {
  ChangeContractStatusRequest,
  ContractEditableFields,
  ContractItem,
  ContractKind,
  ContractStatus,
  CreateContractRequest,
  UpdateContractRequest,
  VoidContractRequest,
} from './contracts.types';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTRACT_KINDS = new Set<ContractKind>(['sales', 'purchase']);
/** D3/U2: create only ever starts a contract at draft or active. */
const CREATE_STATUSES = new Set<ContractStatus>(['draft', 'active']);
const CONTRACT_STATUSES = new Set<ContractStatus>([
  'draft',
  'active',
  'closed',
  'voided',
]);
/** D3: draft -> active -> closed. Voiding is a separate, final endpoint. */
const ALLOWED_STATUS_TRANSITIONS: Partial<
  Record<ContractStatus, ContractStatus>
> = {
  draft: 'active',
  active: 'closed',
};

interface NormalizedContractFields {
  number: string;
  numberNormalized: string;
  kind: ContractKind;
  signedOn?: string;
  validFrom?: string;
  validUntil?: string;
  ceilingAmount?: number;
  currencyCode?: string;
  notes?: string;
}

interface ContractRow {
  id: string;
  companyId: string;
  contractNo: string;
  number: string;
  numberNormalized: string;
  kind: string;
  status: string;
  signedOn: Date | null;
  validFrom: Date | null;
  validUntil: Date | null;
  ceilingAmount: Prisma.Decimal | null;
  currencyCode: string | null;
  notes: string | null;
  createdByUserId: string;
  createdByName: string;
  voidedAt: Date | null;
  voidedByUserId: string | null;
  voidedByName: string | null;
  voidReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

@Injectable()
export class ContractsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly audit: AuditService,
  ) {}

  async list(companyId: string, actor?: AuthUser): Promise<ContractItem[]> {
    this.requireDatabase();
    this.requireUuid(companyId, 'companyId');
    const tenantId = this.tenantContext.getTenantId();
    const company = await this.prisma.crmCompany.findFirst({
      where: { id: companyId, tenantId },
      select: { id: true, displayName: true, managerUserId: true },
    });
    if (!company || !CompaniesService.isVisibleTo(company, actor)) {
      throw new NotFoundException('Company not found');
    }
    const rows = await this.prisma.crmContract.findMany({
      where: { tenantId, companyId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return rows.map((row) => this.toItem(row, company.displayName));
  }

  async get(id: string, actor?: AuthUser): Promise<ContractItem> {
    this.requireDatabase();
    this.requireUuid(id, 'id');
    const tenantId = this.tenantContext.getTenantId();
    const row = await this.prisma.crmContract.findFirst({
      where: { id, tenantId },
    });
    if (!row) throw new NotFoundException('Contract not found');
    const company = await this.prisma.crmCompany.findFirst({
      where: { id: row.companyId, tenantId },
      select: { id: true, displayName: true, managerUserId: true },
    });
    // Same 404 as a missing contract — visibility of the company is not
    // distinguishable from the contract not existing at all (U2 Visibility).
    if (!company || !CompaniesService.isVisibleTo(company, actor)) {
      throw new NotFoundException('Contract not found');
    }
    return this.toItem(row, company.displayName);
  }

  async create(
    raw: CreateContractRequest,
    actor: AuthUser,
  ): Promise<ContractItem> {
    this.requireDatabase();
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) {
      throw noIdempotencyEffect(new ForbiddenException('Actor tenant does not match active tenant'));
    }
    const companyId = this.clean(raw?.companyId, 100);
    if (!companyId) throw noIdempotencyEffect(new BadRequestException('companyId is required'));
    this.requireUuid(companyId, 'companyId');
    const fields = this.normalizeFields(raw);
    const status = raw?.status ?? 'active';
    if (!CREATE_STATUSES.has(status)) {
      throw noIdempotencyEffect(new BadRequestException('status must be draft or active'));
    }

    let rememberedAudit: Awaited<
      ReturnType<AuditService['recordEventDurably']>
    > | null = null;
    const item = await this.prisma.$transaction(async (tx) => {
      const company = await tx.crmCompany.findFirst({
        where: { id: companyId, tenantId },
        select: { id: true, displayName: true, managerUserId: true },
      });
      if (!company || !CompaniesService.isVisibleTo(company, actor)) {
        throw noIdempotencyEffect(new NotFoundException('Company not found'));
      }

      await this.assertNoDuplicateNumber(
        tx,
        tenantId,
        companyId,
        fields.number,
        fields.numberNormalized,
      );

      // System-issued contractNo: max-based under an advisory lock, voided
      // rows included, never reused — the TRD-/RFQ-/SO- scheme (D1). There is
      // no natural "trade date" on a contract, so the year is the year of
      // creation, matching DirectTradeRecordService's own fallback.
      const year = new Date().getUTCFullYear();
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`contract-no-seq:${tenantId}:${year}`}))`,
      );
      const prefix = `CTR-${year}-`;
      const latest = await tx.crmContract.findFirst({
        where: { tenantId, contractNo: { startsWith: prefix } },
        orderBy: { contractNo: 'desc' },
        select: { contractNo: true },
      });
      const next = latest
        ? (Number.parseInt(latest.contractNo.slice(prefix.length), 10) || 0) +
          1
        : 1;
      const contractNo = `${prefix}${String(next).padStart(4, '0')}`;

      const id = randomUUID();
      const row = await tx.crmContract.create({
        data: {
          id,
          tenantId,
          companyId: company.id,
          contractNo,
          number: fields.number,
          numberNormalized: fields.numberNormalized,
          kind: fields.kind,
          status,
          signedOn: this.toDateOnly(fields.signedOn),
          validFrom: this.toDateOnly(fields.validFrom),
          validUntil: this.toDateOnly(fields.validUntil),
          ceilingAmount: this.decimal(fields.ceilingAmount),
          currencyCode: fields.currencyCode ?? null,
          notes: fields.notes ?? null,
          createdByUserId: actor.id,
          createdByName: actor.displayName,
        },
      });

      rememberedAudit = await this.audit.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'crm.contract_created',
          entityType: 'contract',
          entityId: id,
          entityLabel: contractNo,
          detail: {
            companyId: company.id,
            companyName: company.displayName,
            number: fields.number,
            kind: fields.kind,
            status,
            sideEffects: 'none',
          },
        },
        randomUUID(),
        tx,
      );

      return this.toItem(row, company.displayName);
    });
    if (rememberedAudit) this.audit.rememberEvent(rememberedAudit);
    return item;
  }

  async update(
    id: string,
    raw: UpdateContractRequest,
    actor: AuthUser,
  ): Promise<ContractItem> {
    this.requireDatabase();
    this.requireUuid(id, 'id');
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) {
      throw new ForbiddenException('Actor tenant does not match active tenant');
    }
    const fields = this.normalizeFields(raw);

    let rememberedAudit: Awaited<
      ReturnType<AuditService['recordEventDurably']>
    > | null = null;
    const item = await this.prisma.$transaction(async (tx) => {
      await lockTradeContract(tx, tenantId, id);
      const existing = await tx.crmContract.findFirst({
        where: { id, tenantId },
      });
      if (!existing) throw new NotFoundException('Contract not found');
      const company = await tx.crmCompany.findFirst({
        where: { id: existing.companyId, tenantId },
        select: { id: true, displayName: true, managerUserId: true },
      });
      if (!company || !CompaniesService.isVisibleTo(company, actor)) {
        throw new NotFoundException('Contract not found');
      }
      if (existing.status === 'voided') {
        throw new ConflictException({
          code: 'CONTRACT_VOIDED',
          message: 'Contract is voided and can no longer be edited',
        });
      }

      if (fields.kind !== existing.kind && await tx.procDirectTradeRecord.count({ where: { tenantId, contractId: id } })) {
        throw new ConflictException('A contract with linked trades must retain its commercial side');
      }

      // Always re-run the duplicate check with the contract's own row
      // excluded: correct whether the number changed or not, and simpler
      // than branching on "did the number change".
      await this.assertNoDuplicateNumber(
        tx,
        tenantId,
        existing.companyId,
        fields.number,
        fields.numberNormalized,
        id,
      );

      const row = await tx.crmContract.update({
        where: { id },
        data: {
          number: fields.number,
          numberNormalized: fields.numberNormalized,
          kind: fields.kind,
          signedOn: this.toDateOnly(fields.signedOn),
          validFrom: this.toDateOnly(fields.validFrom),
          validUntil: this.toDateOnly(fields.validUntil),
          ceilingAmount: this.decimal(fields.ceilingAmount),
          currencyCode: fields.currencyCode ?? null,
          notes: fields.notes ?? null,
        },
      });

      rememberedAudit = await this.audit.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'crm.contract_updated',
          entityType: 'contract',
          entityId: id,
          entityLabel: row.contractNo,
          detail: {
            companyId: existing.companyId,
            companyName: company.displayName,
            sideEffects: 'none',
          },
        },
        randomUUID(),
        tx,
      );

      return this.toItem(row, company.displayName);
    });
    if (rememberedAudit) this.audit.rememberEvent(rememberedAudit);
    return item;
  }

  async changeStatus(
    id: string,
    raw: ChangeContractStatusRequest,
    actor: AuthUser,
  ): Promise<ContractItem> {
    this.requireDatabase();
    this.requireUuid(id, 'id');
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) {
      throw new ForbiddenException('Actor tenant does not match active tenant');
    }
    const status = raw?.status;
    if (!status || !CONTRACT_STATUSES.has(status)) {
      throw new BadRequestException(
        'status must be one of draft, active, closed, voided',
      );
    }

    let rememberedAudit: Awaited<
      ReturnType<AuditService['recordEventDurably']>
    > | null = null;
    const item = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.crmContract.findFirst({
        where: { id, tenantId },
      });
      if (!existing) throw new NotFoundException('Contract not found');
      const company = await tx.crmCompany.findFirst({
        where: { id: existing.companyId, tenantId },
        select: { id: true, displayName: true, managerUserId: true },
      });
      if (!company || !CompaniesService.isVisibleTo(company, actor)) {
        throw new NotFoundException('Contract not found');
      }
      if (existing.status === 'voided') {
        throw new ConflictException({
          code: 'CONTRACT_VOIDED',
          message: 'Contract is voided and can no longer change status',
        });
      }
      const allowedNext =
        ALLOWED_STATUS_TRANSITIONS[existing.status as ContractStatus];
      if (allowedNext !== status) {
        throw new ConflictException({
          code: 'CONTRACT_STATUS_TRANSITION_INVALID',
          message: `Cannot change contract status from ${existing.status} to ${status}`,
        });
      }

      const row = await tx.crmContract.update({
        where: { id },
        data: { status },
      });

      rememberedAudit = await this.audit.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'crm.contract_status_changed',
          entityType: 'contract',
          entityId: id,
          entityLabel: row.contractNo,
          detail: {
            companyName: company.displayName,
            previousStatus: existing.status,
            newStatus: status,
            sideEffects: 'none',
          },
        },
        randomUUID(),
        tx,
      );

      return this.toItem(row, company.displayName);
    });
    if (rememberedAudit) this.audit.rememberEvent(rememberedAudit);
    return item;
  }

  async void(
    id: string,
    raw: VoidContractRequest,
    actor: AuthUser,
  ): Promise<ContractItem> {
    this.requireDatabase();
    this.requireUuid(id, 'id');
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) {
      throw new ForbiddenException('Actor tenant does not match active tenant');
    }
    const reason = this.clean(raw?.reason, 1000);
    if (!reason || reason.length < 5) {
      throw new BadRequestException(
        'Void reason must contain at least 5 characters',
      );
    }

    let rememberedAudit: Awaited<
      ReturnType<AuditService['recordEventDurably']>
    > | null = null;
    const item = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`contract-void:${tenantId}:${id}`}, 0::bigint))`,
      );
      const existing = await tx.crmContract.findFirst({
        where: { id, tenantId },
      });
      if (!existing) throw new NotFoundException('Contract not found');
      const company = await tx.crmCompany.findFirst({
        where: { id: existing.companyId, tenantId },
        select: { id: true, displayName: true, managerUserId: true },
      });
      if (!company || !CompaniesService.isVisibleTo(company, actor)) {
        throw new NotFoundException('Contract not found');
      }

      if (existing.status === 'voided') {
        // Same reason again is a no-op, not an error, so a retried request
        // cannot fail after the first one succeeded (D3/U2).
        if (existing.voidReason !== reason) {
          throw new ConflictException(
            'Contract is already voided with a different reason',
          );
        }
        return this.toItem(existing, company.displayName);
      }

      const row = await tx.crmContract.update({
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
          action: 'crm.contract_voided',
          entityType: 'contract',
          entityId: id,
          entityLabel: existing.contractNo,
          detail: {
            reason,
            previousStatus: existing.status,
            evidencePreserved: true,
            sideEffects: 'none',
          },
        },
        randomUUID(),
        tx,
      );

      return this.toItem(row, company.displayName);
    });
    if (rememberedAudit) this.audit.rememberEvent(rememberedAudit);
    return item;
  }

  /**
   * D2: uniqueness of the paper number is per company, not tenant-wide, and a
   * voided contract does not block its number. Mirrors
   * DirectTradeRecordService.assertNoLiveTwin — advisory lock first, then a
   * query inside the same write transaction (the repo's pattern, BUG-205 /
   * BUG-216), rather than a partial unique index (does not round-trip through
   * Prisma).
   */
  private async assertNoDuplicateNumber(
    tx: Prisma.TransactionClient,
    tenantId: string,
    companyId: string,
    number: string,
    numberNormalized: string,
    excludeContractId?: string,
  ): Promise<void> {
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`contract-number:${tenantId}:${companyId}:${numberNormalized}`}, 0::bigint))`,
    );
    const twin = await tx.crmContract.findFirst({
      where: {
        tenantId,
        companyId,
        numberNormalized,
        status: { not: 'voided' },
        ...(excludeContractId ? { id: { not: excludeContractId } } : {}),
      },
      select: { id: true, contractNo: true },
    });
    if (!twin) return;
    throw noIdempotencyEffect(new ConflictException({
      code: 'CONTRACT_NUMBER_DUPLICATE',
      message: `Contract ${number} is already recorded for this company as ${twin.contractNo}. Open that contract instead of creating a new one.`,
      existingContractId: twin.id,
      existingContractNo: twin.contractNo,
    }));
  }

  private normalizeFields(
    raw: ContractEditableFields,
  ): NormalizedContractFields {
    if (!raw || typeof raw !== 'object') {
      throw new BadRequestException('Request body is required');
    }
    if (typeof raw.number !== 'string' || !raw.number.trim()) {
      throw new BadRequestException('number is required');
    }
    const number = raw.number.trim();
    if (number.length > 120) {
      throw new BadRequestException('number must be 120 characters or fewer');
    }
    const numberNormalized = normalizeSourceReference(number);
    if (!numberNormalized) {
      throw new BadRequestException('number is required');
    }
    if (!CONTRACT_KINDS.has(raw.kind)) {
      throw new BadRequestException('kind must be sales or purchase');
    }
    const signedOn = this.dateOnly(raw.signedOn, 'signedOn');
    const validFrom = this.dateOnly(raw.validFrom, 'validFrom');
    const validUntil = this.dateOnly(raw.validUntil, 'validUntil');
    if (validFrom && validUntil && validUntil < validFrom) {
      throw new BadRequestException('validUntil cannot be before validFrom');
    }
    const ceilingAmount = this.parseCeilingAmount(raw.ceilingAmount);
    const currencyCode = this.currency(raw.currencyCode, 'currencyCode');
    if ((ceilingAmount === undefined) !== (currencyCode === undefined)) {
      throw new BadRequestException(
        'ceilingAmount and currencyCode must both be present or both absent',
      );
    }
    const notes = this.clean(raw.notes, 4000);
    return {
      number,
      numberNormalized,
      kind: raw.kind,
      signedOn,
      validFrom,
      validUntil,
      ceilingAmount,
      currencyCode,
      notes,
    };
  }

  private toItem(row: ContractRow, companyName: string): ContractItem {
    return {
      id: row.id,
      companyId: row.companyId,
      companyName,
      contractNo: row.contractNo,
      number: row.number,
      kind: row.kind as ContractKind,
      status: row.status as ContractStatus,
      signedOn: this.dateOnlyOut(row.signedOn),
      validFrom: this.dateOnlyOut(row.validFrom),
      validUntil: this.dateOnlyOut(row.validUntil),
      ceilingAmount: row.ceilingAmount?.toString() ?? null,
      currencyCode: row.currencyCode,
      notes: row.notes,
      isExpired: this.computeIsExpired(row.status, row.validUntil),
      createdByUserId: row.createdByUserId,
      createdByName: row.createdByName,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      voidedAt: row.voidedAt?.toISOString() ?? null,
      voidedByUserId: row.voidedByUserId ?? null,
      voidedByName: row.voidedByName ?? null,
      voidReason: row.voidReason ?? null,
    };
  }

  /** D3: expired means status is active and validUntil is before today (UTC). */
  private computeIsExpired(status: string, validUntil: Date | null): boolean {
    if (status !== 'active' || !validUntil) return false;
    const now = new Date();
    const today = Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
    );
    return validUntil.getTime() < today;
  }

  private dateOnlyOut(value: Date | null): string | null {
    return value ? value.toISOString().slice(0, 10) : null;
  }

  private toDateOnly(value: string | undefined): Date | null {
    return value ? new Date(`${value}T00:00:00.000Z`) : null;
  }

  private requireDatabase(): void {
    if (!this.prisma.connectionEnabled) {
      throw new ServiceUnavailableException('Contracts require PostgreSQL');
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

  private requireUuid(value: string, field: string): void {
    if (!UUID_PATTERN.test(value)) {
      throw new BadRequestException(`${field} must be a UUID`);
    }
  }

  /** U2: dates are YYYY-MM-DD — stricter than DirectTradeRecordService's date(). */
  private dateOnly(value: unknown, field: string): string | undefined {
    const cleaned = this.clean(value, 10);
    if (!cleaned) return undefined;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) {
      throw new BadRequestException(`${field} must be YYYY-MM-DD`);
    }
    const parsed = new Date(`${cleaned}T00:00:00.000Z`);
    // Date rolls an impossible day (e.g. 2026-02-30) into the next month
    // instead of failing — round-tripping catches what the regex cannot.
    if (
      Number.isNaN(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10) !== cleaned
    ) {
      throw new BadRequestException(`${field} must be a valid date`);
    }
    return cleaned;
  }

  private parseCeilingAmount(value: unknown): number | undefined {
    if (value === undefined || value === null || value === '') {
      return undefined;
    }
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0) {
      throw new BadRequestException('ceilingAmount must be a positive number');
    }
    const text = typeof value === 'string' ? value.trim() : String(value);
    const fraction = text.split('.')[1];
    if (fraction && fraction.length > 2) {
      throw new BadRequestException(
        'ceilingAmount must have at most two fraction digits',
      );
    }
    return Math.round(num * 100) / 100;
  }

  private currency(value: unknown, field: string): string | undefined {
    if (value === undefined || value === null || value === '') return undefined;
    const cleaned = this.clean(value, 3)?.toUpperCase();
    if (!cleaned || !/^[A-Z]{3}$/.test(cleaned)) {
      throw new BadRequestException(`${field} must be a 3-letter currency`);
    }
    return cleaned;
  }

  private decimal(value: number | undefined): Prisma.Decimal | null {
    return value === undefined ? null : new Prisma.Decimal(value);
  }
}
