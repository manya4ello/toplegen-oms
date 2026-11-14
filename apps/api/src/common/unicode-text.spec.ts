import { truncateUnicodeText } from './unicode-text';

describe('truncateUnicodeText', () => {
  it('keeps a surrogate pair intact at the truncation boundary', () => {
    const value = `${'x'.repeat(199)}😀tail`;

    const result = truncateUnicodeText(value, 200);

    expect(result).toBe(`${'x'.repeat(199)}😀`);
    expect(Array.from(result)).toHaveLength(200);
    expect(result.charCodeAt(result.length - 1)).toBe(0xde00);
  });

  it('rejects an invalid limit', () => {
    expect(() => truncateUnicodeText('text', -1)).toThrow(RangeError);
  });
});
