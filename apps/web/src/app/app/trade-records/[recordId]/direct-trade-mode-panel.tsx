"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import type { DirectTradeRecordItem } from "@/lib/domain";
import type { Locale } from "@/lib/i18n";

const copy = {
  en: {
    active: "Move to Current",
    historical: "Return to Historical",
    title: "Trade mode",
    reason: "Reason for change",
    enable:
      "This trade will require procurement and logistics follow-up. Record stock movements and payments separately.",
    disable: "This trade will return to the historical register and leave Current follow-up.",
    inventory: "Stock movements to create",
    balances: "Balance entries to create",
    save: "Confirm change",
    cancel: "Cancel",
    blocked: "This trade has linked stock or financial movements and cannot return to Historical.",
    stale: "The trade has changed. Review the updated record and preview again.",
    failed: "Could not load the preview. Try again.",
    uncertain: "The result could not be verified. Retry the same change.",
    refused: "The change was declined. Refresh the trade to review it.",
    saved: "Trade mode updated.",
    history: "Mode change history",
    afterActive: "Current",
    afterHistorical: "Historical",
    warehouse: "Record a linked stock movement",
  },
  ru: {
    active: "Перевести в текущие",
    historical: "Вернуть в исторические",
    title: "Режим сделки",
    reason: "Причина перевода",
    enable:
      "Сделка потребует продолжения работы закупок и логистики. Складские движения и платежи регистрируются отдельно.",
    disable: "Сделка вернётся в исторический реестр и выйдет из списка текущих.",
    inventory: "Будет создано складских движений",
    balances: "Будет создано балансовых записей",
    save: "Подтвердить перевод",
    cancel: "Отмена",
    blocked: "По сделке есть складские или финансовые движения. Вернуть её в исторические нельзя.",
    stale: "Сделка изменилась. Проверьте обновлённую карточку и повторите предпросмотр.",
    failed: "Не удалось загрузить предпросмотр. Попробуйте ещё раз.",
    uncertain: "Результат не подтверждён. Повторите тот же перевод.",
    refused: "Перевод отклонён. Обновите карточку сделки.",
    saved: "Режим сделки изменён.",
    history: "История переводов",
    afterActive: "Текущая",
    afterHistorical: "Историческая",
    warehouse: "Записать складское движение по сделке",
  },
  he: {
    active: "העברה לעסקאות נוכחיות",
    historical: "החזרה לעסקאות היסטוריות",
    title: "סוג העסקה",
    reason: "סיבת השינוי",
    enable: "העסקה תדרוש המשך טיפול ברכש ובלוגיסטיקה. תנועות מלאי ותשלומים נרשמים בנפרד.",
    disable: "העסקה תחזור למרשם ההיסטורי ותצא מרשימת העסקאות הנוכחיות.",
    inventory: "תנועות מלאי שייווצרו",
    balances: "רשומות יתרה שייווצרו",
    save: "אישור השינוי",
    cancel: "ביטול",
    blocked: "לעסקה יש תנועות מלאי או תנועות כספיות מקושרות ולכן אי אפשר להחזיר אותה למרשם ההיסטורי.",
    stale: "העסקה השתנתה. יש לבדוק את הרשומה המעודכנת ולפתוח שוב תצוגה מקדימה.",
    failed: "טעינת התצוגה המקדימה נכשלה. אפשר לנסות שוב.",
    uncertain: "לא ניתן לאמת את התוצאה. יש לנסות שוב את אותו שינוי.",
    refused: "השינוי נדחה. יש לרענן את העסקה.",
    saved: "סוג העסקה עודכן.",
    history: "היסטוריית שינויים",
    afterActive: "נוכחית",
    afterHistorical: "היסטורית",
    warehouse: "רישום תנועת מלאי מקושרת",
  },
} as const;

type Preview = {
  fromMode: DirectTradeRecordItem["mode"];
  toMode: DirectTradeRecordItem["mode"];
  previewHash: string;
  expectedUpdatedAt: string;
  inventoryMovementsToCreate: number;
  balanceEntriesToCreate: number;
  blockedByMovements: boolean;
};

