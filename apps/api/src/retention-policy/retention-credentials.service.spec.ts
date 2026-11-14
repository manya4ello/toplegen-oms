import { RetentionCredentialsService, CredentialSource } from './retention-credentials.service';
const now = new Date('2026-10-22T12:00:00Z');
const old = '2026-01-01T00:00:00Z';
const future = '2027-01-01T00:00:00Z';
function service(row: Record<string, unknown>) {
  return new RetentionCredentialsService({ $queryRaw: jest.fn(async (sql: { sql: string }) => sql.sql.includes('to_jsonb') ? [{ row: { id: '00000000-0000-4000-8000-000000000001', ...row } }] : []) } as never);
}
describe('credential retention policy boundaries', () => {
  it.each<[CredentialSource, Record<string, unknown>, string]>([
    ['reset', { expiresAt: old, usedAt: old, token: 'private', recoveryGrantHash: 'live', recoveryExpiresAt: future }, 'recovery_window'],
    ['reset', { expiresAt: old, token: 'private', sharedIdentity: true }, 'shared_identity'],
    ['reset', { expiresAt: '2026-10-21T12:00:00.001Z', token: 'private' }, 'retention_window'],
    ['reset', { expiresAt: '2026-10-21T12:00:00.000Z', token: 'private' }, 'eligible'],
    ['telegram', { state: 'confirmed', expiresAt: old }, 'unknown_terminal_date'],
    ['telegram', { state: 'candidate', expiresAt: old, candidateVersion: 1 }, 'eligible'],
    ['telegram', { state: 'revoked', expiresAt: old, terminalAt: old, payloadClearedAt: old }, 'already_minimized'],
    ['oauth_grant', { refreshPolicy: 'rotating_v2', accessExpiresAt: old, refreshExpiresAt: old, historyExpiresAt: future }, 'retention_window'],
    ['oauth_grant', { refreshPolicy: 'legacy_stable_v1', accessExpiresAt: old, refreshExpiresAt: old }, 'eligible'],
    ['email_oauth', { status: 'EXCHANGING', expiresAt: old }, 'active_or_unknown_authorization'],
    ['email_oauth', { status: 'COMPLETED', expiresAt: old, completedAt: old, leaseExpiresAt: future }, 'active_lease'],
    ['api_token', { expiresAt: future, revokedAt: old }, 'retention_window'],
    ['portal_token', { expiresAt: old, tokenHash: 'retired:id' }, 'already_minimized'],
    ['auth_invite', { inviteToken: 'retired:id', inviteExpiresAt: old }, 'already_minimized'],
    ['portal_invite', { inviteToken: 'secret', inviteExpiresAt: old }, 'eligible'],
    ['oauth_code', { consumedAt: old, expiresAt: old }, 'eligible'],
  ])('%s excludes unsafe or already minimized data (%s)', async (source, row, reason) => {
    const result = await service(row).preview('tenant', source, null, 50, now);
    expect(result.items[0]?.reason).toBe(reason);
    expect(result.items[0]?.eligible).toBe(reason === 'eligible');
  });
  it('does not put credential payload or candidate names in a report', async () => {
    const result = await service({ state: 'candidate', expiresAt: old, chatId: 'private-chat', displayName: 'Private Person', nonceHash: 'secret-nonce' }).preview('tenant', 'telegram', null, 1, now);
    expect(JSON.stringify(result)).not.toMatch(/private-chat|Private Person|secret-nonce/);
    expect(result.items[0]?.fingerprint).toMatch(/^[a-f0-9]{64}$/);
  });
  it('propagates failed discovery rather than returning zero candidates', async () => {
    const adapter = new RetentionCredentialsService({ $queryRaw: async () => { throw new Error('database unavailable'); } } as never);
    await expect(adapter.preview('tenant', 'reset')).rejects.toThrow('database unavailable');
  });
});
