import {
  normalizeExternalPurchaseOrder,
  supplierSourceHash,
  type ExternalPurchaseOrderInput,
} from './external-purchase-order.types';

const input = (): ExternalPurchaseOrderInput => ({
  supplierCompanyId: 'd5000000-0000-4000-8000-000000000001',
  sourceReference: ' Literal PO / 42 ',
  sourceIssuedAt: '2026-09-07',
  executionAssessment: 'issued',
  currencyCode: 'EUR',
  lines: [
    {
      lineId: 'local-1',
      productId: null,
      requestedText: 'unknown SKU',
      quantity: '2.000000',
      uom: 'pcs',
      unitPrice: '1.123456',
    },
  ],
  files: [
    {
      fileId: 'local-file',
      fileName: 'Original.txt',
      mimeType: 'text/plain',
      fileSize: 10,
      contentHash: 'a'.repeat(64),
    },
  ],
});

// Independent review TEST-ONLY checkpoint; existing regression bodies stay frozen.
describe('U5 independent F1 exact arithmetic', () => {
  it('rejects the exact 24-digit product before Decimal default precision can hide unsupported scale', () => {
    const body = input();
    body.lines[0].quantity = '999999.999999';
    body.lines[0].unitPrice = '999999.000001';
    // Integer oracle: 999999999999 * 999999000001 / 10^12.
    expect(999999999999n * 999999000001n).toBe(999999000000000000999999n);
    expect(() => normalizeExternalPurchaseOrder(body)).toThrow();
  });

  it('keeps a large exactly representable product valid without changing source operands', () => {
    const body = input();
    body.lines[0].quantity = '999999.999999';
    body.lines[0].unitPrice = '1000000';
    body.declaredTotal = '999999999999';
    expect(normalizeExternalPurchaseOrder(body)).toMatchObject(body);
  });
});
describe('U5 literal supplier source normalization', () => {
  it('preserves literal reference, precision and absent promises/terms', () => {
    const body = input();
    const value = normalizeExternalPurchaseOrder(body);
    expect(value).toMatchObject(body);
    expect(value.normalizedReference).toBe('literal po / 42');
    expect(value.promisedDate).toBeUndefined();
    expect(value.paymentTerms).toBeUndefined();
    expect(value.lines[0].productId).toBeNull();
  });
  it.each(['0.0000001', '1000000000000', '-1', 'NaN'])(
    'refuses unsupported operative price %s rather than rounding',
    (price) => {
      const body = input();
      body.lines[0].unitPrice = price;
      expect(() => normalizeExternalPurchaseOrder(body)).toThrow();
    },
  );
  it.each(['sourceIssuedAt', 'currencyCode'] as const)(
    'does not infer required operative %s',
    (field) => {
      const body = input();
      delete body[field];
      expect(() => normalizeExternalPurchaseOrder(body)).toThrow();
    },
  );
  it.each(['quantity', 'unitPrice', 'uom'] as const)(
    'does not infer operative line %s',
    (field) => {
      const body = input();
      body.lines[0][field] = null;
      expect(() => normalizeExternalPurchaseOrder(body)).toThrow();
    },
  );
  it('retains unknown historical facts as null and paid assertions only as evidence', () => {
    const body = input();
    body.executionAssessment = 'historical';
    delete body.currencyCode;
    delete body.sourceIssuedAt;
    body.lines[0] = {
      ...body.lines[0],
      quantity: null,
      unitPrice: null,
      uom: null,
    };
    body.assertions = {
      paid: true,
      invoice: 'supplier literal invoice',
      execution: 'reported complete',
    };
    expect(normalizeExternalPurchaseOrder(body)).toMatchObject(body);
  });
  it('rejects operative quantity loss in existing numeric native consumers while preserving archival evidence', () => {
    const body = input();
    body.lines[0].quantity = '999999999999.123456';
    body.lines[0].unitPrice = '0';
    expect(() => normalizeExternalPurchaseOrder(body)).toThrow(
      'native confirmation consumers',
    );
    body.executionAssessment = 'historical';
    expect(normalizeExternalPurchaseOrder(body).lines[0].quantity).toBe(
      '999999999999.123456',
    );
  });
  it('excludes only local identifiers and equivalent package ordering from canonical equality', () => {
    const first = input();
    first.lines.push({
      ...first.lines[0],
      lineId: 'local-2',
      requestedText: 'second SKU',
    });
    first.files.push({
      ...first.files[0],
      fileId: 'other-file',
      fileName: 'Second.txt',
    });
    const second: ExternalPurchaseOrderInput = JSON.parse(JSON.stringify(first));
    second.lines.reverse().forEach((line, i) => {
      line.lineId = `fresh-${i}`;
    });
    second.files.reverse().forEach((file, i) => {
      file.fileId = `fresh-file-${i}`;
    });
    const hash = (body: ExternalPurchaseOrderInput) =>
      supplierSourceHash(normalizeExternalPurchaseOrder(body), body.files);
    expect(hash(second)).toBe(hash(first));
    second.files[0].mimeType = 'application/octet-stream';
    expect(hash(second)).not.toBe(hash(first));
    second.files = JSON.parse(JSON.stringify(first.files));
    second.assertions = { paid: true };
    expect(hash(second)).not.toBe(hash(first));
  });
  it('refuses unknown facts, impossible dates and inconsistent operative totals', () => {
    expect(() =>
      normalizeExternalPurchaseOrder({
        ...input(),
        sourceIssuedAt: '2026-02-30',
      }),
    ).toThrow();
    expect(() =>
      normalizeExternalPurchaseOrder({ ...input(), declaredTotal: '9' }),
    ).toThrow();
    expect(() =>
      normalizeExternalPurchaseOrder({
        ...input(),
        fakeOfferId: 'x',
      } as ExternalPurchaseOrderInput),
    ).toThrow();
  });
});
