"use client";

import { DirectoryField, DeliveryTermsField } from '@/components/directory-field';

import { TradeContractFields, emptyContractChoice } from "./direct-trade-contract";
import { DirectTradeSourceMailFields, emptySourceMail, sourceMailCopy, sourceMailError, sourceMailRequest, validSourceMail } from "./direct-trade-source-mail-fields";

import Link from "next/link";
import { DirectTradePurchaseCurrency, DirectTradeSupplierField, type TradeCurrency } from "./direct-trade-draft-fields";
import { draftCopy } from "./direct-trade-draft";
import { DirectTradeDraftList } from "./direct-trade-draft-list";
import Decimal from "decimal.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "@/components/providers";
import type { ApiErrorPayload } from "@/lib/api";
import type {
  DirectTradeRecordItem,
  DirectTradeRecordLine,
} from "@/lib/domain";
import { DIRECT_TRADE_SORTS, type DirectTradeSort } from "./direct-trade-query";
import { paymentCopy, paymentStates, paymentStateLabel } from "./direct-trade-payment-copy";
import { TRACKING_COPY, TRACKING_STAGES } from "./direct-trade-tracking";

type DraftLine = DirectTradeRecordLine & {
  key: string;
  purchaseUnitPriceText: string;
};

type DirectTradeCreateError = {
  message: string;
  existingRecordLink?: {
    href: string;
    label: string;
  };
};

export function acquireSubmissionLock(lock: { current: boolean }): boolean {
  if (lock.current) return false;
  lock.current = true;
  return true;
}

type DirectTradeSubmission = {
  draftIdentity: string;
  isDraft?: boolean;
  payload: string;
  key: string;
};

type DirectTradeOwner = { tenantId: string; userId: string; permissions?: string[] };
type PendingDirectTrade = DirectTradeSubmission & { owner: DirectTradeOwner };
const PENDING_DIRECT_TRADE_KEY = "direct-trade-create-pending-v1";

export function storePendingDirectTrade(
  storage: Storage,
  owner: DirectTradeOwner,
  submission: DirectTradeSubmission,
): PendingDirectTrade {
  const pending = { ...submission, owner };
  storage.setItem(PENDING_DIRECT_TRADE_KEY, JSON.stringify(pending));
  return pending;
}

export function readPendingDirectTrade(
  storage: Storage,
  owner: DirectTradeOwner,
): PendingDirectTrade | null {
  const raw = storage.getItem(PENDING_DIRECT_TRADE_KEY);
  if (!raw) return null;
  try {
    const pending = JSON.parse(raw) as Partial<PendingDirectTrade>;
    if (
      pending.owner?.tenantId === owner.tenantId &&
      pending.owner?.userId === owner.userId &&
      typeof pending.key === "string" && pending.key.length > 0 && pending.key.length <= 160 &&
      typeof pending.payload === "string" && pending.payload.length > 0 &&
      typeof pending.draftIdentity === "string"
    ) return pending as PendingDirectTrade;
  } catch {
    // Malformed tab state is not an operation identity.
  }
  storage.removeItem(PENDING_DIRECT_TRADE_KEY);
  return null;
}

export function clearPendingDirectTrade(storage: Storage): void {
  storage.removeItem(PENDING_DIRECT_TRADE_KEY);
}

export function sameDirectTradeOwner(left: DirectTradeOwner, right: DirectTradeOwner): boolean {
  return left.tenantId === right.tenantId && left.userId === right.userId;
}

export async function fetchDirectTradeOwner(fetcher: typeof fetch): Promise<DirectTradeOwner> {
  const response = await fetcher("/api/proxy/auth/me", { credentials: "include", cache: "no-store" });
  if (!response.ok) throw new Error("identity_unavailable");
  const data = (await response.json()) as { user?: { id?: string; tenantId?: string; permissions?: string[] } };
  if (!data.user?.id || !data.user.tenantId) throw new Error("identity_unavailable");
  return { userId: data.user.id, tenantId: data.user.tenantId, ...(Array.isArray(data.user.permissions) && { permissions: data.user.permissions }) };
}

export function createOutcomeStillUnknown(status: number): boolean {
  return status === 401 || status === 403 || status >= 500;
}

export function canShowDirectTradeForm(
  open: boolean,
  ownerLoading: boolean,
  owner: DirectTradeOwner | null,
): boolean {
  return open && !ownerLoading && owner !== null;
}

function pendingDraftSummary(pending: PendingDirectTrade): string {
  try {
    const draft = JSON.parse(pending.draftIdentity) as {
      supplierName?: unknown;
      purchaseReference?: unknown;
    };
    return [
      typeof draft.supplierName === "string" ? draft.supplierName : null,
      typeof draft.purchaseReference === "string" ? draft.purchaseReference : null,
    ].filter(Boolean).join(" · ");
  } catch {
    return "";
  }
}

export function getOrCreateDirectTradeSubmission(
  current: DirectTradeSubmission | null,
  draftIdentity: string,
  payload: string,
  createKey: () => string = () => crypto.randomUUID(),
): DirectTradeSubmission {
  return current?.draftIdentity === draftIdentity
    ? current
    : { draftIdentity, payload, key: createKey() };
}

function tradeHref(id: string, draft?: boolean) {
  return `/app/trade-records/${draft ? "drafts/" : ""}${id}`;
}

function tradeResource(draft?: boolean) {
  return `/api/proxy/direct-trade-${draft ? "drafts" : "records"}`;
}

export async function postDirectTradeRecord(
  fetcher: typeof fetch,
  payload: string,
  idempotencyKey: string,
  owner?: DirectTradeOwner,
  isDraft?: boolean,
): Promise<Response> {
  return fetcher(tradeResource(isDraft), {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
      ...(owner ? {
        "X-Direct-Trade-Expected-Tenant-Id": owner.tenantId,
        "X-Direct-Trade-Expected-User-Id": owner.userId,
      } : {}),
    },
    body: payload,
  });
}

export async function lookupDirectTradeCreateOutcome(
  fetcher: typeof fetch,
  submission: DirectTradeSubmission,
): Promise<DirectTradeRecordItem | null> {
  const response = await fetcher(`${tradeResource(submission.isDraft)}/operation-lookup`, {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": submission.key,
    },
    body: submission.payload,
  });
  if (response.status === 404 || response.status === 503) return null;
  if (!response.ok) throw new Error("direct_trade_lookup_failed");
  return (await response.json()) as DirectTradeRecordItem;
}

export const DIRECT_TRADE_PAGE_SIZE = 25;

export interface DirectTradeQuery {
  q: string;
  mode: "" | "historical_completed" | "direct_active";
  sort: DirectTradeSort;
  voided: boolean;
  page: number;
  paymentStatus?: string;
  trackingStage?: string;
  arrival?: string;
}

/**
 * The register is the skip-if-exists check, so its query has to be linkable and
 * restorable rather than ephemeral component state (FEAT-134).
 */
export const DEFAULT_DIRECT_TRADE_QUERY: DirectTradeQuery = {
  q: "",
  mode: "",
  sort: "created_desc",
  voided: false,
  page: 1,
};

export function buildDirectTradeSearch(query: DirectTradeQuery): string {
  const params = new URLSearchParams();
  if (query.q.trim()) params.set("q", query.q.trim());
  if (query.mode) params.set("mode", query.mode);
  if (query.trackingStage) params.set("trackingStage", query.trackingStage);
  if (query.paymentStatus) params.set("paymentStatus", query.paymentStatus);
  if (query.arrival) params.set("arrival", query.arrival);
  if (query.sort !== "created_desc") params.set("sort", query.sort);
  if (query.voided) params.set("voided", "1");
  if (query.page > 1) params.set("page", String(query.page));
  return params.toString();
}

interface DirectTradeRequestOptions {
  includeVoided?: boolean;
  limit?: number;
  offset?: number;
}

export function buildDirectTradeRequest(
  query: DirectTradeQuery,
  options: DirectTradeRequestOptions = {},
): string {
  const params = new URLSearchParams();
  if (query.q.trim()) params.set("q", query.q.trim());
  if (query.mode) params.set("mode", query.mode);
  if (query.trackingStage) params.set("trackingStage", query.trackingStage);
  if (query.paymentStatus) params.set("paymentStatus", query.paymentStatus);
  if (query.arrival) params.set("arrival", query.arrival);
  if (query.sort !== "created_desc") params.set("sort", query.sort);
  params.set("includeVoided", String(options.includeVoided ?? query.voided));
  const limit = options.limit ?? DIRECT_TRADE_PAGE_SIZE;
  const offset =
    options.offset ??
    (Math.max(query.page, 1) - 1) * DIRECT_TRADE_PAGE_SIZE;
  params.set("limit", String(limit));
  params.set("offset", String(offset));
  return params.toString();
}

