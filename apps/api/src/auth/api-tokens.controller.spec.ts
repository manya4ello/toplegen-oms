import { ForbiddenException } from '@nestjs/common';
import { ApiTokensController } from './api-tokens.controller';
import type { AuthenticatedRequest } from './auth.guard';
import type { AuthUser } from './auth.types';

const actor: AuthUser = { id: 'person', tenantId: 'tenant', login: 'person', displayName: 'Person', roles: [], permissions: [] };
const proof = { source: 'session', sessionId: 'signed-session', actorUserId: actor.id, authorizationEpoch: 4 } as const;

describe('API token browser-session proof', () => {
  it('passes the admitting session separately from the untrusted create body and rotation parameters', () => {
    const auth = { createApiToken: jest.fn(), rotateApiToken: jest.fn() };
    const controller = new ApiTokensController(auth as never);
    const body = { name: 'Person token', authorizationEpoch: 99, sessionId: 'body-forgery' };
    const request = { authContext: proof } as AuthenticatedRequest;
    controller.create(actor, body, request);
    controller.rotate(actor, 'old-token', request);
    expect(auth.createApiToken).toHaveBeenCalledWith(actor, body, actor, proof);
    expect(auth.rotateApiToken).toHaveBeenCalledWith(actor, 'old-token', actor, proof);
  });

  it.each(['api_token', 'mcp_oauth', undefined])('refuses %s before token creation or rotation', source => {
    const auth = { createApiToken: jest.fn(), rotateApiToken: jest.fn() };
    const controller = new ApiTokensController(auth as never);
    const request = { authContext: source ? { source } : undefined } as AuthenticatedRequest;
    expect(() => controller.create(actor, { name: 'Token' }, request)).toThrow(ForbiddenException);
    expect(() => controller.rotate(actor, 'token', request)).toThrow(ForbiddenException);
    expect(auth.createApiToken).not.toHaveBeenCalled();
    expect(auth.rotateApiToken).not.toHaveBeenCalled();
  });
});
