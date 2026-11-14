import { Injectable, Logger, Optional } from '@nestjs/common';

/**
 * In-memory counter for active SSE connections (FEAT-089).
 *
 * Long-lived SSE streams are an obvious resource-exhaustion vector — a
 * single user can open thousands of concurrent connections and pin server
 * memory + descriptors. We bound concurrent streams at two levels:
 *   - Per-user: prevent a single account from consuming the tenant's quota.
 *   - Per-tenant: prevent a runaway script from blocking other tenants on
 *     the shared API instance.
 *
 * Counts live in-memory only — fine for Phase 1 single-instance deploy.
 * Migrating to multiple replicas will require a Redis-backed counter
 * (planned in FEAT-065).
 */

export const DEFAULT_MAX_CONNECTIONS_PER_USER = 5;
export const DEFAULT_MAX_CONNECTIONS_PER_TENANT = 50;

@Injectable()
export class SseConnectionLimitService {
  private readonly logger = new Logger(SseConnectionLimitService.name);
  private readonly perUser = new Map<string, number>();
  private readonly perTenant = new Map<string, number>();

  constructor(
    @Optional() private readonly maxPerUser: number = DEFAULT_MAX_CONNECTIONS_PER_USER,
    @Optional() private readonly maxPerTenant: number = DEFAULT_MAX_CONNECTIONS_PER_TENANT,
  ) {}

  /**
   * Reserve a connection slot. Returns false when either limit would be
   * exceeded; the caller should reject with 429 in that case. On success
   * the caller MUST call release() exactly once when the stream ends.
   */
  acquire(tenantId: string, userId: string): boolean {
    const userCount = this.perUser.get(userId) ?? 0;
    const tenantCount = this.perTenant.get(tenantId) ?? 0;

    if (userCount >= this.maxPerUser) {
      this.logger.warn(
        `SSE limit hit (user): user=${userId} count=${userCount} max=${this.maxPerUser}`,
      );
      return false;
    }
    if (tenantCount >= this.maxPerTenant) {
      this.logger.warn(
        `SSE limit hit (tenant): tenant=${tenantId} count=${tenantCount} max=${this.maxPerTenant}`,
      );
      return false;
    }

    this.perUser.set(userId, userCount + 1);
    this.perTenant.set(tenantId, tenantCount + 1);
    return true;
  }

  /** Release a previously-acquired slot. Safe to call when the count is 0. */
  release(tenantId: string, userId: string): void {
    const u = this.perUser.get(userId) ?? 0;
    if (u <= 1) this.perUser.delete(userId);
    else this.perUser.set(userId, u - 1);

    const t = this.perTenant.get(tenantId) ?? 0;
    if (t <= 1) this.perTenant.delete(tenantId);
    else this.perTenant.set(tenantId, t - 1);
  }

  /** Diagnostic snapshot used by tests and the Internal Dashboard. */
  snapshot(): { userCounts: Record<string, number>; tenantCounts: Record<string, number> } {
    return {
      userCounts: Object.fromEntries(this.perUser),
      tenantCounts: Object.fromEntries(this.perTenant),
    };
  }
}
