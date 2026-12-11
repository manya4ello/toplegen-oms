import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  StreamableFile,
} from '@nestjs/common';
import type { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import type { AuthenticatedRequest } from './auth.guard';
import { SERVICE_CUSTOMER_COMMISSION_KEY } from './service-principal.decorator';

/** Any field whose name carries buying data, in any response and at any depth. */
const DENIED_NAME = /supplier|vendor|cost|margin|landed|markup|commission|fx(rate|source|captured)/i;
/** Case matters: nativeUnitCost and baseNative are buying data, alternativeProductName is not. */
const DENIED_NATIVE = /^native|Native/;
/** The state of a purchase order, not who supplies it. */
const OPEN_SUPPLIER_FACTS = new Set(['supplierConfirmedAt']);

/** Fields that hold buying or financial data under a neutral name. */
const DENIED_FIELDS = new Set([
  // Procurement facts and the opaque source documents they came from.
  'awards',
  'awardId',
  'awardedQuantity',
  'baseCurrency',
  'communications',
  'counterparty',
  'demandAwardId',
  'demandGroupId',
  'demandItemId',
  'externalSource',
  'inquiries',
  'offerId',
  'offerLineId',
  'offerNo',
  'offers',
  'procurementContext',
  'sourceOffer',
  'sourceOfferLineId',
  'sourceOffers',
  // How a sale price was reached.
  'appliedRule',
  'deviation',
  'floorBreached',
  'lockedPricesJson',
  'overrideReason',
  'tierPricingBasis',
  'priceSchedule',
  'unconfirmedTiers',
  'pricingBasisSnapshot',
  'pricingBasisSource',
  'pricingPreview',
  'waterfall',
  // Why a quotation needs approval: it says the margin is low.
  'approvalReason',
  'decisionReason',
  'policySnapshot',
  'reasonSnapshot',
  'thinLinesCount',
  'watchLinesCount',
  // Stock is not in the role.
  'availability',
  // A company's money.
  'balances',
  'bankAccounts',
  'creditLimit',
  'creditLimitCurrency',
  'payables',
  'receivables',
  // Free text written by whoever handled the deal, often naming a supplier.
  'timeline',
]);

const OPEN_WAITING_PARTIES = new Set(['customer', 'internal']);

/** That something went wrong and what kind; its free text may name the supplier. */
function exceptionKind(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value ?? null;
  const { kind, recordedAt } = value as { kind?: unknown; recordedAt?: unknown };
  return { kind: kind ?? null, recordedAt: recordedAt ?? null };
}

const CUSTOMER_COMMISSION_FIELDS = new Set(['commissionPct', 'commissionAmount', 'commissionSplit']);

function scrub(value: unknown, customerCommission = false, path = ''): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => scrub(item, customerCommission, `${path}[${index}]`));
    return;
  }
  if (!value || typeof value !== 'object') return;
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    // A literal statement-scope disclaimer carries no native financial data.
    if (path === 'externalStatement' && key === 'nativeLedgerCompared' && record[key] === false) continue;
    if (customerCommission && CUSTOMER_COMMISSION_FIELDS.has(key) &&
        (path === 'order' || /^items\[\d+\]$/.test(path))) {
      // The exception is at this customer-order field, not at arbitrary depth.
      scrub(record[key], false);
      continue;
    }
    if (OPEN_SUPPLIER_FACTS.has(key)) continue;
    if (key === 'supplierException') {
      record[key] = exceptionKind(record[key]);
    } else if (DENIED_NAME.test(key) || DENIED_NATIVE.test(key) || DENIED_FIELDS.has(key)) {
      record[key] = null;
    } else {
      scrub(record[key], customerCommission, path ? `${path}.${key}` : key);
    }
  }
  // Who a task waits for is a supplier unless it says otherwise.
  if ('waitingPartyName' in record) {
    const party = record.waitingPartyType;
    if (typeof party !== 'string' || !OPEN_WAITING_PARTIES.has(party)) {
      record.waitingPartyId = null;
      record.waitingPartyName = null;
      record.waitingReason = null;
    }
  }
}

/** A copy of a JSON response with buying data removed. The input is left alone. */
export function scrubServicePrincipalResponse<T>(payload: T, customerCommission = false): T {
  if (
    payload === undefined ||
    payload === null ||
    payload instanceof StreamableFile ||
    Buffer.isBuffer(payload)
  ) {
    return payload;
  }
  const copy = JSON.parse(JSON.stringify(payload)) as T;
  scrub(copy, customerCommission);
  return copy;
}

/**
 * The last line for an external account: whatever a route the account may call
 * returns now or gains later, buying data does not leave by field name. People
 * are not affected. Free text inside other fields cannot be recognised here.
 */
@Injectable()
export class ServicePrincipalResponseInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (request?.user?.principalType !== 'service') return next.handle();
    const handler = context.getHandler?.();
    const customerCommission = handler && Reflect.getMetadata(SERVICE_CUSTOMER_COMMISSION_KEY, handler) === true;
    return next.handle().pipe(map((payload: unknown) => scrubServicePrincipalResponse(payload, customerCommission)));
  }
}
