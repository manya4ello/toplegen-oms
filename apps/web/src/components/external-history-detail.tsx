import Link from 'next/link';
import type { Locale } from '@/lib/i18n';
import { intakeCopy } from '@/lib/external-intake-copy';
import { object, type SourceObject } from '@/lib/external-intake';
import { SourceFactsView } from './external-intake-view';
import { EntityAttachments } from './entity-attachments';
import { ExternalHistoryOriginals } from './external-history-originals';

export function ExternalSourceEvidence({ kind, id, number, source, locale }: {
  kind: 'sales_order' | 'purchase_order' | 'shipment'; id: string; number: string;
  source: SourceObject; locale: Locale;
}) {
  const c = intakeCopy(locale);
  const input = object(source.input ?? source.source ?? source);
  return <section className="min-w-0 space-y-4 rounded-input border border-border-1 bg-surface p-4 text-text-1">
    <h2 className="font-semibold">{c('facts')}</h2>
    {Object.keys(input).length ? <SourceFactsView input={input} locale={locale} /> : <p>{c('noFacts')}</p>}
    {typeof source.createdByPreviewId === 'string' && <ExternalHistoryOriginals kind={kind === 'purchase_order' ? 'supplier_po' : kind === 'shipment' ? 'inbound_shipment' : 'customer_po'} previewId={source.createdByPreviewId} descriptors={source.files ?? input.files} />}
    <EntityAttachments entityType={kind} entityId={id} entityLabel={number} readOnly title={c('originals')} />
  </section>;
}

/** Render before any operational/fiscal fetches or controls on native details. */
export function ExternalHistoryDetail({ kind, id, number, source, locale, parent }: {
  kind: 'sales_order' | 'purchase_order' | 'shipment'; id: string; number: string;
  source: SourceObject; locale: Locale; parent?: { id: string; poNo: string } | null;
}) {
  const c = intakeCopy(locale);
  const list = { sales_order: 'sales-orders', purchase_order: 'purchase-orders', shipment: 'shipments' }[kind];
  return <main dir={locale === 'he' ? 'rtl' : 'ltr'} className="min-w-0 bg-canvas p-3 text-text-1 sm:p-6" data-testid="historical-detail">
    <div className="mx-auto max-w-6xl space-y-4">
      <Link className="text-sm text-accent underline" href={`/app/${list}`}>{c('back')}</Link>
      <h1 className="break-words text-xl font-semibold">{number}</h1><p className="font-medium">{c('archive')}</p><p className="max-w-prose text-sm text-text-2">{c('evidenceOnly')}</p>
      {parent ? <p>{c('parent')}: <Link className="text-accent underline" href={`/app/purchase-orders/${encodeURIComponent(parent.id)}`}>{parent.poNo}</Link></p> : <p className="text-sm">{c('noSourcing')}</p>}
      <ExternalSourceEvidence kind={kind} id={id} number={number} source={source} locale={locale} />
    </div>
  </main>;
}
