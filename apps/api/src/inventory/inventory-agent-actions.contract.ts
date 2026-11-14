import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { normalizeCreateProductInput } from '../products/products.input';

export type AgentActionKind = 'product.create' | 'inventory.current_balance';
export interface CountLine {
  productId: string;
  uom: string;
  countedQuantity: number;
  wholeProductAcknowledged: boolean;
  serialNumber?: string;
  batchNumber?: string;
}
export interface CountInput {
  kind: 'inventory.current_balance';
  operationId: string;
  mode: string;
  sourceReference: string;
  observedAt: string;
  lines: CountLine[];
  excludedProductIds: string[];
  kits: Array<{ kitProductId: string; complete: boolean; compositionConfirmed: boolean; componentProductIds: string[] }>;
}
export type PrepareInput = CountInput | {
  kind: 'product.create'; operationId: string;
  product: ReturnType<typeof normalizeCreateProductInput>;
};

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function invalid(field: string): never {
  throw new BadRequestException({ code: 'INVENTORY_ACTION_INPUT_INVALID', field });
}
export function object(value: unknown, allowed: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid('body');
  const body = value as Record<string, unknown>;
  for (const key of Object.keys(body)) if (!allowed.includes(key)) invalid(key);
  return body;
}
function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 500) return invalid(field);
  return value.trim();
}
export function uuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID.test(value)) return invalid(field);
  return value.toLowerCase();
}
function ids(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length > 100) return invalid(field);
  return value.map((id) => uuid(id, field));
}
export function actionKind(value: unknown): AgentActionKind {
  if (value !== 'product.create' && value !== 'inventory.current_balance') return invalid('kind');
  return value;
}
export function parsePrepare(raw: unknown): PrepareInput {
  const input = object(raw, ['kind', 'operationId', 'product', 'mode', 'sourceReference', 'observedAt', 'lines', 'excludedProductIds', 'kits']);
  const kind = actionKind(input.kind), operationId = uuid(input.operationId, 'operationId');
  if (kind === 'product.create') {
    object(input, ['kind', 'operationId', 'product']);
    const productRaw = object(input.product, ['internalCode', 'defaultName', 'baseUom', 'brand', 'manufacturer', 'category', 'description', 'manufacturerPartNumber', 'isActive', 'tracksSerial', 'tracksBatch']);
    const product = normalizeCreateProductInput(productRaw);
    if (!product.internalCode) invalid('product.internalCode');
    return { kind, operationId, product };
  }
  object(input, ['kind', 'operationId', 'mode', 'sourceReference', 'observedAt', 'lines', 'excludedProductIds', 'kits']);
  if (!Array.isArray(input.lines) || !input.lines.length || input.lines.length > 100) invalid('lines');
  const observedAt = text(input.observedAt, 'observedAt');
  if (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(observedAt) || !Number.isFinite(Date.parse(observedAt))) invalid('observedAt');
  const lines = (input.lines as unknown[]).map((rawLine) => {
    const row = object(rawLine, ['productId', 'uom', 'countedQuantity', 'wholeProductAcknowledged', 'serialNumber', 'batchNumber']);
    if (typeof row.countedQuantity !== 'number' || !Number.isFinite(row.countedQuantity) || row.countedQuantity < 0) invalid('countedQuantity');
    if (typeof row.wholeProductAcknowledged !== 'boolean') invalid('wholeProductAcknowledged');
    return {
      productId: uuid(row.productId, 'productId'), uom: text(row.uom, 'uom').toLowerCase(),
      countedQuantity: row.countedQuantity as number, wholeProductAcknowledged: row.wholeProductAcknowledged as boolean,
      ...(row.serialNumber === undefined ? {} : { serialNumber: text(row.serialNumber, 'serialNumber') }),
      ...(row.batchNumber === undefined ? {} : { batchNumber: text(row.batchNumber, 'batchNumber') }),
    };
  });
  if (!Array.isArray(input.kits) || input.kits.length > 100) invalid('kits');
  const kits = (input.kits as unknown[]).map((rawKit) => {
    const kit = object(rawKit, ['kitProductId', 'complete', 'compositionConfirmed', 'componentProductIds']);
    if (typeof kit.complete !== 'boolean' || typeof kit.compositionConfirmed !== 'boolean') invalid('kits');
    return { kitProductId: uuid(kit.kitProductId, 'kitProductId'), complete: kit.complete as boolean,
      compositionConfirmed: kit.compositionConfirmed as boolean, componentProductIds: ids(kit.componentProductIds, 'componentProductIds') };
  });
  return { kind, operationId, mode: text(input.mode, 'mode'), sourceReference: text(input.sourceReference, 'sourceReference'),
    observedAt: new Date(observedAt).toISOString(), lines, excludedProductIds: ids(input.excludedProductIds, 'excludedProductIds'), kits };
}
export function parseConfirm(raw: unknown) {
  const input = object(raw, ['operationId', 'previewHash', 'confirmed']);
  if (input.confirmed !== true) invalid('confirmed');
  const previewHash = text(input.previewHash, 'previewHash');
  if (!/^[a-f0-9]{64}$/.test(previewHash)) invalid('previewHash');
  return { operationId: uuid(input.operationId, 'operationId'), previewHash, confirmed: true };
}
export function actionHash(value: unknown): string {
  function canonical(item: unknown): unknown {
    if (Array.isArray(item)) return item.map(canonical);
    if (item !== null && typeof item === 'object') return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)).map(([key, val]) => [key, canonical(val)]));
    return item;
  }
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
}
