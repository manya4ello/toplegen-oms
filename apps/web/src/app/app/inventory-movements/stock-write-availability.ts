/**
 * Whether the person looking at the warehouse may also change it.
 *
 * Until `inventory.write` existed, writing stock off asked for the same
 * permission as reading a list, so every control on this page was offered to
 * everyone who could open it. Now that the two are separate, four of the roles
 * that see this page can no longer act on it — and a control that is present,
 * inviting, and answers a click with a 403 is worse than one that says plainly
 * it is not yours. So the buttons stay visible and disabled, naming what is
 * missing, rather than disappearing without explanation.
 *
 * Permission is reported ahead of an empty warehouse: someone who may not
 * allocate at all does not need to be told there is nothing to allocate.
 */

export const STOCK_WRITE_PERMISSION = 'inventory.write';

export type StockWriteAvailability = 'available' | 'blocked_by_permission';

export type AllocationAvailability =
  | 'available'
  | 'blocked_by_permission'
  | 'blocked_by_stock';

export function stockWriteAvailability(
  permissions: readonly string[],
): StockWriteAvailability {
  return permissions.includes(STOCK_WRITE_PERMISSION)
    ? 'available'
    : 'blocked_by_permission';
}

export function allocationAvailability(
  permissions: readonly string[],
  allocatableProductCount: number,
): AllocationAvailability {
  if (stockWriteAvailability(permissions) === 'blocked_by_permission') {
    return 'blocked_by_permission';
  }
  return allocatableProductCount > 0 ? 'available' : 'blocked_by_stock';
}
