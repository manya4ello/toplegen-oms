export const SALES_ORDER_DRAFT_COPY = {
  ru: { open: 'Подтверждённые в работе', drafts: 'Черновики', overdue: 'Черновики с прошедшей обещанной датой', review: 'Откройте черновик и проверьте его: подтвердите актуальный заказ или отмените ненужный.', unavailable: 'Счётчики заказов недоступны.' },
  en: { open: 'Confirmed in progress', drafts: 'Drafts', overdue: 'Drafts past promised date', review: 'Open a draft and review it: confirm a current order or cancel one no longer needed.', unavailable: 'Order counts unavailable.' },
  he: { open: 'מאושרות בטיפול', drafts: 'טיוטות', overdue: 'טיוטות לאחר התאריך המובטח', review: 'פתחו טיוטה ובדקו אותה: אשרו הזמנה תקפה או בטלו הזמנה שאינה נחוצה.', unavailable: 'ספירת ההזמנות אינה זמינה.' },
} as const;
export interface SalesOrderWorkSummary { open: number; drafts: number; overdueDrafts: number }
