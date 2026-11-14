import {
  INCOTERMS_2020_CODES,
  normalizeRfqIncotermPair,
  RfqIncotermValidationError,
} from './rfq-incoterms';

describe('RFQ Incoterms 2020', () => {
  function thrownBy(callback: () => void): unknown {
    try {
      callback();
    } catch (error) {
      return error;
    }
    throw new Error('Expected validation to fail');
  }

  it('accepts an absent pair for legacy and unspecified RFQs', () => {
    expect(normalizeRfqIncotermPair()).toEqual({
      incotermCode: null,
      incotermPlace: null,
    });
    expect(normalizeRfqIncotermPair(' ', null)).toEqual({
      incotermCode: null,
      incotermPlace: null,
    });
  });

  it('normalizes a valid code and named place', () => {
    expect(normalizeRfqIncotermPair(' fca ', ' Haifa, Israel ')).toEqual({
      incotermCode: 'FCA',
      incotermPlace: 'Haifa, Israel',
    });
  });

  it('accepts only the 11 Incoterms 2020 codes', () => {
    expect(INCOTERMS_2020_CODES).toEqual([
      'EXW',
      'FCA',
      'CPT',
      'CIP',
      'DAP',
      'DPU',
      'DDP',
      'FAS',
      'FOB',
      'CFR',
      'CIF',
    ]);
    expect(() => normalizeRfqIncotermPair('DU_D2', 'Haifa')).toThrow(
      RfqIncotermValidationError,
    );
  });

  it('requires code and named place together and bounds the place', () => {
    expect(thrownBy(() => normalizeRfqIncotermPair('EXW', ''))).toMatchObject({
      code: 'INCOTERM_PAIR_REQUIRED',
      field: 'incotermPlace',
    });
    expect(thrownBy(() => normalizeRfqIncotermPair('', 'Haifa'))).toMatchObject(
      {
        code: 'INCOTERM_PAIR_REQUIRED',
        field: 'incotermCode',
      },
    );
    expect(
      thrownBy(() => normalizeRfqIncotermPair('EXW', 'x'.repeat(201))),
    ).toMatchObject({ code: 'INCOTERM_PLACE_TOO_LONG' });
  });
});
