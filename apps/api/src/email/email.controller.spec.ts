import { BadRequestException } from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import type { AuthUser } from '../auth/auth.types';
import { EmailController } from './email.controller';

const actor: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  tenantId: 'tenant-a',
  login: 'admin@example.com',
  displayName: 'Admin',
  roles: ['system_admin'],
  permissions: ['email.connections.organization.manage'],
};
const request = {
  authContext: { sessionId: 's-1' },
} as unknown as AuthenticatedRequest;

function controller() {
  const oauth = {
    providerAvailability: jest.fn().mockReturnValue([]),
    listPending: jest.fn().mockResolvedValue([]),
    cancelPending: jest.fn().mockResolvedValue({ cancelled: true }),
    initiate: jest.fn().mockResolvedValue({}),
    complete: jest.fn().mockResolvedValue({}),
  };
  const connections = {
    setGrant: jest.fn().mockResolvedValue({ id: 'grant-a' }),
    disconnectConnector: jest.fn().mockResolvedValue({ disconnected: true }),
  };
  return {
    subject: new EmailController(oauth as never, connections as never),
    oauth,
    connections,
  };
}

const validGrant = {
  subject: { userId: 'user-a' },
  canRead: true,
  canSend: false,
  canManage: false,
};

describe('mailbox grant request validation', () => {
  it('accepts a role or a user as the single grant subject and forwards the optimistic version', async () => {
    const { subject, connections } = controller();
    await subject.setConnectorGrant(
      'connector-a',
      {
        ...validGrant,
        subject: { roleCode: 'sales_manager' },
        isActive: true,
        expectedVersion: 3,
      },
      actor,
    );
    expect(connections.setGrant).toHaveBeenCalledWith(actor, 'connector-a', {
      subject: { roleCode: 'sales_manager' },
      canRead: true,
      canSend: false,
      canManage: false,
      isActive: true,
      expectedVersion: 3,
    });
  });

  it('accepts version zero as a valid optimistic version', async () => {
    const { subject, connections } = controller();
    await subject.setConnectorGrant(
      'connector-a',
      { ...validGrant, expectedVersion: 0 },
      actor,
    );
    expect(connections.setGrant).toHaveBeenCalledWith(
      actor,
      'connector-a',
      expect.objectContaining({ expectedVersion: 0 }),
    );
  });

  it.each([
    ['no subject identifier', { subject: {} }],
    [
      'both a user and a role',
      { subject: { userId: 'user-a', roleCode: 'role-a' } },
    ],
    [
      'an unknown subject key',
      { subject: { userId: 'user-a', tenantId: 'tenant-b' } },
    ],
    ['a non-boolean permission flag', { canRead: 'yes' }],
    ['a missing permission flag', { canManage: undefined }],
    ['a non-boolean isActive', { isActive: 'false' }],
    ['a fractional expected version', { expectedVersion: 1.5 }],
    ['a negative expected version', { expectedVersion: -1 }],
    ['a non-numeric expected version', { expectedVersion: '3' }],
    ['an unexpected top-level field', { unexpected: true }],
  ])('rejects a grant with %s and stores nothing', (_name, override) => {
    const { subject, connections } = controller();
    expect(() =>
      subject.setConnectorGrant(
        'connector-a',
        { ...validGrant, ...override },
        actor,
      ),
    ).toThrow(BadRequestException);
    expect(connections.setGrant).not.toHaveBeenCalled();
  });

  it.each([null, ['array'], 'text'])(
    'rejects a grant body that is not an object (%p)',
    (body) => {
      const { subject, connections } = controller();
      expect(() =>
        subject.setConnectorGrant('connector-a', body, actor),
      ).toThrow(BadRequestException);
      expect(connections.setGrant).not.toHaveBeenCalled();
    },
  );
});

describe('mailbox authorization request validation', () => {
  it('rejects unknown fields when starting an authorization', () => {
    const { subject, oauth } = controller();
    expect(() =>
      subject.initiateOAuth(
        { provider: 'google', tenantId: 'tenant-b' } as never,
        actor,
        request,
      ),
    ).toThrow(BadRequestException);
    expect(oauth.initiate).not.toHaveBeenCalled();
  });

  it('rejects an array body when starting an authorization', () => {
    const { subject, oauth } = controller();
    expect(() => subject.initiateOAuth([] as never, actor, request)).toThrow(
      BadRequestException,
    );
    expect(oauth.initiate).not.toHaveBeenCalled();
  });

  it('rejects unknown fields when completing an authorization', () => {
    const { subject, oauth } = controller();
    expect(() =>
      subject.completeOAuth(
        'google',
        { state: 's', code: 'c', userId: 'someone-else' } as never,
        actor,
        request,
      ),
    ).toThrow(BadRequestException);
    expect(oauth.complete).not.toHaveBeenCalled();
  });

  it('completes an authorization for the acting user with the request auth context', async () => {
    const { subject, oauth } = controller();
    await subject.completeOAuth(
      'google',
      { state: 's', code: 'c' } as never,
      actor,
      request,
    );
    expect(oauth.complete).toHaveBeenCalledWith(
      'google',
      { state: 's', code: 'c' },
      actor,
      request.authContext,
    );
  });
});

describe('mailbox authorization responses', () => {
  it('lists provider availability and pending authorizations as { items }', async () => {
    const { subject, oauth } = controller();
    oauth.providerAvailability.mockReturnValue([
      { provider: 'google', personal: true },
    ]);
    oauth.listPending.mockResolvedValue([{ id: 'pending-a' }]);

    expect(subject.oauthProviders()).toEqual({
      items: [{ provider: 'google', personal: true }],
    });
    await expect(subject.pendingOAuth(actor)).resolves.toEqual({
      items: [{ id: 'pending-a' }],
    });
  });

  it('answers a cancelled authorization with { cancelled: true }', async () => {
    const { subject } = controller();
    await expect(
      subject.cancelOAuth('authorization-a', actor),
    ).resolves.toEqual({ cancelled: true });
  });
});

describe('mailbox actions are scoped to the acting user', () => {
  it('lists, cancels and disconnects on behalf of the acting user and the routed id', async () => {
    const { subject, oauth, connections } = controller();
    await subject.pendingOAuth(actor);
    await subject.cancelOAuth('authorization-a', actor);
    await subject.disconnectConnector('connector-a', actor);
    expect(oauth.listPending).toHaveBeenCalledWith(actor);
    expect(oauth.cancelPending).toHaveBeenCalledWith(actor, 'authorization-a');
    expect(connections.disconnectConnector).toHaveBeenCalledWith(
      actor,
      'connector-a',
    );
  });
});