interface DirectTradeApiPage {
  items?: DirectTradeRecordItem[];
  // The API's shared pagination envelope calls this field `total`. Keep the
  // legacy alias while clients roll forward so a stale deployment cannot
  // silently collapse the register to the current page length.
  total?: number;
  totalCount?: number;
  limit?: number;
  offset?: number;
  // The API computes this from the same q/mode filters in the paged query.
  voidedTotal?: number;
}

interface DirectTradeRecordPage {
  items: DirectTradeRecordItem[];
  totalCount: number;
  voidedTotal: number | null;
}

async function requestDirectTradeRecordPage(
  fetcher: typeof fetch,
  query: DirectTradeQuery,
  signal: AbortSignal,
  options: DirectTradeRequestOptions = {},
): Promise<DirectTradeRecordPage> {
  const response = await fetcher(
    `/api/proxy/direct-trade-records?${buildDirectTradeRequest(query, options)}`,
    { credentials: "include", signal },
  );
  if (!response.ok) throw new Error("direct_trade_records_load_failed");
  const data = ((await response.json()) ?? {}) as DirectTradeApiPage;
  const items = data.items ?? [];
  const total = data.total ?? data.totalCount;
  return {
    items,
    totalCount:
      typeof total === "number" && Number.isFinite(total)
        ? Math.max(0, Math.trunc(total))
        : items.length,
    voidedTotal:
      typeof data.voidedTotal === "number" && Number.isFinite(data.voidedTotal)
        ? Math.max(0, Math.trunc(data.voidedTotal))
        : null,
  };
}

export async function fetchDirectTradeRecordPage(
  fetcher: typeof fetch,
  query: DirectTradeQuery,
  signal: AbortSignal,
): Promise<DirectTradeRecordPage> {
  return requestDirectTradeRecordPage(fetcher, query, signal);
}

/**
 * Splits the register into live rows and voided ones. Voided records are kept
 * as evidence, so they must never outrank live canon, and while they are hidden
 * the operator has to be told how many rows the filter removed (BUG-188).
 */
export function partitionDirectTradeRecords(
  items: DirectTradeRecordItem[],
  showVoided: boolean,
): { visible: DirectTradeRecordItem[]; hiddenVoidedCount: number } {
  const live = items.filter((item) => item.status !== "voided");
  const voided = items.filter((item) => item.status === "voided");
  return {
    visible: showVoided ? [...live, ...voided] : live,
    hiddenVoidedCount: showVoided ? 0 : voided.length,
  };
}

export function applyDirectTradeRecordsUnlessAborted(
  signal: AbortSignal,
  items: DirectTradeRecordItem[],
  apply: (items: DirectTradeRecordItem[]) => void,
): boolean {
  if (signal.aborted) return false;
  apply(items);
  return true;
}

const EMPTY_LINE = (): DraftLine => ({
  key: crypto.randomUUID(),
  description: "",
  quantity: 1,
  uom: "pcs",
  supplierSku: "",
  purchaseUnitPriceText: "",
});

