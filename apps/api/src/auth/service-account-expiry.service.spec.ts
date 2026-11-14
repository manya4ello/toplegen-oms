import { ServiceAccountExpiryService } from './service-account-expiry.service';

const now = new Date('2026-11-04T12:00:00Z');
const days = (value: number) => new Date(now.getTime() + value * 86_400_000);

function harness() {
  const sent: Array<{ id: string; entityId: string; category: string; status: string }> = [];
  const tokens = [
    { id: 'token30', name: 'Primary', expiresAt: days(30), user: { displayName: 'Agent' } },
    { id: 'token7', name: 'Secondary', expiresAt: days(7), user: { displayName: 'Agent' } },
    { id: 'later', name: 'Later', expiresAt: days(31), user: { displayName: 'Agent' } },
  ];
  const db = {
    connectionEnabled: true,
    apiToken: { findMany: jest.fn(async () => tokens) },
    authUser: { findMany: jest.fn(async () => [{ id: 'admin' }]) },
    sysAlert: {
      findMany: jest.fn(async () => sent.filter((entry) => entry.status === 'open')),
      findFirst: jest.fn(async ({ where }) => sent.find((entry) => entry.entityId === where.entityId && entry.category === where.category) ?? null),
    },
  };
  const alerts = {
    createAlert: jest.fn(async (input) => { sent.push({ id: String(sent.length), entityId: input.entityId, category: input.category, status: 'open' }); }),
    resolveByEntity: jest.fn(async (_type, id, category) => { const found = sent.find((entry) => entry.entityId === id && entry.category === category); if (found) found.status = 'acknowledged'; }),
  };
  const context = { getTenantId: () => 'tenant', run: (_tenant: string, callback: () => Promise<void>) => callback() };
  const build = () => new ServiceAccountExpiryService(db as never, context as never, { get: () => alerts } as never);
  return { db, tokens, alerts, sent, build };
}

it('issues the due milestone once, even after acknowledgement and restart, then issues the separate seven-day milestone', async () => {
  const h = harness();
  await h.build().scan(now);
  expect(h.alerts.createAlert).toHaveBeenCalledTimes(2);
  expect(h.alerts.createAlert).toHaveBeenCalledWith(expect.objectContaining({ category: 'service_token_expiry_30', entityId: 'token30', responsibleUserId: 'admin' }));
  h.sent.forEach((entry) => { entry.status = 'acknowledged'; });
  await h.build().scan(now);
  expect(h.alerts.createAlert).toHaveBeenCalledTimes(2);
  h.tokens[0]!.expiresAt = days(7);
  await h.build().scan(now);
  expect(h.alerts.createAlert).toHaveBeenCalledTimes(3);
  expect(h.sent.filter((entry) => entry.entityId === 'token30').map((entry) => entry.category)).toEqual(['service_token_expiry_30', 'service_token_expiry_7']);
});

it('queries only active service tokens, never selects their secrets, and clears obsolete open reminders', async () => {
  const h = harness();
  h.sent.push({ id: 'old', entityId: 'revoked', category: 'service_token_expiry_7', status: 'open' });
  await h.build().scan(now);
  expect(h.db.apiToken.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: { tenantId: 'tenant', revokedAt: null, expiresAt: { gt: now }, user: { tenantId: 'tenant', principalType: 'service', isActive: true } },
  }));
  expect(h.db.apiToken.findMany.mock.calls[0]?.[0]).not.toHaveProperty('select.tokenHash');
  expect(h.alerts.resolveByEntity).toHaveBeenCalledWith('service_account', 'revoked', 'service_token_expiry_7');
  expect(h.alerts.createAlert.mock.calls[0]?.[0].detail).toContain('/app/settings/service-accounts');
});

it('does not create an unowned reminder without an active administrator or disconnected database', async () => {
  const h = harness();
  h.db.authUser.findMany.mockResolvedValue([]);
  await h.build().scan(now);
  expect(h.alerts.createAlert).not.toHaveBeenCalled();
  h.db.connectionEnabled = false;
  h.db.apiToken.findMany.mockClear();
  await h.build().scan(now);
  expect(h.db.apiToken.findMany).not.toHaveBeenCalled();
});
