import { RetentionReviewCandidatesService } from './retention-review-candidates.service';
import { TenantContextService } from '../common/tenant-context.service';
import { RETENTION_POLICY_VERSION } from './retention-category-policy';
import type { AuthUser } from '../auth/auth.types';
const actor = { id: '8be23f3b-80c5-44e9-99ba-19f8588bc9e9', tenantId: 'synthetic' } as AuthUser;
const service = new RetentionReviewCandidatesService({} as never, new TenantContextService(), {} as never, {} as never, {} as never, {} as never, {} as never);
describe('operator review boundary', () => {
  it('rejects unsupported sources, missing tenants and unbounded pages', async () => {
    await expect(service.preview('', 'auth_user')).rejects.toThrow('tenant');
    await expect(service.preview('synthetic', 'financial_documents' as never)).rejects.toThrow('Invalid review');
    await expect(service.preview('synthetic', 'auth_user', null, 101)).rejects.toThrow('Invalid review');
  });
  it('rejects AI attestation and future dates before touching storage', async () => {
    const input = { policyVersion: RETENTION_POLICY_VERSION, source: 'auth_user' as const, subjectId: actor.id, fingerprint: 'a'.repeat(64), revision: 0, eventAt: '2999-01-01', obligationsEndedAt: '2020-01-01', reason: 'Synthetic', obligationsConfirmed: true };
    await expect(service.recordEvidence({ ...actor, principalType: 'ai' }, input)).rejects.toThrow('Human review');
    await expect(service.recordEvidence(actor, input)).rejects.toThrow('not in future');
    await expect(service.recordEvidence(actor, { ...input, eventAt: '2020-01-01', obligationsConfirmed: false })).rejects.toThrow('confirmation');
  });
});
