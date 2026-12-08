import { intakeCopy } from '@/lib/external-intake-copy';
import { renderToStaticMarkup } from 'react-dom/server';
import { IntakeReceiptView, SourceFactsView, ReconciliationView } from './external-intake-view';
import type { IntakeReceipt, IntakePreview } from '@/lib/external-intake';

describe('external intake source and durable receipt presentation', () => {
  it('shows every native leg, real parent and distinct original download', () => {
    const receipt: IntakeReceipt = {
      previewId: 'preview', previewHash: 'hash', kind: 'inbound_shipment', appliedAt: '2026-10-08',
      canonicalEntities: [
        { slot: 'one', entityType: 'shipment', entityId: 'shipment-one', parentPurchaseOrderId: 'parent-one', externalReference: 'IN-17' },
        { slot: 'two', entityType: 'shipment', entityId: 'shipment-two', parentPurchaseOrderId: 'parent-two', externalReference: 'IN-17' },
      ], links: [], entries: [{ outcome: 'unmatched', lineId: 'line-one', reason: 'Unknown product' }],
      counts: { created: 2, found: 0, unmatched: 1, skipped: 0 },
      reconciliation: { unmatchedLineIds: ['line-one'], blockingReasons: [], details: { parents: [{ id: 'parent-one', poNo: 'PO-A' }, { id: 'parent-two', poNo: 'PO-B' }] } },
      files: ['invoice-a', 'invoice-b'].map(id => ({ fileId: id, attachmentId: id, fileName: `${id}.txt`, mimeType: 'text/plain', fileSize: 10, contentHash: 'a'.repeat(64), provenanceHash: 'b'.repeat(64) })),
    };
    const html = renderToStaticMarkup(<IntakeReceiptView receipt={receipt} locale="en" input={{ lines: [{ lineId: 'line-one', requestedText: 'Named unknown insert' }] }} />);
    for (const href of ['/app/shipments/shipment-one', '/app/shipments/shipment-two', '/app/purchase-orders/parent-one', '/app/purchase-orders/parent-two', '/api/proxy/attachments/invoice-a/download', '/api/proxy/attachments/invoice-b/download']) expect(html).toContain(`href="${href}"`);
    expect(html).toContain('PO-A'); expect(html).toContain('PO-B'); expect(html).toContain('Named unknown insert');
    expect(html).toContain('data-testid="count-created">2');
  });
  it.each(['en', 'ru', 'he'] as const)('keeps absent source money unknown in %s and shows both literal invoice numbers', locale => {
    const html = renderToStaticMarkup(<SourceFactsView locale={locale} input={{ sourceReference: 'Historical IN', documentNumbers: ['Invoice A', 'Invoice B'], lines: [{ requestedText: 'Unknown historical SKU', quantity: null, unitPrice: null, uom: null, productId: null }] }} />);
    expect(html).toContain('Invoice A'); expect(html).toContain('Invoice B'); expect(html).toContain('Unknown historical SKU');
    expect(html).not.toContain('>0<'); expect(html).not.toContain('href="/app/products/'); expect(html).not.toContain('USD');
  });

  it.each(['en', 'ru', 'he'] as const)('shows the promise state in active customer PO source reviews in %s', locale => {
    const marker = { en: 'Delivery date not confirmed', ru: 'Срок поставки не подтверждён', he: 'מועד האספקה טרם אושר' }[locale];
    const missing = renderToStaticMarkup(<SourceFactsView locale={locale} input={{ executionAssessment: 'not_executed' }} deliveryPromiseRequiresConfirmation />);
    expect(missing).toContain(marker);

    const confirmed = renderToStaticMarkup(<SourceFactsView locale={locale} input={{ executionAssessment: 'not_executed', promisedDate: '2026-12-08' }} deliveryPromiseRequiresConfirmation={false} />);
    expect(confirmed).toContain('2026-12-08');
    expect(confirmed).not.toContain(marker);

    const historical = renderToStaticMarkup(<SourceFactsView locale={locale} input={{ executionAssessment: 'executed', promisedDate: '2025-01-04' }} deliveryPromiseRequiresConfirmation />);
    expect(historical).toContain('2025-01-04');
    expect(historical).not.toContain(marker);
  });

  it.each(['en', 'ru', 'he'] as const)('U7 M2 preserves dictionary-colliding literal source values in %s', locale => {
    const html = renderToStaticMarkup(<SourceFactsView locale={locale} input={{ sourceReference: 'paid', customerParty: 'active', paymentTerms: 'constructor', declaredTotal: 0, taxAmount: null, lines: [] }} />);
    const values = [...html.matchAll(/<dd[^>]*>(.*?)<\/dd>/g)].map(match => match[1]);
    for (const value of ['paid', 'active', 'constructor', '0']) expect(values).toContain(value);
    expect(values).toContain({ en: 'Not stated / unknown', ru: 'Не указано / неизвестно', he: 'לא צוין / לא ידוע' }[locale]);
  });
  it.each(['en', 'ru', 'he'] as const)('U7 M2 preserves literal reconciliation differences in %s', locale => {
    const preview: IntakePreview = { id: 'preview', previewHash: 'hash', expiresAt: '2099-01-01', status: 'previewed', input: {}, files: [], canonicalEntities: [], receipt: null,
      reconciliation: { unmatchedLineIds: [], blockingReasons: [], details: { candidates: [{ id: 'po', poNo: 'PO-1', differences: [{ field: 'paymentTerms', existing: 'paid', incoming: 'active' }, { field: 'supplierParty', existing: 'constructor', incoming: null }, { field: 'declaredTotal', existing: 0, incoming: 0 }] }] } } };
    const html = renderToStaticMarkup(<ReconciliationView preview={preview} kind="supplier_po" locale={locale} />);
    expect(html).toContain('— paid;'); expect(html).toContain('— active</p>'); expect(html).toContain('— constructor;'); expect(html).toContain('— 0;');
    expect(html).toContain({ en: 'Not stated / unknown', ru: 'Не указано / неизвестно', he: 'לא צוין / לא ידוע' }[locale]);
  });
  it.each(['en', 'ru', 'he'] as const)('U7 M2 still translates explicit payment assessment in %s', locale => {
    const html = renderToStaticMarkup(<SourceFactsView locale={locale} input={{ paymentAssessment: 'paid', lines: [] }} />);
    expect(html).toContain({ en: 'Paid', ru: 'Оплачено', he: 'שולם' }[locale]);
  });
});


it('keeps inherited dictionary names literal in every locale', () => {
  for (const locale of ['en', 'ru', 'he'] as const) for (const key of ['constructor', '__proto__', 'toString']) expect(intakeCopy(locale)(key)).toBe(key);
});
