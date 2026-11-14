import { Injectable, Optional } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';
import { DeploymentProfileService } from './deployment-profile.service';

interface TenantStore {
  tenantId: string;
  /** When true, the Prisma tenant guard must NOT scope queries (system ops). */
  unscoped?: boolean;
}

@Injectable()
export class TenantContextService {
  private readonly storage = new AsyncLocalStorage<TenantStore>();

  constructor(
    @Optional()
    private readonly deploymentProfile?: DeploymentProfileService,
  ) {}

  run<T>(tenantId: string, fn: () => T): T {
    return this.storage.run({ tenantId }, fn) as T;
  }

  /**
   * Run `fn` with tenant scoping DISABLED for the Prisma guard — for legitimate
   * cross-tenant system operations (platform admin search, seed integrity,
   * pii-erasure / retention sweeps, etc.). Preserves the current tenantId for
   * any code that still reads it, but flags the store so getScopedTenantId()
   * returns null (BUG-131/U2 escape hatch).
   */
  runUnscoped<T>(fn: () => T): T {
    const current = this.storage.getStore();
    return this.storage.run(
      { tenantId: current?.tenantId ?? 'default', unscoped: true },
      fn,
    ) as T;
  }

  getTenantId(): string {
    return (
      this.storage.getStore()?.tenantId ??
      this.deploymentProfile?.selectedTenantId ??
      'default'
    );
  }

  /**
   * The tenant the Prisma guard should scope queries by, or null to pass the
   * query through unscoped. Null when there is NO request/tenant context
   * established (startup, system jobs, migrations) or when inside runUnscoped().
   * This is what makes the guard boot-safe: code that runs outside a real tenant
   * context is never silently scoped to the literal 'default' tenant.
   */
  getScopedTenantId(): string | null {
    const store = this.storage.getStore();
    if (!store || store.unscoped) return null;
    return store.tenantId;
  }
}
