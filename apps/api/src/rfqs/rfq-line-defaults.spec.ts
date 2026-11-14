import {
  DEFAULT_LINE_QUANTITY,
  DEFAULT_UOM_CODE,
  normalizeRfqLineQuantity,
  normalizeRfqLineText,
  normalizeRfqLineUom,
  normalizeRfqLines,
} from './rfq-line-defaults';

describe('RFQ line quantity (FEAT-139)', () => {
  it('reads an omitted quantity as one', () => {
    for (const raw of [undefined, null, '']) {
      expect(normalizeRfqLineQuantity(raw)).toEqual({
        ok: true,
        value: DEFAULT_LINE_QUANTITY,
      });
    }
  });

  it('keeps a quantity that was actually given', () => {
    expect(normalizeRfqLineQuantity(8)).toEqual({ ok: true, value: 8 });
    expect(normalizeRfqLineQuantity('2.5')).toEqual({ ok: true, value: 2.5 });
  });

  it('refuses zero rather than quietly making it one', () => {
    // The customer portal wrote this straight to the database before: an
    // explicit 0 is a statement, and rewriting it invents demand.
    expect(normalizeRfqLineQuantity(0)).toEqual({
      ok: false,
      reason: 'Quantity must be greater than zero',
    });
    expect(normalizeRfqLineQuantity(-5).ok).toBe(false);
  });

  it('refuses something that is not a number at all', () => {
    expect(normalizeRfqLineQuantity('many').ok).toBe(false);
    expect(normalizeRfqLineQuantity(Number.NaN).ok).toBe(false);
    expect(normalizeRfqLineQuantity(Number.POSITIVE_INFINITY).ok).toBe(false);
    for (const raw of [true, false, [], [1], {}]) {
      expect(normalizeRfqLineQuantity(raw).ok).toBe(false);
    }
  });

  it('accepts only quantities that storage can preserve exactly', () => {
    for (const value of [0.0001, 0.001, 2.1234, 1_000_000_000]) {
      expect(normalizeRfqLineQuantity(value)).toEqual({ ok: true, value });
    }
    for (const value of [0.00001, 1.00001, 1_000_000_001, 1e14]) {
      expect(normalizeRfqLineQuantity(value).ok).toBe(false);
    }
    expect(normalizeRfqLines([{ requestedText: 'x', quantity: 0.00001 }])).toEqual({
      ok: false,
      reason: 'lines[0]: Quantity must have at most 4 decimal places',
    });
  });
});

describe('RFQ line unit (FEAT-139)', () => {
  it('falls back to the one default the codebase now has', () => {
    for (const raw of [undefined, null, '', '   ']) {
      expect(normalizeRfqLineUom(raw)).toEqual({
        ok: true,
        value: DEFAULT_UOM_CODE,
      });
    }
  });

  it('keeps and trims a unit that was given', () => {
    expect(normalizeRfqLineUom('  kg ')).toEqual({ ok: true, value: 'kg' });
  });

  it('refuses a unit that is not text, or is absurdly long', () => {
    expect(normalizeRfqLineUom(5).ok).toBe(false);
    expect(normalizeRfqLineUom('x'.repeat(33)).ok).toBe(false);
  });
});

describe('RFQ line text (FEAT-139)', () => {
  it('requires something to price — there is no sensible default', () => {
    for (const raw of [undefined, null, '', '   ', 42]) {
      expect(normalizeRfqLineText(raw).ok).toBe(false);
    }
  });

  it('trims and keeps real text', () => {
    expect(normalizeRfqLineText('  FOPM004004M ')).toEqual({
      ok: true,
      value: 'FOPM004004M',
    });
  });

  it('refuses text past the cap instead of storing it', () => {
    expect(normalizeRfqLineText('x'.repeat(2001)).ok).toBe(false);
  });
});

describe('RFQ submission (FEAT-139)', () => {
  it('normalizes a whole submission, defaulting only what was omitted', () => {
    expect(
      normalizeRfqLines([
        { requestedText: 'FOPM004004M' },
        { requestedText: 'SCRT006006CVM', quantity: 2, uomCode: 'set' },
      ]),
    ).toEqual({
      ok: true,
      value: [
        { requestedText: 'FOPM004004M', quantity: 1, uomCode: 'pcs' },
        { requestedText: 'SCRT006006CVM', quantity: 2, uomCode: 'set' },
      ],
    });
  });

  it('accepts either spelling of the unit field', () => {
    const result = normalizeRfqLines([{ requestedText: 'x', uom: 'kg' }]);
    expect(result.ok && result.value[0]?.uomCode).toBe('kg');
  });

  it('says which line is wrong, not just that something is', () => {
    const result = normalizeRfqLines([
      { requestedText: 'ok' },
      { requestedText: 'bad', quantity: 0 },
    ]);
    expect(result).toEqual({
      ok: false,
      reason: 'lines[1]: Quantity must be greater than zero',
    });
  });

  it('refuses an empty or missing submission', () => {
    expect(normalizeRfqLines([]).ok).toBe(false);
    expect(normalizeRfqLines(undefined).ok).toBe(false);
    expect(normalizeRfqLines('lines').ok).toBe(false);
  });

  it('caps how many lines one request may carry', () => {
    const many = Array.from({ length: 201 }, () => ({ requestedText: 'x' }));
    expect(normalizeRfqLines(many).ok).toBe(false);
    expect(normalizeRfqLines(many.slice(0, 200)).ok).toBe(true);
  });

  it('survives a malformed entry without throwing', () => {
    expect(normalizeRfqLines([null]).ok).toBe(false);
    expect(normalizeRfqLines(['nope']).ok).toBe(false);
  });
});
