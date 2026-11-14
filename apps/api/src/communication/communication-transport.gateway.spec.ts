import type { AuthUser } from '../auth/auth.types';
import type { OutboundEmailIdentity } from '../email/outbound-email.types';
import { CommunicationTransportGateway } from './communication-transport.gateway';

const actor: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  tenantId: '22222222-2222-4222-8222-222222222222',
  login: 'admin@example.test',
  displayName: 'Admin',
  roles: ['system_admin'],
  permissions: ['communication.send', 'email.send'],
};

const organizationIdentity: OutboundEmailIdentity = {
  id: 'google:33333333-3333-4333-8333-333333333333',
  provider: 'gmail',
  connectionId: '33333333-3333-4333-8333-333333333333',
  actorUserId: actor.id,
  ownership: 'organization',
  fromEmail: 'sales@example.test',
  displayName: 'Sales',
  version: '1:1:0:2026-07-19T00:00:00.000Z',
  fingerprint: 'a'.repeat(64),
  authorizationVersion: 'organization|actor',
  authorizationFingerprint: 'b'.repeat(64),
  ready: true,
  reason: null,
};

describe('CommunicationTransportGateway email identity contract', () => {
  it('preserves ownership for consumers that separate organization and personal senders', async () => {
    const outboundEmail = {
      listIdentities: jest.fn().mockResolvedValue([organizationIdentity]),
    };
    const gateway = new CommunicationTransportGateway(
      {} as never,
      {} as never,
      outboundEmail as never,
    );

    await expect(gateway.listEmailIdentities(actor)).resolves.toEqual([
      expect.objectContaining({
        id: organizationIdentity.id,
        ownership: 'organization',
        fromEmail: organizationIdentity.fromEmail,
        ready: true,
      }),
    ]);
  });
});
