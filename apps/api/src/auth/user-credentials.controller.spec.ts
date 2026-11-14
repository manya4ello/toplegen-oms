import { ForbiddenException, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { RequestContextService } from '../common/request-context.service';
import { AuthGuard, type AuthenticatedRequest } from './auth.guard';
import { AuthService } from './auth.service';
import type { AuthUser } from './auth.types';
import { ApiTokensController } from './api-tokens.controller';
import { PermissionsGuard } from './permissions.guard';
import { UserCredentialsController } from './user-credentials.controller';
import { UserCredentialsService } from './user-credentials.service';

const actor: AuthUser = { id: 'admin', tenantId: 'company', login: 'admin', displayName: 'Admin', principalType: 'human', roles: [], permissions: ['users.manage'] };

describe('employee credential HTTP administration', () => {
  let app: INestApplication;
  const credentials = { list: jest.fn(), revoke: jest.fn() };
  const auth = { authenticateBearerToken: jest.fn() };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [UserCredentialsController],
      providers: [AuthGuard, PermissionsGuard, RequestContextService,
        { provide: UserCredentialsService, useValue: credentials }, { provide: AuthService, useValue: auth }],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterAll(async () => { await app?.close(); });
  beforeEach(() => {
    jest.clearAllMocks();
    credentials.list.mockResolvedValue({ userId: 'owner', personalTokens: [], mcpConnections: [] });
    credentials.revoke.mockResolvedValue({ ok: true });
  });

  it.each(['session', 'api_token', 'mcp_oauth'])('keeps ordinary human %s access to all admin routes', async source => {
    auth.authenticateBearerToken.mockResolvedValue({ user: actor, auth: { source } });
    await request(app.getHttpServer()).get('/users/owner/credentials').set('Authorization', 'Bearer synthetic').expect(200)
      .expect({ userId: 'owner', personalTokens: [], mcpConnections: [] });
    for (const kind of ['personal-tokens', 'mcp-connections']) {
      await request(app.getHttpServer()).delete(`/users/owner/credentials/${kind}/credential`).set('Authorization', 'Bearer synthetic').expect(200).expect({ ok: true });
      expect(credentials.revoke).toHaveBeenCalledWith('owner', kind, 'credential', actor);
    }
    expect(credentials.list).toHaveBeenCalledWith('owner', actor);
  });

  it('requires authentication and users.manage and keeps the default service-account denial', async () => {
    await request(app.getHttpServer()).get('/users/owner/credentials').expect(401);
    auth.authenticateBearerToken.mockResolvedValue({ user: { ...actor, permissions: [] }, auth: { source: 'session' } });
    await request(app.getHttpServer()).get('/users/owner/credentials').set('Authorization', 'Bearer synthetic').expect(403);
    auth.authenticateBearerToken.mockResolvedValue({ user: { ...actor, principalType: 'service' }, auth: { source: 'api_token' } });
    await request(app.getHttpServer()).delete('/users/owner/credentials/personal-tokens/credential').set('Authorization', 'Bearer synthetic').expect(403);
    expect(credentials.list).not.toHaveBeenCalled();
    expect(credentials.revoke).not.toHaveBeenCalled();
  });

  it.each(['api_token', 'mcp_oauth'])('preserves the own-PAT browser-session boundary for %s', source => {
    const selfAuth = { revokeApiToken: jest.fn() };
    const self = new ApiTokensController(selfAuth as never);
    expect(() => self.revoke(actor, 'credential', { authContext: { source } } as AuthenticatedRequest)).toThrow(ForbiddenException);
    expect(selfAuth.revokeApiToken).not.toHaveBeenCalled();
  });
});
