import { ForbiddenException } from '@nestjs/common';
import { McpOAuthController } from './mcp-oauth.controller';
import type { AuthenticatedRequest } from './auth.guard';
import type { AuthUser } from './auth.types';

const actor = {
  id: 'user-1', tenantId: 'tenant-1', login: 'u', displayName: 'U',
  roles: ['sales_manager'], permissions: [],
} as AuthUser;
const body = {
  client_id: 'client-a', redirect_uri: 'http://127.0.0.1:1/cb', response_type: 'code',
  code_challenge: 'x'.repeat(43), code_challenge_method: 'S256', approved: true,
} as never;

function request(auth: AuthenticatedRequest['authContext']): AuthenticatedRequest {
  return { authContext: auth } as AuthenticatedRequest;
}

describe('MCP OAuth consent requires a browser session (#33)', () => {
  it.each([
    ['personal API token', { source: 'api_token', tokenId: 't', tokenName: 'n', tokenPrefix: 'p', actorUserId: 'user-1' }],
    ['MCP access token', { source: 'mcp_oauth', grantId: 'g', clientId: 'c', tokenPrefix: 'p', actorUserId: 'user-1' }],
    ['no auth context', undefined],
  ])('refuses a consent decision made with a %s and issues no code', async (_label, auth) => {
    const decideAuthorization = jest.fn();
    const controller = new McpOAuthController({ decideAuthorization } as never);

    expect(() => controller.decide(actor, body, request(auth as never))).toThrow(ForbiddenException);
    expect(decideAuthorization).not.toHaveBeenCalled();
  });

  it('keeps the consent screen working for a person signed in through the browser', async () => {
    const decideAuthorization = jest.fn().mockResolvedValue({ redirectUrl: 'http://127.0.0.1:1/cb?code=c' });
    const controller = new McpOAuthController({ decideAuthorization } as never);

    await expect(controller.decide(actor, body, request({
      source: 'session', sessionId: 's', authorizationEpoch: 0, actorUserId: 'user-1',
    } as never))).resolves.toEqual({ redirectUrl: 'http://127.0.0.1:1/cb?code=c' });
    expect(decideAuthorization).toHaveBeenCalledWith(actor, body, {
      source: 'session', sessionId: 's', authorizationEpoch: 0, actorUserId: actor.id,
    });
  });
});
