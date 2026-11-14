import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { performance } from 'node:perf_hooks';
import { parseLegacyWord, projectLegacyWordXml } from './legacy-word-native';

jest.mock('node:child_process', () => ({ spawn: jest.fn() }));
const spawnMock = spawn as jest.MockedFunction<typeof spawn>;
const doctype =
  '<!DOCTYPE book PUBLIC "-//OASIS//DTD DocBook XML V4.1.2//EN"\n\t"http://www.oasis-open.org/docbook/xml/4.1.2/docbookx.dtd">';
const xml = (body: string) =>
  `<?xml version="1.0" encoding="utf-8"?>\n${doctype}\n<book><title>OLE SECRET-999</title><bookinfo><author>AUTHOR-999</author></bookinfo><chapter><title/>${body}</chapter></book>`;
function childDouble() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: jest.fn(() => true),
  });
  spawnMock.mockReturnValue(child as unknown as ReturnType<typeof spawn>);
  return child;
}

describe('legacy Word DocBook projection (pinned antiword 0.37-18)', () => {
  it('retains the genuine ordinary fixture body and omits OLE metadata', () => {
    // Exact chapter bytes from the genuine legacy.doc U4 converter receipt.
    const result = projectLegacyWordXml(
      xml(
        '  <para>\nThis is a simple file created with Word 97-SR2.\n  </para>',
      ),
    );
    expect(result.text).toBe(
      'This is a simple file created with Word 97-SR2.\n',
    );
    expect(result.coverage).toBe('unknown');
    expect(result.segments).toEqual([
      { start: 0, end: 47, kind: 'literal' },
      { start: 47, end: 48, kind: 'scaffold' },
    ]);
  });

  it('preserves whitespace and split BMP identifiers across inline formatting', () => {
    const result = projectLegacyWordXml(
      xml('<para>\n SKU: CYR-<emphasis>Привет</emphasis>-שלום  \n  </para>'),
    );
    expect(result.text).toBe(' SKU: CYR-Привет-שלום  \n');
    expect(result.segments[0]).toEqual({ start: 0, end: 23, kind: 'literal' });
  });

  it.each(['\n', '\t'])(
    'preserves retained %j as a scaffold boundary after exact wrapper removal',
    (separator) => {
      const result = projectLegacyWordXml(
        xml(`<para>\nSKU: AB-${separator}12\n  </para>`),
      );
      expect(result.text).toBe(`SKU: AB-${separator}12\n`);
      expect(result.segments).toEqual([
        { start: 0, end: 8, kind: 'literal' },
        { start: 8, end: 9, kind: 'scaffold' },
        { start: 9, end: 11, kind: 'literal' },
        { start: 11, end: 12, kind: 'scaffold' },
      ]);
    },
  );

  it.each([
    ['leading', '<para>\n\nSKU: AB-12\n  </para>', '\nSKU: AB-12\n'],
    ['trailing', '<para>\nSKU: AB-12\n\n  </para>', 'SKU: AB-12\n\n'],
    ['consecutive', '<para>\nSKU: AB-\n\n12\n  </para>', 'SKU: AB-\n\n12\n'],
    [
      'formatted',
      '<para>\nSKU: <emphasis>AB-\n</emphasis>12\n  </para>',
      'SKU: AB-\n12\n',
    ],
    ['heading', '<sect1><title>SKU: AB-\n12</title></sect1>', 'SKU: AB-\n12\n'],
    [
      'table',
      '<informaltable><tgroup><tbody><row><entry>\nSKU: AB-\n12\n      </entry></row></tbody></tgroup></informaltable>',
      'SKU: AB-\n12\n',
    ],
  ])(
    'preserves %s delimiter bytes and makes every LF/TAB ineligible',
    (_name, body, expected) => {
      const result = projectLegacyWordXml(xml(body));
      expect(result.text).toBe(expected);
      expect(
        result.segments
          .filter((segment) => segment.kind === 'literal')
          .every(
            (segment) =>
              !/[\n\t]/u.test(result.text.slice(segment.start, segment.end)),
          ),
      ).toBe(true);
      if (expected.includes('AB-\n'))
        expect(result.text).not.toContain('AB-12');
    },
  );

  it('projects genuine table-shaped entries with unknown coordinates and scaffold separators', () => {
    const result = projectLegacyWordXml(
      xml(
        '<para>\n\n   <informaltable><tgroup><colspec/><tbody><row><entry>\nCell 1,1\n       </entry><entry>\nSKU: CYR-Привет-שלום\n       </entry></row></tbody></tgroup></informaltable>\n\n  </para>',
      ),
    );
    expect(result.text).toContain('Cell 1,1\nSKU: CYR-Привет-שלום\n');
    expect(
      result.segments
        .filter((s) => s.kind === 'literal')
        .map((s) => result.text.slice(s.start, s.end)),
    ).toEqual(['Cell 1,1', 'SKU: CYR-Привет-שלום']);
    expect(
      result.segments.every(
        (s) => s.page === undefined && s.cell === undefined,
      ),
    ).toBe(true);
  });

  it('preserves authored pipes as literal alongside scaffold table separators', () => {
    // XML after the output-only table-terminator correction; the authored pipe
    // must not be mistaken for the converter's former generated decoration.
    const result = projectLegacyWordXml(
      xml('<para>\nSKU: AB-|12\nNext cell\n  </para>'),
    );
    expect(result.text).toBe('SKU: AB-|12\nNext cell\n');
    expect(
      result.segments
        .filter((segment) => segment.kind === 'literal')
        .map((segment) => result.text.slice(segment.start, segment.end)),
    ).toEqual(['SKU: AB-|12', 'Next cell']);
  });

  it.each<[string, string, string[]]>([
    [
      '<para>\nSKU: AB-\n   <beginpage/>\n12\n  </para>',
      'SKU: AB-\n   \n\n12\n',
      ['SKU: AB-', '12'],
    ],
    [
      '<sect1><para>\nSKU: AB-  \n    <beginpage/>\n  12\n   </para></sect1>',
      'SKU: AB-  \n    \n\n  12\n',
      ['SKU: AB-  ', '  12'],
    ],
    [
      '<para>\nSKU: <emphasis>AB-\n    <beginpage/>\n12</emphasis>\n  </para>',
      'SKU: AB-\n    \n\n12\n',
      ['SKU: AB-', '12'],
    ],
  ])(
    'makes the exact beginpage pretag LF and stack-depth indentation scaffold without changing lexical spaces',
    (body, expected, expectedLiterals) => {
      const result = projectLegacyWordXml(xml(body));
      expect(result.text).toBe(expected);
      expect(
        result.segments
          .filter((segment) => segment.kind === 'literal')
          .map((segment) => result.text.slice(segment.start, segment.end)),
      ).toEqual(expectedLiterals);
    },
  );

  it('makes fixed placeholders and unknown subtrees ineligible without joining words', () => {
    const result = projectLegacyWordXml(
      xml(
        '<para>\nAB<unknown>HIDDEN-999</unknown>12 [pic] [?] [iv] [] END\n  </para>',
      ),
    );
    const literal = result.segments
      .filter((s) => s.kind === 'literal')
      .map((s) => result.text.slice(s.start, s.end));
    expect(result.text).not.toContain('HIDDEN-999');
    expect(result.text).toContain('AB\n12');
    expect(literal.join('')).toBe('AB12     END');
    expect(
      result.segments
        .filter((s) => s.kind === 'scaffold')
        .map((s) => result.text.slice(s.start, s.end))
        .join(''),
    ).toContain('[pic]');
  });

  it('drops loose text between paragraphs and leaves a separator so neighbours never join', () => {
    const result = projectLegacyWordXml(
      xml(
        '<sect1><para>\nAB\n   </para>stray words<para>\nCD\n   </para></sect1>',
      ),
    );
    expect(result.text).toBe('AB\n\nCD\n');
    expect(result.text).not.toContain('stray');
    expect(
      result.segments
        .filter((segment) => segment.kind === 'literal')
        .map((segment) => result.text.slice(segment.start, segment.end)),
    ).toEqual(['AB', 'CD']);
  });

  it('retains user spaces around nested table leaves rather than trimming whitespace pieces', () => {
    const result = projectLegacyWordXml(
      xml(
        '<para>\n  <informaltable><tgroup><tbody><row><entry>\n  SKU: AB-12  \n       </entry></row></tbody></tgroup></informaltable>   \n  </para>',
      ),
    );
    expect(result.text.startsWith('  \n')).toBe(true);
    expect(result.text).toContain('  SKU: AB-12  ');
    expect(result.text.endsWith('   \n')).toBe(true);
  });

  it('keeps image-only and empty conversions unknown with no eligible facts', () => {
    for (const body of [
      '<para>\n[pic][pic]\n  </para>',
      '<para>\n\n  </para>',
    ]) {
      const result = projectLegacyWordXml(xml(body));
      expect(result.coverage).toBe('unknown');
      expect(
        result.segments.filter(
          (s) =>
            s.kind === 'literal' &&
            /\S/u.test(result.text.slice(s.start, s.end)),
        ),
      ).toHaveLength(0);
    }
  });

  it.each<[string, string, string]>([
    [
      'an internal entity declaration',
      '<!DOCTYPE book [<!ENTITY x "secret">]><book><chapter><para>&x;</para></chapter></book>',
      'WORD_INVALID_OUTPUT',
    ],
    [
      'an undeclared entity',
      xml('<para>&unknown;</para>'),
      'WORD_INVALID_OUTPUT',
    ],
    ['an unclosed element', xml('<para>broken'), 'WORD_INVALID_OUTPUT'],
    [
      'a CDATA section',
      xml('<para><![CDATA[x]]></para>'),
      'WORD_INVALID_OUTPUT',
    ],
    [
      'a processing instruction',
      xml('<para><?pi x?></para>'),
      'WORD_INVALID_OUTPUT',
    ],
    [
      'a different DOCTYPE',
      xml('<para>x</para>').replace('DocBook XML V4.1.2', 'Other V1'),
      'WORD_INVALID_OUTPUT',
    ],
    [
      'a document without the chapter body',
      `<?xml version="1.0"?>
${doctype}
<book><title>t</title></book>`,
      'WORD_INVALID_OUTPUT',
    ],
    [
      'a root that is not a book',
      `<?xml version="1.0"?>
${doctype}
<article/>`,
      'WORD_INVALID_OUTPUT',
    ],
    [
      'nesting deeper than 64 levels',
      xml('<section>'.repeat(65) + '</section>'.repeat(65)),
      'WORD_RESOURCE_LIMIT_EXCEEDED',
    ],
    [
      'more than 2,000,000 characters',
      xml('<para>' + 'x'.repeat(2_000_001) + '</para>'),
      'WORD_RESOURCE_LIMIT_EXCEEDED',
    ],
  ])('refuses %s wholesale', (_name, input, code) => {
    expect(() => projectLegacyWordXml(input)).toThrow(
      expect.objectContaining({ code }),
    );
  });
});

