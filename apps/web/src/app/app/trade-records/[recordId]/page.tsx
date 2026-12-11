import { TradeContractPanel } from '../direct-trade-contract';
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ApiError } from "@/lib/api";
import { DirectTradePayments } from "./direct-trade-payments";
import { EntityAttachments } from "@/components/entity-attachments";
import { getSessionToken } from "@/lib/session";
import { getServerLocale } from "@/lib/server-locale";
import { DirectTradeModePanel } from "./direct-trade-mode-panel";
import { DirectTradeCorrectionPanel } from "./direct-trade-correction-panel";
import { DirectTradeSourceMailPanel } from "./direct-trade-source-mail-panel";
import { DirectTradeDetailsForm } from "./direct-trade-details-form";
import { DirectTradeFinancialForm } from "./direct-trade-financial-form";
import { loadDirectTradeRecordPageData } from "./direct-trade-record-page-loader";

const DETAIL_COPY = {
  ru: {
    permissionsDenied: 'Нет доступа к проверке прав. Изменение сделки и вложений недоступно.',
    permissionsFailed: 'Не удалось проверить права. Сделка доступна для просмотра; изменение сделки и вложений временно недоступно.',
    retryPermissions: 'Повторить проверку прав',
    uploadFailed:
      "Сделка сохранена, но не все файлы загрузились. Догрузите их в блоке «Подтверждающие документы» — повторно создавать сделку не нужно.",
    back: "← Все прямые сделки",
    eyebrow: "ФАКТИЧЕСКАЯ СДЕЛКА",
    historical: "Историческая · без влияния на учёт",
    active: "Текущая · требует продолжения",
    voided: "Аннулирована · сохранена как свидетельство",
    lines: "Позиции",
    description: "Описание",
    sku: "Артикул",
    quantity: "Количество",
    buyPrice: "Цена покупки",
    attachments: "Подтверждающие документы",
    attachmentsHelp:
      "Инвойсы, заказы, подтверждения и другие исходные документы этой сделки.",
    purchase: "Покупка",
    supplier: "Поставщик",
    document: "Документ",
    date: "Дата",
    goods: "Товар",
    extras: "Дополнительные расходы",
    total: "Итого",
    delivery: "Доставка",
    carrier: "Перевозчик",
    tracking: "Трекинг-номер",
    sale: "Продажа",
    saleDateMissing: "Дата продажи не указана",
    customer: "Покупатель",
    buyerHistory: "История имени покупателя", before: "Было", after: "Стало", reason: "Причина",
    amount: "Сумма",
    notes: "Примечание",
    source: "Исходная активность",
  },
  en: {
    permissionsDenied: 'Permission lookup is restricted. Changes to this trade and its attachments are unavailable.',
    permissionsFailed: 'Could not check permissions. You can view the trade; changes to the trade and attachments are temporarily unavailable.',
    retryPermissions: 'Retry permission check',
    uploadFailed:
      "The trade was saved, but not every file uploaded. Add the missing files under Source documents; do not create the trade again.",
    back: "← All direct trades",
    eyebrow: "ACTUAL TRADE",
    historical: "Historical · no accounting side effects",
    active: "Current · follow-up required",
    voided: "Voided · retained as evidence",
    lines: "Items",
    description: "Description",
    sku: "SKU",
    quantity: "Quantity",
    buyPrice: "Purchase price",
    attachments: "Source documents",
    attachmentsHelp:
      "Invoices, orders, confirmations, and other source documents for this trade.",
    purchase: "Purchase",
    supplier: "Supplier",
    document: "Document",
    date: "Date",
    goods: "Goods",
    extras: "Additional costs",
    total: "Total",
    delivery: "Delivery",
    carrier: "Carrier",
    tracking: "Tracking number",
    sale: "Sale",
    saleDateMissing: "Sale date not specified",
    customer: "Customer",
    buyerHistory: "Buyer name history", before: "Previous name", after: "Corrected name", reason: "Reason",
    amount: "Amount",
    notes: "Notes",
    source: "Source activity",
  },
  he: {
    permissionsDenied: 'אין גישה לבדיקת הרשאות. לא ניתן לשנות את העסקה או את הקבצים המצורפים.',
    permissionsFailed: 'לא ניתן לבדוק הרשאות. אפשר לצפות בעסקה; שינויים בעסקה ובקבצים המצורפים אינם זמינים כרגע.',
    retryPermissions: 'בדיקת הרשאות חוזרת',
    uploadFailed:
      "העסקה נשמרה, אך לא כל הקבצים הועלו. הוסיפו את הקבצים החסרים באזור מסמכי המקור; אין ליצור את העסקה מחדש.",
    back: "כל העסקאות הישירות →",
    eyebrow: "עסקה בפועל",
    historical: "היסטורית · ללא השפעה חשבונאית",
    active: "נוכחית · נדרש המשך טיפול",
    voided: "בוטלה · נשמרה כראיה",
    lines: "פריטים",
    description: "תיאור",
    sku: "מק״ט",
    quantity: "כמות",
    buyPrice: "מחיר רכישה",
    attachments: "מסמכי מקור",
    attachmentsHelp: "חשבוניות, הזמנות, אישורים ומסמכי מקור נוספים של העסקה.",
    purchase: "רכישה",
    supplier: "ספק",
    document: "מסמך",
    date: "תאריך",
    goods: "סחורה",
    extras: "עלויות נוספות",
    total: "סה״כ",
    delivery: "משלוח",
    carrier: "מוביל",
    tracking: "מספר מעקב",
    sale: "מכירה",
    saleDateMissing: "תאריך המכירה לא צוין",
    customer: "לקוח",
    buyerHistory: "היסטוריית שם הקונה", before: "שם קודם", after: "שם מתוקן", reason: "סיבה",
    amount: "סכום",
    notes: "הערות",
    source: "פעילות מקור",
  },
} as const;

