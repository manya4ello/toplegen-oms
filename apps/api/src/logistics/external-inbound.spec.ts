import { randomUUID } from 'node:crypto';
import type { AuthUser } from '../auth/auth.types';
import {
  normalizeExternalInbound,
  inboundSourceHash,
  type ExternalInboundInput,
} from './external-inbound.types';
import { externalInboundSourceView } from './external-inbound-source-view';

function input(): ExternalInboundInput {
  return {
    supplierCompanyId: randomUUID(),
    sourceReference: 'SHIPMENT-007',
    executionAssessment: 'active',
    lines: [
      {
        lineId: 'local-1',
        purchaseOrderId: randomUUID(),
        sourceLineId: randomUUID(),
        productId: randomUUID(),
        requestedText: 'Explicit source part',
        quantity: '1.123456',
        uom: 'pcs',
      },
    ],
    files: [
      {
        fileId: 'original',
        fileName: 'source.txt',
        fileSize: 1,
        mimeType: 'text/plain',
        contentHash: 'a'.repeat(64),
      },
    ],
  };
}
describe('U6 literal source normalization and response projection', () => {
  it('excludes only local IDs and order from canonical identity, retaining actual parent identity', () => {
    const raw = input();
    raw.lines.push({
      ...raw.lines[0],
      lineId: 'local-2',
      purchaseOrderId: randomUUID(),
    });
    const a = normalizeExternalInbound(raw);
    const b = normalizeExternalInbound({
      ...raw,
      lines: [...raw.lines]
        .reverse()
        .map((line, i) => ({ ...line, lineId: `fresh-${i}` })),
      files: raw.files.map((file) => ({ ...file, fileId: 'fresh-file' })),
    });
    expect(inboundSourceHash(a, a.files)).toBe(inboundSourceHash(b, b.files));
    b.lines[0].purchaseOrderId = randomUUID();
    expect(inboundSourceHash(a, a.files)).not.toBe(
      inboundSourceHash(b, b.files),
    );
  });
  it.each(['empty', 'duplicate', 'zero', 'precision', 'invalid-date'] as const)(
    'refuses %s before a native effect',
    (kind) => {
      const raw = input();
      if (kind === 'empty') raw.lines = [];
      if (kind === 'duplicate')
        raw.lines.push({ ...raw.lines[0], lineId: 'another-local-id' });
      if (kind === 'zero') raw.lines[0].quantity = '0';
      if (kind === 'precision') raw.lines[0].quantity = '0.1234567';
      if (kind === 'invalid-date') raw.sourceIssuedAt = '2026-02-30';
      expect(() => normalizeExternalInbound(raw)).toThrow();
    },
  );
  it('retains literal historical nulls and absent facts, source assertions and distinct invoice numbers', () => {
    const raw = input();
    raw.executionAssessment = 'historical';
    raw.lines[0] = {
      ...raw.lines[0],
      sourceLineId: 'immutable-po-source-line',
      productId: null,
      quantity: null,
      uom: null,
    };
    raw.assertions = { received: true, paid: true };
    raw.documentNumbers = ['INV-001', 'INV-002'];
    const saved = normalizeExternalInbound(raw);
    expect(saved.lines[0]).toMatchObject({
      productId: null,
      quantity: null,
      uom: null,
    });
    expect(saved).not.toHaveProperty('currencyCode');
    expect(saved).not.toHaveProperty('sourceIssuedAt');
    expect(saved.assertions).toEqual(raw.assertions);
    expect(saved.documentNumbers).toEqual(raw.documentNumbers);
    expect(inboundSourceHash(saved, saved.files)).not.toBe(
      inboundSourceHash(
        { ...saved, documentNumbers: ['INV-001'] },
        saved.files,
      ),
    );
  });
  it.each(['none', 'cost', 'terms', 'both'] as const)(
    'projects %s rights without mutating full source or losing safe null facts',
    (rights) => {
      const raw = input();
      raw.trackingRef = ' literal ';
      raw.paymentTerms = 'Private terms';
      raw.currencyCode = 'EUR';
      raw.declaredTotal = '123.456';
      raw.assertions = { opaque: { nested: ['Private terms', '123.456'] } };
      raw.lines[0].unitPrice = '123.456';
      raw.lines[0].productId = null;
      const source = {
        reference: raw.sourceReference,
        issuedAt: null,
        snapshot: { input: raw },
      };
      const frozen = JSON.stringify(source);
      const actor = {
        permissions: [
          ...(rights === 'cost' || rights === 'both'
            ? ['pricing.cost.read']
            : []),
          ...(rights === 'terms' || rights === 'both'
            ? ['pricing.supplier_terms.read']
            : []),
        ],
      } as AuthUser;
      const result = externalInboundSourceView(source, actor)!;
      const facts = result.snapshot.input as ExternalInboundInput;
      expect(facts.declaredTotal).toBe(
        rights === 'cost' || rights === 'both' ? '123.456' : null,
      );
      expect(facts.paymentTerms).toBe(
        rights === 'terms' || rights === 'both' ? 'Private terms' : null,
      );
      expect(facts.lines[0]).toMatchObject({
        productId: null,
        purchaseOrderId: raw.lines[0].purchaseOrderId,
        sourceLineId: raw.lines[0].sourceLineId,
      });
      expect(facts.trackingRef).toBe(' literal ');
      if (rights !== 'both') expect(facts).not.toHaveProperty('assertions');
      expect(JSON.stringify(source)).toBe(frozen);
      expect(result).not.toBe(source);
    },
  );
});
