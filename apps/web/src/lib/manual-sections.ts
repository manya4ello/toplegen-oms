// Maps app page prefixes → manual section anchor IDs (section-N)
// IDs are sequential h2 counters from docs/MANUAL.*.md (same structure across all locales).
//
// Manual h2 order (verified from MANUAL.ru.md):
//   section-1  = Содержание (TOC)
//   section-2  = Регистрация компании
//   section-3  = Онбординг-wizard
//   section-4  = Пробный период и подписка
//   section-5  = Вход в систему
//   section-6  = Дашборд
//   section-7  = My Work
//   section-8  = CRM — Контрагенты
//   section-9  = Входящие сообщения — Inbox
//   section-10 = Запросы от клиентов — RFQ
//   section-11 = Коммерческие предложения — Quotations
//   section-12 = Заказы на продажу — Sales Orders
//   section-13 = Закупки — Procurement
//   section-14 = Отгрузки — Shipments
//   section-15 = Склад — Inventory
//   section-16 = Балансы — AR/AP
//   section-17 = Пробные поставки — Trials
//   section-18 = Претензии — Claims
//   section-19 = Отчёты
//   section-20 = Прайс-листы поставщиков
//   section-21 = Документы
//   section-22 = Настройки системы
//   section-23 = FAQ

export const PAGE_MANUAL_SECTIONS: Record<string, string> = {
  '/app/companies':    'section-8',   // CRM — Контрагенты
  '/app/inbox':        'section-9',   // Входящие сообщения — Inbox
  '/app/rfqs':         'section-10',  // Запросы от клиентов — RFQ
  '/app/quotations':   'section-11',  // Коммерческие предложения — Quotations
  '/app/sales-orders': 'section-12',  // Заказы на продажу — Sales Orders
  '/app/procurement':  'section-13',  // Закупки — Procurement
  '/app/shipments':    'section-14',  // Отгрузки — Shipments
  '/app/balances':     'section-16',  // Балансы — AR/AP
  '/app/trials':       'section-17',  // Пробные поставки — Trials
  '/app/claims':       'section-18',  // Претензии — Claims
  '/app/reports':      'section-19',  // Отчёты
  '/app/settings':     'section-22',  // Настройки системы
};
