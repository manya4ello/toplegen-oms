import { Injectable, Logger, Optional } from '@nestjs/common';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { PrismaService } from '../database/prisma.service';

/**
 * Brute-force defence for the login endpoint (FEAT-089).
 *
 * Records every login attempt (success/failure) and blocks an identifier
 * after N failed attempts within a sliding window. Successful login resets
 * the streak by inserting a `success: true` row — the window query stops
 * counting failures at the first successful attempt found.
 *
 * Defaults match brief §5: 5 failures within 15 minutes → 15-minute lockout.
 *
 * `identifier` is the lower-cased login or email, normalised the same way
 * as in AuthService.login. We lock against the identifier (not the user id)
 * so attempts against unknown emails still count toward the limit and
 * we don't leak which logins exist.
 */

export const DEFAULT_MAX_FAILURES = 5;
export const DEFAULT_WINDOW_MS = 15 * 60_000; // 15 minutes
export const DEFAULT_LOCKOUT_MS = 15 * 60_000; // 15 minutes after the latest failure

export interface LockoutCheckResult {
  /** True when the identifier is currently locked. */
  locked: boolean;
  /** Number of failed attempts inside the window. */
  failures: number;
  /** Wall-clock time at which the lockout expires (only set when locked). */
  retryAt?: Date;
}

@Injectable()
export class LoginLockoutService {
  private readonly logger = new Logger(LoginLockoutService.name);

  constructor(private readonly prisma: PrismaService, @Optional() private readonly profile?: DeploymentProfileService) {}

  /**
   * Check whether the identifier is currently locked. Returns failures count
   * even when not locked — useful for early-warning logs.
   */
  async check(
    identifier: string,
    maxFailures = DEFAULT_MAX_FAILURES,
    windowMs = DEFAULT_WINDOW_MS,
    lockoutMs = DEFAULT_LOCKOUT_MS,
  ): Promise<LockoutCheckResult> {
    if (!this.prisma.connectionEnabled) {
      return { locked: false, failures: 0 };
    }

    const since = new Date(Date.now() - windowMs);
    const recent = await this.prisma.authLoginAttempt.findMany({
      where: { identifier, attemptedAt: { gte: since } },
      orderBy: { attemptedAt: 'desc' },
      take: maxFailures,
      select: { success: true, attemptedAt: true },
    });

    // Count failures up to (but not including) the most recent success.
    let failures = 0;
    let lastFailureAt: Date | null = null;
    for (const row of recent) {
      if (row.success) break;
      failures += 1;
      if (!lastFailureAt) lastFailureAt = row.attemptedAt;
    }

    if (failures >= maxFailures && lastFailureAt) {
      const retryAt = new Date(lastFailureAt.getTime() + lockoutMs);
      if (retryAt.getTime() > Date.now()) {
        return { locked: true, failures, retryAt };
      }
    }
    return { locked: false, failures };
  }

  /** Record a login attempt. Best-effort — never throws. */
  async record(input: {
    identifier: string;
    userId?: string | null;
    tenantId?: string | null;
    ip?: string | null;
    userAgent?: string | null;
    success: boolean;
  }): Promise<void> {
    if (!this.prisma.connectionEnabled) return;
    try {
      await this.prisma.authLoginAttempt.create({
        data: {
          identifier: input.identifier,
          userId: input.userId ?? null,
          ip: input.ip ?? null,
          userAgent: input.userAgent ?? null,
          success: input.success,
          retentionTenantId: input.tenantId ?? (this.profile?.isSingleCompany ? this.profile.selectedTenantId : null),
          retentionAttribution: input.tenantId ? 'resolved_user' : this.profile?.isSingleCompany && this.profile.selectedTenantId ? 'single_company_installation' : null,
        },
      });
    } catch (err) {
      this.logger.warn(
        `Failed to record login attempt for ${input.identifier}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Compatibility no-op. BUG-160 removes the old unreviewed 30-day purge.
   * Only the approved retention adapter may remove attributed events after
   * 24 calendar months, under policy/run revision and investigation holds.
   */
  async cleanup(_olderThanMs?: number): Promise<number> { return 0; }

  /**
   * Compatibility method, deliberately no Cron decorator. Existing callers
   * cannot bypass the retention preview/approval boundary.
   */
  async cleanupCron(): Promise<void> {
    try {
      const purged = await this.cleanup();
      if (purged > 0) {
        this.logger.log(`Purged ${purged} stale login attempts`);
      }
    } catch (err) {
      this.logger.warn(
        `Login attempt cleanup failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
