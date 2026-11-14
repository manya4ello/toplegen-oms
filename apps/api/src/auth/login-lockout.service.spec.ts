import {
  DEFAULT_LOCKOUT_MS,
  DEFAULT_MAX_FAILURES,
  DEFAULT_WINDOW_MS,
  LoginLockoutService,
} from './login-lockout.service';

interface AttemptRow {
  identifier: string;
  userId: string | null;
  ip: string | null;
  userAgent: string | null;
  success: boolean;
  attemptedAt: Date;
}

/**
 * In-memory fake of the AuthLoginAttempt table — supports the slice of the
 * Prisma API that LoginLockoutService actually calls. Lets us drive tests
 * without spinning up Postgres.
 */
function makeFakePrisma() {
  const rows: AttemptRow[] = [];
  return {
    rows,
    connectionEnabled: true,
    authLoginAttempt: {
      findMany: jest.fn(async (args: {
        where: { identifier: string; attemptedAt?: { gte?: Date } };
        orderBy: { attemptedAt: 'asc' | 'desc' };
        take?: number;
        select?: Record<string, boolean>;
      }) => {
        const since = args.where.attemptedAt?.gte;
        let result = rows.filter((r) => r.identifier === args.where.identifier);
        if (since) result = result.filter((r) => r.attemptedAt >= since);
        result.sort((a, b) =>
          args.orderBy.attemptedAt === 'desc'
            ? b.attemptedAt.getTime() - a.attemptedAt.getTime()
            : a.attemptedAt.getTime() - b.attemptedAt.getTime(),
        );
        if (args.take) result = result.slice(0, args.take);
        return result;
      }),
      create: jest.fn(async (args: { data: Omit<AttemptRow, 'attemptedAt'> & { attemptedAt?: Date } }) => {
        const row: AttemptRow = {
          identifier: args.data.identifier,
          userId: args.data.userId ?? null,
          ip: args.data.ip ?? null,
          userAgent: args.data.userAgent ?? null,
          success: args.data.success,
          attemptedAt: args.data.attemptedAt ?? new Date(),
        };
        rows.push(row);
        return { id: 'fake', ...row };
      }),
      deleteMany: jest.fn(async (args: { where: { attemptedAt: { lt: Date } } }) => {
        const cutoff = args.where.attemptedAt.lt;
        const before = rows.length;
        for (let i = rows.length - 1; i >= 0; i--) {
          if (rows[i]!.attemptedAt < cutoff) rows.splice(i, 1);
        }
        return { count: before - rows.length };
      }),
    },
  };
}

