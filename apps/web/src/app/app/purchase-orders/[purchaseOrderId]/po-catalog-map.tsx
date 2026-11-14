'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { Locale } from '@/lib/i18n';
import type { PurchaseOrderWorkspace } from '@/lib/domain';

const copy = {
  heading: ['Map unmatched PO lines', 'Сопоставить строки заказа с каталогом', 'שיוך שורות ההזמנה לקטלוג'],
  explanation: ['A catalog product is required before active inbound stock can be reserved. The original PO remains unchanged.', 'Для складской приёмки нужен товар каталога. Исходный заказ останется без изменений.', 'נדרש מוצר קטלוגי לפני קליטת מלאי. הזמנת המקור לא תשתנה.'],
  unavailable: ['Mapping is available only on supplier-confirmed active imported POs, before this line is received.', 'Сопоставление доступно только для подтверждённого действующего импортированного заказа до приёмки этой строки.', 'שיוך זמין רק להזמנה מיובאת ופעילה שאושרה על ידי הספק, לפני קליטת השורה.'],
  readOnly: ['Ask a purchase-order writer to map this line.', 'Попросите сотрудника с правом записи заказа сопоставить эту строку.', 'יש לבקש מבעל הרשאת כתיבה להזמנת רכש לשייך את השורה.'],
  search: ['Find an active catalog product', 'Найти активный товар каталога', 'חיפוש מוצר קטלוגי פעיל'],
  product: ['Catalog product', 'Товар каталога', 'מוצר קטלוגי'],
  reason: ['Reason for mapping', 'Причина сопоставления', 'סיבת השיוך'],
  map: ['Map product', 'Сопоставить товар', 'שיוך מוצר'],
  saving: ['Saving mapping…', 'Сохранение сопоставления…', 'שמירת השיוך…'],
  noProduct: ['No active product with this unit is available. Create one in the catalog if authorized, or ask a catalog manager; then return and search again.', 'Нет активного товара с этой единицей измерения. Создайте его в каталоге, если есть право, или обратитесь к ответственному за каталог; затем вернитесь и повторите поиск.', 'אין מוצר פעיל ביחידת המידה הזו. אם יש הרשאה, יש ליצור אותו בקטלוג; אחרת לפנות לאחראי הקטלוג ולחזור לחיפוש.'],
  refineSearch: ['No matching product is shown in this page of results. Refine the search by product name or code.', 'В показанной части каталога подходящего товара нет. Уточните поиск по названию или коду.', 'לא מוצג מוצר מתאים בחלק זה של הקטלוג. יש למקד את החיפוש לפי שם או קוד.'],
  openCatalog: ['Open product catalog', 'Открыть каталог товаров', 'פתיחת קטלוג המוצרים'],
  error: ['Mapping could not be confirmed. Check the PO state before retrying.', 'Не удалось подтвердить сопоставление. Проверьте состояние заказа перед повтором.', 'לא ניתן לאשר את השיוך. יש לבדוק את מצב ההזמנה לפני ניסיון חוזר.'],
  stale: ['The PO changed. Reload it and review the line again.', 'Заказ изменился. Обновите его и проверьте строку повторно.', 'ההזמנה השתנתה. יש לרענן ולבדוק שוב את השורה.'],
} as const;

type Line = PurchaseOrderWorkspace['lines'][number];
type Product = { id: string; internalCode: string; defaultName: string; baseUom: string; isActive: boolean };
type ProductPage = { items: Product[]; total: number; limit: number; offset: number };

export function selectCatalogProducts(page: ProductPage, uom: string) {
  const products = page.items.filter(product =>
    product.isActive && product.baseUom.trim().toLowerCase() === uom.trim().toLowerCase());
  const exhaustive = Number.isSafeInteger(page.total) && Number.isSafeInteger(page.limit) &&
    Number.isSafeInteger(page.offset) && page.limit > 0 && page.offset >= 0 &&
    page.total <= page.offset + page.items.length;
  return { products, exhaustive };
}

