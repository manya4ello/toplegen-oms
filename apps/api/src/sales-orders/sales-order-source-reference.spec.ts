import {
  MAX_SOURCE_REFERENCE_LENGTH,
  normalizeSourceReference,
  parseSourceReference,
  SOURCE_REFERENCE_SQL_EXPRESSION,
  sourceReferenceNormalizationCandidates,
} from './sales-order-source-reference';

describe('sales order source reference (BUG-205)', () => {
  describe('what counts as the same document', () => {
    it('ignores padding around the number', () => {
      const canonical = normalizeSourceReference('96043195');
      for (const written of ['96043195', ' 96043195', '96043195 ', '  96043195  ']) {
        expect(normalizeSourceReference(written)).toBe(canonical);
      }
    });

    it('ignores tabs and newlines pasted in from a document', () => {
      for (const written of ['\t96043195', '96043195\n', '\r\n96043195\t']) {
        expect(normalizeSourceReference(written)).toBe('96043195');
      }
    });

    it('collapses a run of internal spaces to one', () => {
      expect(normalizeSourceReference('PO 96043195')).toBe(
        normalizeSourceReference('PO    96043195'),
      );
      expect(normalizeSourceReference('PO\t\t96043195')).toBe('po 96043195');
    });

    it('ignores case', () => {
      expect(normalizeSourceReference('PO-2026/A')).toBe(
        normalizeSourceReference('po-2026/a'),
      );
    });
  });

  describe('what stays a different document', () => {
    it('keeps separators — a hyphenated number is not the bare one', () => {
      // The owner's decision. Stripping separators risks collapsing two real
      // customer documents into one order, which is the costlier mistake.
      expect(normalizeSourceReference('96-043-195')).not.toBe(
        normalizeSourceReference('96043195'),
      );
    });

    it('keeps prefixes — "PO 96043195" is not "96043195"', () => {
      expect(normalizeSourceReference('PO 96043195')).not.toBe(
        normalizeSourceReference('96043195'),
      );
      expect(normalizeSourceReference('No.96043195')).not.toBe(
        normalizeSourceReference('96043195'),
      );
    });

    it('keeps a number that merely contains another', () => {
      expect(normalizeSourceReference('960431950')).not.toBe(
        normalizeSourceReference('96043195'),
      );
    });

    it('does not treat an internal space as removable', () => {
      // Collapsed to one space, not deleted.
      expect(normalizeSourceReference('9604 3195')).toBe('9604 3195');
      expect(normalizeSourceReference('9604 3195')).not.toBe('96043195');
    });
  });

  describe('input that cannot be a reference', () => {
    it('returns null rather than an empty key', () => {
      for (const raw of ['', '   ', '\t\n', null, undefined, 42, {}]) {
        expect(normalizeSourceReference(raw)).toBeNull();
      }
    });
  });

  describe('parseSourceReference', () => {
    it('accepts and canonicalizes a real number', () => {
      expect(parseSourceReference('  96043195 ')).toEqual({
        ok: true,
        value: '96043195',
      });
    });

    it('names why an empty reference is refused', () => {
      const result = parseSourceReference('   ');
      expect(result).toEqual({ ok: false, reason: 'sourceReference is required' });
    });

    it('refuses control characters instead of silently stripping them', () => {
      const result = parseSourceReference(`9604${String.fromCharCode(0)}3195`);
      expect(result.ok).toBe(false);
      expect(result.ok === false && result.reason).toContain('control characters');
    });

    it('refuses a reference past the length ceiling', () => {
      const atLimit = 'a'.repeat(MAX_SOURCE_REFERENCE_LENGTH);
      const overLimit = 'a'.repeat(MAX_SOURCE_REFERENCE_LENGTH + 1);
      expect(parseSourceReference(atLimit).ok).toBe(true);
      expect(parseSourceReference(overLimit).ok).toBe(false);
    });

    it('refuses a non-string without throwing', () => {
      for (const raw of [null, undefined, 42, {}, []]) {
        expect(parseSourceReference(raw).ok).toBe(false);
      }
    });

    it('measures the ceiling against the normalized form, not the raw input', () => {
      // Padding must not push a legitimate reference over the limit.
      const padded = `   ${'a'.repeat(MAX_SOURCE_REFERENCE_LENGTH)}   `;
      expect(parseSourceReference(padded).ok).toBe(true);
    });
  });

  describe('the SQL form of the same rule', () => {
    it('applies the same three operations in the same order', () => {
      // The migration backfill and the collision check use this string. If the
      // TypeScript rule changes, this test is the reminder that the SQL must
      // change with it.
      // Columns in this schema are quoted camelCase. Getting this wrong makes
      // the expression parse fine and fail only against a real database.
      expect(SOURCE_REFERENCE_SQL_EXPRESSION).toContain('btrim("sourceReference")');
      expect(SOURCE_REFERENCE_SQL_EXPRESSION).toContain("'\\s+', ' ', 'g'");
      expect(SOURCE_REFERENCE_SQL_EXPRESSION.startsWith('lower(')).toBe(true);
    });

    it.each([
      ['leading tab', '\t96043195', ' 96043195'],
      ['trailing newline', '96043195\n', '96043195 '],
      ['both edges', '\t96043195\r\n', ' 96043195 '],
    ])(
      'keeps the historical btrim edge-space key searchable for %s',
      (_label, raw, legacyValue) => {
        const canonical = normalizeSourceReference(raw);

        expect(canonical).toBe('96043195');
        expect(sourceReferenceNormalizationCandidates(canonical)).toContain(
          legacyValue,
        );
      },
    );
  });
});
