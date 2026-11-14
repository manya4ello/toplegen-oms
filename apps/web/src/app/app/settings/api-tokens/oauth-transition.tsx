import type { Locale } from '@/lib/i18n';

export const OAUTH_TRANSITION_COPY = {
  ru: {
    legacy: 'Старый режим — требуется переподключение', rotating: 'Обновлённый режим', unknown: 'Режим неизвестен',
    id: 'ID подключения', help: 'Как перейти на обновлённый режим',
    steps: [
      'Во внешнем приложении создайте новую регистрацию клиента с адресом MCP ниже. Повторный вход со старой регистрацией сохранит старый режим.',
      'Войдите в Toplegen и подтвердите доступ для нового подключения.',
      'Обновите эту страницу: найдите новую строку с обновлённым режимом. Выполните из внешнего приложения безопасный запрос только на чтение. Дата последнего использования сама по себе не подтверждает успешный запрос.',
      'Только после проверки отдельно отключите старое подключение по его ID. Совпадение названий не означает, что одно подключение заменило другое.',
    ],
    note: 'До отдельного отключения старое подключение продолжает работать. Если приложение повторно использует старую регистрацию, попросите его администратора создать новую — одного Reconnect недостаточно.',
    unknownNote: 'Система не сообщила распознанный режим. Не отключайте это подключение только на основании этой отметки.',
  },
  en: {
    legacy: 'Legacy mode — reconnect required', rotating: 'Updated mode', unknown: 'Unknown mode',
    id: 'Connection ID', help: 'How to switch to updated mode',
    steps: [
      'Create a new client registration in your external application using the MCP address below. Signing in again with the old registration keeps legacy mode.',
      'Sign in to Toplegen and approve access for the new connection.',
      'Refresh this page and find the new row marked Updated mode. Run a safe read-only request from your external application. Last used time alone does not prove a successful request.',
      'Only after verification, disconnect the old connection separately by its ID. Matching names do not mean that one connection replaced another.',
    ],
    note: 'The old connection keeps working until you disconnect it separately. If the application reuses its old registration, ask its administrator for a new registration — Reconnect alone is not enough.',
    unknownNote: 'The system did not report a recognized mode. Do not disconnect this connection based only on this label.',
  },
  he: {
    legacy: 'מצב ישן — נדרש חיבור מחדש', rotating: 'מצב מעודכן', unknown: 'מצב לא ידוע',
    id: 'מזהה חיבור', help: 'כיצד לעבור למצב מעודכן',
    steps: [
      'צרו רישום לקוח חדש ביישום החיצוני עם כתובת MCP שלהלן. כניסה מחדש עם הרישום הישן משאירה את המצב הישן.',
      'היכנסו ל-Toplegen ואשרו גישה לחיבור החדש.',
      'רעננו את הדף ומצאו שורה חדשה במצב מעודכן. בצעו בקשת קריאה בלבד מתוך היישום החיצוני. מועד השימוש האחרון לבדו אינו הוכחה לבקשה מוצלחת.',
      'רק לאחר הבדיקה, נתקו בנפרד את החיבור הישן לפי המזהה שלו. שמות זהים אינם מוכיחים שחיבור אחד החליף אחר.',
    ],
    note: 'החיבור הישן ממשיך לפעול עד לניתוק נפרד. אם היישום משתמש שוב ברישום הישן, בקשו ממנהל היישום ליצור רישום חדש — Reconnect לבדו אינו מספיק.',
    unknownNote: 'המערכת לא דיווחה על מצב מוכר. אין לנתק את החיבור על סמך תווית זו בלבד.',
  },
} satisfies Record<Locale, { legacy: string; rotating: string; unknown: string; id: string; help: string; steps: string[]; note: string; unknownNote: string }>;

export function OAuthTransition({ locale, refreshPolicy, resourceUrl }: { locale: Locale; refreshPolicy?: string | null; resourceUrl: string }) {
  const c = OAUTH_TRANSITION_COPY[locale];
  const mode = refreshPolicy === 'legacy_stable_v1' ? 'legacy' : refreshPolicy === 'rotating_v2' ? 'rotating' : 'unknown';
  return <div className="mt-2 min-w-0 max-w-full [overflow-wrap:anywhere] text-sm" dir={locale === 'he' ? 'rtl' : 'ltr'}>
    <p className={mode === 'legacy' ? 'font-medium text-tone-warning-fg' : 'font-medium text-text-2'}>{c[mode]}</p>
    {mode === 'unknown' && <p className="mt-1 max-w-prose text-xs leading-5 text-text-2">{c.unknownNote}</p>}
    {mode === 'legacy' && <details className="mt-2 min-w-0">
      <summary className="w-fit max-w-full cursor-pointer text-accent underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border">{c.help}</summary>
      <ol className="mt-3 max-w-prose list-decimal space-y-2 ps-5 text-text-2">{c.steps.map(step => <li key={step}>{step}</li>)}</ol>
      <code className="mt-3 block max-w-full break-all text-xs text-text-1" dir="ltr">{resourceUrl}</code>
      <p className="mt-3 max-w-prose text-xs leading-5 text-text-2">{c.note}</p>
    </details>}
  </div>;
}