export function PoCatalogMap({ purchaseOrder, lines, canWrite, canCreateProduct, locale }: {
  purchaseOrder: PurchaseOrderWorkspace['purchaseOrder'];
  lines: Line[];
  canWrite: boolean;
  canCreateProduct: boolean;
  locale: Locale;
}) {
  const router = useRouter();
  const language = locale === 'ru' ? 1 : locale === 'he' ? 2 : 0;
  const c = (key: keyof typeof copy) => copy[key][language];
  const unmatched = lines.filter(line => !line.productId);
  const eligible = purchaseOrder.origin === 'external_document' && !!purchaseOrder.supplierConfirmedAt &&
    ['confirmed_by_supplier', 'in_transit', 'partially_received'].includes(purchaseOrder.status);
  const [activeLineId, setActiveLineId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [products, setProducts] = useState<Product[]>([]);
  const [productId, setProductId] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [searchLoaded, setSearchLoaded] = useState(false);
  const [searchExhaustive, setSearchExhaustive] = useState(false);
  const [error, setError] = useState('');
  const operation = useRef<{ fingerprint: string; key: string } | null>(null);
  const activeLine = unmatched.find(line => line.id === activeLineId);

  useEffect(() => {
    if (!activeLine || !canWrite) return;
    const controller = new AbortController();
    setProducts([]);
    setSearchLoaded(false);
    setSearchExhaustive(false);
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const response = await fetch(`/api/proxy/products?limit=50&q=${encodeURIComponent(query)}`, {
          cache: 'no-store', signal: controller.signal,
        });
        if (!response.ok) throw new Error('catalog');
        const data = await response.json() as ProductPage;
        const selection = selectCatalogProducts(data, activeLine.uom);
        setProducts(selection.products);
        setSearchExhaustive(selection.exhaustive);
        setSearchLoaded(true);
      } catch (failure) {
        if (!controller.signal.aborted) { setProducts([]); setSearchLoaded(false); setError(failure instanceof Error ? 'catalog' : 'error'); }
      } finally { if (!controller.signal.aborted) setLoading(false); }
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [activeLine, canWrite, query]);

  if (!unmatched.length) return null;
  async function submit() {
    if (!activeLine || !productId || !reason.trim() || busy) return;
    const body = { expectedRevision: purchaseOrder.revision, productId, reason: reason.trim() };
    const fingerprint = JSON.stringify({ lineId: activeLine.id, ...body });
    if (operation.current?.fingerprint !== fingerprint)
      operation.current = { fingerprint, key: crypto.randomUUID() };
    setBusy(true); setError('');
    try {
      const response = await fetch(`/api/proxy/purchase-orders/${purchaseOrder.id}/lines/${activeLine.id}/catalog-product`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': operation.current.key },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        setError(response.status === 409 ? 'stale' : 'error');
        return;
      }
      operation.current = null;
      setActiveLineId(null); setProductId(''); setReason('');
      router.refresh();
    } catch { setError('error'); }
    finally { setBusy(false); }
  }

  return <section className="rounded-lg border border-border-1 bg-surface p-4" aria-label={c('heading')}>
    <h2 className="text-base font-semibold text-text-1">{c('heading')}</h2>
    <p className="mt-1 max-w-prose text-sm text-text-2">{c('explanation')}</p>
    <div className="mt-3 divide-y divide-border-1">
      {unmatched.map(line => <div id={`map-line-${line.id}`} key={line.id} className="py-3 text-sm">
        <p className="font-medium text-text-1">{line.requestedText} · {line.quantity} {line.uom}</p>
        {!eligible || (line.receivedQty ?? 0) !== 0 ? <p className="mt-1 text-text-2">{c('unavailable')}</p>
          : !canWrite ? <p className="mt-1 text-text-2">{c('readOnly')}</p>
          : <button type="button" className="mt-1 rounded-input border border-border-2 bg-surface px-3 py-1.5 text-text-1 hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent" onClick={() => { setActiveLineId(line.id); setProductId(''); setError(''); }}>{c('map')}</button>}
        {activeLineId === line.id && eligible && canWrite && (line.receivedQty ?? 0) === 0 && <div className="mt-3 grid gap-3 sm:max-w-xl">
          <label className="grid gap-1 text-text-2">{c('search')}<input className="min-h-9 rounded-input border border-border-2 bg-surface px-2 text-text-1 focus-visible:outline-2 focus-visible:outline-accent" type="search" value={query} onChange={event => { setQuery(event.target.value); setProductId(''); }} /></label>
          <label className="grid gap-1 text-text-2">{c('product')}<select className="min-h-9 rounded-input border border-border-2 bg-surface px-2 text-text-1 focus-visible:outline-2 focus-visible:outline-accent" value={productId} onChange={event => setProductId(event.target.value)}><option value="">—</option>{products.map(product => <option key={product.id} value={product.id}>{product.internalCode} · {product.defaultName}</option>)}</select></label>
          {searchLoaded && !loading && products.length === 0 && <p className="text-text-2">{c(searchExhaustive ? 'noProduct' : 'refineSearch')} {searchExhaustive && canCreateProduct && <Link className="text-accent underline" href="/app/products">{c('openCatalog')}</Link>}</p>}
          <label className="grid gap-1 text-text-2">{c('reason')}<input className="min-h-9 rounded-input border border-border-2 bg-surface px-2 text-text-1 focus-visible:outline-2 focus-visible:outline-accent" value={reason} onChange={event => setReason(event.target.value)} maxLength={1000} /></label>
          {error && <p role="alert" className="text-text-1">{c(error === 'stale' ? 'stale' : 'error')}</p>}
          <button type="button" className="w-fit rounded-input bg-accent px-3 py-2 text-white hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50" disabled={busy || !productId || !reason.trim()} onClick={() => void submit()}>{busy ? c('saving') : c('map')}</button>
        </div>}
      </div>)}
    </div>
  </section>;
}
