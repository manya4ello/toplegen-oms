"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { InboxThreadWorkspace } from "@/lib/domain";
const copy: Record<string, [string, string, string]> = {
  handled: ["Письмо уже отработано", "Already handled", "ההודעה טופלה"],
  preview: [
    "Предпросмотр: найдено совпадение",
    "Preview: matching record found",
    "תצוגה מקדימה: נמצאה התאמה",
  ],
  differences: ["Требует сверки", "Needs review", "נדרשת בדיקה"],
  new: ["Новое письмо", "New email", "הודעה חדשה"],
  undone: ["Пометка снята", "Match revoked", "ההתאמה בוטלה"],
  undo: ["Вернуть во входящие", "Return to inbox", "החזרה לדואר נכנס"],
  error: [
    "Не удалось вернуть письмо",
    "Could not restore email",
    "שחזור ההודעה נכשל",
  ],
  no_match: ["Запись не найдена", "No matching record", "לא נמצאה רשומה"],
  ambiguous: [
    "Несколько возможных записей",
    "Multiple possible records",
    "נמצאו מספר רשומות",
  ],
  sender_unknown: [
    "Компания отправителя не подтверждена",
    "Sender company unconfirmed",
    "חברת השולח לא אומתה",
  ],
  all_items_match: [
    "Все указанные позиции совпали",
    "All stated lines match",
    "כל השורות תואמות",
  ],
  same_document: [
    "Совпадает исходный файл",
    "Identical source file",
    "קובץ המקור זהה",
  ],
  attachment: [
    "Содержимое вложения требует сверки",
    "Check attachment contents",
    "בדקו את הקובץ המצורף",
  ],
  unverified_text: [
    "В письме есть непроверенный текст",
    "Review additional message text",
    "בדקו טקסט נוסף בהודעה",
  ],
  insufficient_detail: [
    "Недостаточно данных для закрытия",
    "Insufficient evidence to close",
    "אין מספיק מידע לסגירה",
  ],
  item: ["Позиция", "Item", "פריט"],
  quantity: ["Количество", "Quantity", "כמות"],
  price: ["Цена или валюта", "Price or currency", "מחיר או מטבע"],
  due: ["Срок", "Due date", "מועד"],
  unit: ["Единица измерения", "Unit", "יחידה"],
  repeated_item: ["Позиция повторяется", "Repeated item", "פריט מופיע פעמיים"],
  multiple_messages: [
    "Несколько сообщений",
    "Multiple messages",
    "מספר הודעות",
  ],
  too_large: [
    "Требуется ручная сверка",
    "Manual review required",
    "נדרשת בדיקה ידנית",
  ],
  match_revoked: ["Пометка снята", "Match revoked", "ההתאמה בוטלה"],
  match_already_applied: ["Совпадение уже применено", "Match already applied", "ההתאמה כבר הוחלה"],
  thread_not_open: ["Письмо вне очереди открытых", "Email is outside the open queue", "ההודעה מחוץ לתור הפתוח"],
  thread_already_linked: ["Письмо уже связано с записью", "Email already linked to a record", "ההודעה כבר מקושרת לרשומה"],
  capture_missing_or_ambiguous: ["Нет однозначной записи разбора", "No unique intake record", "אין רישום קליטה יחיד"],
  capture_escaped: ["Разбор ранее вышел из-под контроля", "Intake previously escaped tracking", "הטיפול יצא ממעקב בעבר"],
  capture_not_open: ["Разбор в другом состоянии", "Intake is outside the active queue", "הקליטה מחוץ לתור הפעיל"],
  task_missing: ["Не найдена задача", "Task missing", "לא נמצאה משימה"],
  task_not_open: ["Задача вне очереди открытых", "Task is outside the open queue", "המשימה מחוץ לתור הפתוח"],
  task_already_canceled: ["Задача уже отменена", "Task already canceled", "המשימה כבר בוטלה"],
  task_already_completed: ["Задача уже выполнена", "Task already completed", "המשימה כבר הושלמה"],
  task_non_inbox_source: ["Задача создана вне разбора письма", "Task created outside email intake", "המשימה נוצרה מחוץ לקליטת הדואר"],
  task_business_linked: ["Задача уже связана с рабочей записью", "Task already linked to a business record", "המשימה כבר מקושרת לרשומה עסקית"],
  task_human_modified: ["С задачей работал сотрудник", "Staff activity on the task", "עובד טיפל במשימה"],
  task_protected_handoff: ["Передача задачи уже принята или эскалирована", "Task handoff accepted or escalated", "העברת המשימה התקבלה או הוסלמה"],
};

export function formatWorkMatchReasons(reasons: string[], locale: string) {
  const index = locale === "ru" ? 0 : locale === "he" ? 2 : 1;
  return reasons
    .map((reason) => {
      const [code, ...rest] = reason.split(":");
      return [copy[code!]?.[index] ?? code, ...rest].join(" · ");
    })
    .join(", ");
}

export function WorkMatchPanel({
  match,
  locale,
  threadId,
  canWrite,
}: {
  match: NonNullable<InboxThreadWorkspace["workMatch"]>;
  locale: string;
  threadId: string;
  canWrite: boolean;
}) {
  const index = locale === "ru" ? 0 : locale === "he" ? 2 : 1;
  const t = (s: string) => copy[s]?.[index] ?? s;
  const router = useRouter(),
    [pending, setPending] = useState(false),
    [failed, setFailed] = useState(false);
  async function undo() {
    setPending(true);
    try {
      const res = await fetch(
        "/api/proxy/inbox/threads/" +
          encodeURIComponent(threadId) +
          "/work-match/undo",
        { method: "POST" },
      );
      if (!res.ok) throw Error();
      setFailed(false);
      router.refresh();
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }
  return (
    <section className="rounded-input border border-border-1 bg-surface px-3 py-2 text-sm">
      <strong>
        {t(
          match.revoked
            ? "undone"
            : match.state === "handled" && !match.applied
              ? "preview"
              : match.state,
        )}
      </strong>
      {match.target && <span> · {match.target.number}</span>}
      <p>{formatWorkMatchReasons(match.reasons, locale)}</p>
      {canWrite && match.applied && !match.revoked && (
        <button
          type="button"
          disabled={pending}
          onClick={undo}
          className="underline"
        >
          {t("undo")}
        </button>
      )}
      {failed && <p role="alert">{t("error")}</p>}
    </section>
  );
}
