import { PortalTelegramController, PortalTelegramWebhookController } from './portal-telegram.controller';
import type { PortalRequest } from './portal-auth.guard';

describe('portal Telegram authentication boundary', () => {
  const links = { status: jest.fn(), start: jest.fn(), confirm: jest.fn(), disconnect: jest.fn(), candidate: jest.fn() };
  const controller = new PortalTelegramController(links as never);
  beforeEach(() => jest.clearAllMocks());
  it('denies portal API tokens for every linking operation before service effects', () => {
    const request = { portalAuthContext: { source: 'portal_api_token' }, portalUser: {} } as PortalRequest;
    expect(() => controller.status(request)).toThrow('Portal session required');
    expect(() => controller.start(request)).toThrow('Portal session required');
    expect(() => controller.confirm(request, { challengeId: 'candidate', candidateVersion: 1 })).toThrow('Portal session required');
    expect(() => controller.disconnect(request)).toThrow('Portal session required');
    expect(links.start).not.toHaveBeenCalled(); expect(links.confirm).not.toHaveBeenCalled();
  });
  it('passes only the exact session candidate version', () => {
    const principal = { portalUserId: 'user', activeTenantId: 'tenant' };
    controller.confirm({ portalAuthContext: { source: 'portal_session' }, portalUser: principal } as PortalRequest, { challengeId: 'candidate', candidateVersion: 3 });
    expect(links.confirm).toHaveBeenCalledWith(principal, 'candidate', 3);
  });
  it('routes ordinary employee messages with the authenticated connector adapter', async () => {
    const adapter = {}; const messenger = { processIncomingWebhook: jest.fn() };
    links.candidate.mockResolvedValue({ handled: false, ready: { binding: { tenantId: 'tenant', id: 'binding', generation: 1 }, connectorId: 'connector', adapter } });
    const webhook = new PortalTelegramWebhookController(links as never, messenger as never, { run: (_id: string, work: () => unknown) => work() } as never);
    await webhook.receive('binding', 'secret', { message: {} });
    expect(messenger.processIncomingWebhook).toHaveBeenCalledWith('telegram', { message: {} }, { adapter, tenantId: 'tenant', bindingId: 'binding', generation: 1, connectorId: 'connector' });
    links.candidate.mockResolvedValue({ handled: true });
    await webhook.receive('binding', 'secret', {});
    expect(messenger.processIncomingWebhook).toHaveBeenCalledTimes(1);
  });
});
