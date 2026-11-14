import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';

export const DIAGNOSTIC_PROOF_ROOT = '/run/toplegen-diagnostics-proof';
const DAY = 86400000;
export interface DiagnosticIdentity { tenantId: string; installation: string; project: string; profile: 'managed' | 'self-hosted' }
export interface DiagnosticProof extends DiagnosticIdentity { schema: 1; policyVersion: string; sourceMode: 'operator_reviewed'; sourceList: string[]; exclusions: string[]; checkedAt: string; expiresAt: string; manifestDigest: string; removedCount: number }

/** Strict parser shared by runtime readiness and tests; strings are never truthy proof. */
export function validateDiagnosticProof(value: unknown, expected: DiagnosticIdentity, policyVersion: string, now = new Date()): DiagnosticProof {
  if (!value || typeof value !== 'object') throw new Error('diagnostic_proof_invalid');
  const p = value as DiagnosticProof;
  const sources = expected.profile === 'self-hosted' ? ['api', 'web', 'caddy'] : ['api', 'web'];
  const exclusions = expected.profile === 'self-hosted' ? ['historical_docker_logs', 'host_service_logs', 'other_project_services'] : ['shared_ingress', 'historical_docker_logs', 'host_service_logs', 'other_project_services'];
  const checked = Date.parse(p.checkedAt), expires = Date.parse(p.expiresAt), time = now.getTime();
  if (p.schema !== 1 || p.sourceMode !== 'operator_reviewed' || p.policyVersion !== policyVersion
    || !expected.installation || !expected.project || !expected.tenantId || !['managed', 'self-hosted'].includes(expected.profile)
    || p.tenantId !== expected.tenantId || p.installation !== expected.installation || p.project !== expected.project || p.profile !== expected.profile
    || JSON.stringify(p.sourceList) !== JSON.stringify(sources) || JSON.stringify(p.exclusions) !== JSON.stringify(exclusions)
    || !/^[a-f0-9]{64}$/.test(p.manifestDigest) || !Number.isSafeInteger(p.removedCount) || p.removedCount < 0
    || typeof p.checkedAt !== 'string' || typeof p.expiresAt !== 'string' || !Number.isFinite(checked) || !Number.isFinite(expires) || !Number.isFinite(time) || checked > time || expires <= time || expires <= checked || expires - checked > DAY || time - checked >= DAY) throw new Error('diagnostic_proof_invalid_or_expired');
  return p;
}

/** Fixed read-only mount, root-owned safe directory and file; no HTTP setter. */
export function readDiagnosticProof(tenantId: string, policyVersion: string, now = new Date()) {
  try {
    const expected: DiagnosticIdentity = { tenantId, installation: process.env.DIAGNOSTIC_RETENTION_INSTALLATION ?? '', project: process.env.DIAGNOSTIC_RETENTION_PROJECT ?? '', profile: process.env.DIAGNOSTIC_RETENTION_PROFILE as DiagnosticIdentity['profile'] };
    if (process.env.DIAGNOSTIC_RETENTION_TENANT !== tenantId) throw new Error('tenant_mismatch');
    for (const path of ['/run', DIAGNOSTIC_PROOF_ROOT]) {
      const stat = lstatSync(path);
      if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== 0 || (stat.mode & 0o022)) throw new Error('unsafe_parent');
    }
    const mounted = readFileSync('/proc/self/mountinfo', 'utf8').split('\n').some(line => {
      const parts = line.split(' ');
      return parts[4] === DIAGNOSTIC_PROOF_ROOT && parts[5]?.split(',').includes('ro');
    });
    if (!mounted) throw new Error('read_only_mount_required');
    const fd = openSync(`${DIAGNOSTIC_PROOF_ROOT}/receipt.json`, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.uid !== 0 || stat.nlink !== 1 || (stat.mode & 0o022) || stat.size > 16384) throw new Error('unsafe_receipt');
      const proof = validateDiagnosticProof(JSON.parse(readFileSync(fd, 'utf8')), expected, policyVersion, now);
      return { ready: true, reasonCodes: [] as string[], proof };
    } finally { closeSync(fd); }
  } catch { return { ready: false, reasonCodes: ['host_installation_and_candidate_review_required'], proof: null }; }
}
