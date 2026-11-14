import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../database/prisma.service';

/**
 * Brute-force pattern detector (FEAT-089 anomaly tier).
 *
 * Periodic scan of `AuthLoginAttempt` looking for IPs that have failed
 * login ≥ N times in the last `windowMs` minutes. Account lockout
 * already protects single-identifier brute-force, but a botnet rotating
 * identifiers against the same IP would slip through that gate — this
 * scan catches the distributed pattern.
 *
 * Output is structured `Logger.warn` entries (production logs are already
 * collected and searchable). Once the Internal Dashboard "Security
 * signals" widget lands (BUG-076 / FEAT-091 follow-up) we can also push
 * these into a platform-wide audit feed.
 */

export const DEFAULT_BRUTEFORCE_WINDOW_MS = 5 * 60_000;
export const DEFAULT_BRUTEFORCE_THRESHOLD = 5;

export interface BruteforcePattern {
  ip: string;
  failureCount: number;
  /** Distinct identifiers attacked from this IP within the window. */
  identifiers: string[];
  windowStart: Date;
}

@Injectable()
export class LoginAnomalyService {
  private readonly logger = new Logger(LoginAnomalyService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Find every IP that has ≥ `threshold` failures inside `windowMs`.
   * Successful attempts in the window do NOT reset the count — a
   * single success against one of dozens of attempted accounts is not
   * exonerating.
   */
  async scanForBruteforcePatterns(
    threshold = DEFAULT_BRUTEFORCE_THRESHOLD,
    windowMs = DEFAULT_BRUTEFORCE_WINDOW_MS,
  ): Promise<BruteforcePattern[]> {
    if (!this.prisma.connectionEnabled) return [];

    const since = new Date(Date.now() - windowMs);
    const failures = await this.prisma.authLoginAttempt.findMany({
      where: { success: false, attemptedAt: { gte: since }, ip: { not: null } },
      select: { ip: true, identifier: true },
    });

    const byIp = new Map<string, Set<string>>();
    const failureCounts = new Map<string, number>();
    for (const row of failures) {
      if (!row.ip) continue;
      const ids = byIp.get(row.ip) ?? new Set<string>();
      ids.add(row.identifier);
      byIp.set(row.ip, ids);
      failureCounts.set(row.ip, (failureCounts.get(row.ip) ?? 0) + 1);
    }

    const patterns: BruteforcePattern[] = [];
    for (const [ip, ids] of byIp) {
      const count = failureCounts.get(ip) ?? 0;
      if (count >= threshold) {
        patterns.push({
          ip,
          failureCount: count,
          identifiers: Array.from(ids),
          windowStart: since,
        });
      }
    }
    return patterns;
  }

  /**
   * Run the scan and emit one structured warning per pattern. Returns the
   * list so tests / callers can assert on what was flagged.
   */
  async detectAndLog(
    threshold = DEFAULT_BRUTEFORCE_THRESHOLD,
    windowMs = DEFAULT_BRUTEFORCE_WINDOW_MS,
  ): Promise<BruteforcePattern[]> {
    const patterns = await this.scanForBruteforcePatterns(threshold, windowMs);
    for (const p of patterns) {
      this.logger.warn(
        `Brute-force pattern: ip=${p.ip} failures=${p.failureCount} identifiers=${p.identifiers.length} (${p.identifiers.slice(0, 3).join(',')}${p.identifiers.length > 3 ? '...' : ''})`,
      );
    }
    return patterns;
  }

  /**
   * Cron: every 5 minutes. Aligns with the default 5-minute scan window
   * so each attack pattern is flagged at most twice (window overlap).
   */
  @Cron(CronExpression.EVERY_5_MINUTES)
  async runScheduledScan(): Promise<void> {
    try {
      await this.detectAndLog();
    } catch (err) {
      this.logger.warn(
        `Bruteforce pattern scan failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
