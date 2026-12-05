import { describeInventoryRefusal, parseInventoryRefusalBody } from './inventory-refusal';

const FALLBACK = 'FALLBACK TEXT';
const CYRILLIC = /[Ѐ-ӿ]/;
const HEBREW = /[֐-׿]/;
const codes = [
  'INVENTORY_IDENTITY_REQUIRED',
  'INVENTORY_SERIAL_SINGLE_UNIT',
  'INVENTORY_SERIAL_ALREADY_HELD',
  'INVENTORY_IDENTITY_NOT_ON_LINE',
  'INVENTORY_IDENTITY_INSUFFICIENT',
  'PRODUCT_TRACKING_LOCKED_BY_STOCK',
] as const;

describe('parsing a refusal body from the server', () => {
  it('reads every contract field when present', () => {
    const body = { code: 'INVENTORY_IDENTITY_REQUIRED', message: 'msg', missing: ['serialNumber', 'batchNumber'], serialNumber: 'SN-1', available: 3 };

    expect(parseInventoryRefusalBody(body)).toEqual(body);
  });

  it('drops entries in `missing` that are not one of the two known fields', () => {
    expect(parseInventoryRefusalBody({ code: 'X', missing: ['serialNumber', 'somethingElse', 42] })).toEqual({ code: 'X', missing: ['serialNumber'] });
    expect(parseInventoryRefusalBody({ code: 'X', missing: ['somethingElse'] })).toEqual({ code: 'X' });
  });

  it('ignores fields of the wrong type instead of throwing', () => {
    expect(parseInventoryRefusalBody({ code: 42, message: null, available: '3', missing: 'serialNumber', serialNumber: 7 })).toEqual({});
  });

  it.each([null, undefined, 'plain text', 42])('returns null for %j, which is not an object', (body) => {
    expect(parseInventoryRefusalBody(body)).toBeNull();
  });
});

describe('describing a refusal for the reader', () => {
  it.each([null, undefined, 'not json'])('uses the caller fallback when the body is %j', (body) => {
    expect(describeInventoryRefusal(body, 'ru', FALLBACK)).toBe(FALLBACK);
  });

  it('keeps the server message in English, even for a code it knows', () => {
    const body = { code: 'INVENTORY_SERIAL_ALREADY_HELD', message: 'Serial SN-1 is already on hand', serialNumber: 'SN-1' };

    expect(describeInventoryRefusal(body, 'en', FALLBACK)).toBe('Serial SN-1 is already on hand');
  });

  it('uses the caller fallback in English when a known code arrives without a message', () => {
    expect(describeInventoryRefusal({ code: 'INVENTORY_SERIAL_SINGLE_UNIT' }, 'en', FALLBACK)).toBe(FALLBACK);
  });

  it.each(['ru', 'he', 'en'] as const)('%s: a code this build does not recognise shows the server message, not a guess', (locale) => {
    expect(describeInventoryRefusal({ code: 'SOME_FUTURE_CODE', message: 'a new refusal' }, locale, FALLBACK)).toBe('a new refusal');
  });

  it('uses the caller fallback when the code is unknown and there is no message either', () => {
    expect(describeInventoryRefusal({ code: 'SOME_FUTURE_CODE' }, 'ru', FALLBACK)).toBe(FALLBACK);
  });

  describe.each([
    ['ru', CYRILLIC, HEBREW, 'серийный номер', 'партию'],
    ['he', HEBREW, CYRILLIC, 'מספר סידורי', 'אצווה'],
  ] as const)('%s', (locale, script, otherScript, serialWord, batchWord) => {
    const refusal = (body: object) => describeInventoryRefusal({ message: 'server English', ...body }, locale, FALLBACK);

    it('writes each known code in its own words, in this language only, not the server message', () => {
      const texts = codes.map((code) => refusal({ code, serialNumber: 'SN-7', available: 4, missing: ['serialNumber'] }));

      expect(texts.filter((text) => !script.test(text) || otherScript.test(text) || text.includes('server English'))).toEqual([]);
      expect(new Set(texts).size).toBe(codes.length);
    });

    it('names the serial number when a serial is missing, the batch when a batch is missing, and both when both are', () => {
      const text = (missing: string[]) => refusal({ code: 'INVENTORY_IDENTITY_REQUIRED', missing });
      const [serialOnly, batchOnly, both] = [text(['serialNumber']), text(['batchNumber']), text(['serialNumber', 'batchNumber'])];

      expect([serialOnly.includes(serialWord), serialOnly.includes(batchWord)]).toEqual([true, false]);
      expect([batchOnly.includes(serialWord), batchOnly.includes(batchWord)]).toEqual([false, true]);
      expect([both.includes(serialWord), both.includes(batchWord)]).toEqual([true, true]);
    });

    it('puts the serial number that is already held into the sentence', () => {
      expect(refusal({ code: 'INVENTORY_SERIAL_ALREADY_HELD', serialNumber: 'SN-42' })).toContain('SN-42');
    });

    it.each(['INVENTORY_IDENTITY_NOT_ON_LINE', 'INVENTORY_IDENTITY_INSUFFICIENT'] as const)('%s reports the available quantity, and 0 rather than "undefined" when the server sent none', (code) => {
      expect(refusal({ code, available: 5 })).toContain('5');
      expect(refusal({ code })).toMatch(/\b0\b/);
      expect(refusal({ code })).not.toContain('undefined');
    });
  });

  it.each([
    ['ru', 'Товар учитывается поштучно или по партиям — укажите серийный номер и партию.'],
    ['he', 'המוצר מנוהל לפי יחידות או לפי אצוות — יש לציין מספר סידורי ואצווה.'],
  ] as const)('%s: the wording a user reads for a missing serial and batch', (locale, wording) => {
    expect(describeInventoryRefusal({ code: 'INVENTORY_IDENTITY_REQUIRED', missing: ['serialNumber', 'batchNumber'] }, locale, FALLBACK)).toBe(wording);
  });
});
