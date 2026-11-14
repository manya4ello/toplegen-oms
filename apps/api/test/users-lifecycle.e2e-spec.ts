/* eslint-disable @typescript-eslint/require-await */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AuthGuard } from '../src/auth/auth.guard';
import { AuthService } from '../src/auth/auth.service';
import { PermissionsGuard } from '../src/auth/permissions.guard';
import type { AuthUser } from '../src/auth/auth.types';
import { RequestContextService } from '../src/common/request-context.service';
import { UsersController } from '../src/users/users.controller';

const tenantId = '11111111-1111-4111-8111-111111111111';
const targetUserId = '33333333-3333-4333-8333-333333333333';

function actor(permissions: AuthUser['permissions']): AuthUser {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    tenantId,
    login: 'user-admin@example.test',
    displayName: 'User administrator',
    roles: ['user_admin'],
    permissions,
  };
}

describe('User lifecycle HTTP authorization (e2e)', () => {
  let app: INestApplication<App>;
  const usersManager = actor(['users.manage']);
  const mailboxManager = actor(['email.connections.organization.manage']);
  const authService = {
    authenticateBearerToken: jest.fn(async (token: string) => ({
      user: token === 'users-manager' ? usersManager : mailboxManager,
      auth: {
        actorType: 'user',
        actorId: usersManager.id,
        tenantId,
      },
    })),
    setUserActive: jest.fn(async () => ({
      user: { id: targetUserId, isActive: false },
    })),
    deleteUser: jest.fn(async () => ({ ok: true, disposition: 'deactivated' })),
  };

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      controllers: [UsersController],
      providers: [
        AuthGuard,
        PermissionsGuard,
        { provide: AuthService, useValue: authService },
        { provide: RequestContextService, useValue: { setAuth: jest.fn() } },
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => jest.clearAllMocks());

  it('allows a users.manage-only actor to deactivate and delete users', async () => {
    await request(app.getHttpServer())
      .post(`/users/${targetUserId}/active`)
      .set('Authorization', 'Bearer users-manager')
      .send({ isActive: false })
      .expect(201);
    await request(app.getHttpServer())
      .delete(`/users/${targetUserId}`)
      .set('Authorization', 'Bearer users-manager')
      .expect(200)
      .expect({ ok: true, disposition: 'deactivated' });

    expect(authService.setUserActive).toHaveBeenCalledWith(
      targetUserId,
      { isActive: false },
      usersManager,
    );
    expect(authService.deleteUser).toHaveBeenCalledWith(
      targetUserId,
      usersManager,
    );
  });

  it('does not let mailbox administration substitute for users.manage', () =>
    request(app.getHttpServer())
      .delete(`/users/${targetUserId}`)
      .set('Authorization', 'Bearer mailbox-manager')
      .expect(403));
});
