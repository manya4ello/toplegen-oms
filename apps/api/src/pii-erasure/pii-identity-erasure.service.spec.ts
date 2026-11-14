import { randomUUID } from 'node:crypto';
import { IDENTITY_OPERATION_KIND, identityDigest, parseIdentitySelection, parseResidualSelection, redactResidualValue, residualDigest } from './pii-residual-erasure.types';

describe('BUG-158 staff/contact explicit effect contract', () => {
  it('hashes JSONB object-key permutations equally but binds nested effects and array order', () => {
    const before = { targets: [{ effect: 'identity-erasure', id: 'subject' }], sources: { z: 'last', a: 'first' } };
    const stored = { sources: { a: 'first', z: 'last' }, targets: [{ id: 'subject', effect: 'identity-erasure' }] };
    expect(identityDigest(before)).toBe(identityDigest(stored));
    expect(identityDigest(stored)).not.toBe(identityDigest({ ...stored, targets: [{ id: 'subject', effect: 'field-redaction' }] }));
    expect(identityDigest(['one', 'two'])).not.toBe(identityDigest(['two', 'one']));
    expect(identityDigest({ omitted: undefined, array: [undefined] })).toBe(identityDigest({ array: [null] }));
    expect(identityDigest({ at: new Date('2026-01-01T00:00:00.000Z') })).toBe(identityDigest({ at: '2026-01-01T00:00:00.000Z' }));
    expect(() => identityDigest({ invalid: Number.NaN })).toThrow('Invalid identity digest');
    // The legacy algorithm intentionally remains unchanged.
    expect(residualDigest(before)).not.toBe(residualDigest(stored));
  });
  const field = { field: 'position', sourceDigest: residualDigest('Engineer'), wholeField: true };
  const target = () => ({ family: 'auth_users', id: randomUUID(), subjectConfirmed: true, notEvidence: true, effect: 'field-redaction', fields: [field] });
  const selection = (t: unknown) => ({ kind: IDENTITY_OPERATION_KIND, idempotencyKey: randomUUID(), targets: [t] });
  it('keeps field redaction separate from credentials and disallows ordinary login edits', () => {
    expect(parseIdentitySelection(selection(target())).targets[0]?.effect).toBe('field-redaction');
    expect(() => parseIdentitySelection(selection({ ...target(), privateCaches: [] }))).toThrow();
    expect(() => parseIdentitySelection(selection({ ...target(), fields: [{ ...field, field: 'login' }] }))).toThrow();
    expect(() => parseIdentitySelection(selection({ ...target(), effect: 'identity-erasure' }))).toThrow();
  });
  it('requires exact typed source, explicit assertion and cache evidence selection', () => {
    const t = { ...target(), effect: 'identity-erasure', fields: [], sourceDigest: residualDigest({}), privateCaches: [] };
    expect(parseIdentitySelection(selection(t)).targets[0]?.sourceDigest).toBe(t.sourceDigest);
    for (const invalid of [{ ...t, subjectConfirmed: false }, { ...t, family: 'portal_users' }, { ...t, family: 'crm_contacts' },
      { ...t, sourceDigest: undefined }, { ...t, privateCaches: [{ id: randomUUID(), sourceDigest: residualDigest({}) }] }]) {
      expect(() => parseIdentitySelection(selection(invalid))).toThrow();
    }
  });
  it('uses Unicode code points and preserves neighbouring people in contact notes', () => {
    const value = 'א 😀 Олег | Jane';
    const parsed = parseIdentitySelection(selection({ ...target(), family: 'crm_contacts', fields: [{ field: 'notes', sourceDigest: residualDigest(value), spans: [{ start: 4, end: 8 }] }] }));
    expect(redactResidualValue(value, parsed.targets[0]!.fields[0]!, true)).toBe('א 😀 [Erased] | Jane');
    expect(() => redactResidualValue('changed', parsed.targets[0]!.fields[0]!, true)).toThrow();
  });
  it('does not reinterpret old residual operation payloads', () => {
    const legacy = { idempotencyKey: randomUUID(), targets: [{ family: 'crm_activities', id: randomUUID(), subjectConfirmed: true,
      notEvidence: true, fields: [{ field: 'body', sourceDigest: residualDigest('old'), wholeField: true }] }] };
    expect(parseResidualSelection(legacy)).toEqual(legacy);
    expect(() => parseIdentitySelection(legacy)).toThrow();
  });
});