const COPY = {
  ru: {
    eyebrow: "ЗАКУПКИ · ФАКТИЧЕСКИЕ СДЕЛКИ",
    heading: "Прямые и исторические сделки",
    subtitle:
      "Зафиксируйте документы и факты покупки без восстановления искусственной цепочки запрос → предложение → выбор.",
    add: "Записать историческую сделку",
    hide: "Закрыть форму",
    history: "Историческая — уже завершена",
    active: "Текущая прямая покупка",
    historyHelp:
      "Только учёт факта и документов. Склад, долги и задачи не изменяются.",
    activeHelp:
      "Сохраняет факты сейчас и помечает запись для дальнейшего движения по закупке и логистике.",
    purchase: "Что и у кого купили",
    supplier: "Поставщик",
    supplierHint: "Выберите компанию или введите название из документа",
    purchaseRef: "Номер инвойса / заказа",
    date: "Дата покупки",
    currency: "Валюта",
    description: "Товар / описание",
    sku: "Артикул поставщика",
    qty: "Количество",
    uom: "Ед.",
    price: "Цена за единицу",
    addLine: "+ Добавить позицию",
    costs: "Суммы покупки",
    goods: "Товар",
    additional: "Доставка и прочие расходы",
    total: "Итого по документу",
    logistics: "Доставка",
    carrier: "Перевозчик",
    tracking: "Трекинг-номер",
    incoterm: "Incoterm",
    sale: "Кому продали (если уже известно)",
    customer: "Покупатель",
    saleRef: "Номер заказа / инвойса продажи",
    saleDate: "Дата продажи",
    optionalSaleDate: "Оставьте поле пустым, если в документе нет даты продажи.",
    saleCurrencyRequired: "Укажите валюту продажи для введённой суммы.",
    saleTotal: "Сумма продажи",
    evidence: "Подтверждающие документы",
    purchaseFiles: "Инвойс / заказ поставщику",
    saleFiles: "Заказ клиента / документ продажи",
    notes: "Примечание",
    save: "Сохранить сделку",
    saving: "Сохраняю…",
    required: "Укажите поставщика и хотя бы одну позицию товара.",
    failed: "Не удалось сохранить сделку.",
    recoveryUnknown: "Результат сохранения пока неизвестен. Не создавайте новую сделку: можно проверить результат или явно повторить эту же операцию без повторной загрузки файлов.",
    recoveryChecking: "Проверяю результат предыдущего сохранения…",
    recoveryCheck: "Проверить результат",
    recoveryRetry: "Повторить эту же операцию",
    recoveryIdentity: "Не удалось подтвердить текущего пользователя. Обновите страницу перед сохранением.",
    checkingIdentity: "Проверяю пользователя перед открытием формы…",
    recoveryStorage: "Не удалось сохранить ключ операции в этой вкладке. Сохранение не отправлено.",
    recoveryNoFiles: "Файлы из предыдущей попытки после перезагрузки не восстанавливаются. Проверьте вложения в открытой записи.",
    duplicateCreate:
      "Инвойс уже есть в реестре прямых сделок. Проверьте существующую запись. Если номер в форме указан неверно, исправьте его — черновик сохранён.",
    duplicateOpenRecord: "Открыть запись {recordNo}",
    duplicateOpenRecordFallback: "Открыть существующую запись",
    supplierAmbiguousCreate:
      "Не удалось однозначно определить компанию-поставщика. Выберите точную компанию-поставщика или создайте её, если её ещё нет, и повторите сохранение. Черновик сохранён. Не открывайте запись другой компании.",
    empty: "Пока нет прямых или исторических сделок.",
    record: "Запись",
    supplierCol: "Поставщик",
    customerCol: "Покупатель",
    amount: "Сумма покупки",
    transport: "Доставка",
    status: "Режим",
    historicalShort: "История",
    activeShort: "Текущая",
    noCustomer: "—",
    followUp: "Нужно продолжить",
    recorded: "Зафиксировано",
    voided: "Аннулировано",
    showVoided: "Показать аннулированные",
    hiddenVoided: "Скрыто аннулированных: {count}",
    searchLabel: "Поиск",
    searchPlaceholder: "Номер записи, инвойс, поставщик, сумма",
    allModes: "Все режимы",
    sortLabel: "Сортировка",
    sortNewest: "Сначала новые",
    sortOldest: "Сначала старые",
    sortRecordAsc: "Номер записи ↑",
    sortRecordDesc: "Номер записи ↓",
    sortDateDesc: "Дата покупки ↓",
    sortDateAsc: "Дата покупки ↑",
    sortSupplier: "Поставщик А–Я",
    prev: "Назад",
    next: "Вперёд",
    shownOf: "Показано {shown} из {total}",
    noMatches: "Ничего не найдено по этому запросу.",
  },
  en: {
    eyebrow: "PROCUREMENT · ACTUAL TRADES",
    heading: "Direct and historical trades",
    subtitle:
      "Capture purchase evidence without recreating an artificial inquiry → offer → award chain.",
    add: "Record historical trade",
    hide: "Close form",
    history: "Historical — already completed",
    active: "Current direct purchase",
    historyHelp:
      "Evidence only. Inventory, balances, and tasks are not changed.",
    activeHelp:
      "Preserves facts now and flags the record for procurement and logistics follow-up.",
    purchase: "What was purchased and from whom",
    supplier: "Supplier",
    supplierHint: "Select a company or type the name shown in the document",
    purchaseRef: "Invoice / order number",
    date: "Purchase date",
    currency: "Currency",
    description: "Item / description",
    sku: "Supplier SKU",
    qty: "Quantity",
    uom: "UOM",
    price: "Unit price",
    addLine: "+ Add line",
    costs: "Purchase amounts",
    goods: "Goods",
    additional: "Freight and other costs",
    total: "Document total",
    logistics: "Delivery",
    carrier: "Carrier",
    tracking: "Tracking number",
    incoterm: "Incoterm",
    sale: "Sold to (if known)",
    customer: "Customer",
    saleRef: "Sales order / invoice number",
    saleDate: "Sale date",
    optionalSaleDate: "Leave blank if the document has no sale date.",
    saleCurrencyRequired: "Enter a sale currency for the entered amount.",
    saleTotal: "Sale amount",
    evidence: "Source documents",
    purchaseFiles: "Supplier invoice / purchase order",
    saleFiles: "Customer order / sales document",
    notes: "Notes",
    save: "Save trade",
    saving: "Saving…",
    required: "Enter a supplier and at least one item.",
    failed: "Could not save the trade.",
    recoveryUnknown: "The Save outcome is still unknown. Do not create a new trade: check the result or explicitly retry the same operation without re-uploading files.",
    recoveryChecking: "Checking the previous Save outcome…",
    recoveryCheck: "Check outcome",
    recoveryRetry: "Retry this same operation",
    recoveryIdentity: "Could not verify the current user. Refresh before saving.",
    checkingIdentity: "Verifying your account before opening the form…",
    recoveryStorage: "Could not retain the operation key in this tab. Save was not sent.",
    recoveryNoFiles: "Files from the previous attempt cannot be restored after a reload. Check attachments on the record.",
    duplicateCreate:
      "This invoice is already in the direct-trade register. Review the existing record. If the invoice number in this form is incorrect, fix it; your draft is still here.",
    duplicateOpenRecord: "Open record {recordNo}",
    duplicateOpenRecordFallback: "Open existing record",
    supplierAmbiguousCreate:
      "We couldn't identify the exact supplier company. Select the correct supplier company or create it if it doesn't exist, then try saving again. Your draft is still here. Don't open another company's record.",
    empty: "No direct or historical trades yet.",
    record: "Record",
    supplierCol: "Supplier",
    customerCol: "Customer",
    amount: "Purchase amount",
    transport: "Delivery",
    status: "Mode",
    historicalShort: "Historical",
    activeShort: "Current",
    noCustomer: "—",
    followUp: "Needs follow-up",
    recorded: "Recorded",
    voided: "Voided",
    showVoided: "Show voided records",
    hiddenVoided: "{count} voided hidden",
    searchLabel: "Search",
    searchPlaceholder: "Record number, invoice, supplier, amount",
    allModes: "All modes",
    sortLabel: "Sort",
    sortNewest: "Newest first",
    sortOldest: "Oldest first",
    sortRecordAsc: "Record number ↑",
    sortRecordDesc: "Record number ↓",
    sortDateDesc: "Purchase date ↓",
    sortDateAsc: "Purchase date ↑",
    sortSupplier: "Supplier A–Z",
    prev: "Previous",
    next: "Next",
    shownOf: "Showing {shown} of {total}",
    noMatches: "No trades match this search.",
  },
  he: {
    eyebrow: "רכש · עסקאות בפועל",
    heading: "עסקאות ישירות והיסטוריות",
    subtitle:
      "תיעוד הרכישה והמסמכים בלי לשחזר שרשרת מלאכותית של בקשה, הצעה ובחירה.",
    add: "תיעוד עסקה היסטורית",
    hide: "סגירת הטופס",
    history: "היסטורית — כבר הושלמה",
    active: "רכישה ישירה נוכחית",
    historyHelp: "תיעוד בלבד. אין שינוי במלאי, ביתרות או במשימות.",
    activeHelp: "שומר את העובדות ומסמן את הרשומה להמשך טיפול ברכש ובלוגיסטיקה.",
    purchase: "מה נרכש וממי",
    supplier: "ספק",
    supplierHint: "בחרו חברה או הזינו את השם מהמסמך",
    purchaseRef: "מספר חשבונית / הזמנה",
    date: "תאריך רכישה",
    currency: "מטבע",
    description: "פריט / תיאור",
    sku: "מק״ט ספק",
    qty: "כמות",
    uom: "יחידה",
    price: "מחיר יחידה",
    addLine: "+ הוספת שורה",
    costs: "סכומי הרכישה",
    goods: "סחורה",
    additional: "משלוח והוצאות נוספות",
    total: "סה״כ במסמך",
    logistics: "משלוח",
    carrier: "מוביל",
    tracking: "מספר מעקב",
    incoterm: "Incoterm",
    sale: "למי נמכר (אם ידוע)",
    customer: "לקוח",
    saleRef: "מספר הזמנת לקוח / חשבונית",
    saleDate: "תאריך מכירה",
    optionalSaleDate: "אם אין במסמך תאריך מכירה, השאירו את השדה ריק.",
    saleCurrencyRequired: "יש להזין מטבע מכירה עבור הסכום שהוזן.",
    saleTotal: "סכום מכירה",
    evidence: "מסמכי מקור",
    purchaseFiles: "חשבונית ספק / הזמנת רכש",
    saleFiles: "הזמנת לקוח / מסמך מכירה",
    notes: "הערות",
    save: "שמירת עסקה",
    saving: "שומר…",
    required: "יש להזין ספק ולפחות פריט אחד.",
    failed: "לא ניתן לשמור את העסקה.",
    recoveryUnknown: "תוצאת השמירה עדיין אינה ידועה. אל תיצרו עסקה חדשה: בדקו את התוצאה או נסו שוב במפורש עם אותה פעולה, ללא העלאה חוזרת של קבצים.",
    recoveryChecking: "בודקים את תוצאת השמירה הקודמת…",
    recoveryCheck: "בדיקת התוצאה",
    recoveryRetry: "ניסיון חוזר של אותה פעולה",
    recoveryIdentity: "לא ניתן לאמת את המשתמש הנוכחי. רעננו את הדף לפני השמירה.",
    checkingIdentity: "מאמתים את המשתמש לפני פתיחת הטופס…",
    recoveryStorage: "לא ניתן לשמור את מפתח הפעולה בכרטיסייה. השמירה לא נשלחה.",
    recoveryNoFiles: "קבצים מהניסיון הקודם אינם משוחזרים לאחר רענון. בדקו את הקבצים המצורפים ברשומה.",
    duplicateCreate:
      "החשבונית כבר מופיעה ברשימת העסקאות הישירות. בדקו את הרשומה הקיימת. אם מספר החשבונית בטופס שגוי, תקנו אותו; הטיוטה נשארה כאן.",
    duplicateOpenRecord: "פתיחת רשומה {recordNo}",
    duplicateOpenRecordFallback: "פתיחת הרשומה הקיימת",
    supplierAmbiguousCreate:
      "לא ניתן לזהות בוודאות את חברת הספק. בחרו את חברת הספק הנכונה או צרו אותה אם עדיין אינה קיימת, ואז נסו לשמור שוב. הטיוטה נשארה כאן. אל תפתחו רשומה של חברה אחרת.",
    empty: "עדיין אין עסקאות ישירות או היסטוריות.",
    record: "רשומה",
    supplierCol: "ספק",
    customerCol: "לקוח",
    amount: "סכום רכישה",
    transport: "משלוח",
    status: "מצב",
    historicalShort: "היסטורית",
    activeShort: "נוכחית",
    noCustomer: "—",
    followUp: "נדרש המשך",
    recorded: "תועדה",
    voided: "בוטלה",
    showVoided: "הצגת רשומות שבוטלו",
    hiddenVoided: "רשומות שבוטלו שהוסתרו: {count}",
    searchLabel: "חיפוש",
    searchPlaceholder: "מספר רשומה, חשבונית, ספק, סכום",
    allModes: "כל המצבים",
    sortLabel: "מיון",
    sortNewest: "החדשות תחילה",
    sortOldest: "הישנות תחילה",
    sortRecordAsc: "מספר רשומה ↑",
    sortRecordDesc: "מספר רשומה ↓",
    sortDateDesc: "תאריך רכישה ↓",
    sortDateAsc: "תאריך רכישה ↑",
    sortSupplier: "ספק א׳–ת׳",
    prev: "הקודם",
    next: "הבא",
    shownOf: "מוצגות {shown} מתוך {total}",
    noMatches: "לא נמצאו עסקאות מתאימות.",
  },
} as const;