export function DirectTradeModePanel({
  record,
  canChange,
  canPostStock,
  locale,
}: {
  record: DirectTradeRecordItem;
  canChange: boolean;
  canPostStock: boolean;
  locale: Locale;
}) {
  const c = copy[locale];
  const router = useRouter();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const inFlight = useRef(false);
  const pending = useRef<{ key: string; body: string } | null>(null);
  const live = record.status === "recorded" || record.status === "needs_follow_up";
  const historical = record.mode === "historical_completed";
  const stock = live && !historical && canPostStock;
  if (!(live && canChange) && !stock && !record.modeHistory?.length) return null;
  const path = `/api/proxy/direct-trade-records/${encodeURIComponent(record.id)}`;

  async function open() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`${path}/mode-preview`, {
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) throw new Error();
      const plan: Preview = await response.json();
      if (plan.fromMode !== record.mode || plan.expectedUpdatedAt !== record.updatedAt) {
        setMessage(c.stale);
        router.refresh();
      } else {
        setPreview(plan);
      }
    } catch {
      setMessage(c.failed);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function confirm(event: FormEvent) {
    event.preventDefault();
    if (!preview || preview.blockedByMovements || !reason.trim() || inFlight.current) return;
    const attempt = pending.current ?? {
      key: crypto.randomUUID(),
      body: JSON.stringify({ toMode: preview.toMode, previewHash: preview.previewHash, reason: reason.trim() }),
    };
    pending.current = attempt;
    inFlight.current = true;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`${path}/mode`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "Idempotency-Key": attempt.key },
        body: attempt.body,
        signal: AbortSignal.timeout(20_000),
      });
      if (response.ok) {
        pending.current = null;
        setPreview(null);
        setSaved(true);
        router.refresh();
      } else if (response.status >= 500) {
        setMessage(c.uncertain);
      } else {
        const error = await response.json().catch(() => ({}));
        pending.current = null;
        setPreview(null);
        setMessage(
          error.code === "DIRECT_TRADE_HAS_MOVEMENTS"
            ? c.blocked
            : error.code === "DIRECT_TRADE_CHANGED"
              ? c.stale
              : c.refused,
        );
        router.refresh();
      }
    } catch {
      setMessage(c.uncertain);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="space-y-3 rounded-lg border border-[var(--border-1)] bg-[var(--surface)] p-4 text-sm">
      <h2 className="font-semibold">{c.title}</h2>
      {stock && (
        <Link
          className="block text-[var(--accent)] underline"
          href={`/app/inventory-movements?sourceTrade=${encodeURIComponent(record.recordNo)}`}
        >
          {c.warehouse}
        </Link>
      )}
      {live && canChange && !preview && !saved && (
        <button type="button" className="text-[var(--accent)] underline" onClick={open} disabled={busy}>
          {historical ? c.active : c.historical}
        </button>
      )}
      {preview && (
        <form className="space-y-3" onSubmit={confirm}>
          {preview.blockedByMovements ? (
            <p role="alert">{c.blocked}</p>
          ) : (
            <>
              <p>{preview.toMode === "direct_active" ? c.enable : c.disable}</p>
              <dl>
                <div className="flex justify-between gap-2">
                  <dt>{c.inventory}</dt>
                  <dd>{preview.inventoryMovementsToCreate}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt>{c.balances}</dt>
                  <dd>{preview.balanceEntriesToCreate}</dd>
                </div>
              </dl>
              <label className="block">
                {c.reason}
                <textarea
                  className="mt-1 block w-full rounded-md border border-[var(--border-2)] bg-[var(--surface)] p-2"
                  required
                  maxLength={1000}
                  value={reason}
                  disabled={busy || Boolean(pending.current)}
                  onChange={(event) => setReason(event.target.value)}
                />
              </label>
            </>
          )}
          <div className="flex flex-wrap gap-2">
            {!preview.blockedByMovements && (
              <button
                className="min-h-9 rounded-md bg-[var(--accent)] px-3 text-white"
                type="submit"
                disabled={busy || !reason.trim()}
              >
                {c.save}
              </button>
            )}
            <button
              className="min-h-9 rounded-md border border-[var(--border-2)] px-3"
              type="button"
              disabled={busy || Boolean(pending.current)}
              onClick={() => {
                setPreview(null);
                setReason("");
                setMessage("");
              }}
            >
              {c.cancel}
            </button>
          </div>
        </form>
      )}
      {message && <p role="alert">{message}</p>}
      {saved && <p role="status">{c.saved}</p>}
      {!!record.modeHistory?.length && (
        <details>
          <summary className="cursor-pointer">{c.history}</summary>
          <ol className="mt-2 space-y-2">
            {record.modeHistory.map((change) => (
              <li className="border-t border-[var(--border-1)] pt-2" key={change.id}>
                <p>
                  {change.toMode === "direct_active" ? c.afterActive : c.afterHistorical} ·{" "}
                  <bdi>{change.actorLogin}</bdi> ·{" "}
                  <time dateTime={change.createdAt}>{new Date(change.createdAt).toLocaleString(locale)}</time>
                </p>
                <p className="break-words">{change.reason}</p>
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}
