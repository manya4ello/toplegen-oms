import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  Optional,
} from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { tenantGuardGlobalEnabled } from './tenant-guard.proxy';

/**
 * BUG-131/U2 — prod-boot smoke gate for the global tenant guard.
 *
 * Unit tests mock Prisma, so the proxy → $extends → injectTenantId chain cannot
 * be exercised before deploy. This gate proves it live at boot, BEFORE the HTTP
 * server starts accepting traffic (onApplicationBootstrap runs during
 * app.listen() init, after connectIfConfigured() in main.ts):
 *
 * 1. runs `authUser.count()` inside a synthetic tenant context;
 * 2. asserts the guard recorded an injection for exactly that model/operation/
 *    tenant (PrismaService.lastGuardInjection);
 * 3. asserts the count is 0 — no AuthUser row can reference the synthetic
 *    tenant id, so a non-zero count means the WHERE never reached SQL.
 *
 * If TENANT_GUARD_GLOBAL=true but the check fails, the process exits(1):
 * serving traffic while silently NOT scoping tenant queries is the exact
 * failure mode this bug is about. Unset the flag to boot with U1 (explicit
 * per-service scoping) only.
 */
export const SMOKE_TENANT_ID = '__tenant-guard-smoke__';

@Injectable()
export class TenantGuardSmokeGate implements OnApplicationBootstrap {
  private readonly logger = new Logger(TenantGuardSmokeGate.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly tenantContext?: TenantContextService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!tenantGuardGlobalEnabled()) {
      this.logger.log(
        'Global tenant guard OFF (TENANT_GUARD_GLOBAL != true) — explicit per-service scoping (U1) is authoritative.',
      );
      return;
    }

    if (!this.tenantContext) {
      this.fail('TenantContextService is not available in the DI container');
      return;
    }

    if (!this.prisma.connectionEnabled) {
      // Local/dev boots without DATABASE_AUTO_CONNECT: the guard is still wired
      // in-process, but there is no DB to prove it against. Not a prod path —
      // prod always connects at boot.
      this.logger.warn(
        'Tenant guard smoke check SKIPPED: database not connected. Guard proxy is active but unverified.',
      );
      return;
    }

    try {
      // Prisma returns a lazy thenable. Await it *inside* AsyncLocalStorage.run;
      // returning the bare PrismaPromise would execute the query only after the
      // synthetic tenant context had already closed and produce a false-negative
      // lastGuardInjection=null result.
      const count = await this.tenantContext.run(SMOKE_TENANT_ID, async () =>
        await this.prisma.authUser.count(),
      );
      const injection = this.prisma.lastGuardInjection;
      const injected =
        injection !== null &&
        injection.model === 'AuthUser' &&
        injection.operation === 'count' &&
        injection.tenantId === SMOKE_TENANT_ID;

      if (!injected) {
        this.fail(
          `guard did not inject tenantId (lastGuardInjection=${JSON.stringify(injection)})`,
        );
        return;
      }
      if (count !== 0) {
        this.fail(
          `scoped AuthUser.count for synthetic tenant returned ${count} (expected 0) — WHERE clause did not reach SQL`,
        );
        return;
      }
      this.logger.log(
        'Global tenant guard ACTIVE — boot smoke check passed (AuthUser.count auto-scoped to synthetic tenant).',
      );
    } catch (error) {
      this.fail(
        `smoke query threw: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private fail(reason: string): void {
    this.logger.error(
      `TENANT GUARD SMOKE GATE FAILED: ${reason}. TENANT_GUARD_GLOBAL=true but the guard is not functional — refusing to serve traffic. Fix the guard wiring or unset TENANT_GUARD_GLOBAL to boot on U1 scoping.`,
    );
    process.exit(1);
  }
}
