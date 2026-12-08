import { BadRequestException } from '@nestjs/common';

export const SALES_ORDER_NOTES_MAX_LENGTH = 30_000;

export function normalizeSalesOrderNotes(value: unknown): string {
  if (typeof value !== 'string' || value.length > SALES_ORDER_NOTES_MAX_LENGTH) {
    throw new BadRequestException(`Notes must be text with at most ${SALES_ORDER_NOTES_MAX_LENGTH} characters`);
  }
  return value.trim();
}

export interface UpdateSalesOrderNotesRequest {
  notes: string;
  expectedUpdatedAt: string;
}

export function salesOrderNotesUpdate(body: UpdateSalesOrderNotesRequest): UpdateSalesOrderNotesRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
    Object.keys(body).some(key => key !== 'notes' && key !== 'expectedUpdatedAt') ||
    typeof body.expectedUpdatedAt !== 'string' || !Number.isFinite(Date.parse(body.expectedUpdatedAt))) {
    throw new BadRequestException('Notes and the current sales order version are required');
  }
  return { notes: normalizeSalesOrderNotes(body.notes), expectedUpdatedAt: new Date(body.expectedUpdatedAt).toISOString() };
}
