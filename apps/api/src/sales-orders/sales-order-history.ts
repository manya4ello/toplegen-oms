import { ConflictException } from '@nestjs/common';

export function assertHistoricalSalesOrderPair(order: {
  origin?: string | null;
  status?: string | null;
  historicalFacts?: { executionAssessment: string } | null;
}): void {
  if (
    isHistoricalSalesOrder(order) &&
    (order.origin !== 'external_history' ||
      order.status !== 'historical_executed' ||
      order.historicalFacts?.executionAssessment !== 'executed')
  ) {
    throw new ConflictException(
      'Historical order requires paired origin/status and source facts',
    );
  }
  if (!isHistoricalSalesOrder(order) && order.historicalFacts) {
    throw new ConflictException(
      'Operational order cannot carry historical facts',
    );
  }
}

/** Either marker fences inconsistent legacy rows as well as valid archives. */
export function isHistoricalSalesOrder(order: {
  origin?: string | null;
  status?: string | null;
}): boolean {
  return (
    order.origin === 'external_history' ||
    order.status === 'historical_executed'
  );
}

export function assertOperationalSalesOrder(order: {
  origin?: string | null;
  status?: string | null;
}): void {
  if (isHistoricalSalesOrder(order)) {
    throw new ConflictException({
      code: 'HISTORICAL_SALES_ORDER_READ_ONLY',
      message: 'Historical customer orders are immutable source evidence',
    });
  }
}

/** A reviewed buyer can remain unmatched while the order is an editable draft. */
type ReviewedBuyer = {
  companyId?: string | null;
  poBuyerKey?: string | null;
  poBuyer?: unknown;
};

export function hasUnresolvedPoBuyer(order: ReviewedBuyer): boolean {
  return Boolean((order.poBuyerKey || order.poBuyer) && !order.companyId);
}

export function assertSalesOrderCustomerResolved(order: ReviewedBuyer): void {
  if (hasUnresolvedPoBuyer(order))
    throw new ConflictException({
      code: 'CUSTOMER_PO_BUYER_UNRESOLVED',
      message:
        'Resolve the buyer on the customer PO before committing or fulfilling the order.',
    });
}

export function assertExecutableSalesOrder(
  order: ReviewedBuyer & { origin?: string | null; status?: string | null },
): void {
  assertOperationalSalesOrder(order);
  assertSalesOrderCustomerResolved(order);
}
