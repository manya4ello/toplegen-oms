import { parseResidualSelection, redactResidualValue, residualDigest } from './pii-residual-erasure.types';
import { PiiResidualErasureService } from './pii-residual-erasure.service';
import type { AuthUser } from '../auth/auth.types';
import type { CurrentTextTarget } from './pii-residual-erasure.types';

const target = { family: 'crm_activities', id: '11111111-1111-4111-8111-111111111111', subjectConfirmed: true, notEvidence: true,
  fields: [{ field: 'body', sourceDigest: residualDigest('Other 😀Private end'), spans: [{ start: 7, end: 14 }] }] };
describe('BUG-158 exact residual selection', () => {
  it('masks Unicode code points while preserving unselected text', () => {
    const parsed = parseResidualSelection({ idempotencyKey: 'synthetic-key', targets: [target] });
    expect(redactResidualValue('Other 😀Private end', parsed.targets[0]!.fields[0]!, true)).toBe('Other 😀[Erased] end');
  });
  it('requires both ownership and non-evidence attestations', () => {
    for (const patch of [{ subjectConfirmed: false }, { notEvidence: false }, { subjectConfirmed: undefined }]) {
      expect(() => parseResidualSelection({ idempotencyKey: 'synthetic-key', targets: [{ ...target, ...patch }] })).toThrow();
    }
  });
  it('rejects unknown fields, replacement bodies, duplicates and overlapping ranges', () => {
    for (const field of [{ field: 'companyId', wholeField: true }, { field: 'body', replacement: 'replacement' },
      { field: 'body', spans: [{ start: 1, end: 5 }, { start: 4, end: 6 }] }]) {
      expect(() => parseResidualSelection({ idempotencyKey: 'synthetic-key', targets: [{ ...target, fields: [{ sourceDigest: residualDigest('text'), ...field }] }] })).toThrow();
    }
    expect(() => parseResidualSelection({ idempotencyKey: 'synthetic-key', targets: [target, target] })).toThrow();
  });
  it('rejects stale source and invalid final text offsets', () => {
    const field = parseResidualSelection({ idempotencyKey: 'synthetic-key', targets: [target] }).targets[0]!.fields[0]!;
    expect(() => redactResidualValue('changed text', field, true)).toThrow();
    expect(() => redactResidualValue('short', { ...field, sourceDigest: residualDigest('short') }, true)).toThrow();
  });
  it('requires whole-field confirmation for exact actor labels', () => {
    expect(() => parseResidualSelection({ idempotencyKey: 'synthetic-key', targets: [{ ...target, family: 'sales_intake_messages',
      fields: [{ field: 'senderLogin', sourceDigest: residualDigest('private'), spans: [{ start: 0, end: 7 }] }] }] })).toThrow();
  });
  it('nulls nullable whole fields and uses a fixed marker for required fields', () => {
    const field = { field: 'body', sourceDigest: residualDigest('Private'), wholeField: true as const };
    expect(redactResidualValue('Private', field, true)).toBeNull();
    expect(redactResidualValue('Private', field, false)).toBe('[Erased]');
  });
});

describe('U12 native quotation authorization regression', () => {
  it('accepts quotation.manage with read permission and rejects read-only actor', async () => {
    const actor: AuthUser = { id: 'operator', tenantId: 'synthetic', login: 'operator', displayName: 'Operator', roles: [],
      permissions: ['compliance.manage', 'quotation.read', 'quotation.manage'] };
    const selected: CurrentTextTarget = { family: 'sales_quotations', id: target.id, effect: 'field-redaction', subjectConfirmed: true, notEvidence: true,
      fields: [{ field: 'notes', sourceDigest: residualDigest('Private'), wholeField: true }] };
    const db = {
      salesQuotation: { findFirst: jest.fn().mockResolvedValue({ id: selected.id, tenantId: actor.tenantId, status: 'draft', documentStatusLegal: 'draft',
        deliveryState: 'not_sent', revisionsJson: [{ status: 'draft' }], notes: 'Private' }) },
      salesQuotationDelivery: { findFirst: jest.fn().mockResolvedValue(null) },
      docGeneratedDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      docLinkedDocument: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const service = new PiiResidualErasureService(db as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never);
    const native = service as unknown as { load(db: unknown, actor: AuthUser, subject: unknown, target: CurrentTextTarget, lock: boolean, current: boolean): Promise<{ reason: string | null }> };
    await expect(native.load(db, actor, { jobId: 'job', userId: null, email: 'synthetic@example.test' }, selected, false, true)).resolves.toMatchObject({ reason: null });
    await expect(native.load(db, { ...actor, permissions: ['compliance.manage', 'quotation.read'] }, {}, selected, false, true)).rejects.toThrow('Record permission');
  });
});
