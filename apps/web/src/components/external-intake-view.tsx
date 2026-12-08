import Link from 'next/link';
import type { Locale } from '@/lib/i18n';
import { intakeCopy } from '@/lib/external-intake-copy';
import { entityHref, object, objects, textValue, type IntakeKind, type IntakePreview, type IntakeReceipt, type SourceObject } from '@/lib/external-intake';

const assessmentValues: Record<string, readonly string[]> = {
  executionAssessment: ['not_executed', 'executed', 'unknown', 'issued', 'historical', 'active'],
  paymentAssessment: ['paid', 'unpaid', 'partial', 'unknown'],
  deliveryAssessment: ['delivered', 'not_delivered', 'partial', 'unknown'],
};
function sourceValue(value: unknown, field: string, c: (key: string) => string): string {
  if (value === null || value === undefined || value === '') return c('unknown');
  const text = String(value);
  return Object.prototype.hasOwnProperty.call(assessmentValues, field) && assessmentValues[field]!.includes(text) ? c(text) : text;
}
function differenceValue(value: unknown, field: string, c: (key: string) => string): string {
  if (Array.isArray(value)) return value.map(item => differenceValue(item, field, c)).join('; ');
  if (value && typeof value === 'object') return Object.entries(object(value)).filter(([key]) => !/id|hash/i.test(key)).map(([key, item]) => `${c(key)}: ${differenceValue(item, key, c)}`).join(', ') || c('unknown');
  return sourceValue(value, field, c);
}

export function SourceFactsView({ input, locale, mappings = {}, deliveryPromiseRequiresConfirmation }: {
  input: SourceObject;
  locale: Locale;
  mappings?: Record<string, { parent: string; line: string }>;
  deliveryPromiseRequiresConfirmation?: boolean;
}) {
  const c = intakeCopy(locale);
  const facts = { ...input, ...object(input.sourceFacts), ...object(input.assertions) };
  const unconfirmed = input.executionAssessment === 'not_executed' && deliveryPromiseRequiresConfirmation === true;
  const keys = ['sourceReference', 'sourceIssuedAt', 'executionAssessment', 'currencyCode', 'paymentTerms', 'incoterm', 'promisedDate', 'etaDate', 'trackingRef', 'containerNo', 'billOfLadingNo', 'customerParty', 'customerTaxId', 'supplierParty', 'declaredGoodsTotal', 'declaredTotal', 'taxAmount', 'taxRate', 'paymentAssessment', 'deliveryAssessment'];
  const lines = objects(input.lines);
  const hasParents = lines.some(line => line.purchaseOrderId);
  const hasDates = lines.some(line => line.promisedDate !== undefined);
  return <div className="min-w-0 space-y-3" data-testid="source-facts">
    <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
      {keys.filter(key => key in facts || (key === 'promisedDate' && unconfirmed)).map(key => (
        <div key={key} className="min-w-0">
          <dt className="text-text-2">{c(key)}</dt>
          <dd className="break-words font-medium">{key === 'promisedDate' && unconfirmed ? c('deliveryPromiseUnconfirmed') : sourceValue(facts[key], key, c)}</dd>
        </div>
      ))}
    </dl>
    {Array.isArray(input.documentaryQuoteReferences) && <p className="text-sm">{c('documentaryQuoteReferences')} · {input.documentaryQuoteReferences.map(textValue).join(', ')}</p>}
    {Array.isArray(input.documentNumbers) && <div><p className="text-sm text-text-2">{c('documentNumbers')}</p><ul>{input.documentNumbers.map((number, index) => <li className="break-words" key={index}>{textValue(number)}</li>)}</ul></div>}
    <div className="overflow-x-auto rounded-input border border-border-1">
      <table className="w-full text-start text-sm"><caption className="p-2 text-start font-medium">{c('lines')}</caption><thead className="bg-surface-2"><tr>{['requestedText', 'quantity', 'uom', 'unitPrice', 'product', ...(hasDates ? ['promisedDate'] : []), ...(hasParents ? ['parent', 'sourceLine'] : [])].map(key => <th className="p-2 text-start" key={key}>{c(key)}</th>)}</tr></thead>
        <tbody>{lines.map((line, index) => <tr key={index} className="border-t border-border-1"><td className="min-w-36 max-w-sm break-words p-2">{textValue(line.requestedText)}</td>{['quantity', 'uom', 'unitPrice'].map(key => <td key={key} className="p-2 tabular-nums">{textValue(line[key]) || c('unknown')}</td>)}<td className="p-2">{line.productId ? <Link className="text-accent underline" href={`/app/products/${encodeURIComponent(String(line.productId))}`}>{c('product')}</Link> : c('unmatched')}</td>{hasDates && <td className="p-2">{textValue(line.promisedDate) || c('unknown')}</td>}{hasParents && <><td className="p-2"><Link className="text-accent underline" href={`/app/purchase-orders/${encodeURIComponent(String(line.purchaseOrderId))}`}>{mappings[String(line.lineId)]?.parent || c('parent')}</Link></td><td className="p-2">{mappings[String(line.lineId)]?.line || c('unknown')}</td></>}</tr>)}</tbody>
      </table>
    </div>
  </div>;
}