const DIRECT_TRADE_RECORD_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function getDirectTradeCreateError(
  body: unknown,
  locale: keyof typeof COPY,
  fallback: string,
  status: number,
): DirectTradeCreateError {
  const data =
    body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  const copy = COPY[locale];
  const sourceError = sourceMailError(data?.code, locale);
  if (sourceError) return { message: sourceError };
  if (
    status === 409 &&
    (data?.code === "DIRECT_TRADE_SUPPLIER_AMBIGUOUS" ||
      data?.code === "DIRECT_TRADE_SUPPLIER_IDENTITY_AMBIGUOUS")
  ) {
    return { message: copy.supplierAmbiguousCreate };
  }

  if (status === 409 && data?.code === "DIRECT_TRADE_INVOICE_DUPLICATE") {
    const recordId =
      typeof data.existingRecordId === "string" &&
      DIRECT_TRADE_RECORD_ID_PATTERN.test(data.existingRecordId)
        ? data.existingRecordId
        : null;
    const recordNo =
      typeof data.existingRecordNo === "string" && data.existingRecordNo.trim()
        ? data.existingRecordNo.trim().slice(0, 80)
        : null;

    return {
      message: copy.duplicateCreate,
      ...(recordId
        ? {
            existingRecordLink: {
              href: `/app/trade-records/${recordId}`,
              label: recordNo
                ? copy.duplicateOpenRecord.replace("{recordNo}", recordNo)
                : copy.duplicateOpenRecordFallback,
            },
          }
        : {}),
    };
  }

  return {
    message:
      typeof data?.message === "string" ? data.message : fallback,
  };
}

