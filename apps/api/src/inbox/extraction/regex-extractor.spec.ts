import { extractRegexEvidence } from './regex-extractor';
import type { PreparedInboxSources } from './inbox-extraction-source.service';

function prepared(
  text: string,
  options: { start?: number; truncated?: number; sourceId?: string } = {},
): PreparedInboxSources {
  const start = options.start ?? 0;
  const sourceId = options.sourceId ?? 'body';
  const window = {
    sourceId,
    windowId: `${sourceId}:w0`,
    start,
    end: start + text.length,
    text,
    segments: [],
  };
  const points = Array.from(text).length;
  return {
    sourceHash: 'a'.repeat(64),
    sourceSchemaVersion: 2,
    inputCharCount: points,
    inputTruncated: Boolean(options.truncated),
    outcome: 'ready',
    windows: [window],
    sourceCoverage: {
      status: options.truncated ? 'partial' : 'complete',
      declaredAttachmentCount: 0,
      representedAttachmentCount: 0,
      unrepresentedAttachmentCount: 0,
      sources: [
        {
          sourceId,
          kind: 'body',
          outcome: 'included',
          method: 'body_text',
          version: '1',
          byteHash: null,
          textHash: 'b'.repeat(64),
          nativeCharCount: points + (options.truncated ?? 0),
          includedCharCount: points,
          truncatedCharCount: options.truncated ?? 0,
          windows: [window],
        },
      ],
    },
  };
}
const extract = (value: PreparedInboxSources) =>
  extractRegexEvidence(value, () => false);

describe('fixed labelled regex evidence', () => {
  it('preserves exact label spacing, case, quotes and UTF16 offsets while all other facts stay null', () => {
    const text = '🙂 Привет\n  sKu \t:  Ab-12\nMPN: ZX/9.1';
    const { items } = extract(prepared(text));
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      rawText: 'sKu \t:  Ab-12',
      sku: 'Ab-12',
      mpn: null,
      brand: null,
      description: null,
      quantity: null,
      unit: null,
      unitPrice: null,
      currencyCode: null,
      sourceEvidenceJson: {
        quote: 'sKu \t:  Ab-12',
        start: text.indexOf('sKu'),
        end: text.indexOf('sKu') + 'sKu \t:  Ab-12'.length,
      },
    });
    expect(items[1]).toMatchObject({ sku: null, mpn: 'ZX/9.1' });
  });

  it.each([
    'AB-12',
    'Order: AB-12',
    'Invoice: AB-12',
    'Please quote SKU: AB-12',
    'SKUs: AB-12',
    'SKU# AB-12',
    'XSKU: AB-12',
    'SKU: AB-12Ж',
    'SKU: AB-12א',
    'SKU: AB-12\u0301',
    'SKU: ЖAB-12',
    'SKU: AB-12+7',
    'SKU: AB-[unreadable]',
    'SKU: AB[unreadable]',
    `SKU: ${'A'.repeat(65)}`,
    `SKU:${' '.repeat(247)}AB-123\n`,
  ])('does not invent a shortened or unlabelled fact from %j', (text) => {
    expect(extract(prepared(text)).items).toEqual([]);
  });

  it('accepts a full 64-unit token with an observed delimiter and full token at proven source EOF', () => {
    expect(extract(prepared(`SKU: ${'A'.repeat(64)}\n`)).items[0]?.sku).toBe(
      'A'.repeat(64),
    );
    // Point counts differ from UTF16 end; no nativeCharCount/end comparison.
    expect(extract(prepared('🙂\nSKU: AB-12')).items[0]?.sku).toBe('AB-12');
  });

  it('rejects a clipped source edge and an unknown left edge without inspecting excluded text', () => {
    expect(extract(prepared('SKU: AB-12', { truncated: 1 })).items).toEqual([]);
    expect(extract(prepared('SKU: AB-12', { start: 12 })).items).toEqual([]);
    expect(
      extract(prepared('SKU: AB-12\n', { truncated: 1 })).items[0]?.sku,
    ).toBe('AB-12');
  });

  it('retains equal identifiers in distinct ranges and sources, deduplicating only exact range/field', () => {
    const a = prepared('SKU: AB-12\nSKU: AB-12');
    const b = prepared('SKU: AB-12', { sourceId: 'attachment:2' });
    const overlapping = { ...a.windows[0]!, windowId: 'body:w1' };
    a.windows.push(...b.windows, overlapping);
    a.sourceCoverage.sources[0]!.windows.push(overlapping);
    a.sourceCoverage.sources.push(...b.sourceCoverage.sources);
    const { items } = extract(a);
    expect(items).toHaveLength(3);
    expect(items.map((i) => i.sourceEvidenceJson)).toEqual([
      expect.objectContaining({ sourceId: 'body', start: 0, end: 10 }),
      expect.objectContaining({ sourceId: 'body', start: 11, end: 21 }),
      expect.objectContaining({ sourceId: 'attachment:2', start: 0, end: 10 }),
    ]);
  });

  it.each(['formula', 'scaffold'] as const)(
    'does not authorize a %s label or token',
    (kind) => {
      const value = prepared('SKU: AB-12');
      value.windows[0]!.segments = [
        { kind, start: 0, end: 5 },
        { kind: 'literal', start: 5, end: 10 },
      ] as never;
      expect(extract(value).items).toEqual([]);
      value.windows[0]!.segments = [
        { kind: 'literal', start: 0, end: 5 },
        { kind, start: 5, end: 10 },
      ] as never;
      expect(extract(value).items).toEqual([]);
    },
  );

  it('bounds the aggregate scan by Unicode points and never treats that edge as a delimiter', () => {
    const value = prepared('🙂'.repeat(11_995) + '\nSKU: AB-123');
    expect(extract(value)).toEqual({ items: [], scanTruncated: true });
    const many = prepared(
      Array.from({ length: 1000 }, (_, n) => `SKU: AB-${n}`).join('\n'),
    );
    const result = extract(many);
    expect(result.items).toHaveLength(40);
    expect(result.scanTruncated).toBe(true);
  });

  it('checks cancellation between bounded scans without backtracking on worst-case spans', () => {
    const value = prepared(('SKU:' + ' '.repeat(251) + 'A').repeat(100));
    let checks = 0;
    const result = extractRegexEvidence(value, () => ++checks >= 5);
    expect(result).toEqual({ items: [], scanTruncated: true });
    expect(checks).toBeLessThan(10);
    expect(extract(prepared('SKU:' + ' '.repeat(12_000)))).toEqual({
      items: [],
      scanTruncated: true,
    });
  });
});
