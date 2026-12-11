export const paymentStates = ['unknown', 'recorded', 'partial', 'paid', 'excess'] as const;
export const paymentCopy = {
  en: {
    title: 'Payments', historical: 'Convert this trade to Current to post a new settlement. You can record historical payments and link existing settlements here.', incoming: 'Incoming', outgoing: 'Outgoing', filter: 'Payment status', states: ['No payment recorded', 'Amount not comparable', 'Partially paid', 'Paid in full', 'Above trade total'],
    add: 'Record payment', date: 'Payment date', amount: 'Amount', currency: 'Currency', payer: 'Payer', payee: 'Payee', bank: 'Bank', reference: 'Payment reference', attachment: 'Supporting file', none: 'None',
    balance: 'Balance allocation', recordOnly: 'Keep unallocated', newSettlement: 'Settle open balance', existing: 'Link existing settlement', choose: 'Select an option', unallocated: 'Unallocated',
    direction: 'Direction', save: 'Save payment', allocate: 'Allocate', empty: 'No payments recorded.', reload: 'Refresh payments and files', error: 'Could not load or save payments.', close: 'Cancel',
  },
  ru: {
    title: 'Платежи', historical: 'Для нового погашения переведите сделку в текущие. В исторической сделке можно записать платёж и связать его с ранее проведённой операцией.', incoming: 'Входящий', outgoing: 'Исходящий', filter: 'Состояние оплаты', states: ['Платёж не записан', 'Суммы несопоставимы', 'Частично оплачено', 'Полностью оплачено', 'Сверх суммы сделки'],
    add: 'Записать платёж', date: 'Дата платежа', amount: 'Сумма', currency: 'Валюта', payer: 'Плательщик', payee: 'Получатель', bank: 'Банк', reference: 'Референс платежа', attachment: 'Файл подтверждения', none: 'Без файла',
    balance: 'Разнесение в балансах', recordOnly: 'Оставить без разнесения', newSettlement: 'Погасить открытый долг', existing: 'Привязать ранее проведённый платёж', choose: 'Выберите вариант', unallocated: 'Без разнесения',
    direction: 'Направление', save: 'Сохранить платёж', allocate: 'Разнести', empty: 'Платежи не записаны.', reload: 'Обновить платежи и файлы', error: 'Не удалось загрузить или сохранить платежи.', close: 'Отмена',
  },
  he: {
    title: 'תשלומים', historical: 'לרישום סילוק חדש יש להפוך את העסקה לפעילה. בעסקה היסטורית ניתן לתעד תשלום ולשייך אותו לסילוק קיים.', incoming: 'נכנס', outgoing: 'יוצא', filter: 'מצב תשלום', states: ['אין תשלום רשום', 'לא ניתן להשוות סכומים', 'שולם חלקית', 'שולם במלואו', 'מעל לסכום העסקה'],
    add: 'רישום תשלום', date: 'תאריך תשלום', amount: 'סכום', currency: 'מטבע', payer: 'משלם', payee: 'מקבל', bank: 'בנק', reference: 'אסמכתה', attachment: 'קובץ אסמכתה', none: 'ללא קובץ',
    balance: 'שיוך ליתרה', recordOnly: 'להשאיר ללא שיוך', newSettlement: 'סגירת חוב פתוח', existing: 'שיוך לסילוק קיים', choose: 'בחירת אפשרות', unallocated: 'ללא שיוך',
    direction: 'כיוון', save: 'שמירת תשלום', allocate: 'שיוך', empty: 'טרם נרשמו תשלומים.', reload: 'רענון תשלומים וקבצים', error: 'טעינת התשלומים או שמירתם נכשלה.', close: 'ביטול',
  },
} as const;
export function paymentStateLabel(locale: keyof typeof paymentCopy, status: string) {
  return paymentCopy[locale].states[paymentStates.indexOf(status as typeof paymentStates[number])] ?? '—';
}
