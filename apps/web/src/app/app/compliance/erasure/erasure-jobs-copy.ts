import type { Locale } from '@/lib/i18n';

export type ErasureStatus = 'pending' | 'in_progress' | 'completed' | 'failed';
export type ErasureScope = 'auth_user' | 'crm_contacts' | 'audit_actor' | 'email_logs';
type Copy = {
  eyebrow: string; title: string; description: string; empty: string;
  requestedBy: string; created: string; completed: string; execute: string; executing: string;
  confirm: (email: string) => string; executeFailed: string; errorDetail: string; unknownError: string; unknownScope: string; unknownStatus: string;
  status: Record<ErasureStatus, string>; scope: Record<ErasureScope, string>;
};
export const ERASURE_DATE_LOCALE: Record<Locale, string> = { ru: 'ru-RU', en: 'en-GB', he: 'he-IL' };
export function erasureLabel(labels: Record<string, string>, value: string, unknown: string): string {
  return Object.prototype.hasOwnProperty.call(labels, value) ? labels[value]! : unknown;
}
export const ERASURE_JOBS_COPY: Record<Locale, Copy> = {
  en: {
    eyebrow: 'Compliance · Personal data', title: 'Personal data erasure jobs', description: 'Jobs are created automatically when an erasure DSAR is completed. Review and execute each job manually.', empty: 'No erasure jobs found.',
    requestedBy: 'Requested by', created: 'Created', completed: 'Completed', execute: 'Execute', executing: 'Executing…',
    confirm: email => `This will permanently anonymize personal data for ${email}. This cannot be undone.`, executeFailed: 'Failed to execute erasure job', errorDetail: 'Error detail', unknownError: 'Unknown error', unknownScope: 'Unknown scope', unknownStatus: 'Unknown status',
    status: { pending: 'Pending', in_progress: 'In progress', completed: 'Completed', failed: 'Failed' },
    scope: { auth_user: 'User account', crm_contacts: 'CRM contacts', audit_actor: 'Audit actor', email_logs: 'Email logs' },
  },
  ru: {
    eyebrow: 'Защита персональных данных', title: 'Задания на удаление персональных данных', description: 'Задания создаются автоматически после завершения запроса DSAR на удаление. Проверьте и выполните каждое задание вручную.', empty: 'Заданий на удаление пока нет.',
    requestedBy: 'Запросил', created: 'Создано', completed: 'Завершено', execute: 'Выполнить', executing: 'Выполняется…',
    confirm: email => `Персональные данные ${email} будут необратимо обезличены. Это действие нельзя отменить.`, executeFailed: 'Не удалось выполнить задание на удаление', errorDetail: 'Сведения об ошибке', unknownError: 'Неизвестная ошибка', unknownScope: 'Неизвестная область', unknownStatus: 'Неизвестный статус',
    status: { pending: 'Ожидает выполнения', in_progress: 'Выполняется', completed: 'Завершено', failed: 'Ошибка' },
    scope: { auth_user: 'Учётная запись', crm_contacts: 'Контакты CRM', audit_actor: 'Участник аудита', email_logs: 'Журналы почты' },
  },
  he: {
    eyebrow: 'הגנה על מידע אישי', title: 'משימות למחיקת מידע אישי', description: 'משימות נוצרות אוטומטית לאחר השלמת בקשת DSAR למחיקה. יש לבדוק ולבצע כל משימה באופן ידני.', empty: 'לא נמצאו משימות מחיקה.',
    requestedBy: 'התבקש על ידי', created: 'נוצר', completed: 'הושלם', execute: 'ביצוע', executing: 'מתבצע…',
    confirm: email => `המידע האישי של ${email} יהפוך לאנונימי לצמיתות. לא ניתן לבטל פעולה זו.`, executeFailed: 'לא ניתן לבצע את משימת המחיקה', errorDetail: 'פרטי שגיאה', unknownError: 'שגיאה לא ידועה', unknownScope: 'תחום לא ידוע', unknownStatus: 'סטטוס לא ידוע',
    status: { pending: 'ממתין לביצוע', in_progress: 'בביצוע', completed: 'הושלם', failed: 'נכשל' },
    scope: { auth_user: 'חשבון משתמש', crm_contacts: 'אנשי קשר CRM', audit_actor: 'מבצע ביומן הביקורת', email_logs: 'יומני דואר' },
  },
};
