import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { PreparedInboxSources } from './inbox-extraction-source.service';
import { INBOX_LEGACY_WORD_METHOD } from './inbox-legacy-word-source.service';

const itemSchema = z
  .object({
    rawText: z.string().min(1).max(500),
    sku: z.string().max(160).nullable().optional().default(null),
    mpn: z.string().max(160).nullable().optional().default(null),
    brand: z.string().max(160).nullable().optional().default(null),
    description: z.string().max(1000).nullable().optional().default(null),
    quantity: z
      .number()
      .finite()
      .nonnegative()
      .nullable()
      .optional()
      .default(null),
    unit: z.string().max(40).nullable().optional().default(null),
    unitPrice: z
      .number()
      .finite()
      .nonnegative()
      .nullable()
      .optional()
      .default(null),
    currencyCode: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .nullable()
      .optional()
      .default(null),
    confidence: z.number().finite().min(0).max(1).optional().default(0.5),
    evidence: z
      .object({
        sourceId: z.string().min(1).max(100),
        windowId: z.string().min(1).max(120),
        quote: z.string().min(1).max(2000),
        occurrence: z.number().int().min(0).max(39),
      })
      .strict(),
  })
  .strict();
const responseSchema = z
  .object({ items: z.array(itemSchema).max(40) })
  .strict();

export type EvidencedExtractedItem = Omit<
  z.infer<typeof itemSchema>,
  'evidence'
> & {
  sourceEvidenceJson: Prisma.InputJsonObject;
};

export class ExtractionProviderResponseError extends Error {
  constructor(readonly code: 'INVALID_JSON' | 'INVALID_RESPONSE') {
    super(code);
  }
}

/** Raw UTF16 content ranges; CSV syntax supplies boundaries, never cell labels. */
function nativeCsvFields(
  text: string,
  truncated: boolean,
): Array<{ start: number; end: number }> | null {
  const fields: Array<{ start: number; end: number }> = [];
  let at = 0;
  while (at < text.length) {
    let start = at;
    let end: number;
    if (text[at] === '"') {
      start = ++at;
      while (at < text.length) {
        if (text[at] !== '"') at += 1;
        else if (text[at + 1] === '"') at += 2;
        else break;
      }
      if (at === text.length) return truncated ? fields : null;
      end = at++;
      if (at < text.length && !/[,\r\n]/.test(text[at]!)) return null;
    } else {
      while (at < text.length && !/[,\r\n]/.test(text[at]!)) {
        if (text[at] === '"') return null;
        at += 1;
      }
      end = at;
    }
    // The final included field may continue outside a truncated prefix, even
    // after a closing quote. Earlier fields have an observed native delimiter.
    if (at === text.length && truncated) return fields;
    fields.push({ start, end });
    if (text[at] === '\r' && text[at + 1] === '\n') at += 2;
    else if (at < text.length) at += 1;
  }
  return fields;
}

