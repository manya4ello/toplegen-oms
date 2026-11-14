import type { AuthUser } from '../auth/auth.types';
import type { ShipmentListItem } from './logistics.types';

type SourceView = ShipmentListItem['externalSource'];
type Facts = Record<string, unknown>;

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
export function externalInboundSourceView(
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
    'etaDate',
    'trackingRef',
    'containerNo',
    'billOfLadingNo',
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
        'purchaseOrderId',
        'sourceLineId',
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
  if (Array.isArray(input.documentNumbers))
    visible.documentNumbers = input.documentNumbers.filter(
      (value) => typeof value === 'string',
    );
  if (Array.isArray(input.files)) visible.files = input.files.map(descriptor);
  const projected: Facts = {
    ...facts(snapshot, ['createdByPreviewId', 'parentPurchaseOrderId']),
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

/** Full snapshot remains internal; callers project after retrieving cached rows. */
export function inboundSourceRecord(
  snapshot: unknown,
): ShipmentListItem['externalSource'] {
  if (!snapshot) return undefined;
  const value = object(snapshot);
  const input = object(value.input);
  return {
    reference: String(input.sourceReference ?? ''),
    issuedAt:
      typeof input.sourceIssuedAt === 'string' ? input.sourceIssuedAt : null,
    snapshot: value,
  };
}
