import {
  DEFAULT_SUPPLIER_EVIDENCE_RETENTION_DAYS,
  supplierEvidenceRetentionUntil,
} from './supplier-evidence-retention';

describe('supplier evidence retention', () => {
  const capturedAt = new Date('2026-07-13T00:00:00.000Z');

  it('applies the seven-year default and an installation override', () => {
    expect(supplierEvidenceRetentionUntil(capturedAt, undefined)).toEqual(
      new Date(
        capturedAt.getTime() +
          DEFAULT_SUPPLIER_EVIDENCE_RETENTION_DAYS * 24 * 60 * 60 * 1_000,
      ),
    );
    expect(supplierEvidenceRetentionUntil(capturedAt, '30')).toEqual(
      new Date('2026-08-12T00:00:00.000Z'),
    );
  });

  it.each(['0', '29', '36501', '1.5', 'invalid'])(
    'rejects unsafe retention value %s',
    (value) => {
      expect(() => supplierEvidenceRetentionUntil(capturedAt, value)).toThrow(
        /SUPPLIER_EVIDENCE_RETENTION_DAYS/,
      );
    },
  );
});
