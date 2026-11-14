import { createHash } from 'node:crypto';
import {
  burnLoginRecoveryGrant,
  createLoginRecoveryGrant,
} from './login-recovery';
import { PortalAuthService } from '../portal/portal-auth.service';
import { hashPassword } from './auth.seed';
import { DeploymentProfileService } from '../common/deployment-profile.service';

describe('single-use login recovery', () => {
  it('lets a reset-verified portal owner attempt credentials despite renewed identifier lockout', async () => {
    process.env.AUTH_SESSION_SECRET = 'synthetic-login-recovery-test-secret';
    const grant = createLoginRecoveryGrant('tenant-a', 7);
    const row = {
      id: 'r1',
      userId: 'u1',
      userType: 'portal_user',
      ...grant.data,
    };
    const user = {
      id: 'u1',
      email: 'owner@example.test',
      name: 'Owner',
      passwordHash: hashPassword('new-test-password'),
      authorizationEpoch: 7,
      tenants: [
        {
          tenantId: 'tenant-a',
          companyName: 'Fixture',
          companyId: null,
          canPlaceOrders: false,
          lang: 'en',
          status: 'active',
        },
      ],
    };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'u1' }]),
      passwordResetToken: {
        findUnique: jest.fn().mockResolvedValue(row),
        updateMany: jest.fn(async () => {
          if (row.recoveryConsumedAt) return { count: 0 };
          row.recoveryConsumedAt = new Date() as never;
          return { count: 1 };
        }),
      },
      portalUser: {
        findUnique: jest.fn().mockResolvedValue(user),
        update: jest.fn().mockResolvedValue(user),
      },
    };
    const db = {
      ...tx,
      connectionEnabled: true,
      $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    };
    const lockout = {
      check: jest.fn().mockResolvedValue({ locked: true }),
      record: jest.fn().mockResolvedValue(undefined),
    };
    const service = new PortalAuthService(
      db as never,
      lockout as never,
      new DeploymentProfileService({
        NODE_ENV: 'test',
        DEPLOYMENT_PROFILE: 'legacy_saas',
      }),
    );
    const login = service.login.bind(service) as (
      email: string,
      password: string,
      context: undefined,
      grant: string,
    ) => Promise<{ token: string }>;
    const response = await login(
      user.email,
      'new-test-password',
      undefined,
      grant.raw,
    );
    expect(service.verifyToken(response.token).authorizationEpoch).toBe(7);
    expect(row.recoveryConsumedAt).toBeInstanceOf(Date);
    await expect(
      login(user.email, 'new-test-password', undefined, grant.raw),
    ).rejects.toThrow('Too many failed attempts');
  });
  it('creates a 256-bit secret, stores only its hash and expires in five minutes', () => {
    const now = new Date('2026-10-04T00:00:00Z');
    const grant = createLoginRecoveryGrant('tenant-a', 7, now);
    expect(grant.raw).toMatch(/^[a-f0-9]{64}$/);
    expect(grant.data.recoveryGrantHash).toBe(
      createHash('sha256').update(grant.raw).digest('hex'),
    );
    expect(grant.data.recoveryExpiresAt.getTime()).toBe(
      now.getTime() + 300_000,
    );
    expect(grant.data.recoveryAuthorizationEpoch).toBe(7);
    expect(grant.data.recoveryTenantId).toBe('tenant-a');
    expect(JSON.stringify(grant.data)).not.toContain(grant.raw);
  });

  it('commits consumption even for an expired grant before returning its context', async () => {
    const row = {
      id: 'r1',
      recoveryConsumedAt: null,
      recoveryExpiresAt: new Date(0),
      userType: 'portal_user',
    };
    let committed = false;
    const tx = {
      passwordResetToken: {
        findUnique: jest.fn().mockResolvedValue(row),
        updateMany: jest.fn(async () => {
          row.recoveryConsumedAt = new Date() as never;
          return { count: 1 };
        }),
      },
    };
    const db = {
      $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => {
        const result = await fn(tx);
        committed = true;
        return result;
      },
    };
    const result = await burnLoginRecoveryGrant(db as never, 'a'.repeat(64));
    expect(committed).toBe(true);
    expect(row.recoveryConsumedAt).toBeInstanceOf(Date);
    expect(result?.userType).toBe('portal_user');
    expect(
      await burnLoginRecoveryGrant(db as never, 'a'.repeat(64)),
    ).toBeNull();
  });

  it('does not authorize a concurrent loser or database failure', async () => {
    const tx = {
      passwordResetToken: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 'r1', recoveryConsumedAt: null }),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    };
    const db = {
      $transaction: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    };
    expect(
      await burnLoginRecoveryGrant(db as never, 'b'.repeat(64)),
    ).toBeNull();
    tx.passwordResetToken.updateMany.mockRejectedValueOnce(
      new Error('unavailable'),
    );
    await expect(
      burnLoginRecoveryGrant(db as never, 'b'.repeat(64)),
    ).rejects.toThrow('unavailable');
  });
});
