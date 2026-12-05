export type Agreement = {
  id: string;
  revision: number;
  agreedOn: string;
  dueDate: string | null;
  timeZone: string | null;
  source: string;
  reason: string;
  actorName: string;
  recordedAt: string;
  linesJson: {
    id: string;
    productId: string | null;
    description: string;
    quantity: string;
    uom: string;
    releaseCriteria: string | null;
  }[];
};
export type Release = {
  id: string;
  loadId: string;
  quantity: string;
  consumed: string;
  finding: string;
  evidence: string;
  actorName: string;
  recordedAt: string;
  commitmentId: string;
};
export type AgreementWorkspace = {
  factsHash: string;
  versions: Agreement[];
  facts: {
    customer: string;
    currency: string;
    paymentTerms: string;
    incoterm: string;
    reference: string | null;
    quotationRevision: number | null;
    lines: {
      id: string;
      productId: string | null;
      productName: string | null;
      requestedText: string;
      quantity: string;
      uom: string;
      unitPrice: string;
    }[];
  };
};
export type Proof = {
  id: string;
  eventId: string;
  quantity: string;
  receivedOn: string;
  uom: string;
  source: string;
  receiver: string;
  actorName: string;
  recordedAt: string;
};
export type ShipmentQuality = {
  revision: number;
  loads: {
    id: string;
    orderLineId: string | null;
    uom: string;
    quantity: string;
    moved: string;
    criteria: string | null;
    loadFactsHash: string;
    onHold: boolean;
    batchNumber: string | null;
    serialNumber: string | null;
  }[];
  events: { id: string; loadId: string; quantity: string; remaining: string }[];
  releases: Release[];
  proofs: Proof[];
};
export type Performance = {
  n: number;
  p: number;
  f: number;
  u: number;
  otifPct: number | null;
  lowerPct: number | null;
  upperPct: number | null;
  coveragePct: number | null;
  rows: {
    id: string;
    orderNo: string;
    dueDate: string;
    revision: number;
    outcome: 'on_time' | 'missed' | 'unknown';
    obligations: Agreement['linesJson'];
    proofs: {
      shipmentId: string;
      source: string;
      orderLineId: string;
      productId: string;
      uom: string;
      quantity: string;
      receivedOn: string;
    }[];
  }[];
  unclassified: { id: string; orderNo: string }[];
};
export const qualityCopy = {
  en: {
    agreement: 'Customer delivery agreement',
    date: 'Agreed receipt date',
    zone: 'Customer time zone',
    source: 'Agreement reference',
    reason: 'Reason for change',
    agreedOn: 'Date of customer agreement in the source document',
    reviewed: 'I reviewed the updated order terms and customer agreement',
    terms: 'Order terms for confirmation',
    forecast: 'Promised date in the order is a planning date.',
    criteria: 'Release criteria, if required',
    save: 'Record agreement',
    rev: 'Revision',
    history: 'Recorded agreements',
    none: 'No agreement recorded',
    shipment: 'Release and proof of delivery',
    release: 'Authorize release',
    finding: 'Inspection result',
    evidence: 'Inspection record or approved exception',
    qty: 'Quantity',
    prove: 'Record proof of delivery',
    received: 'Actual date of receipt',
    receiver: 'Recipient',
    document: 'Proof document and line reference',
    done: 'Recorded',
    retry: 'Retry the saved request',
    clear: 'I checked the history · clear local marker',
    error: 'Could not record',
    review: 'Check the history before recording another operation.',
    metrics: 'On-time and in-full delivery',
    from: 'Due from',
    to: 'Due through',
    show: 'Show orders',
    on_time: 'On time and in full',
    missed: 'Missed',
    unknown: 'Unknown',
    n: 'Orders due',
    coverage: 'Coverage',
    range: 'Possible OTIF range',
    unclassified: 'Orders without an agreed receipt date',
    noOrders: 'No orders due in this period',
    order: 'Order',
    unavailable: 'Delivery records are unavailable',
    newAgreement: 'Record or revise agreement',
    load: 'Shipment line',
    operation: 'Delivery event',
    used: 'Issued',
    progress: 'Saving…',
  },
  ru: {
    agreement: 'Обязательства по получению заказа',
    date: 'Согласованная дата получения',
    zone: 'Часовой пояс клиента',
    source: 'Документ согласования',
    reason: 'Основание изменения',
    agreedOn: 'Дата согласия клиента по первичному документу',
    reviewed: 'Я повторно сверил изменённые условия с подтверждением клиента',
    terms: 'Условия заказа для согласования',
    forecast: 'Поле обещанной даты в заказе используется для планирования.',
    criteria: 'Критерии допуска, если требуются',
    save: 'Записать договорённость',
    rev: 'Версия',
    history: 'Согласованные версии',
    none: 'Договорённость пока не записана',
    shipment: 'Допуск к выдаче и подтверждения получения',
    release: 'Разрешить выдачу',
    finding: 'Результат проверки',
    evidence: 'Документ проверки или согласованного отступления',
    qty: 'Количество',
    prove: 'Записать подтверждение получения',
    received: 'Фактическая дата получения',
    receiver: 'Получатель',
    document: 'Документ получения и номер строки',
    done: 'Записано',
    retry: 'Повторить сохранённый запрос',
    clear: 'История проверена · снять локальную отметку',
    error: 'Не удалось записать',
    review: 'Сверьте историю перед новой записью.',
    metrics: 'Поставки вовремя и в полном объёме',
    from: 'Срок получения с',
    to: 'Срок получения по',
    show: 'Показать заказы',
    on_time: 'В срок и полностью',
    missed: 'Срок или объём нарушен',
    unknown: 'Результат неизвестен',
    n: 'Наступил срок',
    coverage: 'Покрытие',
    range: 'Возможный диапазон OTIF',
    unclassified: 'Заказы без согласованной даты получения',
    noOrders: 'Заказов со сроком в периоде нет',
    order: 'Заказ',
    unavailable: 'Записи о поставках недоступны',
    newAgreement: 'Записать или изменить договорённость',
    load: 'Строка отгрузки',
    operation: 'Запись о доставке',
    used: 'Выдано',
    progress: 'Сохранение…',
  },
  he: {
    agreement: 'התחייבות למסירה ללקוח',
    date: 'תאריך קבלה מוסכם',
    zone: 'אזור הזמן של הלקוח',
    source: 'אסמכתה להסכמה',
    reason: 'סיבת השינוי',
    agreedOn: 'תאריך אישור הלקוח לפי האסמכתה',
    reviewed: 'בדקתי שוב את התנאים המעודכנים מול אישור הלקוח',
    terms: 'תנאי ההזמנה לאישור',
    forecast: 'המועד המובטח בשדה ההזמנה משמש לתכנון.',
    criteria: 'תנאי שחרור, אם נדרשים',
    save: 'שמירת ההסכמה',
    rev: 'גרסה',
    history: 'גרסאות מוסכמות',
    none: 'טרם נרשמה הסכמה',
    shipment: 'אישור שחרור והוכחת מסירה',
    release: 'אישור שחרור',
    finding: 'תוצאת הבדיקה',
    evidence: 'אסמכתה לבדיקה או לחריגה מאושרת',
    qty: 'כמות',
    prove: 'רישום הוכחת מסירה',
    received: 'תאריך הקבלה בפועל',
    receiver: 'המקבל',
    document: 'אסמכתה למסירה ומספר שורה',
    done: 'נרשם',
    retry: 'ניסיון נוסף לבקשה השמורה',
    clear: 'בדקתי את ההיסטוריה · ניקוי הסימון',
    error: 'הרישום נכשל',
    review: 'יש לבדוק את ההיסטוריה לפני רישום פעולה חדשה.',
    metrics: 'אספקה במועד ובמלואה',
    from: 'מועד קבלה מיום',
    to: 'מועד קבלה עד יום',
    show: 'הצגת הזמנות',
    on_time: 'במועד ובמלואה',
    missed: 'יעד לא הושג',
    unknown: 'לא ידוע',
    n: 'הזמנות שמועדן הגיע',
    coverage: 'כיסוי',
    range: 'טווח OTIF אפשרי',
    unclassified: 'הזמנות ללא תאריך קבלה מוסכם',
    noOrders: 'אין הזמנות שמועדן חל בתקופה',
    order: 'הזמנה',
    unavailable: 'רשומות האספקה אינן זמינות',
    newAgreement: 'הוספה או עדכון של הסכמה',
    load: 'שורת משלוח',
    operation: 'אירוע מסירה',
    used: 'נמסר',
    progress: 'שומר…',
  },
};
