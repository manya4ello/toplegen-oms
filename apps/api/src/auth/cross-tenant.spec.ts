/**
 * Browser-session tokens: what a signed token proves, and when the server stops honouring it.
 * Token rules are checked on verifyToken; revalidation, renewal and revocation go through
 * AuthService (in-memory mode, no database).
 */

import { createHmac } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { UnauthorizedException } from '@nestjs/common';
import type { SessionBoundAuthUser } from './auth.types';
import { AuthService } from './auth.service';
import { ClaimCodeService } from './claim-code.service';
import { LoginLockoutService } from './login-lockout.service';
import { USER_OFFBOARDING_PORT } from './user-offboarding.port';
import { verifyToken } from './auth.token';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { TenantContextService } from '../common/tenant-context.service';
import { TenantsService } from '../tenants/tenants.service';

const SECRET = 'test-secret-for-cross-tenant-tests-min-32!!';
const strongPassword = 'a-long-enough-test-password';
const HOUR = 3600;

const toBase64Url = (value: string) =>
  Buffer.from(value, 'utf8').toString('base64url');
const sign = (encodedPayload: string, secret = SECRET) =>
  createHmac('sha256', secret).update(encodedPayload).digest('base64url');
const nowSec = () => Math.floor(Date.now() / 1000);

/** A token as the server would issue it, with any claim overridable or removable. */
function craftToken(
  claims: Record<string, unknown> = {},
  secret = SECRET,
): string {
  const now = nowSec();
  const payload: Record<string, unknown> = {
    sub: 'user-a',
    tenantId: 'tenant-A',
    login: 'alice',
    displayName: 'Alice',
    roles: ['sales_manager'],
    permissions: [],
    sid: '00000000-0000-4000-8000-000000000001',
    aep: 0,
    iat: now,
    exp: now + HOUR,
    ...claims,
  };
  for (const key of Object.keys(payload))
    if (payload[key] === undefined) delete payload[key];
  const encoded = toBase64Url(JSON.stringify(payload));
  return `${encoded}.${sign(encoded, secret)}`;
}

describe('session token verification', () => {
  it('keeps each token tied to its own tenant and user', () => {
    const a = verifyToken(craftToken(), SECRET);
    const b = verifyToken(
      craftToken({
        sub: 'user-b',
        tenantId: 'tenant-B',
        login: 'bob',
        roles: ['director'],
        permissions: ['x.read'],
        aep: 3,
      }),
      SECRET,
    );

    expect(a).toMatchObject({
      id: 'user-a',
      tenantId: 'tenant-A',
      login: 'alice',
      roles: ['sales_manager'],
      permissions: [],
      authorizationEpoch: 0,
    });
    expect(b).toMatchObject({
      id: 'user-b',
      tenantId: 'tenant-B',
      login: 'bob',
      roles: ['director'],
      permissions: ['x.read'],
      authorizationEpoch: 3,
    });
  });

  it('refuses a payload edited to another tenant while keeping the original signature', () => {
    const [, originalSignature] = craftToken().split('.');
    const forgedPayload = toBase64Url(
      JSON.stringify({
        sub: 'user-a',
        tenantId: 'tenant-B',
        login: 'alice',
        displayName: 'Alice',
        roles: ['system_admin'],
        permissions: ['admin.write'],
        sid: '00000000-0000-4000-8000-000000000001',
        aep: 0,
        iat: nowSec(),
        exp: nowSec() + HOUR,
      }),
    );

    expect(() =>
      verifyToken(`${forgedPayload}.${originalSignature}`, SECRET),
    ).toThrow('Invalid token signature');
  });

  it('refuses a token signed with a different secret', () => {
    expect(() =>
      verifyToken(
        craftToken({}, 'another-secret-of-at-least-32-characters!'),
        SECRET,
      ),
    ).toThrow('Invalid token signature');
  });

  it('refuses a signature of the wrong length as unauthorized', () => {
    const [payload] = craftToken().split('.');
    expect(() => verifyToken(`${payload}.abc`, SECRET)).toThrow(
      UnauthorizedException,
    );
  });

  it.each([
    ['without a signature part', toBase64Url('{}')],
    ['with an empty signature', `${toBase64Url('{}')}.`],
    ['with an empty payload', `.${sign('')}`],
  ])('refuses a token %s', (_name, token) => {
    expect(() => verifyToken(token, SECRET)).toThrow('Invalid token');
  });

  describe('expiry', () => {
    afterEach(() => jest.restoreAllMocks());

    it('refuses a token past its expiry', () => {
      expect(() =>
        verifyToken(
          craftToken({ exp: nowSec() - 10, iat: nowSec() - HOUR }),
          SECRET,
        ),
      ).toThrow('Token expired');
    });

    it('refuses a token in the very second it expires and accepts it one second earlier', () => {
      jest.spyOn(Date, 'now').mockReturnValue(2_000_000_000_000);
      const second = 2_000_000_000;
      expect(() => verifyToken(craftToken({ exp: second }), SECRET)).toThrow(
        'Token expired',
      );
      expect(verifyToken(craftToken({ exp: second + 1 }), SECRET).id).toBe(
        'user-a',
      );
    });
  });

  it('refuses a signed token without a tenant', () => {
    expect(() =>
      verifyToken(craftToken({ tenantId: undefined }), SECRET),
    ).toThrow('Token missing tenantId');
  });

  it.each([
    ['no session id', { sid: undefined }],
    ['a session id that is not a version-4 UUID', { sid: 'session-1' }],
    ['no authorization epoch', { aep: undefined }],
    ['a negative authorization epoch', { aep: -1 }],
    ['a fractional authorization epoch', { aep: 1.5 }],
  ])('refuses a signed token with %s', (_name, claims) => {
    expect(() => verifyToken(craftToken(claims), SECRET)).toThrow(
      'Token missing session binding',
    );
  });
});

