import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { AuthUser } from './auth.types';
import { RequestContextService } from '../common/request-context.service';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeContext(authHeader?: string): ExecutionContext {
  const request = {
    headers: { authorization: authHeader },
  };
  return {
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext;
}

function makeAuthUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 'user-1',
    tenantId: 'tenant-A',
    login: 'admin',
    displayName: 'Admin',
    roles: ['system_admin'],
    permissions: ['admin.write'],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('AuthGuard', () => {
  let guard: AuthGuard;
  let authService: jest.Mocked<Pick<AuthService, 'authenticateBearerToken'>>;
  let requestContext: jest.Mocked<Pick<RequestContextService, 'setAuth'>>;

  beforeEach(() => {
    authService = {
      authenticateBearerToken: jest.fn(),
    };
    requestContext = {
      setAuth: jest.fn(),
    };
    guard = new AuthGuard(
      authService as unknown as AuthService,
      requestContext as unknown as RequestContextService,
    );
  });

  it('throws UnauthorizedException when Authorization header is missing', async () => {
    const ctx = makeContext(undefined);
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('throws UnauthorizedException when Authorization header is not Bearer', async () => {
    const ctx = makeContext('Basic dXNlcjpwYXNz');
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('throws UnauthorizedException for Bearer with empty token', async () => {
    const ctx = makeContext('Bearer ');
    // authenticateBearerToken will throw for an empty token
    authService.authenticateBearerToken.mockRejectedValue(
      new UnauthorizedException('Invalid token'),
    );
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('returns true and populates request.user for a valid Bearer token', async () => {
    const user = makeAuthUser();
    authService.authenticateBearerToken.mockResolvedValue({
      user,
      auth: {
        source: 'session',
        sessionId: '33333333-3333-4333-8333-333333333333',
        authorizationEpoch: 0,
      },
    });

    const request: Record<string, unknown> = {
      headers: { authorization: 'Bearer valid-token' },
    };
    const ctx = {
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;

    const result = await guard.canActivate(ctx);

    expect(result).toBe(true);
    expect(request.user).toEqual(user);
    expect(request.authContext).toEqual({
      source: 'session',
      actorUserId: 'user-1',
      sessionId: '33333333-3333-4333-8333-333333333333',
      authorizationEpoch: 0,
    });
    expect(requestContext.setAuth).toHaveBeenCalledWith({
      source: 'session',
      actorUserId: 'user-1',
      sessionId: '33333333-3333-4333-8333-333333333333',
      authorizationEpoch: 0,
    });
    expect(authService.authenticateBearerToken).toHaveBeenCalledWith(
      'valid-token',
    );
  });

  it('re-throws UnauthorizedException from authService for an invalid token', async () => {
    authService.authenticateBearerToken.mockRejectedValue(
      new UnauthorizedException('Invalid token signature'),
    );

    const ctx = makeContext('Bearer bad-token');
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('re-throws UnauthorizedException from authService for an expired token', async () => {
    authService.authenticateBearerToken.mockRejectedValue(
      new UnauthorizedException('Token expired'),
    );

    const ctx = makeContext('Bearer expired-token');
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
});
