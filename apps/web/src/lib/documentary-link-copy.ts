export const documentaryLinkCopy = {
  en: {
    title: 'Related sales documents', orders: 'Related sales orders', absent: 'No RFQ or quotation attached.',
    reference: 'RFQ or quotation number', find: 'Find document', noMatch: 'No matching document for this customer.',
    reason: 'Reason', attach: 'Attach', detach: 'Detach', history: 'Link history', attached: 'Attached', detached: 'Detached',
    replaced: 'Replaced', pendingBuyer: 'Verify the customer before attaching a document.',
    error: 'Could not load or save the link.', stale: 'The link changed. Reload before saving.', reload: 'Reload link',
    retry: 'Retry same decision', unchanged: 'The order already has this link.', quoteWithoutRfq: 'This quotation has no linked RFQ.',
  },
  ru: {
    title: 'Связанные документы продаж', orders: 'Связанные заказы клиентов', absent: 'Запрос или КП не привязаны.',
    reference: 'Номер запроса или КП', find: 'Найти документ', noMatch: 'Для этого клиента нет подходящего документа.',
    reason: 'Причина', attach: 'Привязать', detach: 'Снять связь', history: 'История связи', attached: 'Привязано', detached: 'Связь снята',
    replaced: 'Связь изменена', pendingBuyer: 'Перед привязкой документа подтвердите клиента.',
    error: 'Не удалось загрузить или сохранить связь.', stale: 'Связь изменилась. Обновите данные перед сохранением.', reload: 'Обновить связь',
    retry: 'Повторить то же действие', unchanged: 'Заказ уже имеет эту связь.', quoteWithoutRfq: 'У этого КП нет связанного запроса.',
  },
  he: {
    title: 'מסמכי מכירה מקושרים', orders: 'הזמנות לקוח מקושרות', absent: 'לא קושרה בקשה או הצעת מחיר.',
    reference: 'מספר בקשה או הצעת מחיר', find: 'חיפוש מסמך', noMatch: 'לא נמצא מסמך מתאים ללקוח זה.',
    reason: 'סיבה', attach: 'קישור', detach: 'הסרת קישור', history: 'היסטוריית קישורים', attached: 'קושר', detached: 'הקישור הוסר',
    replaced: 'הקישור שונה', pendingBuyer: 'יש לאמת את הלקוח לפני קישור המסמך.',
    error: 'טעינת הקישור או שמירתו נכשלה.', stale: 'הקישור השתנה. יש לטעון אותו מחדש לפני השמירה.', reload: 'טעינה מחדש',
    retry: 'ניסיון חוזר של אותה פעולה', unchanged: 'הקישור הזה כבר שמור בהזמנה.', quoteWithoutRfq: 'להצעת המחיר אין בקשה מקושרת.',
  },
} as const;