export function resolveExtractionEvidence(
  raw: string,
  prepared: PreparedInboxSources,
): EvidencedExtractedItem[] {
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    throw new ExtractionProviderResponseError('INVALID_JSON');
  }
  const parsed = responseSchema.safeParse(decoded);
  if (!parsed.success)
    throw new ExtractionProviderResponseError('INVALID_RESPONSE');
  const invalid = (): never => {
    throw new ExtractionProviderResponseError('INVALID_RESPONSE');
  };
  return parsed.data.items.map(({ evidence, ...item }) => {
    const window = prepared.windows.find(
      (w) =>
        w.sourceId === evidence.sourceId && w.windowId === evidence.windowId,
    );
    if (!window) return invalid();
    const source = prepared.sourceCoverage.sources.find(
      (s) => s.sourceId === window.sourceId,
    );
    const truncated = (source?.truncatedCharCount ?? 0) > 0;
    const csvFields =
      source?.method === 'native_csv'
        ? nativeCsvFields(window.text, truncated)
        : undefined;
    if (csvFields === null || (csvFields && window.start !== 0))
      return invalid();
    let local = -1;
    for (let n = 0; n <= evidence.occurrence; n += 1) {
      local = window.text.indexOf(evidence.quote, local + 1);
      if (local < 0) return invalid();
    }
    const start = window.start + local;
    const end = start + evidence.quote.length;
    if (end > window.end) return invalid();
    const literal = (from: number, to: number, whitespaceContext = false) => {
      if (!window.segments.length) return true;
      // Every character of a fact must belong to literal native text. Scaffold
      // and cached formulas remain visible context, never commercial evidence.
      let covered = from;
      for (const segment of window.segments
        .filter((s) => s.kind === 'literal')
        .sort((a, b) => a.start - b.start)) {
        if (
          segment.start > covered &&
          whitespaceContext &&
          /^\s*$/.test(
            window.text.slice(
              covered - window.start,
              Math.min(segment.start, to) - window.start,
            ),
          )
        )
          covered = Math.min(segment.start, to);
        if (segment.start <= covered && segment.end > covered)
          covered = segment.end;
        if (covered >= to) return true;
      }
      return (
        whitespaceContext &&
        /^\s*$/.test(
          window.text.slice(covered - window.start, to - window.start),
        )
      );
    };
    const textual = (value: string, whitespaceContext = false) => {
      if (!value.trim()) return false;
      let at = -1;
      while ((at = evidence.quote.indexOf(value, at + 1)) !== -1)
        if (literal(start + at, start + at + value.length, whitespaceContext))
          return true;
      return false;
    };
    // Word's projection includes visible image/note/structural scaffold. Even
    // individually literal facts cannot launder a quote containing that text.
    if (source?.method === INBOX_LEGACY_WORD_METHOD &&
        (!window.segments.length || !literal(start, end) ||
          window.segments.some((segment) => segment.kind !== 'literal' && segment.start < end && segment.end > start)))
      return invalid();
    for (const value of [
      item.sku,
      item.mpn,
      item.brand,
      item.description,
      item.unit,
      item.currencyCode,
    ])
      if (value !== null && !textual(value)) return invalid();
    if (!textual(item.rawText, true)) return invalid();
    for (const [value, scale] of [
      [item.quantity, 4],
      [item.unitPrice, 6],
    ] as const) {
      if (value === null) continue;
      const decimal = new Prisma.Decimal(value);
      if (
        decimal.decimalPlaces() > scale ||
        decimal.greaterThanOrEqualTo(new Prisma.Decimal(10).pow(18 - scale))
      )
        return invalid();
      // Tokenize the server window, never the provider-selected substring.
      // Otherwise quote="12" can launder the prefix of "12-ABC" or a sign.
      const numbers = (
        csvFields ?? [{ start: 0, end: window.text.length }]
      ).flatMap((field) =>
        [
          ...window.text
            .slice(field.start, field.end)
            .matchAll(
              /(?<![\p{L}\p{N}_.,'’+\-*/=−×÷–—])(?:0|[1-9]\d*)(?:\.\d+)?(?![\p{L}\p{N}_,'’+\-*/=−×÷–—])(?!\.(?!$|[\s)\]}!?;:]))/gu,
            ),
        ].map((m) => ({ value: m[0], from: field.start + m.index!, field })),
      );
      if (
        !numbers.some((m) => {
          const from = m.from;
          const to = from + m.value.length;
          if (
            from < local ||
            to > local + evidence.quote.length ||
            !new Prisma.Decimal(m.value).equals(decimal) ||
            !literal(window.start + from, window.start + to)
          )
            return false;
          // Included segments are clipped too, so a segment ending at a
          // truncated window boundary cannot prove the native token ends here.
          if (
            (from === 0 && window.start > 0) ||
            (truncated &&
              (to === window.text.length ||
                (to === window.text.length - 1 && window.text[to] === '.')))
          )
            return false;
          const cell = window.segments.find(
            (s) =>
              s.kind === 'literal' &&
              s.cell !== undefined &&
              s.sheet !== undefined &&
              s.start <= window.start + from &&
              s.end >= window.start + to,
          );
          // Native cell boundaries disambiguate adjacent numeric cells. For
          // unstructured text, adjacent space-separated digits or operators
          // remain ambiguous (1 000, - 12, 1 + 2) and must stay null.
          const left = window.text.slice(
            cell ? cell.start - window.start : m.field.start,
            from,
          );
          const right = window.text.slice(
            to,
            cell ? cell.end - window.start : m.field.end,
          );
          const rightBoundary = right.startsWith('.') ? right.slice(1) : right;
          if (
            /(?<![\p{L}\p{N}_.,'’+\-*/=−×÷–—])\d+(?:\.\d+)?[ \t\u00a0\u202f]+$/u.test(
              left,
            ) ||
            /^[ \t\u00a0\u202f]+\d+(?:\.\d+)?(?![\p{L}\p{N}_,'’+\-*/=−×÷–—])(?!\.(?!$|[\s)\]}!?;:]))/u.test(
              rightBoundary,
            )
          )
            return false;
          if (
            /[+\-*/=−×÷–—][ \t\u00a0\u202f]*$/u.test(left) ||
            /^[ \t\u00a0\u202f]*[+\-*/=−×÷–—]/u.test(rightBoundary)
          )
            return false;
          return true;
        })
      )
        return invalid();
    }
    return {
      ...item,
      sourceEvidenceJson: {
        sourceId: evidence.sourceId,
        windowId: evidence.windowId,
        quote: evidence.quote,
        start,
        end,
        segments: window.segments
          .filter((s) => s.kind === 'literal' && s.start < end && s.end > start)
          .map((s) => ({
            ...s,
            start: Math.max(start, s.start),
            end: Math.min(end, s.end),
          })) as unknown as Prisma.InputJsonValue[],
      },
    };
  });
}

export interface RefreshExtractionSources {
  mode: 'refresh_sources';
  expectedGeneration: number;
  expectedSourceHash: string;
  rerank?: boolean;
}
export type ExtractionRequest = RefreshExtractionSources | { rerank?: boolean };
export function parseExtractionRequest(
  body: unknown,
): ExtractionRequest | undefined {
  if (
    body === undefined ||
    (typeof body === 'object' &&
      body !== null &&
      !Array.isArray(body) &&
      Object.keys(body).length === 0)
  )
    return undefined;
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    throw new BadRequestException('Invalid extraction request');
  const value = body as Record<string, unknown>;
  if ('rerank' in value && typeof value.rerank !== 'boolean')
    throw new BadRequestException('Invalid rerank option');
  const keys = Object.keys(value).filter((key) => key !== 'rerank');
  if (keys.length === 0) return { rerank: value.rerank as boolean };
  if (
    keys.length !== 3 ||
    !keys.every((key) => ['mode', 'expectedGeneration', 'expectedSourceHash'].includes(key)) ||
    value.mode !== 'refresh_sources' ||
    !Number.isSafeInteger(value.expectedGeneration) ||
    (value.expectedGeneration as number) < 0 ||
    typeof value.expectedSourceHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.expectedSourceHash)
  )
    throw new BadRequestException('Invalid source refresh request');
  return value as unknown as RefreshExtractionSources;
}
