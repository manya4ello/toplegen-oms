import { PORTAL_OPERATION_KIND, identityDigest, parsePortalSelection, residualDigest } from './pii-residual-erasure.types';

describe('BUG-158 portal selection contract', () => {
  const portalUserId = '10000000-0000-4000-8000-000000000001', membershipId = '20000000-0000-4000-8000-000000000002';
  const target = { portalUserId, membershipId, subjectConfirmed: true, sourceDigest: 'a'.repeat(64) };
  const selection = { kind: PORTAL_OPERATION_KIND, idempotencyKey: 'portal-unit-key', targets: [target] };
  it('requires both stable IDs, explicit assertion and exact source digest', () => {
    expect(parsePortalSelection(selection)).toEqual(selection);
    for (const change of [{ portalUserId: undefined }, { membershipId: undefined }, { subjectConfirmed: false }, { sourceDigest: 'bad' }, { effect: 'field-redaction' }]) {
      expect(() => parsePortalSelection({ ...selection, targets: [{ ...target, ...change }] })).toThrow();
    }
    expect(() => parsePortalSelection({ ...selection, targets: [target, target] })).toThrow();
  });
  it('canonicalizes JSONB key order without changing legacy digests', () => {
    expect(identityDigest({ a: { z: 1, b: 2 }, c: [3, 4] })).toBe(identityDigest({ c: [3, 4], a: { b: 2, z: 1 } }));
    expect(residualDigest({ a: 1, b: 2 })).not.toBe(residualDigest({ b: 2, a: 1 }));
    expect(identityDigest({ a: [1, 2] })).not.toBe(identityDigest({ a: [2, 1] }));
  });
});
