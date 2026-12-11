import type { AuthUser } from '../auth/auth.types';
import type { PurchaseOrderListItem, PurchaseOrderWorkspace } from './procurement.types';

type SourceView = PurchaseOrderListItem['externalSource'];
type Facts = Record<string, unknown>;

/** Used only for PO response objects, never the mixed procurement workspace. */
function clonePurchaseOrderFacts<T>(
  payload: T,
  actor?: AuthUser,
): T {
  const view = JSON.parse(JSON.stringify(payload)) as T;
  const rights = new Set<string>(actor?.permissions ?? []);
  const cost = rights.has('*') || rights.has('pricing.cost.read');
  const terms = rights.has('*') || rights.has('pricing.supplier_terms.read');
  // PO-specific cost names include native totals and legacy nested line facts.
  // Do not add them to the global pricing scrubber: sales totals have other meaning.
  const costFields = new Set([
    'unitCost', 'unitPrice', 'costPrice', 'lineTotal', 'totalAmount', 'declaredTotal',
    'currencyCode', 'amount', 'freightCost', 'customsCost', 'brokerFee', 'otherCost',
    'landedCost', 'landedCostPerUnit', 'nativeUnitCost', 'baseUnitCost', 'quotationUnitCost',
  ]);
  function scrub(value: unknown): void {
    if (Array.isArray(value)) { value.forEach(scrub); return; }
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (((!cost || !terms) && (key === 'tierPricingBasis' || key === 'priceSchedule')) || (!cost && costFields.has(key)) || (!terms && ['paymentTerms', 'incoterm'].includes(key))) {
        (value as Facts)[key] = null;
      } else scrub(child);
    }
  }
  scrub(view);
  return view;
}

/** Runtime cache items also contain native terms absent from the narrow type. */
export function purchaseOrderItemView<T extends PurchaseOrderListItem>(item: T, actor?: AuthUser): T {
  const view = clonePurchaseOrderFacts(item, actor);
  view.externalSource = externalPurchaseOrderSourceView(item.externalSource, actor);
  return view;
}

/** HTTP workspace projection only; native service callers retain full records. */
export function purchaseOrderWorkspaceView(workspace: PurchaseOrderWorkspace, actor?: AuthUser): PurchaseOrderWorkspace {
  const view = clonePurchaseOrderFacts(workspace, actor);
  // Preserve the established field-aware opaque-source boundary, including the
  // independent cost/terms matrix, own-key descriptors and wildcard semantics.
  view.purchaseOrder.externalSource = externalPurchaseOrderSourceView(workspace.purchaseOrder.externalSource, actor);
  return view;
}

function object(value: unknown): Facts {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Facts)
    : {};
}

// Restricted views carry only declared scalar facts, never arbitrary nested
// assertions or extension properties that could encode protected commercial data.
function facts(value: unknown, keys: readonly string[]): Facts {
  const source = object(value);
  return Object.fromEntries(
    keys
      .filter(
        (key) =>
          Object.prototype.hasOwnProperty.call(source, key) &&
          (source[key] === null ||
            ['string', 'number', 'boolean'].includes(typeof source[key])),
      )
      .map((key) => [key, source[key]]),
  );
}

function descriptor(value: unknown): Facts {
  const source = object(value);
  const result = facts(source, [
    'fileId',
    'fileName',
    'mimeType',
    'fileSize',
    'contentHash',
    'upstreamAttachmentId',
    'storageIdentity',
  ]);
  if (source.origin)
    result.origin = facts(source.origin, [
      'kind',
      'attachmentId',
      'manifestId',
      'threadId',
      'messageId',
      'provider',
      'connectorId',
      'providerMessageId',
      'providerAttachmentId',
      'providerPartPath',
      'rfcMessageId',
    ]);
  return result;
}

/** A response-only view: never replace the immutable source or the tenant cache. */
export function externalPurchaseOrderSourceView(
  source: SourceView,
  actor?: AuthUser,
): SourceView {
  if (!source) return source;
  const permissions = new Set<string>(actor?.permissions ?? []);
  const cost = permissions.has('*') || permissions.has('pricing.cost.read');
  const terms =
    permissions.has('*') || permissions.has('pricing.supplier_terms.read');
  if (cost && terms) return JSON.parse(JSON.stringify(source)) as SourceView;

  const snapshot = object(source.snapshot);
  const input = object(snapshot.input);
  const visible = facts(input, [
    'supplierCompanyId',
    'sourceReference',
    'normalizedReference',
    'sourceIssuedAt',
    'executionAssessment',
    'promisedDate',
    'currencyCode',
    'declaredTotal',
    'paymentTerms',
    'incoterm',
  ]);
  for (const key of ['currencyCode', 'declaredTotal'])
    if (!cost && key in visible) visible[key] = null;
  for (const key of ['paymentTerms', 'incoterm'])
    if (!terms && key in visible) visible[key] = null;
  if (Array.isArray(input.lines))
    visible.lines = input.lines.map((value) => {
      const line = facts(value, [
        'lineId',
        'productId',
        'requestedText',
        'quantity',
        'uom',
        'unitPrice',
        'promisedDate',
      ]);
      if (!cost && 'unitPrice' in line) line.unitPrice = null;
      return line;
    });
  if (Array.isArray(input.files)) visible.files = input.files.map(descriptor);
  const projected: Facts = {
    ...facts(snapshot, ['createdByPreviewId']),
    input: visible,
  };
  if (Array.isArray(snapshot.files))
    projected.files = snapshot.files.map(descriptor);
  // Opaque assertions require both commercial permissions. Inspecting their key
  // names cannot establish that nested/free-form values contain no price/terms.
  return {
    reference: source.reference,
    issuedAt: source.issuedAt,
    snapshot: projected,
  };
}
