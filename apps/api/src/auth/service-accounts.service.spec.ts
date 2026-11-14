import type { AuthUser } from './auth.types';
import { ServiceAccountsService } from './service-accounts.service';

describe('ServiceAccountsService credential issuer context', () => {
  const actor: AuthUser = { id: 'admin', tenantId: 'tenant', login: 'admin', displayName: 'Admin',
    roles: ['system_admin'], permissions: ['users.manage'], principalType: 'human' };
  const proof = { source: 'session' as const, actorUserId: actor.id,
    sessionId: 'synthetic-browser-session', authorizationEpoch: 4 };
  const owner = { id: 'service', tenantId: actor.tenantId, login: 'robot', displayName: 'Robot', isActive: true };

  it.each(['issue', 'rotate'] as const)('preserves the original human proof across asynchronous %s account lookup', async mode => {
    const prisma = { connectionEnabled: true, authUser: { findFirst: jest.fn().mockResolvedValue(owner) } };
    const auth = { createApiToken: jest.fn(), rotateApiToken: jest.fn() };
    const accounts = new ServiceAccountsService(prisma as never, auth as never, {} as never);
    const operation = mode === 'issue' ? accounts.issueToken.bind(accounts) : accounts.rotateToken.bind(accounts);
    await (operation as (...args: unknown[]) => Promise<unknown>)(actor, owner.id,
      mode === 'issue' ? { name: 'Agent' } : 'old-token', proof);
    expect(mode === 'issue' ? auth.createApiToken : auth.rotateApiToken).toHaveBeenCalledWith(
      expect.objectContaining({ id: owner.id, tenantId: actor.tenantId, principalType: 'service' }),
      mode === 'issue' ? { name: 'Agent' } : 'old-token', actor, proof);
    expect(prisma.authUser.findFirst).toHaveBeenCalledWith({ where: {
      id: owner.id, tenantId: actor.tenantId, principalType: 'service',
    } });
  });
});
