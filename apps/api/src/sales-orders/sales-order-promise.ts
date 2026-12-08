import { BadRequestException } from '@nestjs/common';

export const salesOrderPromiseFields = {
  promisedDate: true, promisedDateConfirmed: true, sourceType: true, origin: true, createdAt: true, timelineJson: true,
} as const;

export function normalizePromisedDate(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new BadRequestException('Promised date must be in YYYY-MM-DD format');
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new BadRequestException('Promised date must be a valid calendar date');
  }
  return value;
}

/** Retain the stored date while projecting a legacy import default as unconfirmed. */
export function effectivePromisedDate(order: {
  promisedDate: string;
  promisedDateConfirmed?: boolean | null;
  sourceType?: string | null;
  origin?: string;
  createdAt?: Date | string;
  timelineJson?: unknown;
}): string {
  if (!order.promisedDate || order.promisedDateConfirmed === false) return '';
  if (order.promisedDateConfirmed === true || order.sourceType !== 'customer_purchase_order' ||
      (order.origin !== 'direct' && order.origin !== 'legacy')) return order.promisedDate;

  const events = Array.isArray(order.timelineJson) ? order.timelineJson : [];
  const created = events.find(event => event?.label === 'Sales order created directly');
  const createdAt = typeof created?.at === 'string' ? created.at
    : typeof order.createdAt === 'string' ? order.createdAt : order.createdAt?.toISOString();
  if (order.promisedDate !== createdAt?.slice(0, 10)) return order.promisedDate;
  const explicit = events.find(event => typeof event?.label === 'string' && event.label.startsWith('Promised date updated to '));
  return explicit?.label === `Promised date updated to ${order.promisedDate}` ? order.promisedDate : '';
}
