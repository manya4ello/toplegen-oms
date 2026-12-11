import type { Locale } from '@/lib/i18n';

export const documentTableCopy = {
  en: { title: 'Documents', count: 'Total documents', document: 'Document', type: 'Type', status: 'Status', files: 'Files', updated: 'Updated', empty: 'No documents found.', error: 'Could not load documents.', technical: 'Technical ID', other: 'Other', statuses: { draft: 'Draft', issued: 'Issued', received: 'Received' } },
  ru: { title: 'Документы', count: 'Всего документов', document: 'Документ', type: 'Тип', status: 'Статус', files: 'Файлы', updated: 'Обновлён', empty: 'Документы не найдены.', error: 'Не удалось загрузить документы.', technical: 'Технический ID', other: 'Другое', statuses: { draft: 'Черновик', issued: 'Выдан', received: 'Получен' } },
  he: { title: 'מסמכים', count: 'סך המסמכים', document: 'מסמך', type: 'סוג', status: 'סטטוס', files: 'קבצים', updated: 'עודכן', empty: 'לא נמצאו מסמכים.', error: 'טעינת המסמכים נכשלה.', technical: 'מזהה טכני', other: 'אחר', statuses: { draft: 'טיוטה', issued: 'הונפק', received: 'התקבל' } },
};

const types: Record<string, [string, string, string]> = {
  quotation_pdf: ['Quotation', 'Предложение', 'הצעת מחיר'],
  invoice: ['Invoice', 'Счёт', 'חשבונית'],
  proforma_invoice: ['Pro forma invoice', 'Счёт-проформа', 'חשבונית פרופורמה'],
  packing_list: ['Packing list', 'Упаковочный лист', 'רשימת אריזה'],
  cmr: ['CMR', 'CMR', 'CMR'], bill_of_lading: ['Bill of lading', 'Коносамент', 'שטר מטען'],
  certificate_of_origin: ['Certificate of origin', 'Сертификат происхождения', 'תעודת מקור'],
  purchase_order: ['Purchase order', 'Заказ поставщику', 'הזמנת רכש'],
  incoming_request: ['Incoming request', 'Входящий запрос', 'בקשה נכנסת'],
  order_confirmation: ['Order confirmation', 'Подтверждение заказа', 'אישור הזמנה'],
  shipping_set: ['Shipping documents', 'Отгрузочные документы', 'מסמכי משלוח'],
  supplier_statement: ['Supplier statement', 'Выписка поставщика', 'דוח ספק'],
  collection_evidence: ['Collection evidence', 'Подтверждение поступления', 'אסמכתת גבייה'],
  consignment_note: ['Consignment note', 'Транспортная накладная', 'תעודת משלוח'],
  air_waybill: ['Air waybill', 'Авианакладная', 'שטר מטען אווירי'],
  technical_description: ['Technical description', 'Техническое описание', 'תיאור טכני'],
  specification: ['Specification', 'Спецификация', 'מפרט'],
  payment_evidence: ['Payment evidence', 'Подтверждение платежа', 'אסמכתת תשלום'],
  sales_order: ['Sales order', 'Заказ клиента', 'הזמנת לקוח'],
  shipment: ['Shipment', 'Отгрузка', 'משלוח'], commercial: ['Commercial document', 'Коммерческий документ', 'מסמך מסחרי'],
};

export function documentTypeLabel(type: string, locale: Locale) {
  return types[type === 'quotation' ? 'quotation_pdf' : type]?.[{ en: 0, ru: 1, he: 2 }[locale]]
    ?? documentTableCopy[locale].other;
}
