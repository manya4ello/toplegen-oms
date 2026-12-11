import type { ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';
import type { AuthUser, PermissionCode, PrincipalType } from './auth.types';
import { SupplierTierVisibilityInterceptor } from './supplier-tier-visibility';

const cost: PermissionCode = 'pricing.cost.read';
const terms: PermissionCode = 'pricing.supplier_terms.read';
const schedule = {
  mode: 'all_units',
  tiers: [{ fromQuantity: '1', unitPrice: '12.5' }],
};
const basis = { schedule, effectiveUnitPrice: '12.5', baseLineTotal: '250' };
const payload = {
  cells: [{ priceSchedule: schedule, revision: { tierPricingBasis: basis } }],
  status: 'reviewed',
};

describe('supplier tier response projection', () => {
  it.each<[PermissionCode[], PrincipalType, boolean]>([
    [[], 'human', false],
    [[cost], 'human', false],
    [[terms], 'human', false],
    [[cost, terms], 'human', true],
    [[cost, terms], 'service', false],
  ])(
    'projects nested schedules for %j, principal %s',
    async (permissions, principalType, visible) => {
      const user = { permissions, principalType } as AuthUser;
      const context = {
        switchToHttp: () => ({ getRequest: () => ({ user }) }),
      } as ExecutionContext;
      const value = await lastValueFrom(
        new SupplierTierVisibilityInterceptor().intercept(context, {
          handle: () => of(payload),
        }),
      );
      expect(value).toEqual(
        visible
          ? payload
          : {
              cells: [
                { priceSchedule: null, revision: { tierPricingBasis: null } },
              ],
              status: 'reviewed',
            },
      );
    },
  );
});

it('redacts a previously saved unresolved parse from an idempotency replay', async () => {
  const context = { switchToHttp: () => ({ getRequest: () => ({ user: { permissions: ['pricing.cost.read'] } }) }) } as ExecutionContext;
  const legacy = { latestRevision: { lines: [{ supplierNote: 'source mentions 19.75\nConfirm supplier tier mode: 1 → 19.75' }] } };
  const view = await lastValueFrom(new SupplierTierVisibilityInterceptor().intercept(context, { handle: () => of(legacy) }));
  expect(JSON.stringify(view)).not.toContain('19.75');
});
