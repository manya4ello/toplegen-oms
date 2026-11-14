import type { RfqLine } from "@/lib/domain";

export type RfqLineSortKey =
  | "request"
  | "product"
  | "quantity"
  | "targetPrice"
  | "requestedDelivery";

export type RfqLineSortDirection = "ascending" | "descending";

function valueFor(line: RfqLine, key: RfqLineSortKey): string | number | null {
  switch (key) {
    case "request":
      return line.requestedText.trim() || null;
    case "product":
      return line.productName?.trim() || null;
    case "quantity":
      return line.quantity;
    case "targetPrice":
      return line.targetPrice?.trim() || null;
    case "requestedDelivery": {
      if (!line.requestedDueDate) return null;
      const timestamp = Date.parse(line.requestedDueDate);
      return Number.isFinite(timestamp) ? timestamp : null;
    }
  }
}

/** Sort a copied view of the RFQ lines. Unspecified values stay last in both directions. */
export function sortRfqLines(
  lines: RfqLine[],
  key: RfqLineSortKey,
  direction: RfqLineSortDirection,
  locale: string,
): RfqLine[] {
  const sign = direction === "ascending" ? 1 : -1;
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });

  return lines
    .map((line, sourceIndex) => ({ line, sourceIndex, value: valueFor(line, key) }))
    .sort((left, right) => {
      const leftMissing = left.value === null;
      const rightMissing = right.value === null;
      if (leftMissing !== rightMissing) return leftMissing ? 1 : -1;

      let result = 0;
      if (typeof left.value === "number" && typeof right.value === "number") {
        result = left.value - right.value;
      } else if (typeof left.value === "string" && typeof right.value === "string") {
        result = collator.compare(left.value, right.value);
      }

      return result === 0 ? left.sourceIndex - right.sourceIndex : result * sign;
    })
    .map(({ line }) => line);
}
