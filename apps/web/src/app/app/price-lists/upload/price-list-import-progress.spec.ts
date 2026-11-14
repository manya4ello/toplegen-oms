import {
  canArchivePriceListImport,
  successfulPriceListPoll,
  priceListProgressValue,
  shouldPollPriceListImport,
  shouldPreviewPriceListFile,
} from "./price-list-import-progress";
import type { PriceListImportRecord } from "@/lib/domain";

function record(
  status: string,
  progressPercent: number,
): PriceListImportRecord {
  return {
    id: "import-1",
    supplierCompanyId: "supplier-1",
    supplierName: "Supplier",
    importedAt: "2026-07-13T00:00:00.000Z",
    fileName: "catalog.csv",
    status,
    totalRows: 20_000,
    processedRows: 4_000,
    progressPercent,
    matchedRows: 3_500,
    unmatchedRows: 500,
    errorRows: 0,
    attemptCount: 1,
    startedAt: "2026-07-13T00:00:01.000Z",
    completedAt: null,
    failureMessage: null,
  };
}

describe("price-list import progress", () => {
  it("polls queued and processing jobs but stops on success or failure", () => {
    expect(shouldPollPriceListImport(record("queued", 0))).toBe(true);
    expect(shouldPollPriceListImport(record("processing", 20))).toBe(true);
    expect(shouldPollPriceListImport(record("active", 100))).toBe(false);
    expect(shouldPollPriceListImport(record("failed", 20))).toBe(false);
  });

  it("clamps progress and renders successful terminal imports as complete", () => {
    expect(priceListProgressValue(record("processing", 125))).toBe(100);
    expect(priceListProgressValue(record("processing", -3))).toBe(0);
    expect(priceListProgressValue(record("active", 96))).toBe(100);
  });

  it("keeps large catalog previews out of browser memory", () => {
    expect(shouldPreviewPriceListFile(1024 * 1024)).toBe(true);
    expect(shouldPreviewPriceListFile(1024 * 1024 + 1)).toBe(false);
  });

  it("hides archive while an import is queued or processing", () => {
    expect(canArchivePriceListImport(record("queued", 0))).toBe(false);
    expect(canArchivePriceListImport(record("processing", 20))).toBe(false);
    expect(canArchivePriceListImport(record("active", 100))).toBe(true);
    expect(canArchivePriceListImport(record("failed", 20))).toBe(true);
  });

  it("clears a transient polling error on the next successful status", () => {
    const next = record("active", 100);
    expect(successfulPriceListPoll(next)).toEqual({ result: next, error: null });
  });
});
