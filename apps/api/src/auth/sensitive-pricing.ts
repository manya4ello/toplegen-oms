/**
 * Sensitive pricing field gating (FEAT-069).
 *
 * Three orthogonal read permissions per design brief §5.5:
 *   - `pricing.cost.read`           — unit cost, costPrice, landedCost, freight/customs/broker/other
 *   - `pricing.margin.read`         — marginPct, marginBand, plannedMargin, actualMargin
 *   - `pricing.supplier_terms.read` — supplier-specific cost terms (separate from sales-side cost)
 *
 * Default-deny: a field is null/undefined in the response unless the actor
 * has the corresponding permission. Scrubbing happens AFTER the workspace is
 * built — the cache always carries the full data, and the service hands the
 * authenticated user's view back at the boundary.
 */

import type { AuthUser, PermissionCode } from './auth.types';

export interface PricingPermissions {
  cost: boolean;
  margin: boolean;
  supplierTerms: boolean;
}

/** Returns which of the three pricing reads the actor has. */
export function getPricingPermissions(actor: AuthUser | null | undefined): PricingPermissions {
  const perms = new Set<PermissionCode>(actor?.permissions ?? []);
  return {
    cost: perms.has('pricing.cost.read'),
    margin: perms.has('pricing.margin.read'),
    supplierTerms: perms.has('pricing.supplier_terms.read'),
  };
}

/** Field names that carry COST data. Stripped when actor lacks pricing.cost.read. */
const COST_FIELDS = [
  'costPrice',
  'unitCost',
  'costBaseline',
  'landedCost',
  'landedCostPerUnit',
  'freightCost',
  'customsCost',
  'brokerFee',
  'otherCost',
  'nativeUnitCost',
  'baseUnitCost',
  'quotationUnitCost',
  'plannedCostAmount',
  'expectedCostAmount',
  'actualCostAmount',
  'landedCostAmount',
  'currencyEffectAmount',
] as const;

/** Field names that carry MARGIN data. Stripped when actor lacks pricing.margin.read. */
const MARGIN_FIELDS = [
  'marginPct',
  'marginPercent',
  'marginBand',
  'marginAmount',
  'plannedMarginPct',
  'plannedMarginAmount',
  'expectedMarginPct',
  'expectedMarginAmount',
  'actualMarginPct',
  'actualMarginAmount',
  'avgPlannedMarginPct',
  'avgExpectedMarginPct',
  'avgActualMarginPct',
  'deviation',
  'appliedMarkupPct',
  'appliedRule',
] as const;

/** Supplier/offer/award commercial terms. Stripped without supplier-terms read. */
const SUPPLIER_TERM_FIELDS = [
  'awards',
  'awardId',
  'demandGroupId',
  'demandItemId',
  'offerId',
  'offerNo',
  'offerLineId',
  'supplierCompanyId',
  'supplierName',
  'supplierReference',
  'awardedQuantity',
  'nativeCurrency',
  'nativeUnitCost',
  'baseCurrency',
  'baseUnitCost',
  'quotationUnitCost',
  'nativeToBaseFxRate',
  'nativeToBaseFxSource',
  'nativeToBaseFxCapturedAt',
  'supplierValidUntil',
] as const;

type ScrubbableObject = Record<string, unknown>;

/** Strip the listed keys from an object (mutates the passed object). */
function nullifyFields(obj: ScrubbableObject, keys: readonly string[]): void {
  for (const key of keys) {
    if (key in obj) obj[key] = null;
  }
}

/**
 * Scrub a single object's cost / margin fields based on the actor's permissions.
 * Mutates the passed object — callers should pass a clone if the original
 * (e.g. an in-memory cache record) must remain intact. Returns the same ref
 * for chaining convenience.
 */
export function scrubPricingFieldsOnObject<T extends ScrubbableObject>(
  obj: T,
  perms: PricingPermissions,
): T {
  if (!perms.cost) nullifyFields(obj, COST_FIELDS);
  if (!perms.cost || !perms.supplierTerms) nullifyFields(obj, ['tierPricingBasis', 'priceSchedule']);
  if (!perms.margin) nullifyFields(obj, MARGIN_FIELDS);
  if (!perms.supplierTerms) nullifyFields(obj, SUPPLIER_TERM_FIELDS);
  return obj;
}

/**
 * Scrub each item in an array. Same mutation contract as the single-object
 * variant — clone first if the input may be shared.
 */
export function scrubPricingFieldsOnArray<T extends ScrubbableObject>(
  items: T[],
  perms: PricingPermissions,
): T[] {
  for (const item of items) scrubPricingFieldsOnObject(item, perms);
  return items;
}

/**
 * Convenience: deep-clone the input via JSON, then scrub. Use when the
 * caller cannot safely mutate (e.g. returning an in-memory cache record).
 * Caveat: drops Date objects to ISO strings — not safe for raw Prisma rows
 * unless they've already been mapped to plain objects (which is the case
 * for our list-item DTOs).
 */
export function withScrubbedPricing<T>(payload: T, actor: AuthUser | null | undefined): T {
  const clone = JSON.parse(JSON.stringify(payload)) as T;
  const perms = getPricingPermissions(actor);
  scrubRecursive(clone as unknown, perms);
  return clone;
}

function scrubRecursive(value: unknown, perms: PricingPermissions): void {
  if (Array.isArray(value)) {
    for (const v of value) scrubRecursive(v, perms);
    return;
  }
  if (value && typeof value === 'object') {
    scrubPricingFieldsOnObject(value as ScrubbableObject, perms);
    for (const v of Object.values(value as ScrubbableObject)) scrubRecursive(v, perms);
  }
}
