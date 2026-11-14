import type { Locale } from '@/lib/i18n';
import type { DemandGroupStatus, SupplierInquiryStatus, SupplierOfferStatus, PurchaseOrderStatus } from '@/lib/domain';

type StatusLabels<T extends string> = Record<T, string> & Record<string, string>;
type Copy = {
  comparisons: string; groups: string; items: string; base: string; deadline: string; created: string;
  emptyTitle: string; emptyBody: string; days: string; unknown: string;
  start: string; starting: string; approve: string; approving: string; approved: string; reject: string; rejecting: string; updateFailed: string;
  comparison: StatusLabels<DemandGroupStatus>; inquiry: StatusLabels<SupplierInquiryStatus>;
  offer: StatusLabels<SupplierOfferStatus>; purchase: StatusLabels<PurchaseOrderStatus>;
};
export const PROCUREMENT_DATE_LOCALE: Record<Locale, string> = { ru: 'ru-RU', en: 'en-GB', he: 'he-IL' };
export function procurementStatusLabel(labels: Record<string, string>, status: string, unknown: string): string {
  return Object.prototype.hasOwnProperty.call(labels, status) ? labels[status]! : unknown;
}
export const PROCUREMENT_COPY: Record<Locale, Copy> = {
  en: {
    comparisons: 'Comparisons', groups: 'Groups', items: 'Items', base: 'Base currency', deadline: 'Deadline', created: 'Created',
    emptyTitle: 'No comparisons yet', emptyBody: 'Group unsourced demand into a side-by-side matrix to evaluate supplier offers.', days: 'days', unknown: 'Unknown status',
    start: 'Start review', starting: 'Starting review…', approve: 'Approve for award', approving: 'Approving…', approved: 'Approved for supplier award', reject: 'Reject offer', rejecting: 'Rejecting…', updateFailed: 'Unable to update offer status',
    comparison: { open: 'Open', awarded: 'Awarded', closed: 'Closed' },
    inquiry: { draft: 'Draft', sent: 'Sent', partially_answered: 'Partially answered', answered: 'Answered', responded: 'Response received', closed: 'Closed', expired: 'Expired', cancelled: 'Cancelled' },
    offer: { draft: 'Draft', submitted: 'Submitted', received: 'Received', under_review: 'Under review', reviewed: 'Approved for award', selected: 'Selected', rejected: 'Rejected', converted: 'Converted to PO', closed: 'Closed', expired: 'Expired' },
    purchase: { historical_executed: 'Historically completed', draft: 'Draft', sent: 'Sent to supplier', supplier_exception: 'Supplier exception', confirmed: 'Confirmed', confirmed_by_supplier: 'Confirmed by supplier', partial_ready: 'Partially ready', in_transit: 'In transit', partially_received: 'Partially received', received: 'Received', closed: 'Closed', cancelled: 'Cancelled', on_hold: 'On hold' },
  },
  ru: {
    comparisons: 'Сравнения', groups: 'Группы', items: 'Позиции', base: 'Базовая валюта', deadline: 'Срок', created: 'Создано',
    emptyTitle: 'Сравнений пока нет', emptyBody: 'Объедините необеспеченный спрос в сравнительную таблицу предложений поставщиков.', days: 'дн.', unknown: 'Неизвестный статус',
    start: 'Начать проверку', starting: 'Начинаем проверку…', approve: 'Допустить к выбору поставщика', approving: 'Подтверждаем…', approved: 'Допущено к выбору поставщика', reject: 'Отклонить предложение', rejecting: 'Отклоняем…', updateFailed: 'Не удалось изменить статус предложения',
    comparison: { open: 'Открыто', awarded: 'Поставщик выбран', closed: 'Закрыто' },
    inquiry: { draft: 'Черновик', sent: 'Отправлен', partially_answered: 'Частичный ответ', answered: 'Получен ответ', responded: 'Получен ответ', closed: 'Закрыт', expired: 'Срок истёк', cancelled: 'Отменён' },
    offer: { draft: 'Черновик', submitted: 'Подано', received: 'Получено', under_review: 'На проверке', reviewed: 'Допущено к выбору', selected: 'Выбрано', rejected: 'Отклонено', converted: 'Создан заказ поставщику', closed: 'Закрыто', expired: 'Срок истёк' },
    purchase: { historical_executed: 'Исполнен ранее', draft: 'Черновик', sent: 'Отправлен поставщику', supplier_exception: 'Исключение поставщика', confirmed: 'Подтверждён', confirmed_by_supplier: 'Подтверждён поставщиком', partial_ready: 'Частично готов', in_transit: 'В пути', partially_received: 'Частично получен', received: 'Получен', closed: 'Закрыт', cancelled: 'Отменён', on_hold: 'Приостановлен' },
  },
  he: {
    comparisons: 'השוואות', groups: 'קבוצות', items: 'פריטים', base: 'מטבע בסיס', deadline: 'מועד אחרון', created: 'נוצר',
    emptyTitle: 'אין השוואות עדיין', emptyBody: 'רכזו דרישות ללא מקור אספקה בטבלת השוואה כדי להעריך הצעות ספקים.', days: 'ימים', unknown: 'סטטוס לא ידוע',
    start: 'התחלת בדיקה', starting: 'מתחיל בדיקה…', approve: 'אישור לבחירת ספק', approving: 'מאשר…', approved: 'מאושר לבחירת ספק', reject: 'דחיית הצעה', rejecting: 'דוחה…', updateFailed: 'לא ניתן לעדכן את סטטוס ההצעה',
    comparison: { open: 'פתוח', awarded: 'נבחר ספק', closed: 'סגור' },
    inquiry: { draft: 'טיוטה', sent: 'נשלח', partially_answered: 'מענה חלקי', answered: 'התקבל מענה', responded: 'התקבל מענה', closed: 'סגור', expired: 'פג תוקף', cancelled: 'בוטל' },
    offer: { draft: 'טיוטה', submitted: 'הוגש', received: 'התקבל', under_review: 'בבדיקה', reviewed: 'מאושר לבחירה', selected: 'נבחר', rejected: 'נדחה', converted: 'נוצרה הזמנת רכש', closed: 'סגור', expired: 'פג תוקף' },
    purchase: { historical_executed: 'הושלם בעבר', draft: 'טיוטה', sent: 'נשלח לספק', supplier_exception: 'חריגת ספק', confirmed: 'אושר', confirmed_by_supplier: 'אושר על ידי הספק', partial_ready: 'מוכן חלקית', in_transit: 'בדרך', partially_received: 'התקבל חלקית', received: 'התקבל', closed: 'סגור', cancelled: 'בוטל', on_hold: 'מושהה' },
  },
};