function optionalNumber(value: string): number | undefined {
  if (!value.trim()) return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

export function DirectTradeRecordsClient({
  initialMode = "historical_completed",
  initialOpen = false,
  initialQuery = DEFAULT_DIRECT_TRADE_QUERY,
}: {
  initialMode?: "historical_completed" | "direct_active";
  initialOpen?: boolean;
  initialQuery?: DirectTradeQuery;
}) {
  const router = useRouter();
  const { locale } = useLocale();
  const c = COPY[locale];
  const tracking = TRACKING_COPY[locale];
  const payment = paymentCopy[locale];
  const sortLabels: Record<DirectTradeSort, string> = {
    created_desc: c.sortNewest,
    created_asc: c.sortOldest,
    record_asc: c.sortRecordAsc,
    record_desc: c.sortRecordDesc,
    purchase_date_desc: c.sortDateDesc,
    purchase_date_asc: c.sortDateAsc,
    supplier_asc: c.sortSupplier,
    arrival_asc: tracking.arrivalAsc,
    arrival_desc: tracking.arrivalDesc,
  };
  const [records, setRecords] = useState<DirectTradeRecordItem[]>([]);
  const [customerId, setCustomerId] = useState("");
  const [open, setOpen] = useState(initialOpen);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<DirectTradeCreateError | null>(null);
  const [owner, setOwner] = useState<DirectTradeOwner | null>(null);
  const canReadPayments = owner?.permissions?.includes("balances.read") === true;
  const canReadOutgoing = canReadPayments && owner?.permissions?.includes("pricing.cost.read") === true;
  const paymentSides = canReadOutgoing ? (["incoming", "outgoing"] as const) : (["incoming"] as const);
  const [ownerLoading, setOwnerLoading] = useState(true);
  const [pending, setPending] = useState<PendingDirectTrade | null>(null);
  const [checkingOutcome, setCheckingOutcome] = useState(false);
  const [mode, setMode] = useState<"historical_completed" | "direct_active">(
    initialMode,
  );
  const [supplierId, setSupplierId] = useState("");
  const [currencyOptions, setCurrencyOptions] = useState<TradeCurrency[]>([]);
  const [supplierName, setSupplierName] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [purchaseReference, setPurchaseReference] = useState("");
  const [purchaseDate, setPurchaseDate] = useState("");
  const [purchaseCurrencyCode, setPurchaseCurrencyCode] = useState("");
  const [goodsAmount, setGoodsAmount] = useState("");
  const [additionalCost, setAdditionalCost] = useState("");
  const [totalAmount, setTotalAmount] = useState("");
  const [saleReference, setSaleReference] = useState("");
  const [saleDate, setSaleDate] = useState("");
  const [saleCurrencyCode, setSaleCurrencyCode] = useState("");
  const [saleTotalAmount, setSaleTotalAmount] = useState("");
  const [carrierName, setCarrierName] = useState("");
  const [trackingRef, setTrackingRef] = useState("");
  const [incoterm, setIncoterm] = useState("");
  const [notes, setNotes] = useState("");
  const [contractChoice, setContractChoice] = useState(emptyContractChoice);
  const [sourceMail, setSourceMail] = useState(emptySourceMail);
  const [lines, setLines] = useState<DraftLine[]>([EMPTY_LINE()]);
  const [purchaseFiles, setPurchaseFiles] = useState<File[]>([]);
  const [saleFiles, setSaleFiles] = useState<File[]>([]);
  const [query, setQuery] = useState<DirectTradeQuery>(initialQuery);
  const [searchDraft, setSearchDraft] = useState(initialQuery.q);
  const [totalCount, setTotalCount] = useState(0);
  const [hiddenVoidedCount, setHiddenVoidedCount] = useState<number | null>(0);
  const showVoided = query.voided;
  const submissionRef = useRef<DirectTradeSubmission | null>(null);
  const submittingRef = useRef(false);

  const identityGenerationRef = useRef(0);
  const currentOwnerRef = useRef<DirectTradeOwner | null>(null);

  const verifyOwner = useCallback(async (expected?: DirectTradeOwner) => {
    const generation = ++identityGenerationRef.current;
    setOwnerLoading(true);
    setOwner(null);
    setPending(null);
    setCheckingOutcome(false);
    try {
      const current = await fetchDirectTradeOwner(fetch);
      if (generation !== identityGenerationRef.current) return null;
      if (expected && !sameDirectTradeOwner(expected, current)) {
        clearPendingDirectTrade(window.sessionStorage);
        submissionRef.current = null;
        currentOwnerRef.current = null;
        setOpen(false);
        setError({ message: COPY[locale].recoveryIdentity });
        // Discard the previous login's unsent form fields as well as its
        // pending operation before rendering under the new session.
        window.location.reload();
        return null;
      }
      setOwner(current);
      currentOwnerRef.current = current;
      const saved = readPendingDirectTrade(window.sessionStorage, current);
      submissionRef.current = saved;
      setPending(saved);
      if (saved) setOpen(true);
      return { generation, pending: saved };
    } catch {
      if (generation === identityGenerationRef.current) {
        setOpen(false);
        setError({ message: COPY[locale].recoveryIdentity });
      }
      return null;
    } finally {
      if (generation === identityGenerationRef.current) setOwnerLoading(false);
    }
  }, [locale]);

  const confirmOutcome = useCallback(async (record: DirectTradeRecordItem, attempt: PendingDirectTrade) => {
    const verified = await verifyOwner(attempt.owner);
    if (!verified || verified.generation !== identityGenerationRef.current) return;
    clearPendingDirectTrade(window.sessionStorage);
    submissionRef.current = null;
    setPending(null);
    router.push(tradeHref(record.id, attempt.isDraft));
    router.refresh();
  }, [router, verifyOwner]);

  const checkOutcome = useCallback(async (attempt: PendingDirectTrade) => {
    const verified = await verifyOwner(attempt.owner);
    if (!verified || verified.generation !== identityGenerationRef.current) return;
    setCheckingOutcome(true);
    try {
      const record = await lookupDirectTradeCreateOutcome(fetch, attempt);
      if (verified.generation !== identityGenerationRef.current) return;
      if (record) {
        await confirmOutcome(record, attempt);
        return;
      }
    } catch {
      // A failed lookup cannot prove that the original create did not commit.
    } finally {
      if (verified.generation === identityGenerationRef.current) setCheckingOutcome(false);
    }
    if (verified.generation === identityGenerationRef.current) {
      setError({ message: COPY[locale].recoveryUnknown });
    }
  }, [confirmOutcome, locale, verifyOwner]);

  useEffect(() => {
    void verifyOwner().then((result) => {
      if (result?.pending && result.generation === identityGenerationRef.current) {
        void checkOutcome(result.pending);
      }
    });
    const hideUntilVerified = () => {
      identityGenerationRef.current += 1;
      setOwnerLoading(true);
      setOwner(null);
      setPending(null);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") hideUntilVerified();
      else void verifyOwner(currentOwnerRef.current ?? undefined);
    };
    const onFocus = () => { void verifyOwner(currentOwnerRef.current ?? undefined); };
    window.addEventListener("blur", hideUntilVerified);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      identityGenerationRef.current += 1;
      window.removeEventListener("blur", hideUntilVerified);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [checkOutcome, verifyOwner]);

  useEffect(() => {
    const abort = new AbortController();
    fetch("/api/proxy/reference-data/bootstrap", { signal: abort.signal })
      .then(async response => {
        if (!response.ok) return;
        const data = await response.json() as { currencies: { code: string }[] };
        if (!abort.signal.aborted) setCurrencyOptions(data.currencies);
      }).catch(() => {});
    return () => abort.abort();
  }, []);


  const reloadKey = buildDirectTradeRequest(query);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void fetchDirectTradeRecordPage(fetch, query, controller.signal)
      .then((page) => {
        if (
          applyDirectTradeRecordsUnlessAborted(
            controller.signal,
            page.items,
            setRecords,
          )
        ) {
          setTotalCount(page.totalCount);
          setHiddenVoidedCount(query.voided ? 0 : page.voidedTotal);
        }
      })
      .catch((caught) => {
        if (
          !controller.signal.aborted &&
          !(caught instanceof DOMException && caught.name === "AbortError")
        ) {
          setRecords([]);
          setTotalCount(0);
          setHiddenVoidedCount(0);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
    // The serialized request is the identity of this load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadKey]);


  const visibleRecords = useMemo(
    () => partitionDirectTradeRecords(records, showVoided).visible,
    [records, showVoided],
  );

  const applyQuery = useCallback(
    (patch: Partial<DirectTradeQuery>) => {
      setQuery((current) => {
        // Any change to what is being searched invalidates the current page.
        const resetsPage =
          patch.page === undefined &&
          (patch.q !== undefined ||
            patch.mode !== undefined ||
            patch.sort !== undefined ||
            patch.voided !== undefined ||
            patch.paymentStatus !== undefined ||
            patch.trackingStage !== undefined ||
            patch.arrival !== undefined);
        const next: DirectTradeQuery = {
          ...current,
          ...patch,
          ...(resetsPage ? { page: 1 } : {}),
        };
        const search = buildDirectTradeSearch(next);
        router.replace(
          search ? `/app/trade-records?${search}` : "/app/trade-records",
          { scroll: false },
        );
        return next;
      });
    },
    [router],
  );

  useEffect(() => {
    if (owner && query.paymentStatus && (!canReadPayments || (query.paymentStatus.startsWith("outgoing_") && !canReadOutgoing))) {
      applyQuery({ paymentStatus: "" });
    }
  }, [owner, query.paymentStatus, canReadPayments, canReadOutgoing, applyQuery]);


  const toggleShowVoided = useCallback(
    (next: boolean) => applyQuery({ voided: next }),
    [applyQuery],
  );

  const pageCount = Math.max(
    1,
    Math.ceil(totalCount / DIRECT_TRADE_PAGE_SIZE) || 1,
  );

  const computedGoods = useMemo(() => {
    const pricedLines = lines.filter((line) => line.description.trim() && line.quantity > 0);
    if (!pricedLines.length || pricedLines.some((line) => optionalNumber(line.purchaseUnitPriceText) === undefined)) {
      return undefined;
    }
    return pricedLines.reduce(
      (sum, line) => sum.add(new Decimal(line.purchaseUnitPriceText).mul(line.quantity)),
      new Decimal(0),
    ).toDecimalPlaces(2);
  }, [lines]);

  function updateLine(key: string, patch: Partial<DraftLine>) {
    setLines((current) =>
      current.map((line) => (line.key === key ? { ...line, ...patch } : line)),
    );
  }

  async function uploadFiles(
    record: DirectTradeRecordItem,
    files: File[],
    category: string,
    label: string,
  ) {
    for (const file of files) {
      const form = new FormData();
      form.append("file", file);
      form.append("entityType", "direct_trade_record");
      form.append("entityId", record.id);
      form.append("entityLabel", record.recordNo);
      form.append("category", category);
      form.append("notes", label);
      const response = await fetch("/api/proxy/attachments/upload", {
        method: "POST",
        credentials: "include",
        body: form,
      });
      if (!response.ok) throw new Error("attachment_upload_failed");
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!acquireSubmissionLock(submittingRef)) return;
    if (pending) {
      setError({ message: c.recoveryUnknown });
      submittingRef.current = false;
      return;
    }
    if (!owner || ownerLoading) {
      setError({ message: c.recoveryIdentity });
      submittingRef.current = false;
      return;
    }
    setError(null);
    const cleanLines = lines.filter(
      (line) => line.description.trim() && line.quantity > 0,
    );
    const isDraft = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "draft";
    if ((!isDraft && !supplierName.trim()) || cleanLines.length === 0) {
      setError({ message: isDraft ? draftCopy[locale].lineRequired : c.required });
      submittingRef.current = false;
      return;
    }
    const hasPurchaseMoney = [goodsAmount, additionalCost, totalAmount, ...cleanLines.map(line => line.purchaseUnitPriceText)].some(value => value.trim() !== "");
    if ((!isDraft || hasPurchaseMoney || purchaseCurrencyCode) && !/^[A-Z]{3}$/.test(purchaseCurrencyCode)) {
      setError({ message: draftCopy[locale].currencyRequired });
      submittingRef.current = false;
      return;
    }
    if (isDraft && (purchaseFiles.length > 0 || saleFiles.length > 0)) {
      setError({ message: draftCopy[locale].attachments });
      submittingRef.current = false;
      return;
    }
    const saleAmount = optionalNumber(saleTotalAmount);
    const saleCurrency = saleCurrencyCode.trim().toUpperCase();
    if (saleAmount !== undefined && !/^[A-Z]{3}$/.test(saleCurrency)) {
      setError({ message: c.saleCurrencyRequired });
      submittingRef.current = false;
      return;
    }
    const source = sourceMailRequest(sourceMail);
    if (source && !validSourceMail(source)) {
      setError({ message: sourceMailCopy[locale].invalid });
      submittingRef.current = false;
      return;
    }
    setSaving(true);
    let createdRecord: DirectTradeRecordItem | null = null;
    let dispatched = false;
    let attempt: PendingDirectTrade | null = null;
    try {
      const payload = {
        ...(contractChoice.contractId && contractChoice),
        mode,
        supplierCompanyId: supplierId || undefined,
        supplierCompanyName: supplierId ? undefined : supplierName.trim() || undefined,
        customerCompanyId: customerId || undefined,
        customerCompanyName: customerId
          ? undefined
          : customerName.trim() || undefined,
        purchaseReference: purchaseReference || undefined,
        purchaseDate: purchaseDate || undefined,
        purchaseCurrencyCode: purchaseCurrencyCode || undefined,
        purchaseGoodsAmount:
          optionalNumber(goodsAmount) ?? computedGoods?.toNumber(),
        purchaseAdditionalCost: optionalNumber(additionalCost),
        purchaseTotalAmount: optionalNumber(totalAmount),
        saleReference: saleReference || undefined,
        saleDate: saleDate || undefined,
        saleCurrencyCode: saleCurrency || undefined,
        saleTotalAmount: saleAmount,
        carrierName: carrierName || undefined,
        trackingRef: trackingRef || undefined,
        incoterm: incoterm || undefined,
        notes: notes || undefined,
        sourceMail: source,
        lines: cleanLines.map(
          ({ key: _key, purchaseUnitPriceText, ...line }) => ({
            ...line,
            purchaseUnitPrice: optionalNumber(purchaseUnitPriceText),
          }),
        ),
      };
      const draftIdentity = JSON.stringify({
        isDraft,
        supplierId,
        ...(contractChoice.contractId && contractChoice),
        mode,
        supplierName: supplierName.trim(),
        customerId,
        customerName: customerName.trim(),
        purchaseReference,
        purchaseDate,
        purchaseCurrencyCode,
        goodsAmount,
        additionalCost,
        totalAmount,
        saleReference,
        saleDate,
        saleCurrencyCode,
        saleTotalAmount,
        carrierName,
        trackingRef,
        incoterm,
        notes,
        sourceMail,
        lines: cleanLines.map(
          ({ key: _key, ...line }) => line,
        ),
      });
      const serializedPayload = JSON.stringify(payload);
      const verified = await verifyOwner(owner);
      if (!verified || verified.generation !== identityGenerationRef.current) {
        setSaving(false);
        submittingRef.current = false;
        return;
      }
      submissionRef.current = getOrCreateDirectTradeSubmission(
        submissionRef.current,
        draftIdentity,
        serializedPayload,
      );
      attempt = storePendingDirectTrade(window.sessionStorage, owner, { ...submissionRef.current, isDraft });
      setPending(attempt);
      dispatched = true;
      const response = await postDirectTradeRecord(
        fetch,
        submissionRef.current.payload,
        submissionRef.current.key,
        owner,
        isDraft,
      );
      if (!response.ok) {
        if (createOutcomeStillUnknown(response.status)) {
          throw new Error("create_outcome_unknown");
        }
        const body = (await response.json().catch(() => null)) as
          | ApiErrorPayload
          | null;
        const createError = getDirectTradeCreateError(
          body,
          locale,
          c.failed,
          response.status,
        );
        clearPendingDirectTrade(window.sessionStorage);
        submissionRef.current = null;
        setPending(null);
        if (createError.existingRecordLink) {
          setError(createError);
          setSaving(false);
          submittingRef.current = false;
          return;
        }
        setError(createError);
        setSaving(false);
        submittingRef.current = false;
        return;
      }
      createdRecord = (await response.json()) as DirectTradeRecordItem;
      const confirmedOwner = await verifyOwner(attempt.owner);
      if (!confirmedOwner || confirmedOwner.generation !== identityGenerationRef.current) {
        setSaving(false);
        submittingRef.current = false;
        return;
      }
      clearPendingDirectTrade(window.sessionStorage);
      submissionRef.current = null;
      setPending(null);
      await uploadFiles(
        createdRecord,
        purchaseFiles,
        "invoice",
        c.purchaseFiles,
      );
      await uploadFiles(
        createdRecord,
        saleFiles,
        "signed_document",
        c.saleFiles,
      );
      const finalOwner = await verifyOwner(attempt.owner);
      if (!finalOwner || finalOwner.generation !== identityGenerationRef.current) {
        setSaving(false);
        submittingRef.current = false;
        return;
      }
      router.push(tradeHref(createdRecord.id, isDraft));
      router.refresh();
    } catch {
      if (createdRecord && attempt) {
        const finalOwner = await verifyOwner(attempt.owner);
        if (!finalOwner || finalOwner.generation !== identityGenerationRef.current) {
          setSaving(false);
          submittingRef.current = false;
          return;
        }
        router.push(
          `/app/trade-records/${createdRecord.id}?attachmentUpload=failed`,
        );
        router.refresh();
        return;
      }
      if (dispatched && attempt) {
        await checkOutcome(attempt);
      } else {
        setError({ message: c.recoveryStorage });
      }
      setSaving(false);
      submittingRef.current = false;
    }
  }

  async function retryPending() {
    if (!pending || !owner || checkingOutcome || !acquireSubmissionLock(submittingRef)) return;
    setSaving(true);
    setError(null);
    try {
      const verified = await verifyOwner(pending.owner);
      if (!verified || verified.generation !== identityGenerationRef.current) return;
      const response = await postDirectTradeRecord(fetch, pending.payload, pending.key, pending.owner, pending.isDraft);
      if (response.ok) {
        await confirmOutcome((await response.json()) as DirectTradeRecordItem, pending);
        return;
      }
      if (createOutcomeStillUnknown(response.status)) {
        await checkOutcome(pending);
        return;
      }
      const current = await verifyOwner(pending.owner);
      if (!current || current.generation !== identityGenerationRef.current) return;
      const body = (await response.json().catch(() => null)) as ApiErrorPayload | null;
      clearPendingDirectTrade(window.sessionStorage);
      submissionRef.current = null;
      setPending(null);
      setError(getDirectTradeCreateError(body, locale, c.failed, response.status));
    } catch {
      await checkOutcome(pending);
    } finally {
      setSaving(false);
      submittingRef.current = false;
    }
  }

  function toggleForm() {
    if (saving) return;
    setOpen((value) => {
      const next = !value;
      if (!pending) submissionRef.current = null;
      submittingRef.current = false;
      return next;
    });
  }

  const inputClass =
    "h-9 w-full rounded-md border border-[var(--border-2)] bg-[var(--surface)] px-3 text-sm text-[var(--text-1)] outline-none focus:border-[var(--accent)]";
  const labelClass = "mb-1 block text-[11px] font-medium text-[var(--text-3)]";

  return (
    <main
      className="min-h-screen px-6 py-6"
      style={{ background: "var(--bg-canvas)", color: "var(--text-1)" }}
    >
      <section className="mx-auto flex max-w-[1440px] flex-col gap-5">
        <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-[var(--text-3)]">
              {c.eyebrow}
            </p>
            <h1 className="mt-1 text-3xl font-semibold tracking-tight">
              {c.heading}
            </h1>
            <p className="mt-1 max-w-4xl text-sm text-[var(--text-3)]">
              {c.subtitle}
            </p>
          </div>
          <button
            type="button"
            onClick={toggleForm}
            className="h-9 rounded-md bg-[var(--accent)] px-4 text-sm font-medium text-white"
          >
            {open ? c.hide : `+ ${c.add}`}
          </button>
        </header>

        {pending && owner && !ownerLoading && !saving && (
          <section
            aria-live="polite"
            className="rounded-md border border-[var(--border-2)] bg-[var(--bg-surface-2)] p-3 text-sm text-[var(--text-1)]"
          >
            <p>{checkingOutcome ? c.recoveryChecking : c.recoveryUnknown}</p>
            {pendingDraftSummary(pending) && (
              <p className="mt-1 font-medium">{pendingDraftSummary(pending)}</p>
            )}
            <p className="mt-1 text-xs text-[var(--text-2)]">{c.recoveryNoFiles}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" disabled={checkingOutcome} onClick={() => void checkOutcome(pending)}
                className="h-8 rounded-md border border-[var(--border-2)] bg-[var(--surface)] px-3 text-xs font-medium disabled:opacity-50">
                {c.recoveryCheck}
              </button>
              <button type="button" disabled={checkingOutcome} onClick={() => void retryPending()}
                className="h-8 rounded-md bg-[var(--accent)] px-3 text-xs font-medium text-white disabled:opacity-50">
                {c.recoveryRetry}
              </button>
            </div>
          </section>
        )}

        {open && ownerLoading && (
          <p role="status" className="text-sm text-[var(--text-2)]">{c.checkingIdentity}</p>
        )}
        {open && !ownerLoading && !owner && (
          <p role="alert" className="text-sm text-red-700">{c.recoveryIdentity}</p>
        )}

        {canShowDirectTradeForm(open, ownerLoading, owner) && (
          <form
            onSubmit={submit}
            className="rounded-lg border border-[var(--border-1)] bg-[var(--surface)] p-5 shadow-sm"
          >
            <div className="grid gap-3 md:grid-cols-2">
              {(["historical_completed", "direct_active"] as const).map(
                (value) => (
                  <label
                    key={value}
                    className={`cursor-pointer rounded-lg border p-4 ${mode === value ? "border-[var(--accent)] bg-[var(--accent-tint)]" : "border-[var(--border-1)]"}`}
                  >
                    <span className="flex items-center gap-2 text-sm font-semibold">
                      <input
                        type="radio"
                        checked={mode === value}
                        onChange={() => setMode(value)}
                      />
                      {value === "historical_completed" ? c.history : c.active}
                    </span>
                    <span className="mt-1 block ps-6 text-xs text-[var(--text-3)]">
                      {value === "historical_completed"
                        ? c.historyHelp
                        : c.activeHelp}
                    </span>
                  </label>
                ),
              )}
            </div>

            <FormSection title={c.purchase}>
              <div className="grid gap-3 md:grid-cols-4">
                <div className="md:col-span-2">
                  <DirectTradeSupplierField label={c.supplier} placeholder={c.supplierHint} value={supplierId} name={supplierName}
                    onChange={(id, name) => { setSupplierId(id); setSupplierName(name); setContractChoice(emptyContractChoice); }} />
                </div>
                <label>
                  <span className={labelClass}>{c.purchaseRef}</span>
                  <input
                    className={inputClass}
                    value={purchaseReference}
                    onChange={(e) => setPurchaseReference(e.target.value)}
                  />
                </label>
                <label>
                  <span className={labelClass}>{c.date}</span>
                  <input
                    type="date"
                    className={inputClass}
                    value={purchaseDate}
                    onChange={(e) => setPurchaseDate(e.target.value)}
                  />
                </label>
              </div>
              <div className="mt-4 overflow-x-auto rounded-lg border border-[var(--border-1)]">
                <table className="w-full min-w-[850px] text-sm">
                  <thead className="bg-[var(--bg-subtle)] text-left text-[11px] text-[var(--text-3)]">
                    <tr>
                      <th className="p-2">{c.description}</th>
                      <th className="p-2">{c.sku}</th>
                      <th className="w-24 p-2">{c.qty}</th>
                      <th className="w-24 p-2">{c.uom}</th>
                      <th className="w-36 p-2">{c.price}</th>
                      <th className="w-10 p-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((line) => (
                      <tr
                        key={line.key}
                        className="border-t border-[var(--border-1)]"
                      >
                        <td className="p-2">
                          <input
                            aria-label={c.description}
                            className={inputClass}
                            value={line.description}
                            onChange={(e) =>
                              updateLine(line.key, {
                                description: e.target.value,
                              })
                            }
                          />
                        </td>
                        <td className="p-2">
                          <input
                            aria-label={c.sku}
                            className={inputClass}
                            value={line.supplierSku ?? ""}
                            onChange={(e) =>
                              updateLine(line.key, {
                                supplierSku: e.target.value,
                              })
                            }
                          />
                        </td>
                        <td className="p-2">
                          <input
                            aria-label={c.qty}
                            type="number"
                            min="0.0001"
                            step="any"
                            className={inputClass}
                            value={line.quantity}
                            onChange={(e) =>
                              updateLine(line.key, {
                                quantity: Number(e.target.value),
                              })
                            }
                          />
                        </td>
                        <td className="p-2">
                          <DirectoryField kind="unit" value={line.uom} onChange={next => updateLine(line.key, { uom: next }) } label={c.uom} />
                        </td>
                        <td className="p-2">
                          <input
                            aria-label={c.price}
                            type="number"
                            min="0"
                            step="0.01"
                            className={inputClass}
                            value={line.purchaseUnitPriceText}
                            onChange={(e) =>
                              updateLine(line.key, {
                                purchaseUnitPriceText: e.target.value,
                              })
                            }
                          />
                        </td>
                        <td className="p-2">
                          <button
                            aria-label="Remove line"
                            type="button"
                            onClick={() =>
                              setLines((current) =>
                                current.length === 1
                                  ? current
                                  : current.filter(
                                      (item) => item.key !== line.key,
                                    ),
                              )
                            }
                            className="h-8 w-8 rounded text-[var(--text-3)] hover:bg-[var(--bg-subtle)]"
                          >
                            ×
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <button
                type="button"
                onClick={() =>
                  setLines((current) => [...current, EMPTY_LINE()])
                }
                className="mt-2 text-xs font-medium text-[var(--accent)]"
              >
                {c.addLine}
              </button>
            </FormSection>

            <div className="grid gap-5 xl:grid-cols-3">
              <FormSection title={c.costs} compact>
                <div className="grid grid-cols-2 gap-3">
                  <label>
                    <span className={labelClass}>{c.goods}</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      className={inputClass}
                      value={goodsAmount}
                      onChange={(e) => setGoodsAmount(e.target.value)}
                      placeholder={
                        computedGoods ? computedGoods.toFixed(2) : ""
                      }
                    />
                  </label>
                  <DirectTradePurchaseCurrency label={c.currency} codes={currencyOptions} value={purchaseCurrencyCode}
                    onChange={setPurchaseCurrencyCode} />
                  <label>
                    <span className={labelClass}>{c.additional}</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      className={inputClass}
                      value={additionalCost}
                      onChange={(e) => setAdditionalCost(e.target.value)}
                    />
                  </label>
                  <label>
                    <span className={labelClass}>{c.total}</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      className={inputClass}
                      value={totalAmount}
                      onChange={(e) => setTotalAmount(e.target.value)}
                    />
                  </label>
                </div>
              </FormSection>
              <FormSection title={c.logistics} compact>
                <div className="grid grid-cols-2 gap-3">
                  <label>
                    <span className={labelClass}>{c.carrier}</span>
                    <input
                      className={inputClass}
                      value={carrierName}
                      onChange={(e) => setCarrierName(e.target.value)}
                      placeholder="UPS"
                    />
                  </label>
                  <label>
                    <span className={labelClass}>{c.incoterm}</span>
                    <DeliveryTermsField value={incoterm} onChange={next => setIncoterm(next)} />
                  </label>
                  <label className="col-span-2">
                    <span className={labelClass}>{c.tracking}</span>
                    <input
                      className={`${inputClass} font-mono`}
                      value={trackingRef}
                      onChange={(e) => setTrackingRef(e.target.value)}
                      placeholder="1Z…"
                    />
                  </label>
                </div>
              </FormSection>
              <FormSection title={c.sale} compact>
                <div className="grid grid-cols-2 gap-3">
                  <label className="col-span-2">
                    <span className={labelClass}>{c.customer}</span>
                    <DirectoryField kind="company" label={c.customer} value={customerId} selectedLabel={customerName}
                      onSearchText={name => { setCustomerId(''); setCustomerName(name); setContractChoice(emptyContractChoice); }}
                      onChange={(id, name) => { setCustomerId(id); setCustomerName(name); setContractChoice(emptyContractChoice); }} />
                  </label>
                  <label>
                    <span className={labelClass}>{c.saleRef}</span>
                    <input
                      className={inputClass}
                      value={saleReference}
                      onChange={(e) => setSaleReference(e.target.value)}
                    />
                  </label>
                  <div>
                    <label>
                      <span className={labelClass}>{c.saleDate}</span>
                      <input
                        type="date"
                        className={inputClass}
                        value={saleDate}
                        onChange={(e) => setSaleDate(e.target.value)}
                        aria-describedby="direct-trade-sale-date-help"
                      />
                    </label>
                    <p id="direct-trade-sale-date-help" className="mt-1 text-xs text-text-2">{c.optionalSaleDate}</p>
                  </div>
                  <label>
                    <span className={labelClass}>{c.saleTotal}</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      className={inputClass}
                      value={saleTotalAmount}
                      onChange={(e) => setSaleTotalAmount(e.target.value)}
                    />
                  </label>
                  <label>
                    <span className={labelClass}>{c.currency}</span>
                    <DirectoryField kind="currency" value={saleCurrencyCode} onChange={next => setSaleCurrencyCode(next) } required={saleTotalAmount.trim() !== ""} />
                  </label>
                </div>
              </FormSection>
            </div>

            <FormSection title={c.evidence}>
              <div className="grid gap-3 md:grid-cols-3">
                <label>
                  <span className={labelClass}>{c.purchaseFiles}</span>
                  <input
                    type="file"
                    multiple
                    className="block w-full text-xs"
                    onChange={(e) =>
                      setPurchaseFiles(Array.from(e.target.files ?? []))
                    }
                  />
                </label>
                <label>
                  <span className={labelClass}>{c.saleFiles}</span>
                  <input
                    type="file"
                    multiple
                    className="block w-full text-xs"
                    onChange={(e) =>
                      setSaleFiles(Array.from(e.target.files ?? []))
                    }
                  />
                </label>
                <label>
                  <span className={labelClass}>{c.notes}</span>
                  <textarea
                    className="min-h-20 w-full rounded-md border border-[var(--border-2)] bg-[var(--surface)] p-2 text-sm outline-none focus:border-[var(--accent)]"
                    value={notes}
                    maxLength={30000}
                    onChange={(e) => setNotes(e.target.value)}
                  />
                </label>
                {owner?.permissions?.includes('companies.read') && owner.permissions.includes('purchase_order.write') &&
                  <TradeContractFields locale={locale} supplierId={supplierId || undefined} customerId={customerId || undefined}
                    canReadShipments={owner.permissions.includes('shipment.read')} value={contractChoice} onChange={setContractChoice} />}
                <DirectTradeSourceMailFields value={sourceMail} onChange={setSourceMail} />
              </div>
            </FormSection>
            {error && (
              <div
                role="alert"
                className="mt-3 rounded-md bg-red-50 p-3 text-sm text-red-700"
              >
                <p>{error.message}</p>
                {error.existingRecordLink && (
                  <Link
                    href={error.existingRecordLink.href}
                    className="mt-2 inline-block font-medium underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
                  >
                    {error.existingRecordLink.label}
                  </Link>
                )}
              </div>
            )}
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button
                disabled={saving || ownerLoading || !owner || Boolean(pending)}
                className="h-9 rounded-md bg-[var(--accent)] px-5 text-sm font-medium text-white disabled:opacity-50"
              >
                {saving ? c.saving : c.save}
              </button>
              <button type="submit" value="draft" disabled={saving || ownerLoading || !owner || Boolean(pending)} className="h-9 rounded-md border border-border-2 px-4 text-sm font-medium disabled:opacity-50">
                {draftCopy[locale].save}
              </button>
            </div>
          </form>
        )}

        <div className="overflow-hidden rounded-lg border border-[var(--border-1)] bg-[var(--surface)]">
          <div className="flex flex-wrap items-end gap-3 border-b border-[var(--border-1)] p-3">
            <label className="flex min-w-56 flex-1 flex-col gap-1 text-xs font-medium text-[var(--text-2)]">
              {c.searchLabel}
              <input
                type="search"
                value={searchDraft}
                onChange={(event) => setSearchDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") applyQuery({ q: searchDraft });
                }}
                onBlur={() => {
                  if (searchDraft !== query.q) applyQuery({ q: searchDraft });
                }}
                placeholder={c.searchPlaceholder}
                className="h-9 rounded-md border border-[var(--border-2)] bg-[var(--surface)] px-3 text-sm text-[var(--text-1)] outline-none placeholder:text-[var(--text-3)] focus:border-[var(--accent)] focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-2)]">
              {c.status}
              <select
                value={query.mode}
                onChange={(event) =>
                  applyQuery({
                    mode: event.target.value as DirectTradeQuery["mode"],
                  })
                }
                className="h-9 rounded-md border border-[var(--border-2)] bg-[var(--surface)] px-2 text-sm text-[var(--text-1)]"
              >
                <option value="">{c.allModes}</option>
                <option value="historical_completed">{c.historicalShort}</option>
                <option value="direct_active">{c.activeShort}</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-2)]">
              {c.sortLabel}
              <select
                value={query.sort}
                onChange={(event) =>
                  applyQuery({ sort: event.target.value as DirectTradeSort })
                }
                className="h-9 rounded-md border border-[var(--border-2)] bg-[var(--surface)] px-2 text-sm text-[var(--text-1)]"
              >
                {DIRECT_TRADE_SORTS.map((sort) => (
                  <option key={sort} value={sort}>{sortLabels[sort]}</option>
                ))}
              </select>
            </label>
            {canReadPayments && <label className="flex flex-col gap-1 text-xs font-medium text-text-2">
              {payment.filter}
              <select value={query.paymentStatus ?? ""} onChange={event => applyQuery({ paymentStatus: event.target.value })} className="h-9 rounded-input border border-border-2 bg-surface px-2 text-sm text-text-1">
                <option value="">{tracking.any}</option>
                {paymentSides.map(side => <optgroup key={side} label={payment[side]}>
                  {paymentStates.map(status => <option key={status} value={side + "_" + status}>{payment[side]} · {paymentStateLabel(locale, status)}</option>)}
                </optgroup>)}
              </select>
            </label>}
            <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-2)]">
              {tracking.stage}
              <select value={query.trackingStage ?? ""} onChange={event => applyQuery({ trackingStage: event.target.value })} className="h-9 rounded-input border border-border-2 bg-surface px-2 text-sm text-text-1">
                <option value="">{tracking.any}</option>{TRACKING_STAGES.map((stage, index) => <option key={stage} value={stage}>{tracking.stages[index]}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-2)]">
              {tracking.arrival}
              <select value={query.arrival ?? ""} onChange={event => applyQuery({ arrival: event.target.value })} className="h-9 rounded-input border border-border-2 bg-surface px-2 text-sm text-text-1">
                <option value="">{tracking.any}</option><option value="overdue">{tracking.overdue}</option><option value="due_week">{tracking.dueWeek}</option>
              </select>
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-[var(--text-2)]">
              <input
                type="checkbox"
                checked={showVoided}
                onChange={(event) => toggleShowVoided(event.target.checked)}
              />
              {c.showVoided}
            </label>
          </div>
          {!query.mode && !query.arrival && !query.trackingStage && !query.paymentStatus && !query.voided && <DirectTradeDraftList key={query.q} query={query.q} />}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-1)] px-3 py-2 text-xs text-[var(--text-3)]">
            <span>
              {c.shownOf
                .replace("{shown}", String(visibleRecords.length))
                .replace("{total}", String(totalCount))}
            </span>
            <span>
              {hiddenVoidedCount !== null && hiddenVoidedCount > 0
                ? c.hiddenVoided.replace("{count}", String(hiddenVoidedCount))
                : ""}
            </span>
          </div>
          {loading ? (
            <p className="p-5 text-sm text-[var(--text-3)]">…</p>
          ) : visibleRecords.length === 0 ? (
            <p className="p-8 text-center text-sm text-[var(--text-3)]">
              {query.q || query.mode ? c.noMatches : c.empty}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[900px] text-sm">
                <thead className="bg-[var(--bg-subtle)] text-left text-[11px] uppercase tracking-wide text-[var(--text-3)]">
                  <tr>
                    <th className="p-3">{c.record}</th>
                    <th className="p-3">{c.supplierCol}</th>
                    <th className="p-3">{c.customerCol}</th>
                    <th className="p-3">{c.amount}</th>
                    <th className="p-3">{c.transport}</th>
                    <th className="p-3">{tracking.arrival}</th>
                    <th className="p-3">{tracking.stage}</th>
                    {canReadPayments && <th className="p-3">{payment.filter}</th>}
                    <th className="p-3">{c.status}</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRecords.map((record) => (
                    <tr
                      key={record.id}
                      className={`border-t border-[var(--border-1)] hover:bg-[var(--bg-subtle)] ${record.status === "voided" ? "opacity-60" : ""}`}
                    >
                      <td className="p-3">
                        <Link
                          className="font-semibold text-[var(--accent)]"
                          href={`/app/trade-records/${record.id}`}
                        >
                          {record.recordNo}
                        </Link>
                        <div className="text-xs text-[var(--text-3)]">
                          {record.purchaseReference ?? ""}
                        </div>
                      </td>
                      <td className="p-3 font-medium">
                        {record.supplierCompanyName}
                      </td>
                      <td className="p-3">
                        {record.customerCompanyName ?? c.noCustomer}
                      </td>
                      <td className="p-3 font-mono">
                        {record.purchaseTotalAmount
                          ? `${record.purchaseTotalAmount} ${record.purchaseCurrencyCode}`
                          : c.noCustomer}
                      </td>
                      <td className="p-3">
                        <div>{record.carrierName ?? c.noCustomer}</div>
                        {record.trackingRef && (
                          <div className="font-mono text-xs text-[var(--text-3)]">
                            {record.trackingRef}
                          </div>
                        )}
                      </td>
                      <td className="p-3 font-mono text-xs">{record.expectedArrivalDate?.slice(0, 10) ?? tracking.unknown}</td>
                      <td className="p-3">{record.trackingStage ? tracking.stages[TRACKING_STAGES.indexOf(record.trackingStage)] ?? tracking.unknown : tracking.unknown}</td>
                      {canReadPayments && <td className="p-3">
                        {paymentSides.map(side => {
                          const status = record[side === "incoming" ? "incomingPaymentStatus" : "outgoingPaymentStatus"];
                          return status && <div key={side}>{payment[side]} · {paymentStateLabel(locale, status)}</div>;
                        })}
                      </td>}
                      <td className="p-3">
                        <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-1 text-xs">
                          {record.mode === "historical_completed"
                            ? c.historicalShort
                            : c.activeShort}
                        </span>
                        <div className="mt-1 text-xs text-[var(--text-3)]">
                          {record.status === "needs_follow_up"
                            ? c.followUp
                            : record.status === "voided"
                              ? c.voided
                              : c.recorded}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {pageCount > 1 && (
            <nav className="flex items-center justify-end gap-2 border-t border-[var(--border-1)] px-3 py-2">
              <button
                type="button"
                disabled={query.page <= 1}
                onClick={() => applyQuery({ page: query.page - 1 })}
                className="h-8 rounded-md border border-[var(--border-2)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--text-1)] hover:bg-[var(--bg-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)] disabled:opacity-40"
              >
                {c.prev}
              </button>
              <span className="text-xs tabular-nums text-[var(--text-3)]">
                {query.page} / {pageCount}
              </span>
              <button
                type="button"
                disabled={query.page >= pageCount}
                onClick={() => applyQuery({ page: query.page + 1 })}
                className="h-8 rounded-md border border-[var(--border-2)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--text-1)] hover:bg-[var(--bg-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)] disabled:opacity-40"
              >
                {c.next}
              </button>
            </nav>
          )}
        </div>
      </section>
    </main>
  );
}

function FormSection({
  title,
  compact,
  children,
}: {
  title: string;
  compact?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section
      className={
        compact ? "mt-5 rounded-lg border border-[var(--border-1)] p-4" : "mt-5"
      }
    >
      <h2 className="mb-3 text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}
