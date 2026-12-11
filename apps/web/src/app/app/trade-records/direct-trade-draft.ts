import type { DirectTradeRecordItem, DirectTradeRecordLine, DirectTradeSourceMailView } from '@/lib/domain';

export interface DirectTradeDraft {
  id: string;
  recordNo: string;
  mode: DirectTradeRecordItem['mode'];
  status: 'draft';
  contract?: DirectTradeRecordItem['contract'];
  updatedAt: string;
  supplierCompanyId?: string | null;
  supplierCompanyName?: string | null;
  customerCompanyName?: string | null;
  purchaseReference?: string | null;
  saleReference?: string | null;
  purchaseCurrencyCode?: string | null;
  purchaseGoodsAmount?: string | number | null;
  purchaseAdditionalCost?: string | number | null;
  purchaseTotalAmount?: string | number | null;
  lines: DirectTradeRecordLine[];
  notes?: string | null;
  sourceMail?: DirectTradeSourceMailView | null;
}

export const draftCopy = {
  ru: {
    openContract: 'Открыть договор', unlinkContract: 'Отвязать договор и отгрузки', keepContract: 'Отменить отвязку',
    noCurrencies: 'Список валют пуст или недоступен. Уточните настройки валют в справочниках компании.', retryCurrency: 'Загрузить снова', emptyCurrency: 'Выберите валюту', title: 'Черновики', draft: 'Черновик', save: 'Сохранить черновик', confirm: 'Провести сделку',
    supplier: 'Поставщик', customer: 'Покупатель', currency: 'Валюта закупки', reference: 'Документ',
    item: 'Позиция', qty: 'Количество', price: 'Цена покупки', total: 'Итого закупка', notes: 'Примечание',
    source: 'Письмо-источник', back: 'Все прямые сделки', reload: 'Обновить карточку',
    currencyRequired: 'Укажите валюту закупки.', lineRequired: 'Добавьте хотя бы одну позицию с положительным количеством.',
    attachments: 'Файлы можно приложить после проведения сделки. Чтобы сохранить черновик, снимите выбор файлов.',
    completeFirst: 'Чтобы провести сделку, сохраните поставщика и валюту закупки.',
    changed: 'Черновик изменился. Обновите карточку перед повторным сохранением.', saved: 'Изменения сохранены.',
    failed: 'Не удалось сохранить изменения. Повторите попытку.', listFailed: 'Не удалось загрузить черновики.',
    prev: 'Назад', next: 'Далее', range: 'из', confirmHelp: 'После проведения сделка появится в журнале с обычным номером TRD.',
    unlinked: 'Название из документа', crm: 'Поставщик из CRM', choose: 'Найти компанию',
  },
  en: {
    openContract: 'Open contract', unlinkContract: 'Unlink contract and shipments', keepContract: 'Keep contract link',
    noCurrencies: 'The currency list is empty or unavailable. Check currencies in company reference data.', retryCurrency: 'Reload currencies', emptyCurrency: 'Choose currency', title: 'Drafts', draft: 'Draft', save: 'Save draft', confirm: 'Confirm trade',
    supplier: 'Supplier', customer: 'Buyer', currency: 'Purchase currency', reference: 'Document',
    item: 'Item', qty: 'Quantity', price: 'Purchase price', total: 'Purchase total', notes: 'Notes',
    source: 'Source email', back: 'All direct trades', reload: 'Reload draft',
    currencyRequired: 'Enter the purchase currency.', lineRequired: 'Add at least one item with a positive quantity.',
    attachments: 'Files can be attached after confirmation. Deselect the files to save a draft.',
    completeFirst: 'Save the supplier and purchase currency before confirming the trade.',
    changed: 'The draft has changed. Reload it before saving again.', saved: 'Changes saved.',
    failed: 'Could not save the changes. Try again.', listFailed: 'Could not load drafts.',
    prev: 'Previous', next: 'Next', range: 'of', confirmHelp: 'Confirmation adds this trade to the register with a TRD number.',
    unlinked: 'Name from document', crm: 'Supplier from CRM', choose: 'Find a company',
  },
  he: {
    openContract: 'פתיחת חוזה', unlinkContract: 'ניתוק החוזה והמשלוחים', keepContract: 'שמירה על הקישור לחוזה',
    noCurrencies: 'רשימת המטבעות ריקה או אינה זמינה. בדקו את המטבעות בנתוני הייחוס של החברה.', retryCurrency: 'טעינה חוזרת', emptyCurrency: 'בחרו מטבע', title: 'טיוטות', draft: 'טיוטה', save: 'שמירת טיוטה', confirm: 'אישור העסקה',
    supplier: 'ספק', customer: 'לקוח', currency: 'מטבע הרכש', reference: 'מסמך',
    item: 'פריט', qty: 'כמות', price: 'מחיר רכישה', total: 'סכום הרכישה', notes: 'הערות',
    source: 'דוא״ל מקור', back: 'כל העסקאות הישירות', reload: 'טעינת הטיוטה מחדש',
    currencyRequired: 'יש להזין את מטבע הרכש.', lineRequired: 'יש להוסיף לפחות פריט אחד עם כמות חיובית.',
    attachments: 'ניתן לצרף קבצים לאחר אישור העסקה. כדי לשמור טיוטה יש לבטל את בחירת הקבצים.',
    completeFirst: 'לפני אישור העסקה יש לשמור ספק ומטבע רכש.',
    changed: 'הטיוטה השתנתה. יש לטעון אותה מחדש לפני שמירה נוספת.', saved: 'השינויים נשמרו.',
    failed: 'שמירת השינויים נכשלה. נסו שוב.', listFailed: 'לא ניתן לטעון טיוטות.',
    prev: 'הקודם', next: 'הבא', range: 'מתוך', confirmHelp: 'לאחר האישור העסקה תופיע ביומן עם מספר TRD.',
    unlinked: 'שם לפי המסמך', crm: 'ספק מתוך CRM', choose: 'חיפוש חברה',
  },
} as const;