export default async function DirectTradeRecordPage({
  params,
  searchParams,
}: {
  params: Promise<{ recordId: string }>;
  searchParams: Promise<{ attachmentUpload?: string }>;
}) {
  const token = await getSessionToken();
  if (!token) redirect("/login");
  const { locale } = await getServerLocale();
  const c = DETAIL_COPY[locale];
  const { recordId } = await params;
  const { attachmentUpload } = await searchParams;
  let pageData: Awaited<ReturnType<typeof loadDirectTradeRecordPageData>>;
  try {
    pageData = await loadDirectTradeRecordPageData(recordId, token);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) redirect('/login');
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  const { record, permissions, permissionState } = pageData;
  if (permissionState === 'unauthenticated') redirect('/login');
  const permissionsUnavailable = permissionState !== 'loaded';
  const retryQuery = attachmentUpload === 'failed' ? '?attachmentUpload=failed' : '';
  const canVoid = permissions.includes("purchase_order.write");
  // The form starts from the purchase amounts, which are hidden without cost rights.
  const canCorrectFinancials = canVoid && permissions.includes("pricing.cost.read");
  const money = (value: string | null, currency: string | null) =>
    value ? `${value} ${currency ?? ""}` : "—";
  return (
    <main
      className="min-h-screen px-6 py-6"
      style={{ background: "var(--bg-canvas)", color: "var(--text-1)" }}
    >
      <section className="mx-auto flex max-w-[1320px] flex-col gap-5">
        {permissionsUnavailable && (
          <div role="alert" className="space-y-3 rounded-lg border border-[var(--border-1)] bg-[var(--surface)] p-4">
            <p className="text-sm">{permissionState === 'denied' ? c.permissionsDenied : c.permissionsFailed}</p>
            <a href={`/app/trade-records/${encodeURIComponent(recordId)}${retryQuery}`} className="inline-flex min-h-10 items-center rounded-lg border border-[var(--border-1)] px-4 py-2 text-sm font-medium hover:bg-[var(--surface-2)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]">{c.retryPermissions}</a>
          </div>
        )}
        {attachmentUpload === "failed" && (
          <div
            role="alert"
            className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
          >
            {c.uploadFailed}
          </div>
        )}
        <header className="rounded-lg border border-[var(--border-1)] bg-[var(--surface)] p-5">
          <Link
            href="/app/trade-records"
            className="text-xs font-medium text-[var(--accent)]"
          >
            {c.back}
          </Link>
          <div className="mt-3 flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-[var(--text-3)]">
                {c.eyebrow}
              </p>
              <h1 className="mt-1 text-3xl font-semibold">{record.recordNo}</h1>
              <p className="mt-1 text-sm text-[var(--text-3)]">
                {record.supplierCompanyName}
                {record.customerCompanyName
                  ? ` → ${record.customerCompanyName}`
                  : ""}
              </p>
            </div>
            <span
              className={`rounded-full px-3 py-1 text-xs font-medium ${record.status === "voided" ? "bg-red-50 text-red-700" : "bg-[var(--accent-tint)] text-[var(--accent)]"}`}
            >
              {record.status === "voided"
                ? c.voided
                : record.mode === "historical_completed"
                  ? c.historical
                  : c.active}
            </span>
          </div>
        </header>
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
          <div className="flex flex-col gap-5">
            <section className="rounded-lg border border-[var(--border-1)] bg-[var(--surface)] p-5">
              <h2 className="text-sm font-semibold">{c.lines}</h2>
              {/* BUG-197: a fixed 650px floor forced a scrollbar on a four-column
                  table that already fits. */}
              <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[min(650px,100%)] text-sm">
                  <thead className="text-left text-[11px] text-[var(--text-3)]">
                    <tr>
                      <th className="pb-2">{c.description}</th>
                      <th className="pb-2">{c.sku}</th>
                      <th className="pb-2">{c.quantity}</th>
                      <th className="pb-2">{c.buyPrice}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {record.lines.map((line, index) => (
                      <tr
                        key={`${line.description}-${index}`}
                        className="border-t border-[var(--border-1)]"
                      >
                        <td className="py-3 font-medium">{line.description}</td>
                        <td className="py-3 font-mono text-xs">
                          {line.supplierSku || "—"}
                        </td>
                        <td className="py-3">
                          {line.quantity} {line.uom}
                        </td>
                        <td className="py-3 font-mono">
                          {line.purchaseUnitPrice == null
                            ? "—"
                            : `${line.purchaseUnitPrice} ${record.purchaseCurrencyCode}`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
            {permissions.includes("balances.read") && <DirectTradePayments record={record} canSeeCost={permissions.includes("pricing.cost.read")}
              canEdit={canVoid && permissions.includes("balances.write") && record.status !== "voided" && record.status !== "cancelled"} />}
            <EntityAttachments
              entityType="direct_trade_record"
              entityId={record.id}
              entityLabel={record.recordNo}
              title={c.attachments}
              description={c.attachmentsHelp}
              // A voided record is retained as evidence, so its document set
              // must stop changing once it is voided (BUG-188).
              readOnly={record.status === "voided" || permissionsUnavailable}
            />
          </div>
          <aside className="flex flex-col gap-5">
            {permissions.includes('companies.read') && <TradeContractPanel key={`contract-${record.id}-${record.updatedAt}`} record={record} locale={locale}
              canWrite={canVoid} canReadShipments={permissions.includes('shipment.read')} />}
            <section className="rounded-lg border border-[var(--border-1)] bg-[var(--surface)] p-5">
              <h2 className="text-sm font-semibold">{c.purchase}</h2>
              <dl className="mt-3 grid gap-3 text-sm">
                <Fact label={c.supplier} value={record.supplierCompanyName} />
                <Fact
                  label={c.document}
                  value={record.purchaseReference}
                  mono
                />
                <Fact
                  label={c.date}
                  value={record.purchaseDate?.slice(0, 10) ?? null}
                />
                <Fact
                  label={c.goods}
                  value={money(
                    record.purchaseGoodsAmount,
                    record.purchaseCurrencyCode,
                  )}
                />
                <Fact
                  label={c.extras}
                  value={money(
                    record.purchaseAdditionalCost,
                    record.purchaseCurrencyCode,
                  )}
                />
                <Fact
                  label={c.total}
                  value={money(
                    record.purchaseTotalAmount,
                    record.purchaseCurrencyCode,
                  )}
                  strong
                />
              </dl>
            </section>
            <section className="rounded-lg border border-[var(--border-1)] bg-[var(--surface)] p-5">
              <h2 className="text-sm font-semibold">{c.delivery}</h2>
              <dl className="mt-3 grid gap-3 text-sm">
                <Fact label={c.carrier} value={record.carrierName} />
                <Fact
                  label={c.tracking}
                  value={record.trackingRef}
                  mono
                  strong
                />
                <Fact label="Incoterm" value={record.incoterm} />
              </dl>
            </section>
            {(record.customerCompanyName || record.saleReference || record.saleDate || record.saleTotalAmount !== null) && (
              <section className="rounded-lg border border-[var(--border-1)] bg-[var(--surface)] p-5">
                <h2 className="text-sm font-semibold">{c.sale}</h2>
                <dl className="mt-3 grid gap-3 text-sm">
                  <Fact label={c.customer} value={record.customerCompanyName} />
                  <Fact label={c.document} value={record.saleReference} mono />
                  <Fact
                    label={c.date}
                    value={record.saleDate?.slice(0, 10) ?? c.saleDateMissing}
                  />
                  <Fact
                    label={c.amount}
                    value={money(
                      record.saleTotalAmount,
                      record.saleCurrencyCode,
                    )}
                    strong
                  />
                </dl>
              </section>
            )}
            {!permissionsUnavailable && <DirectTradeModePanel key={`mode-${record.id}-${record.updatedAt}`} record={record} locale={locale}
              canChange={canVoid && permissions.includes('purchase_order.read')}
              canPostStock={['purchase_order.read', 'inventory.read', 'inventory.write'].every(permission => permissions.includes(permission))} />}
            {canVoid && !!record.buyerNameHistory?.length && (
              <details className="rounded-lg border border-[var(--border-1)] bg-[var(--surface)] p-4 text-sm">
                <summary className="cursor-pointer font-semibold">{c.buyerHistory}</summary>
                <ol className="mt-3 space-y-3">
                  {record.buyerNameHistory.map(change => (
                    <li key={change.id} className="space-y-1 border-t border-[var(--border-1)] pt-2">
                      <p><bdi>{change.actorLogin ?? change.actorUserId}</bdi> · <time dateTime={change.createdAt}>{new Date(change.createdAt).toLocaleString(locale)}</time></p>
                      <dl className="space-y-1 break-words">
                        <Fact label={c.before} value={change.before} />
                        <Fact label={c.after} value={change.after} />
                        <Fact label={c.reason} value={change.reason} />
                      </dl>
                    </li>
                  ))}
                </ol>
              </details>
            )}
            {record.notes && (
              <section className="rounded-lg border border-[var(--border-1)] bg-[var(--surface)] p-5">
                <h2 className="text-sm font-semibold">{c.notes}</h2>
                <p className="mt-2 whitespace-pre-wrap text-sm text-[var(--text-2)]">
                  {record.notes}
                </p>
              </section>
            )}
            {canVoid && !['voided', 'cancelled'].includes(record.status) && <DirectTradeDetailsForm record={record} />}
            {canCorrectFinancials && record.mode === 'historical_completed' && record.status === 'recorded' && <DirectTradeFinancialForm key={`financial-${record.id}-${record.updatedAt}`} record={record} />}
            <DirectTradeSourceMailPanel record={record} canEdit={canVoid && !["voided", "cancelled"].includes(record.status)} />
            <DirectTradeCorrectionPanel record={record} canVoid={canVoid} />
            {record.sourceActivityId && record.supplierCompanyId && (
              <Link
                href={`/app/companies/${record.supplierCompanyId}`}
                className="rounded-lg border border-[var(--border-1)] bg-[var(--surface)] p-4 text-sm font-medium text-[var(--accent)]"
              >
                {c.source} →
              </Link>
            )}
          </aside>
        </div>
      </section>
    </main>
  );
}

function Fact({
  label,
  value,
  mono,
  strong,
}: {
  label: string;
  value: string | null;
  mono?: boolean;
  strong?: boolean;
}) {
  return (
    <div>
      <dt className="text-[11px] text-[var(--text-3)]">{label}</dt>
      <dd
        className={`mt-0.5 ${mono ? "font-mono text-xs" : ""} ${strong ? "font-semibold text-[var(--text-1)]" : "text-[var(--text-2)]"}`}
      >
        {value || "—"}
      </dd>
    </div>
  );
}
