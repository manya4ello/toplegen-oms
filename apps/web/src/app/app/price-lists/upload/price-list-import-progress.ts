import type { PriceListImportRecord } from "@/lib/domain";

const TERMINAL_IMPORT_STATUSES = new Set([
  "active",
  "stale",
  "archived",
  "failed",
]);
export const PRICE_LIST_PREVIEW_MAX_BYTES = 1024 * 1024;

export function shouldPreviewPriceListFile(size: number): boolean {
  return size <= PRICE_LIST_PREVIEW_MAX_BYTES;
}

export function shouldPollPriceListImport(
  record: PriceListImportRecord,
): boolean {
  return !TERMINAL_IMPORT_STATUSES.has(record.status);
}

export function canArchivePriceListImport(
  record: PriceListImportRecord,
): boolean {
  return !["queued", "processing", "archived"].includes(record.status);
}

export function successfulPriceListPoll(next: PriceListImportRecord): {
  result: PriceListImportRecord;
  error: null;
} {
  return { result: next, error: null };
}

export function priceListProgressValue(record: PriceListImportRecord): number {
  if (
    TERMINAL_IMPORT_STATUSES.has(record.status) &&
    record.status !== "failed"
  ) {
    return 100;
  }
  return Math.max(0, Math.min(100, record.progressPercent));
}