describe('LoginLockoutService', () => {
  describe('check', () => {
    it('reports not locked when there is no history', async () => {
      const fake = makeFakePrisma();
      const service = new LoginLockoutService(fake as never);
      const result = await service.check('alice@example.com');
      expect(result.locked).toBe(false);
      expect(result.failures).toBe(0);
    });

    it('counts failures within the window', async () => {
      const fake = makeFakePrisma();
      const now = Date.now();
      for (let i = 0; i < 3; i++) {
        fake.rows.push({
          identifier: 'alice@example.com',
          userId: null,
          ip: null,
          userAgent: null,
          success: false,
          attemptedAt: new Date(now - i * 1000),
        });
      }
      const service = new LoginLockoutService(fake as never);
      const result = await service.check('alice@example.com');
      expect(result.locked).toBe(false);
      expect(result.failures).toBe(3);
    });

    it('locks after MAX failures inside the window', async () => {
      const fake = makeFakePrisma();
      const now = Date.now();
      for (let i = 0; i < DEFAULT_MAX_FAILURES; i++) {
        fake.rows.push({
          identifier: 'alice@example.com',
          userId: null,
          ip: null,
          userAgent: null,
          success: false,
          attemptedAt: new Date(now - i * 1000),
        });
      }
      const service = new LoginLockoutService(fake as never);
      const result = await service.check('alice@example.com');
      expect(result.locked).toBe(true);
      expect(result.failures).toBe(DEFAULT_MAX_FAILURES);
      expect(result.retryAt).toBeInstanceOf(Date);
      expect(result.retryAt!.getTime()).toBeGreaterThan(now);
    });

    it('resets the streak after a successful attempt', async () => {
      const fake = makeFakePrisma();
      const now = Date.now();
      // 3 failures, then success, then 2 more failures — should report only 2.
      for (let i = 0; i < 3; i++) {
        fake.rows.push({
          identifier: 'alice@example.com',
          userId: null, ip: null, userAgent: null,
          success: false,
          attemptedAt: new Date(now - 60_000 - i * 1000),
        });
      }
      fake.rows.push({
        identifier: 'alice@example.com',
        userId: null, ip: null, userAgent: null,
        success: true,
        attemptedAt: new Date(now - 30_000),
      });
      for (let i = 0; i < 2; i++) {
        fake.rows.push({
          identifier: 'alice@example.com',
          userId: null, ip: null, userAgent: null,
          success: false,
          attemptedAt: new Date(now - i * 1000),
        });
      }
      const service = new LoginLockoutService(fake as never);
      const result = await service.check('alice@example.com');
      expect(result.locked).toBe(false);
      expect(result.failures).toBe(2);
    });

    it('treats failures older than the window as gone', async () => {
      const fake = makeFakePrisma();
      const now = Date.now();
      for (let i = 0; i < DEFAULT_MAX_FAILURES; i++) {
        fake.rows.push({
          identifier: 'alice@example.com',
          userId: null, ip: null, userAgent: null,
          success: false,
          attemptedAt: new Date(now - DEFAULT_WINDOW_MS - 60_000 - i * 1000),
        });
      }
      const service = new LoginLockoutService(fake as never);
      const result = await service.check('alice@example.com');
      expect(result.locked).toBe(false);
      expect(result.failures).toBe(0);
    });

    it('unlocks after the lockout duration expires', async () => {
      const fake = makeFakePrisma();
      const longAgo = Date.now() - DEFAULT_LOCKOUT_MS - 60_000;
      for (let i = 0; i < DEFAULT_MAX_FAILURES; i++) {
        fake.rows.push({
          identifier: 'alice@example.com',
          userId: null, ip: null, userAgent: null,
          success: false,
          attemptedAt: new Date(longAgo - i * 1000),
        });
      }
      const service = new LoginLockoutService(fake as never);
      // Window is also 15 min so these are outside the window — confirms
      // the unlock-via-age path even before the explicit lockoutMs check.
      const result = await service.check('alice@example.com');
      expect(result.locked).toBe(false);
    });

    it('returns not-locked when prisma is disconnected', async () => {
      const fake = makeFakePrisma();
      fake.connectionEnabled = false;
      const service = new LoginLockoutService(fake as never);
      const result = await service.check('anything');
      expect(result.locked).toBe(false);
      expect(result.failures).toBe(0);
      expect(fake.authLoginAttempt.findMany).not.toHaveBeenCalled();
    });
  });

  describe('record', () => {
    it('writes a row capturing identifier + success + context', async () => {
      const fake = makeFakePrisma();
      const service = new LoginLockoutService(fake as never);
      await service.record({
        identifier: 'alice@example.com',
        userId: 'u1',
        ip: '203.0.113.5',
        userAgent: 'Mozilla/5.0',
        success: true,
      });
      expect(fake.rows).toHaveLength(1);
      expect(fake.rows[0]).toMatchObject({
        identifier: 'alice@example.com',
        userId: 'u1',
        ip: '203.0.113.5',
        userAgent: 'Mozilla/5.0',
        success: true,
      });
    });

    it('does nothing when prisma is disconnected', async () => {
      const fake = makeFakePrisma();
      fake.connectionEnabled = false;
      const service = new LoginLockoutService(fake as never);
      await service.record({ identifier: 'x', success: false });
      expect(fake.rows).toHaveLength(0);
    });
  });

  describe('cleanup', () => {
    it('does not bypass approved retention with the former 30-day cleanup', async () => {
      const fake = makeFakePrisma();
      const now = Date.now();
      fake.rows.push({
        identifier: 'old', userId: null, ip: null, userAgent: null,
        success: false, attemptedAt: new Date(now - 40 * 24 * 60 * 60_000),
      });
      fake.rows.push({
        identifier: 'new', userId: null, ip: null, userAgent: null,
        success: false, attemptedAt: new Date(now - 1 * 60_000),
      });
      const service = new LoginLockoutService(fake as never);
      const removed = await service.cleanup();
      expect(removed).toBe(0);
      expect(fake.rows).toHaveLength(2);
    });
  });
});
