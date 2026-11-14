import { parseDraftResult, type DraftSource } from './ai-email-draft-model';
const source: DraftSource = { entityType: 'quotation', entityId: 'q', revisionId: 'r', revisionNo: 2, revisionSnapshotHash: 'a'.repeat(64) };
const result = { subject: 'Synthetic subject', body: 'Synthetic body', threadId: '11111111-1111-4111-8111-111111111111', contextTruncated: true, estimatedCostUsd: null, source: { ...source, fingerprint: 'b'.repeat(64) } };
describe('AI draft application boundary', () => {
  it('retains unknown cost and truncation for exact source', () => expect(parseDraftResult(result, source)).toEqual(result));
  it.each([{ source: { ...result.source, revisionNo: 3 } }, { source: { ...result.source, entityId: 'foreign' } }, { subject: 'bad\nheader' }, { body: '' }, { estimatedCostUsd: NaN }, { threadId: '../other' }])('rejects invalid or foreign result %j', change => expect(parseDraftResult({ ...result, ...change }, source)).toBeNull());
  it('rejects a successful but empty response', () => expect(parseDraftResult({}, source)).toBeNull());
});
