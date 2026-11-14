'use client';
import { useLocale } from './providers';

const COPY = {
  en: { unknown: 'The result of the earlier request is not confirmed. Do not repeat the change.', reconcile: 'Current status is an observation, not proof of which request changed it. If the result remains uncertain, ask an administrator to reconcile the attempt before making another change. Reloading does not unlock it.', storage: 'Recovery storage is unavailable. No new request can start; enable browser storage and reload.', denied: 'Status access or the request was denied. The earlier result remains unresolved.', unavailable: 'Current status could not be read. Try the read-only check again.', check: 'Check current status', checking: 'Checking…', current: 'Current status' },
  ru: { unknown: 'Результат предыдущего запроса не подтверждён. Не повторяйте изменение.', reconcile: 'Текущий статус не доказывает, какой запрос его изменил. Если результат остаётся неизвестным, попросите администратора сверить попытку перед новым изменением. Перезагрузка не снимает блокировку.', storage: 'Хранилище восстановления недоступно. Новый запрос не запущен; разрешите хранение данных в браузере и перезагрузите страницу.', denied: 'Нет доступа к статусу или запрос отклонён. Результат предыдущей попытки остаётся неизвестным.', unavailable: 'Не удалось прочитать текущий статус. Повторите проверку без изменения данных.', check: 'Проверить текущий статус', checking: 'Проверяем…', current: 'Текущий статус' },
  he: { unknown: 'תוצאת הבקשה הקודמת אינה מאומתת. אין לחזור על השינוי.', reconcile: 'הסטטוס הנוכחי אינו מוכיח איזו בקשה שינתה אותו. אם התוצאה אינה ברורה, יש לבקש ממנהל לבדוק את הניסיון לפני שינוי נוסף. טעינה מחדש אינה מסירה את החסימה.', storage: 'אחסון השחזור אינו זמין. לא ניתן להתחיל בקשה חדשה; יש לאפשר אחסון בדפדפן ולטעון מחדש.', denied: 'הגישה לסטטוס או הבקשה נדחתה. תוצאת הניסיון הקודם עדיין אינה ידועה.', unavailable: 'לא ניתן לקרוא את הסטטוס הנוכחי. אפשר לנסות שוב את הבדיקה לקריאה בלבד.', check: 'בדיקת הסטטוס הנוכחי', checking: 'בודק…', current: 'סטטוס נוכחי' },
};
export function LegacyMutationNotice({ issue, unknown, busy, currentStatus, onCheck }: { issue: 'storage' | 'unknown' | 'denied' | 'unavailable' | null; unknown: boolean; busy: boolean; currentStatus: string | null; onCheck: () => void }) {
  const { locale } = useLocale();
  const copy = COPY[locale];
  if (!unknown && !issue) return null;
  return <div role="status" className="space-y-2 rounded-lg border border-[var(--border-1)] bg-[var(--surface)] p-3 text-sm text-[var(--text-1)]">
    <p>{copy[issue ?? 'unknown']}</p>
    {unknown && <p>{copy.reconcile}</p>}
    {currentStatus && <p>{copy.current}: <bdi>{currentStatus}</bdi></p>}
    <button type="button" disabled={busy} onClick={onCheck} className="min-h-10 rounded-lg border border-[var(--border-1)] px-3 py-2 font-medium focus-visible:outline focus-visible:outline-2 disabled:opacity-60">{busy ? copy.checking : copy.check}</button>
  </div>;
}
