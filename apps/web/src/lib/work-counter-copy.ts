import type { Locale } from './i18n';

export const WORK_COUNTER_COPY = {
  ru: {
    inboxDashboard:
      'Основное число — видимые вам диалоги без решения. Ниже отдельно показаны непрочитанные диалоги и связанные активные задачи, требующие вашего действия.',
    inboxUntriagedBadge: 'Входящие без решения: {count}',
    dashboardMine:
      'Ваши активные задачи: вы исполнитель, ответственный или автор. Ниже показаны первые четыре.',
    dashboardMore: 'Ещё {count} в полной очереди',
    myWorkMine:
      'Сводка — ваши активные задачи. Фильтры «Только исключения» и «Только без движения» сужают список, но не меняют сводку.',
    myWorkAll:
      'Сводка — активные задачи всей компании. Фильтры «Только исключения» и «Только без движения» сужают список, но не меняют сводку.',
    reportsAllActive:
      'Все активные задачи всей компании. Компания, поиск и сторона ожидания сужают эту очередь; флажки исключений и просрочки — только соответствующие списки.',
    reportsExceptions:
      'Часть той же очереди: задачи с причиной исключения или открытым уведомлением.',
  },
  en: {
    inboxDashboard:
      'The main number is visible Inbox threads not yet triaged. The supporting numbers separately show threads unread by you and linked active tasks requiring your action.',
    inboxUntriagedBadge: 'Untriaged Inbox: {count}',
    dashboardMine:
      'Your active tasks: you are the assignee, responsible person, or creator. The first four are shown below.',
    dashboardMore: '{count} more in the full queue',
    myWorkMine:
      'Summary: your active tasks. “Exceptions only” and “No movement only” narrow the list without changing the summary.',
    myWorkAll:
      'Summary: all active company tasks. “Exceptions only” and “No movement only” narrow the list without changing the summary.',
    reportsAllActive:
      'All active company tasks. Company, search, and waiting party narrow this queue; exception and overdue toggles affect only their respective lists.',
    reportsExceptions:
      'A subset of the same queue: tasks with an exception reason or an open alert.',
  },
  he: {
    inboxDashboard:
      'המספר הראשי הוא שרשורי דואר נכנס הגלויים לך שטרם מוינו. המספרים הנוספים מציגים בנפרד שרשורים שלא קראת ומשימות פעילות מקושרות הדורשות פעולה שלך.',
    inboxUntriagedBadge: 'דואר נכנס שטרם מוין: {count}',
    dashboardMine:
      'המשימות הפעילות שלך: את/ה מבצע/ת, אחראי/ת או יוצר/ת. ארבע הראשונות מוצגות למטה.',
    dashboardMore: 'עוד {count} בתור המלא',
    myWorkMine:
      'הסיכום מציג את המשימות הפעילות שלך. „חריגים בלבד” ו„ללא תנועה בלבד” מצמצמים את הרשימה בלי לשנות את הסיכום.',
    myWorkAll:
      'הסיכום מציג את כל המשימות הפעילות בחברה. „חריגים בלבד” ו„ללא תנועה בלבד” מצמצמים את הרשימה בלי לשנות את הסיכום.',
    reportsAllActive:
      'כל המשימות הפעילות בחברה. חברה, חיפוש וצד ממתין מצמצמים תור זה; מתגי חריגים ואיחור משפיעים רק על הרשימות המתאימות.',
    reportsExceptions:
      'תת־קבוצה של אותו תור: משימות עם סיבת חריגה או התראה פתוחה.',
  },
} as const satisfies Record<Locale, Record<string, string>>;

export function formatInboxUntriagedBadge(
  locale: Locale,
  count: number,
): string {
  return WORK_COUNTER_COPY[locale].inboxUntriagedBadge.replace(
    '{count}',
    String(count),
  );
}
