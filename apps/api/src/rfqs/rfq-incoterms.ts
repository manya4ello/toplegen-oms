export const INCOTERMS_2020_CODES = [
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
] as const;

export type Incoterms2020Code = (typeof INCOTERMS_2020_CODES)[number];

export interface NormalizedRfqIncotermPair {
  incotermCode: Incoterms2020Code | null;
  incotermPlace: string | null;
}

export class RfqIncotermValidationError extends Error {
  constructor(
    readonly code:
      | 'INCOTERM_PAIR_REQUIRED'
      | 'INCOTERM_CODE_INVALID'
      | 'INCOTERM_PLACE_TOO_LONG',
    readonly field: 'incotermCode' | 'incotermPlace',
  ) {
    super(
      code === 'INCOTERM_PAIR_REQUIRED'
        ? 'Select an Incoterms 2020 code and provide its named place or port together.'
        : code === 'INCOTERM_CODE_INVALID'
          ? 'Incoterm code must be one of the Incoterms 2020 rules.'
          : 'Named place or port must be 200 characters or fewer.',
    );
    this.name = 'RfqIncotermValidationError';
  }
}

export function normalizeRfqIncotermPair(
  code?: string | null,
  place?: string | null,
): NormalizedRfqIncotermPair {
  const normalizedCode = code?.trim().toUpperCase() ?? '';
  const normalizedPlace = place?.trim() ?? '';

  if (!normalizedCode && !normalizedPlace) {
    return { incotermCode: null, incotermPlace: null };
  }
  if (!normalizedCode) {
    throw new RfqIncotermValidationError(
      'INCOTERM_PAIR_REQUIRED',
      'incotermCode',
    );
  }
  if (!normalizedPlace) {
    throw new RfqIncotermValidationError(
      'INCOTERM_PAIR_REQUIRED',
      'incotermPlace',
    );
  }
  if (!INCOTERMS_2020_CODES.includes(normalizedCode as Incoterms2020Code)) {
    throw new RfqIncotermValidationError(
      'INCOTERM_CODE_INVALID',
      'incotermCode',
    );
  }
  if (normalizedPlace.length > 200) {
    throw new RfqIncotermValidationError(
      'INCOTERM_PLACE_TOO_LONG',
      'incotermPlace',
    );
  }

  return {
    incotermCode: normalizedCode as Incoterms2020Code,
    incotermPlace: normalizedPlace,
  };
}
