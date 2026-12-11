import { canReadSupplierTiers } from '../auth/supplier-tier-visibility';
import { evaluateSupplierPrice, readSupplierPriceSchedule } from './supplier-price-tiers';
import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import type { AuditService } from '../users/audit.service';
import type {
  CreateSourcingInquiriesResult,
  EligibleSupplierCandidate,
  SupplierEligibilityCriterion,
} from './sourcing.types';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SupplierLinkRow {
  priceSchedule?: Prisma.JsonValue;
  id: string;
  productId: string;
  supplierCompanyId: string;
  supplierProductCode: string | null;
  moq: Prisma.Decimal | number | string | null;
  qtyMultiple: Prisma.Decimal | number | string | null;
  leadTimeDays: number | null;
  preferredFlag: boolean;
  lastKnownPrice: Prisma.Decimal | number | string | null;
  lastPriceCurrencyCode: string | null;
  effectiveFrom: Date | null;
  effectiveUntil: Date | null;
  supplierCompany: { id: string; displayName: string };
}

export interface SourcingOperationRow {
  id: string;
  requestHash: string;
  responseJson: unknown;
}

export interface ActiveInquiryRow {
  id: string;
  inquiryNo: string;
  supplierCompanyId: string;
  supplierCompanyName: string;
  linesCount: number;
  status: string;
  demandGroupId: string;
}

type DurableAuditEvent = Awaited<
  ReturnType<AuditService['recordEventDurably']>
>;

export interface SourcingTransactionOutcome {
  response: CreateSourcingInquiriesResult;
  audit: DurableAuditEvent | null;
}

export function assertSourcingActorTenant(
  actor: AuthUser,
  tenantId: string,
): void {
  if (actor.tenantId !== tenantId) {
    throw new ForbiddenException('Actor tenant does not match active tenant');
  }
}

export function assertSourcingUuid(
  value: string | undefined,
  field: string,
): asserts value is string {
  if (!value || !UUID_PATTERN.test(value)) {
    throw new BadRequestException(`${field} must be a valid UUID`);
  }
}

export async function retrySourcingTransaction<T>(
  operation: () => Promise<T>,
): Promise<T> {
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (!isP2034(error) || attempt === maxAttempts) throw error;
    }
  }
  throw new Error('Unreachable transaction retry state');
}

export function sourcingInquiryNumber(id: string, now: Date): string {
  return `INQ-${now.getUTCFullYear()}-${id.replace(/-/g, '').slice(0, 12).toUpperCase()}`;
}

export function sourcingPairKey(
  supplierCompanyId: string,
  sourceLineId: string,
): string {
  return `${supplierCompanyId}:${sourceLineId}`;
}

export function sourcingHash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function sourcingCriteriaFor(
  link: SupplierLinkRow,
): SupplierEligibilityCriterion[] {
  const criteria: SupplierEligibilityCriterion[] = ['SUPPLIER_PRODUCT_LINK'];
  if (link.preferredFlag) criteria.push('PREFERRED_LINK');
  if (link.lastKnownPrice !== null) criteria.push('CURRENT_PRICE');
  return criteria;
}

export function sourcingCandidate(
  link: SupplierLinkRow, quantity: string | null,
): EligibleSupplierCandidate {
  const schedule = link.priceSchedule == null ? null : readSupplierPriceSchedule(link.priceSchedule);
  let tierPricingBasis: ReturnType<typeof evaluateSupplierPrice> | null = null;
  if (schedule && quantity) {
    try { tierPricingBasis = evaluateSupplierPrice(schedule, quantity); }
    catch (error) { if (!(error instanceof BadRequestException)) throw error; }
  }
  return {
    supplierCompanyId: link.supplierCompanyId,
    supplierCompanyName: link.supplierCompany.displayName,
    supplierProductCode: link.supplierProductCode,
    preferred: link.preferredFlag,
    criteria: sourcingCriteriaFor(link),
    moq: toNumberOrNull(link.moq),
    qtyMultiple: toNumberOrNull(link.qtyMultiple),
    leadTimeDays: link.leadTimeDays,
    ...(schedule ? { tierPricingBasis } : {}),
    lastKnownPrice: schedule ? (tierPricingBasis ? Number(tierPricingBasis.effectiveUnitPrice) : null) : toNumberOrNull(link.lastKnownPrice),
    currency: link.lastPriceCurrencyCode,
  };
}

export function sourcingTierView<T extends { lines: Array<{ candidates: EligibleSupplierCandidate[] }> }>(result: T, actor: AuthUser): T {
  if (canReadSupplierTiers(actor)) return result;
  for (const line of result.lines) {
    for (const candidate of line.candidates) delete candidate.tierPricingBasis;
  }
  return result;
}

function toNumberOrNull(
  value: Prisma.Decimal | number | string | null,
): number | null {
  return value === null ? null : Number(value);
}

function isP2034(error: unknown): error is { code: 'P2034' } {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'P2034'
  );
}
