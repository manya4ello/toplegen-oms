import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { map } from 'rxjs/operators';
import type { AuthenticatedRequest } from './auth.guard';
import type { AuthUser } from './auth.types';

export function canReadSupplierTiers(actor?: AuthUser): boolean {
  return (
    actor?.principalType !== 'service' &&
    Boolean(
      actor?.permissions.includes('pricing.cost.read') &&
      actor?.permissions.includes('pricing.supplier_terms.read'),
    )
  );
}

export const MISSING_SUPPLIER_TIER_METHOD = 'Confirm how the supplier applies its quantity prices.';

/** Project only tier evidence. Each native resource keeps its own scalar price and terms policy. */
export function projectSupplierTiers(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(projectSupplierTiers);
  if (
    !value ||
    typeof value !== 'object' ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    return value;
  const row = value as Record<string, unknown>;
  const projected: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(row)) {
    if (key === 'priceSchedule' || key === 'tierPricingBasis' || key === 'unconfirmedTiers') {
      projected[key] = null;
    } else if (key === 'supplierNote' && (row.unconfirmedTiers != null ||
      (typeof child === 'string' && /(?:^|\n)Confirm supplier tier mode: /.test(child)))) {
      projected[key] = MISSING_SUPPLIER_TIER_METHOD;
    } else if (key === 'supplierNote' && row.priceSchedule != null) {
      projected[key] = null;
    } else {
      projected[key] = projectSupplierTiers(child);
    }
  }
  return projected;
}

@Injectable()
export class SupplierTierVisibilityInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const actor = context
      .switchToHttp()
      .getRequest<AuthenticatedRequest>().user;
    return canReadSupplierTiers(actor)
      ? next.handle()
      : next.handle().pipe(map(projectSupplierTiers));
  }
}
