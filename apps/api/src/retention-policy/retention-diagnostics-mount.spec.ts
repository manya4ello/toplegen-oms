import * as fs from 'node:fs';
import { readDiagnosticProof } from './retention-diagnostics-proof';
jest.mock('node:fs', () => ({ ...jest.requireActual('node:fs'), lstatSync: jest.fn(), fstatSync: jest.fn(), openSync: jest.fn(), readFileSync: jest.fn(), closeSync: jest.fn() }));
const now = new Date('2026-10-22T12:00:00Z');
const receipt = { schema: 1, tenantId: 'tenant', installation: 'install', project: 'project', profile: 'managed', policyVersion: '2026-10-22/v1', sourceMode: 'operator_reviewed', sourceList: ['api', 'web'], exclusions: ['shared_ingress', 'historical_docker_logs', 'host_service_logs', 'other_project_services'], checkedAt: '2026-10-22T11:00:00Z', expiresAt: '2026-10-23T11:00:00Z', manifestDigest: 'b'.repeat(64), removedCount: 0 };
const old = { ...process.env };
beforeEach(() => {
  process.env.DIAGNOSTIC_RETENTION_TENANT = 'tenant'; process.env.DIAGNOSTIC_RETENTION_PROJECT = 'project'; process.env.DIAGNOSTIC_RETENTION_INSTALLATION = 'install'; process.env.DIAGNOSTIC_RETENTION_PROFILE = 'managed';
  jest.mocked(fs.lstatSync).mockReturnValue({ uid: 0, mode: 0o755, isDirectory: () => true, isSymbolicLink: () => false } as never);
  jest.mocked(fs.fstatSync).mockReturnValue({ uid: 0, mode: 0o644, nlink: 1, size: 1000, isFile: () => true } as never);
  jest.mocked(fs.openSync).mockReturnValue(7);
  jest.mocked(fs.readFileSync).mockImplementation(((file: unknown) => file === '/proc/self/mountinfo' ? '10 1 0:1 / /run/toplegen-diagnostics-proof ro,relatime - ext4 /dev/x rw\n' : JSON.stringify(receipt)) as never);
});
afterAll(() => { for (const key of ['DIAGNOSTIC_RETENTION_TENANT', 'DIAGNOSTIC_RETENTION_PROJECT', 'DIAGNOSTIC_RETENTION_INSTALLATION', 'DIAGNOSTIC_RETENTION_PROFILE']) { if (old[key] === undefined) delete process.env[key]; else process.env[key] = old[key]; } });
it('accepts only a root-owned regular receipt on the fixed read-only mount', () => {
  expect(readDiagnosticProof('tenant', '2026-10-22/v1', now).ready).toBe(true);
  expect(fs.closeSync).toHaveBeenCalledWith(7);
});
it.each([{ uid: 1000 }, { mode: 0o666 }, { nlink: 2 }, { size: 999999 }])('rejects unsafe file metadata %j', changed => {
  jest.mocked(fs.fstatSync).mockReturnValue({ uid: 0, mode: 0o644, nlink: 1, size: 1000, isFile: () => true, ...changed } as never);
  expect(readDiagnosticProof('tenant', '2026-10-22/v1', now).ready).toBe(false);
});
it('rejects writable/missing mount, unsafe parent and missing file', () => {
  jest.mocked(fs.readFileSync).mockReturnValue('10 1 0:1 / /run/toplegen-diagnostics-proof rw - ext4 /dev/x rw');
  expect(readDiagnosticProof('tenant', '2026-10-22/v1', now).ready).toBe(false);
  jest.mocked(fs.lstatSync).mockReturnValue({ uid: 0, mode: 0o755, isDirectory: () => true, isSymbolicLink: () => true } as never);
  expect(readDiagnosticProof('tenant', '2026-10-22/v1', now).ready).toBe(false);
});
it('rejects wrong installation tenant and an expired previously valid receipt', () => {
  expect(readDiagnosticProof('other', '2026-10-22/v1', now).ready).toBe(false);
  expect(readDiagnosticProof('tenant', '2026-10-22/v1', new Date('2026-10-23T11:00:00Z')).ready).toBe(false);
});
