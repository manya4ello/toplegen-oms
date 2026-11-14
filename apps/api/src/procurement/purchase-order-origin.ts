import { ConflictException } from '@nestjs/common';

export type PurchaseOrderOrigin =
  | 'sourced'
  | 'external_document'
  | 'external_history';
// Optional only for legacy in-memory seed fixtures. Persisted origin is NOT NULL.
type OriginRecord = { origin?: string; status: string };
export function isHistoricalPurchaseOrder(record: OriginRecord): boolean {
  return (
    record.origin === 'external_history' ||
    record.status === 'historical_executed'
  );
}
export function assertOperationalPurchaseOrder(record: OriginRecord): void {
  if (isHistoricalPurchaseOrder(record)) {
    throw new ConflictException('Historical purchase orders are read-only');
  }
}
export function assertLegacyPurchaseOrder(record: OriginRecord): void {
  assertOperationalPurchaseOrder(record);
  if (record.origin && record.origin !== 'sourced') {
    throw new ConflictException(
      'External purchase orders require evidence-backed operational commands',
    );
  }
}
// Shipment foundation for U6; no historical shipment creation adapter here.
export function assertOperationalShipment(record: OriginRecord): void {
  if (
    record.origin === 'external_history' ||
    record.status === 'historical_executed'
  ) {
    throw new ConflictException('Historical shipments are read-only');
  }
}
