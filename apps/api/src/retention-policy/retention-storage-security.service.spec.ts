import { RetentionStorageSecurityService } from './retention-storage-security.service';
const now = new Date('2026-10-22T12:00:00Z');
function adapter(row: Record<string, unknown>, hold = false) {
  return new RetentionStorageSecurityService({
    $queryRaw: jest.fn(async (query: { sql?: string }) => query.sql?.includes('retention_holds') ? hold ? [{ id: 'hold' }] : [] : [{ row: { id: '00000000-0000-0000-0000-000000000001', ...row } }]),
  } as never, { invalidateCache: jest.fn() } as never);
}
describe('U4 storage/security retention', () => {
  it.each([
    ['2024-10-22T12:00:00Z', true], ['2024-10-22T12:00:01Z', false],
  ])('uses exact calendar month cutoff %s', async (attemptedAt, eligible) => {
    const result = await adapter({ attemptedAt, retentionAttribution: 'resolved_user' }).preview('tenant', 'login_attempt', null, 50, now);
    expect(result.items[0]?.eligible).toBe(eligible);
  });
  it('keeps hold and unknown attribution, reports no raw IP or identifier', async () => {
    const result = await adapter({ attemptedAt: '2020-01-01', retentionAttribution: 'resolved_user', identifier: 'private@example.test', ip: 'secret-ip' }, true).preview('tenant', 'login_attempt', null, 50, now);
    expect(result.items[0]?.reason).toBe('hold');
    expect(JSON.stringify(result)).not.toMatch(/private@example|secret-ip/);
    expect((await adapter({ attemptedAt: '2020-01-01' }).preview('tenant', 'login_attempt', null, 50, now)).items[0]?.reason).toBe('unknown_attribution');
  });
  it.each(['ready', 'recoverable'])('preserves %s business/replay attachment', async uploadState => {
    const result = await adapter({ retentionLastActivityAt: '2020-01-01', uploadState }).preview('tenant', 'temporary_attachment', null, 50, now);
    expect(result.items[0]?.reason).toBe('linked_or_owned_upload');
  });
  it('does not turn DB failure into zero candidates', async () => {
    const service = new RetentionStorageSecurityService({ $queryRaw: async () => { throw new Error('unavailable'); } } as never, {} as never);
    await expect(service.preview('tenant', 'login_attempt')).rejects.toThrow('unavailable');
  });
});
