import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AuthGuard } from '../src/auth/auth.guard';
import { PermissionsGuard } from '../src/auth/permissions.guard';
import type { AuthUser } from '../src/auth/auth.types';
import type { SessionRequestAuthContext } from '../src/common/request-context.service';
import { EmailConnectionService } from '../src/email/email-connection.service';
import { EmailController } from '../src/email/email.controller';
import { EmailOAuthService } from '../src/email/oauth/email-oauth.service';

describe('U20 email OAuth HTTP contract (e2e)', () => {
  let app: INestApplication<App>;
  const actor: AuthUser = {
    id: '11111111-1111-4111-8111-111111111111',
    tenantId: '22222222-2222-4222-8222-222222222222',
    login: 'owner@example.com',
    displayName: 'Owner',
    roles: ['system_admin'],
    permissions: [
      'email.connections.personal.manage',
      'email.connections.organization.manage',
    ],
  };
  const sessionContext: SessionRequestAuthContext = {
    source: 'session',
    sessionId: '33333333-3333-4333-8333-333333333333',
    authorizationEpoch: 4,
  };
  const oauth = {
    initiate: jest.fn().mockResolvedValue({
      authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      correlation: 'internal-correlation',
    }),
    complete: jest.fn().mockResolvedValue({
      status: 'connected',
      provider: 'google',
      returnContext: 'PERSONAL_SETTINGS',
    }),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [EmailController],
      providers: [
        { provide: EmailOAuthService, useValue: oauth },
        {
          provide: EmailConnectionService,
          useValue: { listConnectors: jest.fn() },
        },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue({
        canActivate: (context: {
          switchToHttp(): {
            getRequest(): {
              user?: AuthUser;
              authContext?: SessionRequestAuthContext;
            };
          };
        }) => {
          const request = context.switchToHttp().getRequest();
          request.user = actor;
          request.authContext = sessionContext;
          return true;
        },
      })
      .overrideGuard(PermissionsGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(() => jest.clearAllMocks());

  it('removes the legacy unbound URL and page-code exchange endpoints', async () => {
    await request(app.getHttpServer()).get('/email/oauth/url').expect(404);
    await request(app.getHttpServer())
      .post('/email/oauth/connect')
      .send({ code: 'legacy-code' })
      .expect(404);
  });

  it('exposes only the provider-neutral initiation contract', async () => {
    await request(app.getHttpServer())
      .post('/email/oauth/initiate')
      .send({
        provider: 'google',
        ownership: 'personal',
        returnContext: 'personal-settings',
        capability: 'read_send',
      })
      .expect(201);

    expect(oauth.initiate).toHaveBeenCalledWith(
      {
        provider: 'google',
        ownership: 'personal',
        returnContext: 'personal-settings',
        capability: 'read_send',
      },
      actor,
      sessionContext,
    );
  });

  it('rejects browser-supplied callback and return URLs', async () => {
    await request(app.getHttpServer())
      .post('/email/oauth/initiate')
      .send({
        provider: 'google',
        ownership: 'personal',
        returnContext: 'personal-settings',
        callbackUrl: 'https://attacker.example/callback',
      })
      .expect(400);
    await request(app.getHttpServer())
      .post('/email/oauth/initiate')
      .send({
        provider: 'google',
        ownership: 'personal',
        returnContext: 'personal-settings',
        returnUrl: 'https://attacker.example',
      })
      .expect(400);
    expect(oauth.initiate).not.toHaveBeenCalled();
  });

  it('accepts callback secrets only in the POST body and passes the bound actor', async () => {
    await request(app.getHttpServer())
      .post('/email/oauth/callback/google')
      .send({
        state: 'opaque-state',
        correlation: 'opaque-correlation',
        code: 'provider-code',
      })
      .expect(201)
      .expect({
        status: 'connected',
        provider: 'google',
        returnContext: 'PERSONAL_SETTINGS',
      });
    expect(oauth.complete).toHaveBeenCalledWith(
      'google',
      {
        state: 'opaque-state',
        correlation: 'opaque-correlation',
        code: 'provider-code',
      },
      actor,
      sessionContext,
    );
  });
});
