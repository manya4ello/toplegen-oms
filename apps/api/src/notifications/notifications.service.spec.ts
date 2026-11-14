import { BadRequestException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import type { OutboundEmailIdentity } from '../email/outbound-email.types';
import { NotificationsService } from './notifications.service';

const tenantId = '11111111-1111-4111-8111-111111111111';
const actor: AuthUser = {
  id: '22222222-2222-4222-8222-222222222222',
  tenantId,
  login: 'admin@example.test',
  displayName: 'Admin',
  roles: ['system_admin'],
  permissions: ['settings.manage', 'email.send'],
};
const recipient = {
  ...actor,
  id: '33333333-3333-4333-8333-333333333333',
  login: 'manager@example.test',
  email: 'manager@example.test',
  displayName: 'Manager',
  roles: ['commercial_director'],
  isActive: true,
  lastLoginAt: null,
};
const configuredActor = {
  ...actor,
  email: actor.login,
  isActive: true,
  lastLoginAt: null,
};

function identity(
  ownership: OutboundEmailIdentity['ownership'] = 'organization',
): OutboundEmailIdentity {
  return {
    id: 'google:44444444-4444-4444-8444-444444444444',
    provider: 'gmail',
    connectionId: '44444444-4444-4444-8444-444444444444',
    actorUserId: actor.id,
    ownership,
    fromEmail: 'alerts@example.test',
    displayName: 'Alerts',
    version: '3:4:5:2026-07-18T10:05:00.000Z',
    fingerprint: 'a'.repeat(64),
    authorizationVersion: 'auth-v1',
    authorizationFingerprint: 'b'.repeat(64),
    ready: true,
    reason: null,
  };
}

function harness() {
  const prisma = {
    connectionEnabled: false,
    connectIfConfigured: jest.fn().mockResolvedValue(false),
  };
  const auth = { listUsers: jest.fn().mockReturnValue([configuredActor, recipient]) };
  const outbound = {
    resolveIdentity: jest.fn().mockResolvedValue(identity()),
    send: jest.fn().mockResolvedValue({ providerMessageId: 'provider-1' }),
  };
  const requestContext = {
    getRequestId: jest.fn().mockReturnValue('request-1'),
    run: jest.fn().mockImplementation((_context, callback) => callback()),
  };
  const messenger = { getUserLinks: jest.fn().mockReturnValue([]) };
  const service = new NotificationsService(
    prisma as never,
    auth as never,
    { getTenantId: () => tenantId } as never,
    requestContext as never,
    outbound as never,
    messenger as never,
  );
  return { service, outbound, requestContext };
}

describe('NotificationsService explicit email sender', () => {
  it('rejects an email rule without an explicit sender', async () => {
    const { service, outbound } = harness();
    await service.onModuleInit();

    await expect(
      service.createRule(
        {
          name: 'Email manager',
          triggerCategory: 'low_margin',
          recipientType: 'specific_user',
          recipientValue: recipient.id,
          channels: ['email'],
        },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(outbound.resolveIdentity).not.toHaveBeenCalled();
  });

  it('rejects personal identities for unattended rules', async () => {
    const { service, outbound } = harness();
    outbound.resolveIdentity.mockResolvedValue(identity('personal'));
    await service.onModuleInit();

    await expect(
      service.createRule(
        {
          name: 'Email manager',
          triggerCategory: 'low_margin',
          recipientType: 'specific_user',
          recipientValue: recipient.id,
          channels: ['email'],
          senderIdentityId: identity().id,
        },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('stores the selected organization identity and reauthorizes before dispatch', async () => {
    const { service, outbound, requestContext } = harness();
    await service.onModuleInit();
    const rule = await service.createRule(
      {
        name: 'Email manager',
        triggerCategory: 'low_margin',
        recipientType: 'specific_user',
        recipientValue: recipient.id,
        channels: ['email'],
        senderIdentityId: identity().id,
      },
      actor,
    );

    expect(rule).toMatchObject({
      senderIdentityId: identity().id,
      senderActorUserId: actor.id,
    });

    await service.dispatch(
      {
        severity: 'attention',
        category: 'low_margin',
        title: 'Low margin',
        detail: 'Margin below threshold',
        entityType: 'quotation',
        entityId: '55555555-5555-4555-8555-555555555555',
        entityLabel: 'Q-100',
      },
      '66666666-6666-4666-8666-666666666666',
    );

    expect(outbound.resolveIdentity).toHaveBeenLastCalledWith(identity().id, configuredActor);
    expect(outbound.send).toHaveBeenCalledWith(
      expect.objectContaining({
        identityId: identity().id,
        to: recipient.email,
        expectedIdentity: expect.objectContaining({
          fingerprint: identity().fingerprint,
          authorizationFingerprint: identity().authorizationFingerprint,
        }),
      }),
      configuredActor,
    );
    expect(requestContext.run).toHaveBeenCalledWith(
      { requestId: 'request-1' },
      expect.any(Function),
    );
  });
});