describe('legacy Word bounded subprocess — controlled process double, not real converter proof', () => {
  beforeEach(() => jest.clearAllMocks());
  it('refuses an empty document without starting the converter', async () => {
    await expect(parseLegacyWord(Buffer.alloc(0))).rejects.toMatchObject({
      code: 'WORD_INVALID',
    });
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it.each([
    [
      'an oversized document',
      () => parseLegacyWord(Buffer.alloc(25 * 1024 * 1024 + 1)),
    ],
    [
      'an already aborted caller',
      () =>
        parseLegacyWord(Buffer.from('doc'), { signal: AbortSignal.abort() }),
    ],
    [
      'a zero time budget',
      () => parseLegacyWord(Buffer.from('doc'), { remainingBudgetMs: 0 }),
    ],
    [
      'a non-finite time budget',
      () => parseLegacyWord(Buffer.from('doc'), { remainingBudgetMs: NaN }),
    ],
  ])('refuses %s without starting the converter', async (_label, run) => {
    await expect(run()).rejects.toMatchObject({
      code: 'WORD_RESOURCE_LIMIT_EXCEEDED',
    });
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('reports the worker as unavailable when the converter cannot be started', async () => {
    spawnMock.mockImplementation(() => {
      throw new Error('spawn failed');
    });

    await expect(parseLegacyWord(Buffer.from('doc'))).rejects.toMatchObject({
      code: 'WORD_SANDBOX_UNAVAILABLE',
    });
  });

  it('refuses output that is not the expected document after a clean exit', async () => {
    const child = childDouble();
    const result = parseLegacyWord(Buffer.from('doc'));
    child.stdout.write('not xml at all');
    child.emit('close', 0, null);

    await expect(result).rejects.toMatchObject({ code: 'WORD_INVALID_OUTPUT' });
  });

  it('uses only the pinned stdin command and sanitized environment', async () => {
    const child = childDouble();
    const result = parseLegacyWord(
      Buffer.from('genuine bytes supplied by worker'),
    );
    child.stdout.write(xml('<para>\nSKU: AB-12\n  </para>'));
    child.emit('close', 0, null);
    await expect(result).resolves.toMatchObject({
      text: 'SKU: AB-12\n',
      coverage: 'unknown',
    });
    expect(spawnMock).toHaveBeenCalledWith(
      '/usr/local/bin/antiword',
      ['-w', '0', '-x', 'db', '-'],
      {
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          PATH: '/usr/local/bin:/usr/bin:/bin',
          ANTIWORDHOME: '/usr/share/antiword',
          LANG: 'C.UTF-8',
          LC_ALL: 'C.UTF-8',
        },
      },
    );
  });

  it.each(['stderr', 'stdout', 'units', 'utf8', 'abort'])(
    'kills on %s and waits for close before refusing',
    async (kind) => {
      const child = childDouble();
      const controller = new AbortController();
      const result = parseLegacyWord(Buffer.from('doc'), {
        signal: controller.signal,
      });
      let settled = false;
      void result.catch(() => {
        settled = true;
      });
      if (kind === 'stderr') child.stderr.write(Buffer.alloc(65_537));
      if (kind === 'stdout') child.stdout.write(Buffer.alloc(6_000_001));
      if (kind === 'units') child.stdout.write('x'.repeat(2_000_001));
      if (kind === 'utf8') child.stdout.write(Buffer.from([0xed, 0xa0, 0xbd]));
      if (kind === 'abort') controller.abort();
      await Promise.resolve();
      expect(child.kill).toHaveBeenCalledWith('SIGKILL');
      expect(settled).toBe(false);
      child.emit('close', null, 'SIGKILL');
      await expect(result).rejects.toMatchObject({
        code:
          kind === 'utf8'
            ? 'WORD_INVALID_OUTPUT'
            : 'WORD_RESOURCE_LIMIT_EXCEEDED',
      });
    },
  );

  it('caps the child deadline by remaining time and reaps before release', async () => {
    jest.useFakeTimers();
    try {
      const child = childDouble();
      const result = parseLegacyWord(Buffer.from('doc'), {
        remainingBudgetMs: 5,
      });
      jest.advanceTimersByTime(5);
      expect(child.kill).toHaveBeenCalledWith('SIGKILL');
      child.emit('close', null, 'SIGKILL');
      await expect(result).rejects.toMatchObject({
        code: 'WORD_RESOURCE_LIMIT_EXCEEDED',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('discards synchronous projection completing after the deadline before a timer callback', async () => {
    const clock = jest
      .spyOn(performance, 'now')
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(1)
      .mockReturnValue(6);
    try {
      const child = childDouble();
      const result = parseLegacyWord(Buffer.from('doc'), {
        remainingBudgetMs: 5,
      });
      child.stdout.write(xml('<para>\nSKU: AB-12\n  </para>'));
      child.emit('close', 0, null);
      await expect(result).rejects.toMatchObject({
        code: 'WORD_RESOURCE_LIMIT_EXCEEDED',
      });
    } finally {
      clock.mockRestore();
    }
  });

  it('discards a partial output on crash or missing binary', async () => {
    for (const missing of [false, true]) {
      const child = childDouble();
      const result = parseLegacyWord(Buffer.from('doc'));
      child.stdout.write(xml('<para>\nUNSAFE PARTIAL\n  </para>'));
      if (missing)
        child.emit(
          'error',
          Object.assign(new Error('unsafe stderr'), { code: 'ENOENT' }),
        );
      child.emit('close', missing ? -2 : 1, null);
      await expect(result).rejects.toMatchObject({
        code: missing ? 'WORD_SANDBOX_UNAVAILABLE' : 'WORD_UNSUPPORTED',
      });
    }
  });
});