export function ReconciliationView({ preview, kind, locale }: { preview: IntakePreview; kind: IntakeKind; locale: Locale }) {
  const c = intakeCopy(locale);
  const details = preview.reconciliation.details;
  const candidates = Array.isArray(details.candidates) ? objects(details.candidates) : details.canonical ? [object(details.canonical)] : [];
  const related = [...objects(details.relatedEvidence), ...objects(details.related), ...objects(details.relatedTrades)];
  return <section className="space-y-3" data-testid="reconciliation">
    {!!preview.reconciliation.blockingReasons.length && <div role="alert" className="rounded-input border border-border-2 p-3"><p className="font-medium">{c('conflict')}</p><ul>{preview.reconciliation.blockingReasons.map(reason => <li key={reason}>{c(reason) === reason ? c('conflict') : c(reason)}</li>)}</ul></div>}
    {candidates.map((candidate, index) => <div key={index} className="space-y-2 border-b border-border-1 pb-2">
      <p>{c('found')}: {kind !== 'inbound_shipment' && candidate.id ? <Link className="text-accent underline" href={entityHref({ entityType: kind === 'customer_po' ? 'sales_order' : 'purchase_order', entityId: String(candidate.id), slot: '' })}>{textValue(candidate.orderNo ?? candidate.poNo ?? candidate.sourceReference)}</Link> : textValue(preview.input.sourceReference)}</p>
      {objects(candidate.differences).map((difference, i) => <p className="break-words text-sm" key={i}>{c(textValue(difference.field).split('.').pop() ?? '')}: {c('existing')} — {differenceValue(difference.existing, textValue(difference.field).split('.').pop() ?? '', c)}; {c('incoming')} — {differenceValue(difference.incoming, textValue(difference.field).split('.').pop() ?? '', c)}</p>)}
      {kind === 'customer_po' && Array.isArray(details.mismatches) && <ul className="text-sm">{details.mismatches.map((field, i) => <li key={i}>{c(textValue(field))}: {c('conflict')}</li>)}</ul>}
    </div>)}
    {!!related.length && <div><h3 className="font-medium">{c('related')}</h3><ul>{related.map((record, i) => {
      const base = record.recordNo ? 'trade-records' : record.shipmentNo ? 'shipments' : record.poNo ? 'purchase-orders' : null;
      const name = textValue(record.recordNo ?? record.shipmentNo ?? record.poNo);
      return <li className="break-words" key={i}>{base && record.id ? <Link className="text-accent underline" href={`/app/${base}/${encodeURIComponent(String(record.id))}`}>{name}</Link> : name} — {textValue(record.saleReference ?? record.sourceReference ?? record.purchaseReference)}</li>;
    })}</ul></div>}
    {!!objects(details.parents).length && <ul>{objects(details.parents).map(parent => <li key={String(parent.id)}>{c('parent')}: <Link className="text-accent underline" href={`/app/purchase-orders/${encodeURIComponent(String(parent.id))}`}>{textValue(parent.poNo)}</Link></li>)}</ul>}
  </section>;
}

export function IntakeReceiptView({ receipt, locale, input }: { receipt: IntakeReceipt; locale: Locale; input?: SourceObject }) {
  const c = intakeCopy(locale);
  const parents = objects(receipt.reconciliation.details.parents);
  return <section className="space-y-4" data-testid="intake-receipt">
    <h2 tabIndex={-1} className="text-lg font-semibold">{c('ready')}</h2>
    <dl className="flex flex-wrap gap-5">{(['created', 'found', 'unmatched', 'skipped'] as const).map(key => <div key={key}><dt>{c(key)}</dt><dd className="font-semibold tabular-nums" data-testid={`count-${key}`}>{receipt.counts[key]}</dd></div>)}</dl>
    <ul className="space-y-2">{receipt.canonicalEntities.map(entity => <li key={entity.slot} className="break-words"><Link className="text-accent underline" data-testid="canonical-link" href={entityHref(entity)}>{entity.externalReference || c(receipt.kind)}</Link>{entity.parentPurchaseOrderId && <> · {c('parent')}: <Link className="text-accent underline" href={`/app/purchase-orders/${encodeURIComponent(entity.parentPurchaseOrderId)}`}>{textValue(parents.find(parent => parent.id === entity.parentPurchaseOrderId)?.poNo) || c('parent')}</Link></>}</li>)}</ul>
    <ul className="space-y-1 text-sm">{receipt.entries.map((entry, i) => <li key={i}>{c(entry.outcome)}{entry.sourceReference ? ` · ${entry.sourceReference}` : ''}{entry.lineId ? ` · ${textValue(objects(input?.lines).find(line => line.lineId === entry.lineId)?.requestedText) || c('unmatched')}` : ''}{entry.reason ? ` · ${entry.outcome === 'unmatched' ? c('unmatchedReason') : c(entry.reason)}` : ''}</li>)}</ul>
    <h3 className="font-medium">{c('originals')}</h3>
    <ul className="space-y-2">{receipt.files.map(file => <li className="break-words" key={file.fileId}><a className="text-accent underline" data-testid="original-download" href={`/api/proxy/attachments/${encodeURIComponent(file.attachmentId)}/download`} download={file.fileName}>{file.fileName}</a> <span className="text-sm text-text-2">({file.fileSize} B)</span></li>)}</ul>
    <p className="max-w-prose text-sm text-text-2">{c('evidenceOnly')}</p>
  </section>;
}
