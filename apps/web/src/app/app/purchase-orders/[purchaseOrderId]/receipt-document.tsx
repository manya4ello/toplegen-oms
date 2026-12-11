import type { Locale } from '@/lib/i18n';

export const documentFields = ['receivedBy', 'receivedOn', 'carrier', 'customerName', 'customerOrderReference'] as const;
export type ReceiptDocument = Partial<Record<typeof documentFields[number], string>> & {
  linkedSalesOrderId?: string;
  linkedSalesOrderNo?: string;
  linkedCustomerName?: string;
};

export const receiptDocumentCopy = {
  en: {
    split: 'Split the quantity on one row', partRef: 'Receipt part reference', partQty: 'Quantity for this part',
    partHint: 'Select one workbook row. Use a distinct reference for each part, including equal-sized parts.', of: 'of', invalidPart: 'Select one non-serialized row and enter a positive quantity and part reference.', exceeded: 'These parts exceed the quantity on the source row.', changed: 'Check the original row, mapping and part reference.',
    sourceRows: 'Workbook rows', rowsHint: 'All rows by default. For a partial receipt, enter row numbers separated by commas, e.g. 2, 4, 5.', invalidRows: 'Enter distinct data row numbers separated by commas.', overlap: 'Some rows already have a receipt. Check the receipt history and select unused rows.', search: 'Search by order or customer', loading: 'Searching…', clear: 'Clear selection', empty: 'No matching orders', unavailable: 'Sales orders could not be loaded.',
    heading: 'Receiving document', scope: 'Enter details that apply to all received rows. Leave unknown values blank. For different customer orders, preview and confirm each group of workbook rows separately.',
    receivedBy: 'Received by', receivedOn: 'Date received', carrier: 'Carrier', customerName: 'Customer on document',
    customerOrderReference: 'Customer order reference on document', link: 'Sales order for this receipt', recordedBy: 'Recorded by',
  },
  ru: {
    split: 'Разделить количество одной строки', partRef: 'Обозначение части', partQty: 'Количество в этой части',
    partHint: 'Выберите одну строку Excel. Каждой части, даже с одинаковым количеством, дайте отдельное обозначение.', of: 'из', invalidPart: 'Выберите одну строку без серийного номера, укажите положительное количество и обозначение части.', exceeded: 'Сумма частей превышает количество в исходной строке.', changed: 'Проверьте исходную строку, сопоставление и обозначение части.',
    sourceRows: 'Строки Excel', rowsHint: 'По умолчанию — все строки. Для частичной приёмки перечислите номера строк через запятую, например 2, 4, 5.', invalidRows: 'Укажите неповторяющиеся номера строк данных через запятую.', overlap: 'Часть строк уже принята. Проверьте историю приёмки и выберите свободные строки.', search: 'Поиск по заказу или клиенту', loading: 'Поиск…', clear: 'Очистить выбор', empty: 'Заказы не найдены', unavailable: 'Не удалось загрузить заказы клиентов.',
    heading: 'Первичный документ приёмки', scope: 'Укажите сведения, общие для всех принимаемых строк. Неизвестные значения оставьте пустыми. Для разных заказов клиентов проверяйте и проводите группы строк отдельно.',
    receivedBy: 'Фактический приёмщик', receivedOn: 'Дата приёмки', carrier: 'Перевозчик', customerName: 'Клиент по документу',
    customerOrderReference: 'Номер заказа клиента по документу', link: 'Заказ клиента для этой приёмки', recordedBy: 'Запись внёс',
  },
  he: {
    split: 'פיצול הכמות בשורה אחת', partRef: 'אסמכתה לחלק', partQty: 'כמות לחלק זה',
    partHint: 'יש לבחור שורה אחת ולתת לכל חלק אסמכתה נפרדת, גם כאשר הכמויות שוות.', of: 'מתוך', invalidPart: 'יש לבחור שורה אחת ללא מספר סידורי ולהזין כמות חיובית ואסמכתה לחלק.', exceeded: 'סכום החלקים עולה על הכמות בשורת המקור.', changed: 'יש לבדוק את שורת המקור, המיפוי והאסמכתה לחלק.',
    sourceRows: 'שורות Excel', rowsHint: 'ברירת המחדל היא כל השורות. לקליטה חלקית יש להזין מספרי שורות מופרדים בפסיקים, למשל 2, 4, 5.', invalidRows: 'יש להזין מספרי שורות נתונים ייחודיים המופרדים בפסיקים.', overlap: 'לחלק מהשורות כבר קיימת קליטה. יש לבדוק את ההיסטוריה ולבחור שורות פנויות.', search: 'חיפוש לפי הזמנה או לקוח', loading: 'מחפש…', clear: 'ניקוי הבחירה', empty: 'לא נמצאו הזמנות', unavailable: 'לא ניתן לטעון את הזמנות הלקוחות.',
    heading: 'מסמך הקליטה', scope: 'יש להזין פרטים החלים על כל השורות שנקלטות. ערך לא ידוע יש להשאיר ריק. עבור הזמנות לקוח שונות יש לבדוק ולאשר כל קבוצת שורות בנפרד.',
    receivedBy: 'שם מקבל הסחורה', receivedOn: 'תאריך קבלת הסחורה', carrier: 'מוביל', customerName: 'הלקוח לפי המסמך',
    customerOrderReference: 'מספר הזמנת הלקוח לפי המסמך', link: 'הזמנת מכירה עבור קליטה זו', recordedBy: 'נרשם על ידי',
  },
} as const;

export function ReceiptDocumentDetails({ document, locale }: { document?: ReceiptDocument; locale: Locale }) {
  if (!document) return null;
  const c = receiptDocumentCopy[locale];
  return (
    <div className="mt-2">
      <h3 className="text-sm font-semibold">{c.heading}</h3>
      <dl className="mt-1 grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
        {documentFields.filter((key) => document[key]).map((key) => (
          <div key={key}><dt className="font-medium">{c[key]}</dt><dd className="break-words"><bdi>{document[key]}</bdi></dd></div>
        ))}
        {document.linkedSalesOrderId && document.linkedSalesOrderNo && <div><dt className="font-medium">{c.link}</dt><dd>
          <a className="underline underline-offset-2" href={`/app/sales-orders/${encodeURIComponent(document.linkedSalesOrderId)}`}><bdi>{[document.linkedSalesOrderNo, document.linkedCustomerName].filter(Boolean).join(' · ')}</bdi></a>
        </dd></div>}
      </dl>
    </div>
  );
}
