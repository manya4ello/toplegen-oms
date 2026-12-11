import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

// Two NUMERIC(18,6) inputs can produce 36 significant digits.
const Money = Prisma.Decimal.clone({ precision: 60 });
export type SupplierPriceTier = { fromQuantity: string; unitPrice: string };
export type SupplierPriceSchedule = {
  mode: 'all_units' | 'graduated';
  tiers: SupplierPriceTier[];
};

const decimal = (value: unknown, label: string) => {
  const amount =
    typeof value === 'string' && /^\d{1,12}(\.\d{1,6})?$/.test(value)
      ? new Money(value)
      : null;
  if (!amount?.gt(0)) {
    throw new BadRequestException(
      `${label} must be a positive decimal string (up to 12 integer and 6 fractional digits)`,
    );
  }
  return amount;
};

export function readSupplierPriceSchedule(
  input: unknown,
): SupplierPriceSchedule {
  const value = input as Partial<SupplierPriceSchedule> | null;
  if (!value || (value.mode !== 'all_units' && value.mode !== 'graduated')) {
    throw new BadRequestException(
      'Specify how the supplier applies its tiers: all_units or graduated',
    );
  }
  if (
    !Array.isArray(value.tiers) ||
    !value.tiers.length ||
    value.tiers.length > 100
  ) {
    throw new BadRequestException(
      'A supplier price schedule requires 1 to 100 tiers',
    );
  }
  let previous = new Money(0);
  const tiers = value.tiers.map((row) => {
    const threshold = decimal(row?.fromQuantity, 'Tier threshold');
    const price = decimal(row?.unitPrice, 'Tier unit price');
    if (threshold.lte(previous))
      throw new BadRequestException('Tier thresholds must increase strictly');
    if (value.mode === 'graduated' && !threshold.isInteger())
      throw new BadRequestException(
        'Graduated tier thresholds count whole units',
      );
    previous = threshold;
    return { fromQuantity: threshold.toFixed(), unitPrice: price.toFixed() };
  });
  return { mode: value.mode, tiers };
}

export function evaluateSupplierPrice(
  schedule: SupplierPriceSchedule,
  quantity: string,
) {
  const qty = decimal(quantity, 'Pricing quantity');
  if (schedule.mode === 'graduated' && !qty.isInteger())
    throw new BadRequestException(
      'Graduated tiers require a quantity in whole units',
    );
  if (qty.lt(schedule.tiers[0]!.fromQuantity))
    throw new BadRequestException(
      'Requested quantity is below the first supplier price tier',
    );
  let activeIndex = 0;
  let total = new Money(0);
  for (const [i, tier] of schedule.tiers.entries()) {
    if (qty.lt(tier.fromQuantity)) break;
    activeIndex = i;
    if (schedule.mode === 'graduated') {
      // "From 20" includes unit 20. The first band covers all earlier units,
      // including units below the minimum order size of an eligible order.
      const start = i === 0 ? new Money(1) : new Money(tier.fromQuantity);
      const next = schedule.tiers[i + 1];
      const end = next
        ? Money.min(qty, new Money(next.fromQuantity).minus(1))
        : qty;
      total = total.plus(end.minus(start).plus(1).times(tier.unitPrice));
    }
  }
  const appliedTier = schedule.tiers[activeIndex]!;
  if (schedule.mode === 'all_units') total = qty.times(appliedTier.unitPrice);
  return {
    schedule,
    quantity: qty.toFixed(),
    appliedTier,
    nextTier: schedule.tiers[activeIndex + 1] ?? null,
    lineTotal: total.toFixed(),
    effectiveUnitPrice: total.dividedBy(qty).toDecimalPlaces(6).toFixed(),
  };
}

export type SupplierTierBasis = ReturnType<typeof evaluateSupplierPrice> & {
  supplierProductId?: string | null;
  validUntil?: string | null;
  currency: string;
  baseCurrency: string;
  fxRate: string;
  baseLineTotal: string;
};
export function supplierTierBasis(
  schedule: SupplierPriceSchedule,
  quantity: string,
  currency: string,
  baseCurrency: string,
  fxRate: string,
): SupplierTierBasis {
  const value = evaluateSupplierPrice(schedule, quantity);
  return {
    ...value,
    currency,
    baseCurrency,
    fxRate,
    baseLineTotal: new Money(value.lineTotal).times(fxRate).toFixed(),
  };
}
