import { Prisma } from '@prisma/client';
import { PrismaService } from './prisma.service';

/**
 * BUG-131/U2 — global tenant guard via DI-Proxy.
 *
 * Prisma 6.19 removed `$use` middleware; `$extends` returns a NEW client, so the
 * tenant-injection extension (PrismaService.$tenant) cannot be applied in-place.
 * This proxy is what the DatabaseModule provider hands out instead of the bare
 * PrismaService when TENANT_GUARD_GLOBAL=true:
 *
 * - model-delegate access (`prisma.salesRfq`, `prisma.authUser`, …) and
 *   `$transaction` are routed to the extended $tenant client, so every guarded
 *   operation gets tenantId auto-injected (including inside interactive and
 *   batch transactions);
 * - everything else (connectIfConfigured, connectionEnabled, $connect,
 *   $queryRaw, lifecycle hooks, …) stays on the base instance, bound to it —
 *   PrismaClient methods use #private fields and would throw if invoked with
 *   the Proxy as `this`.
 */

function lowerFirst(name: string): string {
  return name.charAt(0).toLowerCase() + name.slice(1);
}

/** Every Prisma model-delegate property name (`tenant`, `authUser`, …). */
export const MODEL_DELEGATE_PROPS: ReadonlySet<string> = new Set(
  Object.keys(Prisma.ModelName).map(lowerFirst),
);

/** Props routed to the tenant-guarded client. */
export const TENANT_GUARD_ROUTED_PROPS: ReadonlySet<string> = new Set([
  ...MODEL_DELEGATE_PROPS,
  '$transaction',
]);

/**
 * Wraps `base` so that `routedProps` resolve on `guarded` and everything else
 * resolves on `base`. Pure and dependency-free for testability.
 */
export function createTenantGuardProxy<T extends object>(
  base: T,
  guarded: object,
  routedProps: ReadonlySet<string> = TENANT_GUARD_ROUTED_PROPS,
): T {
  return new Proxy(base, {
    get(target, prop) {
      if (typeof prop === 'string' && routedProps.has(prop)) {
        const value = (guarded as Record<string | symbol, unknown>)[prop];
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(guarded)
          : value;
      }
      // `this` must be the original target, not the Proxy (see note above).
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}

/** Convenience wrapper used by the DatabaseModule provider factory. */
export function wrapPrismaServiceWithTenantGuard(
  service: PrismaService,
): PrismaService {
  return createTenantGuardProxy(service, service.$tenant);
}

/** Single switch for the global guard (read at boot, not per-request). */
export function tenantGuardGlobalEnabled(): boolean {
  return process.env.TENANT_GUARD_GLOBAL === 'true';
}
