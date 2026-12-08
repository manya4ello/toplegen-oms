import { buildCustomerPoImportPayload } from '@/app/app/sales-orders/customer-po-import-model';

export type IntakeKind = 'customer_po' | 'supplier_po' | 'inbound_shipment';
export type SourceObject = Record<string, unknown>;
export interface OriginalFile {
  fileId: string; fileName: string; mimeType: string; fileSize: number; contentHash: string;
}
export interface IntakeEntity {
  slot: string; entityType: 'sales_order' | 'purchase_order' | 'shipment'; entityId: string;
  externalReference?: string; parentPurchaseOrderId?: string;
}
export interface IntakeReceipt {
  previewId: string; previewHash: string; kind: IntakeKind; appliedAt: string;
  canonicalEntities: IntakeEntity[];
  links: Array<IntakeEntity & { href: string }>;
  counts: Record<'created' | 'found' | 'unmatched' | 'skipped', number>;
  entries: Array<{ outcome: string; sourceReference?: string; lineId?: string; entity?: IntakeEntity; reason?: string }>;
  files: Array<OriginalFile & { attachmentId: string; provenanceHash: string }>;
  reconciliation: { unmatchedLineIds: string[]; blockingReasons: string[]; details: SourceObject };
}
export interface IntakePreview {
  id: string; previewHash: string; expiresAt: string;
  status: 'previewed' | 'expired' | 'applying' | 'applied';
  input: SourceObject; files: OriginalFile[]; canonicalEntities: IntakeEntity[];
  reconciliation: { unmatchedLineIds: string[]; blockingReasons: string[]; details: SourceObject };
  receipt: IntakeReceipt | null;
  deliveryPromiseRequiresConfirmation?: boolean;
}
export interface IntakeActor { id: string; tenantId: string; permissions: string[] }
export const intakeRoutes = {
  customer_po: { base: 'sales-orders/customer-po-import', read: 'sales_order.read', write: 'sales_order.manage', list: '/app/sales-orders' },
  supplier_po: { base: 'purchase-orders/external-document-import', read: 'purchase_order.read', write: 'purchase_order.write', list: '/app/purchase-orders' },
  inbound_shipment: { base: 'shipments/external-document-import', read: 'shipment.read', write: 'shipment.write', list: '/app/shipments' },
} as const;
export function hasIntakePermission(actor: IntakeActor | null, permission: string) {
  return !!actor && (actor.permissions.includes(permission) || actor.permissions.includes('*'));
}
export function object(value: unknown): SourceObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as SourceObject : {};
}
export function objects(value: unknown): SourceObject[] { return Array.isArray(value) ? value.map(object) : []; }
export function textValue(value: unknown): string { return typeof value === 'string' || typeof value === 'number' ? String(value) : ''; }

