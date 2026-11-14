import { EmailDraftService } from './email-draft.service';
import type { AuthUser } from '../auth/auth.types';
const actor: AuthUser = { id: '11111111-1111-4111-8111-111111111111', tenantId: 'synthetic', login: 'test', displayName: 'Test', roles: ['sales_manager'], permissions: ['ai.use','inbox.write','communication.send','rfq.read'] };
const input = { entityType: 'rfq', entityId: '22222222-2222-4222-8222-222222222222', recipient: 'recipient@example.test', senderIdentityId: 'sender', lang: 'en', intent: 'reply', tone: 'neutral', persona: 'sales' };
function harness() {
  let current = { ...actor };
  const row = { rfqNo: 'SYNTHETIC', status: 'new', updatedAt: new Date(), targetResponseAt: null, lines: [] };
  const create = jest.fn().mockResolvedValue({ choices: [{ message: { content: JSON.stringify({ subject: 'Synthetic', body: 'Draft only' }) } }] });
  const log = jest.fn(); const save = jest.fn().mockResolvedValue({ id: 'draft', state: 'draft' });
  const db = { connectionEnabled: true, authUser: { findFirst: jest.fn(async () => current) }, salesRfq: { findFirst: jest.fn(async () => ({ ...row })) }, $queryRaw: jest.fn(async () => [{ id: actor.id }]), $transaction: jest.fn(async (work: (tx: unknown) => Promise<unknown>) => work(db)), aiInteractionLog: { create: log } };
  const service = new EmailDraftService(db as never, { getTenantId: () => actor.tenantId } as never, { identityActorFromRecord: () => ({ ...current, permissions: [...current.permissions] }) } as never,
    { getClientBundle: async () => ({ config: { model: 'synthetic' }, client: { chat: { completions: { create } } } }), estimateCost: () => null } as never,
    { listEmailIdentities: async () => [{ id: 'sender', ready: true }], prepareAiEmailDraft: save } as never,
    { resolve: async () => ({ autonomyMode: 'autonomous' }) } as never, {} as never, { invalidateCache: jest.fn() } as never);
  return { service, row, create, save, log, revoke: () => { current = { ...current, permissions: [] }; } };
}
describe('entity email orchestration', () => {
  it('only saves a draft with metadata-only logs', async () => {
    const h = harness(); const result = await h.service.generate(input, actor);
    expect(result.state).toBe('draft'); expect(h.save).toHaveBeenCalledTimes(1);
    const metadata = JSON.stringify(h.log.mock.calls); expect(metadata).not.toContain(input.recipient); expect(metadata).not.toContain('Draft only');
  });
  it.each(['source', 'permissions'])('rejects changed %s while provider is in flight', async cause => {
    const h = harness(); let release!: (result: unknown) => void; let started!: () => void;
    const running = new Promise<void>(resolve => { started = resolve; });
    h.create.mockImplementation(() => { started(); return new Promise(resolve => { release = resolve; }); });
    const pending = h.service.generate(input, actor); await running;
    if (cause === 'source') h.row.status = 'closed'; else h.revoke();
    release({ choices: [{ message: { content: JSON.stringify({ subject: 'Synthetic', body: 'Draft only' }) } }] });
    await expect(pending).rejects.toThrow(); expect(h.save).not.toHaveBeenCalled();
  });
  it('rejects effective-grant denial before provider', async () => {
    const h = harness(); await expect(h.service.generate(input, { ...actor, permissions: ['rfq.read'] })).rejects.toThrow(); expect(h.create).not.toHaveBeenCalled();
  });
});
