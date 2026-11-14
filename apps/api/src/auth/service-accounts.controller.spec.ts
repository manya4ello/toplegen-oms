import { ForbiddenException } from '@nestjs/common';
import type { AuthenticatedRequest } from './auth.guard';
import type { AuthUser } from './auth.types';
import { ServiceAccountsController } from './service-accounts.controller';
import { ServiceAccountsService } from './service-accounts.service';

describe('ServiceAccountsController credential issuer context', () => {
  const actor: AuthUser = { id: 'admin', tenantId: 'tenant', login: 'admin', displayName: 'Admin',
    roles: ['system_admin'], permissions: ['users.manage'], principalType: 'human' };
  const proof = { source: 'session' as const, actorUserId: actor.id,
    sessionId: 'synthetic-browser-session', authorizationEpoch: 4 };
  const request = { authContext: proof } as AuthenticatedRequest;

  it('forwards only the private request proof and the server-selected issuer for issue and rotation', () => {
    const service = { issueToken: jest.fn(), rotateToken: jest.fn() };
    const controller = new ServiceAccountsController(service as unknown as ServiceAccountsService);
    const body = { name: 'Agent', actorUserId: 'injected-actor', authorizationEpoch: 99 };
    controller.issueToken(actor, 'service', body, request);
    controller.rotateToken(actor, 'service', 'token', request);
    expect(service.issueToken).toHaveBeenCalledWith(actor, 'service', body, proof);
    expect(service.rotateToken).toHaveBeenCalledWith(actor, 'service', 'token', proof);
  });

  it.each([{ source: 'api_token' }, undefined])('refuses credential chaining with context %p', authContext => {
    const service = { issueToken: jest.fn() };
    const controller = new ServiceAccountsController(service as unknown as ServiceAccountsService);
    expect(() => controller.issueToken(actor, 'service', { name: 'Agent' },
      { authContext } as AuthenticatedRequest)).toThrow(ForbiddenException);
    expect(service.issueToken).not.toHaveBeenCalled();
  });

  it('does not admit a service principal as the human issuer', () => {
    const service = { rotateToken: jest.fn() };
    const controller = new ServiceAccountsController(service as unknown as ServiceAccountsService);
    expect(() => controller.rotateToken({ ...actor, principalType: 'service' }, 'service', 'token', request))
      .toThrow(ForbiddenException);
    expect(service.rotateToken).not.toHaveBeenCalled();
  });
});
