import { validateDiagnosticProof, type DiagnosticProof } from './retention-diagnostics-proof';
const now = new Date('2026-10-22T12:00:00Z');
const identity = { tenantId: 'tenant-a', installation: 'installation-a', project: 'project-a', profile: 'managed' as const };
const receipt: DiagnosticProof = { schema: 1, ...identity, policyVersion: '2026-10-22/v1', sourceMode: 'operator_reviewed', sourceList: ['api', 'web'], exclusions: ['shared_ingress', 'historical_docker_logs', 'host_service_logs', 'other_project_services'], checkedAt: '2026-10-22T11:00:00Z', expiresAt: '2026-10-23T11:00:00Z', manifestDigest: 'a'.repeat(64), removedCount: 0 };
it('accepts exact reviewed zero-candidate proof and preserves limited coverage', () => {
  expect(validateDiagnosticProof(receipt, identity, '2026-10-22/v1', now)).toEqual(receipt);
});
it.each([
  { tenantId: 'other' }, { installation: 'other' }, { project: 'other' }, { policyVersion: 'old' }, { sourceMode: 'automatic' },
  { sourceList: ['api', 'web', 'caddy'] }, { exclusions: [] }, { checkedAt: '2026-10-22T12:00:01Z' },
  { expiresAt: '2026-10-22T12:00:00Z' }, { expiresAt: '2026-10-24T11:00:00Z' }, { checkedAt: 'invalid' }, { expiresAt: 'invalid' },
  { removedCount: -1 }, { removedCount: Infinity }, { manifestDigest: 'unknown' },
])('rejects unproven identity/coverage/time metadata %j', change => {
  expect(() => validateDiagnosticProof({ ...receipt, ...change }, identity, '2026-10-22/v1', now)).toThrow();
});
it('requires all enabled self-hosted sources instead of certifying ingress from API/web proof', () => {
  expect(() => validateDiagnosticProof(receipt, { ...identity, profile: 'self-hosted' }, '2026-10-22/v1', now)).toThrow();
  expect(validateDiagnosticProof({ ...receipt, profile: 'self-hosted', sourceList: ['api', 'web', 'caddy'], exclusions: ['historical_docker_logs', 'host_service_logs', 'other_project_services'] }, { ...identity, profile: 'self-hosted' }, '2026-10-22/v1', now).sourceList).toContain('caddy');
});