describe('browser session lifecycle', () => {
  let service: AuthService;
  const admin = { login: 'admin', password: 'admin123' };

  beforeEach(async () => {
    process.env.AUTH_SESSION_SECRET = SECRET;
    const module = await Test.createTestingModule({
      providers: [
        AuthService,
        {
          provide: PrismaService,
          useValue: {
            connectionEnabled: false,
            connectIfConfigured: jest.fn().mockResolvedValue(false),
          },
        },
        {
          provide: AuditService,
          useValue: { recordEvent: jest.fn().mockResolvedValue(undefined) },
        },
        {
          provide: TenantContextService,
          useValue: { getTenantId: () => 'default' },
        },
        { provide: TenantsService, useValue: {} },
        {
          provide: LoginLockoutService,
          useValue: {
            check: jest.fn().mockResolvedValue({ locked: false, failures: 0 }),
            record: jest.fn(),
          },
        },
        {
          provide: USER_OFFBOARDING_PORT,
          useValue: { offboardAuthorizedUser: jest.fn().mockResolvedValue({}) },
        },
        ClaimCodeService,
      ],
    }).compile();
    service = module.get(AuthService);
    await service.onModuleInit();
  });

  /** Signs in as the bootstrap admin, creates another user and signs in as them. */
  async function secondUser(roles: string[]) {
    const adminLogin = await service.login(admin);
    const created = await service.createUser(
      {
        login: 'second',
        displayName: 'Second',
        password: strongPassword,
        roles,
      },
      adminLogin.user,
    );
    const login = await service.login({
      login: 'second',
      password: strongPassword,
    });
    return { adminActor: adminLogin.user, userId: created.user.id, login };
  }

  it('resolves a session token to the signed-in user without exposing session internals', async () => {
    const login = await service.login(admin);
    const current = await service.getCurrentUser(login.token);

    expect(current).toMatchObject({ id: login.user.id, login: 'admin' });
    expect(current.permissions.length).toBeGreaterThan(0);
    expect(login.user).not.toHaveProperty('sessionId');
    expect(login.user).not.toHaveProperty('authorizationEpoch');
  });

  it('issues a distinct session id for each login', async () => {
    const first = await service.login(admin);
    const second = await service.login(admin);
    expect(service.verifyToken(first.token).sessionId).not.toBe(
      service.verifyToken(second.token).sessionId,
    );
  });

  it('refuses a correctly signed token naming an unknown user', async () => {
    await expect(service.getCurrentUser(craftToken())).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('refuses a correctly signed token that puts a real user into another tenant', async () => {
    const login = await service.login(admin);
    const foreign = craftToken({
      sub: login.user.id,
      tenantId: 'tenant-B',
      login: 'admin',
    });
    await expect(service.getCurrentUser(foreign)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(service.renewSession(foreign)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('does not treat an API-token principal as a browser session', async () => {
    const login = await service.login(admin);
    const apiPrincipal = {
      ...login.user,
      sessionId: undefined,
      authorizationEpoch: 0,
    } as unknown as SessionBoundAuthUser;
    await expect(service.revalidateSessionActor(apiPrincipal)).rejects.toThrow(
      'Browser session required',
    );
  });

  describe('revocation', () => {
    it('stops honouring a session once its user is deactivated', async () => {
      const { adminActor, userId, login } = await secondUser(['director']);
      await service.setUserActive(userId, { isActive: false }, adminActor);

      await expect(service.getCurrentUser(login.token)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      await expect(service.renewSession(login.token)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('stops honouring existing sessions once the user loses permissions', async () => {
      const { adminActor, userId, login } = await secondUser(['director']);
      await service.updateUserRoles(
        userId,
        { roles: ['customer_viewer'] },
        adminActor,
      );

      await expect(service.getCurrentUser(login.token)).rejects.toThrow(
        'Session security state changed',
      );
      await expect(service.renewSession(login.token)).rejects.toThrow(
        'Session security state changed',
      );
    });
  });

  describe('renewal', () => {
    it('extends a session in use without a new login: same session, same sign-in time, same user', async () => {
      const login = await service.login(admin);
      const before = service.verifyToken(login.token);

      const renewed = await service.renewSession(login.token);
      const after = service.verifyToken(renewed.token);

      expect(after.sessionId).toBe(before.sessionId);
      expect(after.sessionStartedAt).toBe(before.sessionStartedAt);
      expect(after.expiresAt).toBeGreaterThanOrEqual(before.expiresAt);
      expect(renewed.expiresInSeconds).toBeGreaterThan(0);
      expect(renewed.user.id).toBe(login.user.id);
      expect(renewed.user).not.toHaveProperty('sessionId');
    });

    it('carries the authorization epoch through, so the renewed session stays valid', async () => {
      const { adminActor, userId } = await secondUser(['director']);
      await service.updateUserRoles(
        userId,
        { roles: ['customer_viewer'] },
        adminActor,
      );
      const relogin = await service.login({
        login: 'second',
        password: strongPassword,
      });
      expect(
        service.verifyToken(relogin.token).authorizationEpoch,
      ).toBeGreaterThan(0);

      const renewed = await service.renewSession(relogin.token);

      expect(service.verifyToken(renewed.token).authorizationEpoch).toBe(
        service.verifyToken(relogin.token).authorizationEpoch,
      );
      await expect(
        service.getCurrentUser(renewed.token),
      ).resolves.toMatchObject({ id: userId });
    });

    it('refuses to renew past the absolute lifetime measured from the original sign-in', async () => {
      const login = await service.login(admin);
      const sub = login.user.id;
      const old = craftToken({
        sub,
        tenantId: 'default',
        login: 'admin',
        lif: nowSec() - 13 * HOUR,
        iat: nowSec() - 13 * HOUR,
        exp: nowSec() + HOUR,
      });
      await expect(service.renewSession(old)).rejects.toThrow(
        'Session maximum lifetime reached',
      );
    });

    it('shortens the last renewal so it cannot outlive the absolute deadline', async () => {
      const login = await service.login(admin);
      const sub = login.user.id;
      const lateInDay = craftToken({
        sub,
        tenantId: 'default',
        login: 'admin',
        lif: nowSec() - 11 * HOUR,
        iat: nowSec() - 2 * HOUR,
        exp: nowSec() + HOUR,
      });

      const renewed = await service.renewSession(lateInDay);

      expect(renewed.expiresInSeconds).toBeGreaterThan(0);
      expect(renewed.expiresInSeconds).toBeLessThanOrEqual(HOUR);
    });

    it.each(['not-a-token', ''])(
      'refuses to renew an invalid token (%p)',
      async (token) => {
        await expect(service.renewSession(token)).rejects.toThrow(
          UnauthorizedException,
        );
      },
    );
  });
});
