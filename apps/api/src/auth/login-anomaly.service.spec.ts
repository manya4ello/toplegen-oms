import { LoginAnomalyService } from './login-anomaly.service';

/**
 * Unit tests for LoginAnomalyService (FEAT-089).
 *
 * Hand-rolled fake of the bits of Prisma the service touches — same shape
 * as login-lockout.service.spec uses, kept intentionally small.
 */

interface AttemptRow {
  identifier: string;
  ip: string | null;
  success: boolean;
  attemptedAt: Date;
}

function makeFakePrisma(rows: AttemptRow[] = []) {
  return {
    connectionEnabled: true,
    rows,
    authLoginAttempt: {
      findMany: jest.fn(async (args: {
        where: {
          success?: boolean;
          attemptedAt?: { gte?: Date };
          ip?: { not?: null };
        };
        select?: { ip?: boolean; identifier?: boolean };
      }) => {
        return rows
          .filter((r) => {
            if (args.where.success !== undefined && r.success !== args.where.success) return false;
            if (args.where.attemptedAt?.gte && r.attemptedAt < args.where.attemptedAt.gte) return false;
            if (args.where.ip && 'not' in args.where.ip && r.ip === null) return false;
            return true;
          })
          .map((r) => ({ ip: r.ip, identifier: r.identifier }));
      }),
    },
  };
}

describe('LoginAnomalyService', () => {
  describe('scanForBruteforcePatterns', () => {
    it('returns empty when prisma is disconnected', async () => {
      const fake = { connectionEnabled: false } as never;
      const service = new LoginAnomalyService(fake);
      expect(await service.scanForBruteforcePatterns()).toEqual([]);
    });

    it('returns empty when no IP exceeds the threshold', async () => {
      const now = Date.now();
      const fake = makeFakePrisma([
        { identifier: 'a', ip: '1.1.1.1', success: false, attemptedAt: new Date(now) },
        { identifier: 'b', ip: '1.1.1.1', success: false, attemptedAt: new Date(now) },
        { identifier: 'a', ip: '2.2.2.2', success: false, attemptedAt: new Date(now) },
      ]);
      const service = new LoginAnomalyService(fake as never);
      expect(await service.scanForBruteforcePatterns()).toEqual([]);
    });

    it('flags an IP with ≥ threshold failures and returns distinct identifiers', async () => {
      const now = Date.now();
      const fake = makeFakePrisma([
        { identifier: 'alice', ip: '5.5.5.5', success: false, attemptedAt: new Date(now) },
        { identifier: 'bob',   ip: '5.5.5.5', success: false, attemptedAt: new Date(now) },
        { identifier: 'carol', ip: '5.5.5.5', success: false, attemptedAt: new Date(now) },
        { identifier: 'dave',  ip: '5.5.5.5', success: false, attemptedAt: new Date(now) },
        { identifier: 'eve',   ip: '5.5.5.5', success: false, attemptedAt: new Date(now) },
      ]);
      const service = new LoginAnomalyService(fake as never);
      const patterns = await service.scanForBruteforcePatterns();
      expect(patterns).toHaveLength(1);
      expect(patterns[0]!.ip).toBe('5.5.5.5');
      expect(patterns[0]!.failureCount).toBe(5);
      expect(new Set(patterns[0]!.identifiers)).toEqual(
        new Set(['alice', 'bob', 'carol', 'dave', 'eve']),
      );
    });

    it('counts duplicate-identifier attacks (same IP × same identifier)', async () => {
      // 5 failed attempts on a single account from one IP should still be
      // flagged — IP-throttle would have stopped it but the record remains.
      const now = Date.now();
      const fake = makeFakePrisma(
        Array.from({ length: 5 }, () => ({
          identifier: 'admin', ip: '7.7.7.7', success: false, attemptedAt: new Date(now),
        })),
      );
      const service = new LoginAnomalyService(fake as never);
      const patterns = await service.scanForBruteforcePatterns();
      expect(patterns).toHaveLength(1);
      expect(patterns[0]!.failureCount).toBe(5);
      expect(patterns[0]!.identifiers).toEqual(['admin']);
    });

    it('ignores rows older than the window', async () => {
      const now = Date.now();
      const fake = makeFakePrisma([
        { identifier: 'a', ip: '1.1.1.1', success: false, attemptedAt: new Date(now - 10 * 60_000) },
        { identifier: 'b', ip: '1.1.1.1', success: false, attemptedAt: new Date(now - 10 * 60_000) },
        { identifier: 'c', ip: '1.1.1.1', success: false, attemptedAt: new Date(now - 10 * 60_000) },
        { identifier: 'd', ip: '1.1.1.1', success: false, attemptedAt: new Date(now - 10 * 60_000) },
        { identifier: 'e', ip: '1.1.1.1', success: false, attemptedAt: new Date(now - 10 * 60_000) },
      ]);
      const service = new LoginAnomalyService(fake as never);
      // Default window is 5 min — all rows above are 10 min old.
      expect(await service.scanForBruteforcePatterns()).toEqual([]);
    });

    it('does not exonerate an IP after a successful attempt — still flags', async () => {
      // A botnet may rotate to a "real" credential mid-attack. The scan
      // counts failures only and ignores any success row, so the IP is
      // still surfaced.
      const now = Date.now();
      const fake = makeFakePrisma([
        ...Array.from({ length: 5 }, (_, i) => ({
          identifier: `acct${i}`, ip: '9.9.9.9', success: false, attemptedAt: new Date(now),
        })),
        { identifier: 'real-user', ip: '9.9.9.9', success: true, attemptedAt: new Date(now) },
      ]);
      const service = new LoginAnomalyService(fake as never);
      const patterns = await service.scanForBruteforcePatterns();
      expect(patterns).toHaveLength(1);
      expect(patterns[0]!.failureCount).toBe(5);
    });

    it('skips rows whose IP is null', async () => {
      const now = Date.now();
      const fake = makeFakePrisma(
        Array.from({ length: 5 }, () => ({
          identifier: 'x', ip: null, success: false, attemptedAt: new Date(now),
        })),
      );
      const service = new LoginAnomalyService(fake as never);
      expect(await service.scanForBruteforcePatterns()).toEqual([]);
    });

    it('flags multiple IPs independently when each exceeds the threshold', async () => {
      const now = Date.now();
      const rows: AttemptRow[] = [];
      for (let i = 0; i < 5; i++) {
        rows.push({ identifier: `a${i}`, ip: '1.1.1.1', success: false, attemptedAt: new Date(now) });
        rows.push({ identifier: `b${i}`, ip: '2.2.2.2', success: false, attemptedAt: new Date(now) });
      }
      const fake = makeFakePrisma(rows);
      const service = new LoginAnomalyService(fake as never);
      const patterns = await service.scanForBruteforcePatterns();
      expect(patterns).toHaveLength(2);
      expect(patterns.map((p) => p.ip).sort()).toEqual(['1.1.1.1', '2.2.2.2']);
    });
  });

  describe('detectAndLog', () => {
    it('emits one warning per detected pattern and returns them', async () => {
      const now = Date.now();
      const fake = makeFakePrisma(
        Array.from({ length: 5 }, (_, i) => ({
          identifier: `acct${i}`, ip: '8.8.8.8', success: false, attemptedAt: new Date(now),
        })),
      );
      const service = new LoginAnomalyService(fake as never);
      const warnSpy = jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);
      const patterns = await service.detectAndLog();
      expect(patterns).toHaveLength(1);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const warning = warnSpy.mock.calls[0]![0] as string;
      expect(warning).toContain('8.8.8.8');
      expect(warning).toContain('failures=5');
    });
  });
});
