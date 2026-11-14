import { createHash } from 'node:crypto';
import { canonicalReviewJson } from '../inbox/extraction/inbox-extraction-review-snapshot';
import { RetentionPrivatePayloadsService, PrivatePayloadSource } from './retention-private-payloads.service';

const now = new Date('2026-10-22T12:00:00Z');
const old = '2020-01-01T00:00:00Z';
function service(row: Record<string, unknown>) {
  if ((row.preparedJson as { schemaVersion?: number })?.schemaVersion === 1) {
    const preparedJson = { schemaVersion: 1, kind: 'rfq.create', review: { id: 'synthetic-review' } };
    row = { ...row, kind: 'rfq.create', reviewId: 'synthetic-review', preparedJson, preparedHash: createHash('sha256').update(canonicalReviewJson(preparedJson)).digest('hex') };
  }
  return new RetentionPrivatePayloadsService({ $queryRaw: jest.fn(async (sql: { sql: string }) => sql.sql.includes('to_jsonb')
    ? [{ row: { id: '00000000-0000-4000-8000-000000000001', ...row } }] : []) } as never);
}
describe('private payload retention boundaries', () => {
  it.each<[PrivatePayloadSource, Record<string, unknown>, string]>([
    ['legacy_job', { status: 'completed', completedAt: old, targetEmail: 'private@example.test' }, 'unsupported_until_journal_subject_transition'],
    ['api_replay', { statusCode: 0, expiresAt: old }, 'running_or_unknown_outcome'],
    ['api_replay', { statusCode: 200, path: '/balances/adjust', expiresAt: old }, 'business_or_unknown_receipt_preserved'],
    ['portal_replay', { statusCode: 200, path: '/portal/quotations/accept', expiresAt: old }, 'business_or_unknown_receipt_preserved'],
    ['extraction_action', { committedAt: old, expiresAt: old }, 'committed_source_evidence_preserved'],
    ['extraction_action', { preparedJson: { schemaVersion: 99 }, expiresAt: old }, 'unsupported_payload_version'],
    ['extraction_action', { preparedJson: { schemaVersion: 1 }, expiresAt: '2026-10-21T12:00:00.001Z' }, 'retention_window'],
    ['extraction_action', { preparedJson: { schemaVersion: 1 }, expiresAt: '2026-10-21T12:00:00Z' }, 'eligible'],
    ['extraction_job', { status: 'failed' }, 'unknown_terminal_date'],
    ['extraction_job', { status: 'failed', terminalAt: old, hasReview: true }, 'canonical_review_source_preserved'],
    ['extraction_job', { status: 'completed', terminalAt: old }, 'canonical_review_source_preserved'],
    ['extraction_job', { status: 'failed', terminalAt: '2026-10-15T12:00:00Z' }, 'eligible'],
    ['residual', { policyVersion: 'unknown/v2', state: 'preview', expiresAt: old }, 'unsupported_payload_version'],
  ])('%s reports %s without exposing values', async (source, row, reason) => {
    const page = await service({ ...row, privateData: 'PRIVATE VALUE' }).preview('tenant', source, null, 10, now);
    expect(page.items[0]?.reason).toBe(reason);
    expect(page.items[0]?.eligible).toBe(reason === 'eligible');
    expect(JSON.stringify(page)).not.toContain('PRIVATE VALUE');
  });
  it('propagates failed discovery', async () => {
    const adapter = new RetentionPrivatePayloadsService({ $queryRaw: async () => { throw new Error('offline'); } } as never);
    await expect(adapter.preview('tenant', 'residual')).rejects.toThrow('offline');
  });
});
