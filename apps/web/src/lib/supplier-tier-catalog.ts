import type { LinePriceItem, SupplierPriceSchedule } from './domain';

export function supplierCatalogChanged(current: LinePriceItem | undefined, saved: { schedule: SupplierPriceSchedule; currency: string }): boolean {
  if (!current || current.priceSchedule === undefined) return false;
  const next = current.priceSchedule;
  return current.lastPriceCurrencyCode !== saved.currency || next?.mode !== saved.schedule.mode ||
    next.tiers.length !== saved.schedule.tiers.length || next.tiers.some((tier, index) =>
      tier.fromQuantity !== saved.schedule.tiers[index]?.fromQuantity || tier.unitPrice !== saved.schedule.tiers[index]?.unitPrice);
}