export function normalizePreview(kind: IntakeKind, response: unknown): IntakePreview {
  const value = object(response);
  return {
    id: String(value.previewId), previewHash: String(value.previewHash), expiresAt: String(value.expiresAt),
    status: value.ledgerStatus as IntakePreview['status'], input: object(value.input),
    files: objects(value.files).map(file => ({ fileId: textValue(file.fileId), fileName: textValue(file.fileName), mimeType: textValue(file.mimeType), fileSize: Number(file.fileSize), contentHash: textValue(file.contentHash) })), canonicalEntities: value.canonicalEntities as IntakeEntity[],
    receipt: value.receipt as IntakeReceipt | null,
    ...(kind === 'customer_po' && typeof value.deliveryPromiseRequiresConfirmation === 'boolean'
      ? { deliveryPromiseRequiresConfirmation: value.deliveryPromiseRequiresConfirmation } : {}),
    reconciliation: kind !== 'customer_po' ? value.reconciliation as IntakePreview['reconciliation'] : {
      unmatchedLineIds: objects(value.unmatchedLines).map(line => String(line.lineId)),
      blockingReasons: value.reason ? [String(value.reason)] : [], details: object(value.reconciliation),
    },
  };
}
export interface IntakeLineDraft {
  lineId: string; productId: string; requestedText: string; quantity: string; uom: string;
  unitPrice: string; promisedDate: string; purchaseOrderId: string; sourceLineId: string;
}
export interface IntakeDraft {
  partyId: string; sourceReference: string; executionAssessment: string;
  facts: Record<string, string>; lines: IntakeLineDraft[];
}
export function emptyIntakeLine(id: string): IntakeLineDraft {
  return { lineId: id, productId: '', requestedText: '', quantity: '', uom: '', unitPrice: '', promisedDate: '', purchaseOrderId: '', sourceLineId: '' };
}
export function emptyIntakeDraft(): IntakeDraft {
  return { partyId: '', sourceReference: '', executionAssessment: '', facts: {}, lines: [emptyIntakeLine('line-1')] };
}
export function draftFromPreview(input: SourceObject, restoreManualQuoteReferences = false): IntakeDraft {
  const facts: Record<string, string> = {};
  for (const [key, value] of Object.entries({ ...input, ...object(input.sourceFacts), ...object(input.assertions) })) {
    if (key !== 'documentaryQuoteReferences' && (typeof value === 'string' || typeof value === 'number')) facts[key] = String(value);
  }
  if (Array.isArray(input.documentNumbers)) facts.documentNumbers = input.documentNumbers.map(textValue).join('\n');
  if (restoreManualQuoteReferences && Array.isArray(input.documentaryQuoteReferences)) facts.documentaryQuoteReferences = input.documentaryQuoteReferences.map(textValue).join(', ');
  return { partyId: textValue(input.customerCompanyId ?? input.supplierCompanyId), sourceReference: textValue(input.sourceReference), executionAssessment: textValue(input.executionAssessment), facts,
    lines: objects(input.lines).map(line => ({ ...emptyIntakeLine(textValue(line.lineId)), ...Object.fromEntries(['productId', 'requestedText', 'quantity', 'uom', 'unitPrice', 'promisedDate', 'purchaseOrderId', 'sourceLineId'].map(key => [key, textValue(line[key])])) })) };
}
function decimal(value: string): string | null {
  if (!value.trim()) return null;
  const source = value.trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(source)) throw new Error('invalidNumber');
  return source;
}
export function buildIntakeInput(kind: IntakeKind, draft: IntakeDraft, files: OriginalFile[]): SourceObject {
  if ((!draft.partyId && kind !== 'customer_po') || !draft.sourceReference.trim() || !draft.executionAssessment) throw new Error('required');
  if (!files.length || files.length > 10) throw new Error('filesLimit');
  const facts = draft.facts;
  const sourceFacts: SourceObject = {};
  for (const key of ['customerParty', 'supplierParty', 'declaredGoodsTotal', 'declaredTotal', 'taxAmount', 'taxRate', 'paymentAssessment', 'deliveryAssessment']) {
    if (facts[key]?.trim()) sourceFacts[key] = ['declaredGoodsTotal', 'declaredTotal', 'taxAmount', 'taxRate'].includes(key) ? decimal(facts[key]!) : facts[key];
  }
  if (kind === 'customer_po') {
    const result = buildCustomerPoImportPayload({
      customerCompanyId: draft.partyId, customerParty: facts.customerParty, customerTaxId: facts.customerTaxId, sourceReference: draft.sourceReference,
      sourceIssuedAt: facts.sourceIssuedAt ?? '', executionAssessment: draft.executionAssessment as 'not_executed' | 'executed' | 'unknown',
      currencyCode: facts.currencyCode ?? '', paymentTerms: facts.paymentTerms ?? '', incoterm: facts.incoterm ?? '', lines: draft.lines,
    });
    if (!result.ok) throw new Error(result.issue === 'lines' ? 'invalidNumber' : 'required');
    const populated = draft.lines.filter(line => line.requestedText.trim());
    return { ...result.value, sourceReference: draft.sourceReference, currencyCode: facts.currencyCode, paymentTerms: facts.paymentTerms, incoterm: facts.incoterm,
      ...(draft.executionAssessment === 'not_executed' && facts.promisedDate ? { promisedDate: facts.promisedDate } : {}),
      ...(facts.documentaryQuoteReferences?.trim() ? { documentaryQuoteReferences: facts.documentaryQuoteReferences.trim().split(/[\s,;]+/) } : {}),
      lines: result.value.lines.map((line, index) => ({ ...line, lineId: populated[index]!.lineId, productId: line.productId || null, requestedText: populated[index]!.requestedText, uom: populated[index]!.uom })),
      ...(Object.keys(sourceFacts).length ? { sourceFacts } : {}), files };
  }
  const input: SourceObject = { supplierCompanyId: draft.partyId, sourceReference: draft.sourceReference, executionAssessment: draft.executionAssessment, files };
  for (const key of ['sourceIssuedAt', 'currencyCode', 'paymentTerms', 'incoterm', ...(kind === 'supplier_po' ? ['promisedDate'] : ['etaDate', 'trackingRef', 'containerNo', 'billOfLadingNo'])]) {
    if (facts[key]?.trim()) input[key] = facts[key];
  }
  if (facts.declaredTotal?.trim()) input.declaredTotal = decimal(facts.declaredTotal);
  delete sourceFacts.declaredTotal;
  if (Object.keys(sourceFacts).length) input.assertions = sourceFacts;
  if (kind === 'inbound_shipment' && facts.documentNumbers?.trim()) input.documentNumbers = facts.documentNumbers.split('\n').filter(number => number.trim());
  input.lines = draft.lines.map(line => {
    if (!line.requestedText.trim()) throw new Error('required');
    const result = { lineId: line.lineId, productId: line.productId || null, requestedText: line.requestedText,
      quantity: decimal(line.quantity), unitPrice: decimal(line.unitPrice), uom: line.uom || null };
    if (kind === 'inbound_shipment') {
      if (!line.purchaseOrderId || !line.sourceLineId) throw new Error('selectParent');
      return { ...result, purchaseOrderId: line.purchaseOrderId, sourceLineId: line.sourceLineId };
    }
    return { ...result, ...(line.promisedDate ? { promisedDate: line.promisedDate } : {}) };
  });
  return input;
}

