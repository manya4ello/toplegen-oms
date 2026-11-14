import { rowsToTsv, tsvToRows } from './tsv';

describe('rowsToTsv', () => {
  it('joins cells with tabs and rows with CRLF', () => {
    expect(rowsToTsv([['a', 'b', 'c'], ['d', 'e', 'f']])).toBe('a\tb\tc\r\nd\te\tf');
  });

  it('emits an empty string for empty input', () => {
    expect(rowsToTsv([])).toBe('');
  });

  it('escapes cells containing tabs by wrapping in double quotes', () => {
    expect(rowsToTsv([['ab\tcd']])).toBe('"ab\tcd"');
  });

  it('escapes cells containing newlines', () => {
    expect(rowsToTsv([['line1\nline2']])).toBe('"line1\nline2"');
  });

  it('escapes cells containing carriage returns', () => {
    expect(rowsToTsv([['line1\rline2']])).toBe('"line1\rline2"');
  });

  it('doubles internal double-quotes inside escaped cells', () => {
    expect(rowsToTsv([['He said "hi"']])).toBe('"He said ""hi"""');
  });

  it('leaves plain text alone', () => {
    expect(rowsToTsv([['hello world', '123', 'foo bar']])).toBe('hello world\t123\tfoo bar');
  });

  it('protects formula-like text after leading whitespace and control characters', () => {
    const marker = '\u2060';
    const dangerous = [
      '=HYPERLINK("https://example.test","open")',
      '+SUM(A1:A2)',
      '-cmd|\' /C calc\'!A0',
      '@SUM(A1:A2)',
      ' \t=1+1',
      '\r\n@HYPERLINK("https://example.test")',
      '\u0000+1+1',
      '\uFEFF =1+1',
    ];

    for (const value of dangerous) {
      const encoded = rowsToTsv([[value]]);
      expect(encoded.startsWith(`'${marker}`) || encoded.startsWith(`"'${marker}`)).toBe(true);
      expect(tsvToRows(encoded)).toEqual([[value]]);
    }
  });

  it('does not prefix ordinary signed numeric quantity and price values', () => {
    const numeric = ['-2', '+3', '-0.25', '+1.5e-3', '-1,234.50', ' -4.75 '];

    expect(rowsToTsv(numeric.map((value) => [value]))).toBe(numeric.join('\r\n'));
    expect(tsvToRows(rowsToTsv(numeric.map((value) => [value])))).toEqual(numeric.map((value) => [value]));
  });

  it('escapes reserved marker prefixes so original text round-trips unchanged', () => {
    const marker = '\u2060';
    const original = [[`${marker}plain`, `${marker}=literal`, `'${marker}=literal`]];
    const encoded = rowsToTsv(original);

    expect(encoded).not.toBe(original[0]!.join('\t'));
    expect(tsvToRows(encoded)).toEqual(original);
  });
});

describe('tsvToRows', () => {
  it('parses tab-separated cells split on CRLF', () => {
    expect(tsvToRows('a\tb\tc\r\nd\te\tf')).toEqual([['a', 'b', 'c'], ['d', 'e', 'f']]);
  });

  it('accepts LF-only line endings', () => {
    expect(tsvToRows('a\tb\nc\td')).toEqual([['a', 'b'], ['c', 'd']]);
  });

  it('accepts CR-only line endings', () => {
    expect(tsvToRows('a\tb\rc\td')).toEqual([['a', 'b'], ['c', 'd']]);
  });

  it('does not produce a phantom row for a trailing newline', () => {
    expect(tsvToRows('a\tb\n')).toEqual([['a', 'b']]);
    expect(tsvToRows('a\tb\r\n')).toEqual([['a', 'b']]);
  });

  it('round-trips quoted cells with embedded tab', () => {
    expect(tsvToRows('"ab\tcd"\tnext')).toEqual([['ab\tcd', 'next']]);
  });

  it('round-trips quoted cells with embedded newline', () => {
    expect(tsvToRows('"line1\nline2"\tnext')).toEqual([['line1\nline2', 'next']]);
  });

  it('unquotes doubled internal quotes', () => {
    expect(tsvToRows('"He said ""hi"""\tnext')).toEqual([['He said "hi"', 'next']]);
  });

  it('handles empty cells between tabs', () => {
    expect(tsvToRows('a\t\tc')).toEqual([['a', '', 'c']]);
  });

  it('handles empty input', () => {
    expect(tsvToRows('')).toEqual([]);
  });

  it('round-trips through rowsToTsv', () => {
    const original = [
      ['plain', 'with\ttab', 'with"quote'],
      ['multi\nline', 'normal', ''],
    ];
    expect(tsvToRows(rowsToTsv(original))).toEqual(original);
  });

  it('round-trips formula-like text and genuine leading apostrophes', () => {
    const original = [[
      '=1+1',
      '  +SUM(A1:A2)',
      '\t- text, not a number',
      '\u0000@HYPERLINK("https://example.test")',
      "'=literal user text",
      "' =literal user text",
    ]];

    expect(tsvToRows(rowsToTsv(original))).toEqual(original);
  });

  it('preserves raw marker-prefixed formula-like text from an external clipboard', () => {
    expect(tsvToRows('\u2060=HYPERLINK("https://example.test")')).toEqual([
      ['\u2060=HYPERLINK("https://example.test")'],
    ]);
  });

  it('does not strip ordinary pasted text beginning with WORD JOINER or an apostrophe', () => {
    expect(tsvToRows('\u2060ordinary text\t\'=literal')).toEqual([
      ['\u2060ordinary text', "'=literal"],
    ]);
  });
});
