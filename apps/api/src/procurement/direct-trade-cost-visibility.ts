import {
  applyDecorators,
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  UseInterceptors,
} from '@nestjs/common';
import type { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import type { AuthUser } from '../auth/auth.types';
import { getPricingPermissions } from '../auth/sensitive-pricing';

/** What the company paid on a direct trade; the sale side stays visible. */
const PURCHASE_AMOUNT_FIELDS = new Set([
  'purchaseGoodsAmount',
  'purchaseAdditionalCost',
  'purchaseTotalAmount',
  'purchaseUnitPrice',
]);

function hide(value: unknown): void {
  if (Array.isArray(value)) {
    value.forEach(hide);
    return;
  }
  if (!value || typeof value !== 'object') return;
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (PURCHASE_AMOUNT_FIELDS.has(key)) record[key] = null;
    else hide(record[key]);
  }
}

/**
 * Purchase amounts are seen only with `pricing.cost.read` (owner decision
 * 2026-11-04), as for purchase orders. Returns a copy; the input is left alone.
 */
export function withDirectTradeCostVisibility<T>(payload: T, actor: AuthUser | null | undefined): T {
  if (payload === undefined || payload === null || getPricingPermissions(actor).cost) return payload;
  const copy = JSON.parse(JSON.stringify(payload)) as T;
  hide(copy);
  return copy;
}

@Injectable()
export class DirectTradeCostVisibilityInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const actor = context.switchToHttp().getRequest<AuthenticatedRequest>()?.user;
    return next.handle().pipe(map((payload) => withDirectTradeCostVisibility(payload, actor)));
  }
}

export const HideDirectTradeCost = () =>
  applyDecorators(UseInterceptors(DirectTradeCostVisibilityInterceptor));