/** Persist review identifiers, file descriptors and recovery flags. Source facts stay on the server. */
export interface IntakeRecovery {
  previewId: string; operationKey: string; files: OriginalFile[]; applyStarted: boolean;
  rejection?: { status: number; code: string };
  manualQuoteReferences?: true;
}
export function intakeStorageKey(actor: IntakeActor, kind: IntakeKind) {
  return `external-intake:v1:${actor.tenantId}:${actor.id}:${kind}`;
}
export function readRecovery(storage: Pick<Storage, 'getItem'>, key: string): IntakeRecovery | null {
  const raw = storage.getItem(key);
  if (!raw) return null;
  const value = JSON.parse(raw) as IntakeRecovery;
  if (!value.previewId || !value.operationKey || !Array.isArray(value.files) || typeof value.applyStarted !== 'boolean') throw new Error('storage');
  return value;
}
export function saveRecovery(storage: Pick<Storage, 'setItem' | 'getItem'>, key: string, pointer: IntakeRecovery) {
  const existing = readRecovery(storage, key);
  if (existing?.applyStarted && (existing.previewId !== pointer.previewId || existing.operationKey !== pointer.operationKey || !pointer.applyStarted)) throw new Error('pending');
  const serialized = JSON.stringify(pointer);
  storage.setItem(key, serialized);
  if (storage.getItem(key) !== serialized) throw new Error('storage');
}
/** An authorized terminal-expiry lookup or classified refusal + lookup may unlock review. */
export function isDefinitiveReviewRefusal(status: number, code: string) {
  return status === 409 && ['SUPPLIER_PO_PREVIEW_STALE', 'INBOUND_PREVIEW_STALE', 'CUSTOMER_PO_IMPORT_PREVIEW_STALE'].includes(code);
}
export function releaseRejectedReview(storage: Pick<Storage, 'getItem' | 'setItem'>, key: string, saved: IntakeRecovery, preview: IntakePreview): IntakeRecovery {
  const expiresAt = Date.parse(preview.expiresAt);
  const terminalExpiry = preview.status === 'expired' && Number.isFinite(expiresAt) && expiresAt <= Date.now();
  const refusedReview = preview.status === 'previewed' && !!saved.rejection && isDefinitiveReviewRefusal(saved.rejection.status, saved.rejection.code);
  if (preview.id !== saved.previewId || preview.canonicalEntities.length || preview.receipt || (!terminalExpiry && !refusedReview)) return saved;
  const current = readRecovery(storage, key);
  if (JSON.stringify(current) !== JSON.stringify(saved)) throw new Error('pending');
  const released = { ...saved, applyStarted: false };
  const serialized = JSON.stringify(released);
  storage.setItem(key, serialized);
  if (storage.getItem(key) !== serialized) throw new Error('storage');
  return released;
}
export async function describeOriginals(files: File[], ids?: string[]): Promise<OriginalFile[]> {
  if (!files.length || files.length > 10 || files.some(f => !f.size || f.size > 25 * 1024 * 1024) || files.reduce((n, f) => n + f.size, 0) > 50 * 1024 * 1024) throw new Error('filesLimit');
  return Promise.all(files.map(async (file, i) => ({
    fileId: ids?.[i] ?? `file-${i + 1}`, fileName: file.name, mimeType: file.type, fileSize: file.size,
    contentHash: Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())), byte => byte.toString(16).padStart(2, '0')).join(''),
  })));
}
export function matchOriginals(expected: OriginalFile[], actual: OriginalFile[]): number[] | null {
  if (expected.length !== actual.length) return null;
  const used = new Set<number>();
  const indices = expected.map(file => {
    const index = actual.findIndex((candidate, i) => !used.has(i) && candidate.fileName === file.fileName && candidate.mimeType === file.mimeType && candidate.fileSize === file.fileSize && candidate.contentHash === file.contentHash);
    used.add(index); return index;
  });
  return indices.includes(-1) ? null : indices;
}
export function canApplyIntake(actor: IntakeActor | null, kind: IntakeKind, preview: IntakePreview | null, acknowledged: string[], now = Date.now()) {
  return !!preview && hasIntakePermission(actor, intakeRoutes[kind].read) && hasIntakePermission(actor, intakeRoutes[kind].write)
    && preview.status !== 'applied' && preview.status !== 'expired'
    && (preview.status === 'applying' || Date.parse(preview.expiresAt) > now)
    && !preview.reconciliation.blockingReasons.length
    && preview.reconciliation.unmatchedLineIds.every(id => acknowledged.includes(id));
}
export function entityHref(entity: IntakeEntity) {
  const base = { sales_order: 'sales-orders', purchase_order: 'purchase-orders', shipment: 'shipments' }[entity.entityType];
  return `/app/${base}/${encodeURIComponent(entity.entityId)}`;
}
export function isExternalHistory(entity: { origin?: string; status?: string }) {
  return entity.origin === 'external_history' || entity.status === 'historical_executed';
}
