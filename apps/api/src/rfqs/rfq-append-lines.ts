import { createHash } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { normalizeRfqLines } from './rfq-line-defaults';
import type { AppendRfqLinesRequest } from './rfqs.types';

export const MAX_SAVED_RFQ_LINES = 500;

export function normalizeRfqAppendCommand(input: AppendRfqLinesRequest): AppendRfqLinesRequest {
  const fail = () => new BadRequestException({
    code: 'INVALID_RFQ_LINES', message: 'Provide a line count and 1 to 500 lines with description, unit and positive quantity if supplied.',
  });
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).some(key => !['expectedLineCount', 'lines'].includes(key))
    || !Number.isInteger(input.expectedLineCount) || input.expectedLineCount < 0
    || input.expectedLineCount > MAX_SAVED_RFQ_LINES || !Array.isArray(input.lines)) throw fail();
  for (const line of input.lines) {
    if (!line || typeof line !== 'object' || Array.isArray(line)
      || Object.keys(line).some(key => !['requestedText', 'quantity', 'uom'].includes(key))
      || (line.quantity != null && (typeof line.quantity !== 'number' || !Number.isFinite(line.quantity)
      || line.quantity <= 0 || line.quantity > 1_000_000_000
      || line.quantity !== Math.round(line.quantity * 10_000) / 10_000))
      || typeof line.uom !== 'string' || !line.uom.trim()) throw fail();
  }
  const normalized = normalizeRfqLines(input.lines, MAX_SAVED_RFQ_LINES);
  if (!normalized.ok) throw fail();
  return { expectedLineCount: input.expectedLineCount,
    lines: normalized.value.map(line => ({ requestedText: line.requestedText, quantity: line.quantity, uom: line.uomCode })) };
}

// Stable identities also recognize a committed append if the process stopped
// before the outer idempotency reservation stored its response.
export function rfqAppendId(scope: string, index: string): string {
  const bytes = createHash('sha256').update(`${scope}:${index}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
