import {
  ExtractionProviderResponseError,
  resolveExtractionEvidence,
  type EvidencedExtractedItem,
} from './inbox-extraction-evidence';
import type { PreparedInboxSources } from './inbox-extraction-source.service';

export const REGEX_EXTRACTION_VERSION = 'labelled-identifiers-v1';
const MAX_INPUT_POINTS = 12_000;
const MAX_SPAN_UNITS = 256;
const MAX_ITEMS = 40;
// Labels must start a line or a delimited field. Only explicit colon labels
// authorize an ASCII identifier; prose and order/invoice labels do not.
const LABELLED =
  /^(SKU|MPN)[ \t]{0,255}:[ \t]{0,255}([A-Za-z0-9][A-Za-z0-9._/\-]{0,63})/i;
const TOKEN_UNIT = /[A-Za-z0-9._/\-]/;
const DELIMITER = /[\s,;|"'()\[\]{}]/u;

/** Reads only frozen included windows. Offsets remain UTF-16, budgets are points. */
export function extractRegexEvidence(
  prepared: PreparedInboxSources,
  stopped: () => boolean,
): { items: EvidencedExtractedItem[]; scanTruncated: boolean } {
  const items: EvidencedExtractedItem[] = [];
  const seen = new Set<string>();
  let remaining = MAX_INPUT_POINTS;
  let scanTruncated = false;
  for (const window of prepared.windows) {
    if (stopped() || remaining <= 0 || items.length >= MAX_ITEMS) {
      scanTruncated = true;
      break;
    }
    const source = prepared.sourceCoverage.sources.find(
      (s) => s.sourceId === window.sourceId,
    );
    // This is a server-prepared window contract, never an invitation to read
    // the original/native text to repair a clipped identifier.
    const range = source?.windows.find(
      (w) =>
        w.windowId === window.windowId &&
        w.start === window.start &&
        w.end === window.end,
    );
    if (
      source?.outcome !== 'included' ||
      !range ||
      window.end - window.start !== window.text.length
    )
      continue;
    let limit = 0;
    let nextCheck = 0;
    while (limit < window.text.length && remaining > 0) {
      if (limit >= nextCheck) {
        if (stopped()) break;
        nextCheck = limit + MAX_SPAN_UNITS;
      }
      limit += window.text.codePointAt(limit)! > 0xffff ? 2 : 1;
      remaining -= 1;
    }
    const completeWindow = limit === window.text.length;
    if (!completeWindow) scanTruncated = true;
    // nativeCharCount is Unicode points, so it cannot prove a UTF-16 EOF.
    const sourceEof =
      completeWindow &&
      source.truncatedCharCount === 0 &&
      window.end === Math.max(...source.windows.map((w) => w.end));
    let fieldStart = window.start === 0;
    for (let at = 0; at < limit; at += 1) {
      if (at % MAX_SPAN_UNITS === 0 && stopped()) {
        scanTruncated = true;
        break;
      }
      const unit = window.text[at]!;
      if (/\r|\n|;|\|/.test(unit)) {
        fieldStart = true;
        continue;
      }
      if (fieldStart && /[ \t]/.test(unit)) continue;
      if (!fieldStart) continue;
      fieldStart = false;
      const spanEnd = Math.min(limit, at + MAX_SPAN_UNITS);
      const span = window.text.slice(at, spanEnd);
      const match = LABELLED.exec(span);
      if (!match) continue;
      const identifier = match[2]!;
      const end = at + match[0].length;
      const last = identifier.at(-1)!;
      // Never launder a prefix at the 64-unit, 256-unit, scan, or window edge.
      // Non-ASCII letters/digits/marks are not recognized delimiters either.
      if (
        !/[A-Za-z0-9]/.test(last) ||
        (end === spanEnd
          ? !(end === window.text.length && sourceEof)
          : TOKEN_UNIT.test(window.text[end]!) ||
            !DELIMITER.test(window.text[end]!))
      )
        continue;
      const lineEnd = span.search(/[\r\n;|]/);
      if (
        /\[unreadable\]/i.test(
          span.slice(0, lineEnd < 0 ? span.length : lineEnd),
        )
      )
        continue;
      const quote = window.text.slice(at, end);
      const field = match[1]!.toLowerCase();
      const key = `${window.sourceId}:${window.start + at}:${window.start + end}:${field}`;
      if (seen.has(key)) continue;
      let occurrence = 0;
      let quoteAt = -1;
      while (
        (quoteAt = window.text.indexOf(quote, quoteAt + 1)) < at &&
        quoteAt >= 0
      )
        occurrence += 1;
      if (occurrence > 39) continue;
      // The common validator also rejects scaffold/formula labels and facts.
      const candidate = {
        rawText: quote,
        sku: field === 'sku' ? identifier : null,
        mpn: field === 'mpn' ? identifier : null,
        brand: null,
        description: null,
        quantity: null,
        unit: null,
        unitPrice: null,
        currencyCode: null,
        confidence: 0.5,
        evidence: {
          sourceId: window.sourceId,
          windowId: window.windowId,
          quote,
          occurrence,
        },
      };
      // Scaffold/formula/unreadable context never becomes an item. Use the
      // very same validator as structured extraction for literal eligibility.
      let validated: EvidencedExtractedItem[];
      try {
        validated = resolveExtractionEvidence(
          JSON.stringify({ items: [candidate] }),
          prepared,
        );
      } catch (error) {
        if (error instanceof ExtractionProviderResponseError) continue;
        throw error;
      }
      seen.add(key);
      items.push(...validated);
      if (items.length === MAX_ITEMS) {
        scanTruncated = true;
        break;
      }
    }
  }
  return { items, scanTruncated };
}
