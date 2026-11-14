export type MessengerLocale = 'ru' | 'en' | 'he';

interface MessengerCopy {
  welcome: string;
  linkedStatus: string;
  unlinkedStatus: string;
  unlinkedSetup: string;
  unlinkedLimit: string;
  ambiguousLink: string;
  afterLinkHeading: string;
  whatHeading: string;
  whatMessages: string;
  whatStatus: string;
  whenHeading: string;
  notificationCondition: string;
  notificationTriggers: string;
  numberRequired: string;
  notFound: string;
  orderHeading: string;
  rfqHeading: string;
  statusLabel: string;
  nextActionLabel: string;
  noNextAction: string;
  portalOneWay: string;
}

const COPY: Record<MessengerLocale, MessengerCopy> = {
  ru: {
    welcome: 'Добро пожаловать в Toplegen.',
    linkedStatus: 'Аккаунт связан с Toplegen.',
    unlinkedStatus: 'Этот Telegram-аккаунт не связан с пользователем Toplegen.',
    unlinkedSetup:
      'Чтобы подключиться, откройте личный чат с ботом и попросите администратора добавить ваш числовой Telegram ID в Настройки → Мессенджер.',
    unlinkedLimit:
      'Самостоятельная привязка и код подтверждения пока не поддерживаются; до привязки сообщения не обрабатываются.',
    ambiguousLink:
      'Этот Telegram-аккаунт связан с несколькими организациями. Попросите администратора оставить одну активную привязку. До этого сообщения здесь не обрабатываются.',
    afterLinkHeading: 'После подключения:',
    whatHeading: 'Что можно делать:',
    whatMessages:
      'Отправляйте текст, фото, голосовые сообщения и документы — они попадут во «Входящие» Toplegen.',
    whatStatus:
      '/status <номер заказа или RFQ> — показать статус заказа или запроса.',
    whenHeading: 'Когда бот пишет сам:',
    notificationCondition:
      'Только если активно правило уведомлений с каналом Telegram, а вы указаны получателем.',
    notificationTriggers:
      'Стандартные темы: RFQ без ответа; просроченная входящая или исходящая оплата; новое обязательство после подтверждения заказа поставщиком; задержка отгрузки; просроченный образец; просроченная претензия.',
    numberRequired: 'Укажите номер заказа или RFQ: /status <номер>',
    notFound: 'Заказ или RFQ не найден:',
    orderHeading: 'Заказ',
    rfqHeading: 'RFQ',
    statusLabel: 'Статус:',
    nextActionLabel: 'Действие:',
    noNextAction: '—',
    portalOneWay:
      'Этот бот отправляет уведомления портала Toplegen об изменении статуса заказа. Ответы здесь не обрабатываются; для действий используйте портал.',
  },
  en: {
    welcome: 'Welcome to Toplegen.',
    linkedStatus: 'Your account is linked to Toplegen.',
    unlinkedStatus: 'This Telegram account is not linked to a Toplegen user.',
    unlinkedSetup:
      'To connect, open a private chat with the bot and ask your Toplegen administrator to add your numeric Telegram ID under Settings → Messenger.',
    unlinkedLimit:
      'Self-service linking and verification codes are not available yet; messages are not processed until your account is linked.',
    ambiguousLink:
      'This Telegram account is linked to more than one organization. Ask an administrator to leave one active link. Messages here are not processed until then.',
    afterLinkHeading: 'After linking:',
    whatHeading: 'What you can do:',
    whatMessages:
      'Send text, photos, voice messages, and documents to create an item in the Toplegen Inbox.',
    whatStatus: '/status <order or RFQ number> — check its status.',
    whenHeading: 'When I send messages:',
    notificationCondition:
      'Only when an active notification rule includes Telegram and your linked account is a recipient.',
    notificationTriggers:
      'Default topics: RFQs with no response; overdue incoming or outgoing payments; a new payable after a supplier confirms a purchase order; shipment delays; overdue trials; overdue claims.',
    numberRequired: 'Provide an order or RFQ number: /status <number>',
    notFound: 'Order or RFQ not found:',
    orderHeading: 'Order',
    rfqHeading: 'RFQ',
    statusLabel: 'Status:',
    nextActionLabel: 'Next action:',
    noNextAction: '—',
    portalOneWay:
      'This bot sends Toplegen portal order-status notifications only. Replies here are not processed; use the portal to take action.',
  },
  he: {
    welcome: 'ברוכים הבאים ל־Toplegen.',
    linkedStatus: 'החשבון שלך מקושר ל־Toplegen.',
    unlinkedStatus: 'חשבון הטלגרם הזה אינו מקושר למשתמש Toplegen.',
    unlinkedSetup:
      'כדי להתחבר, פתחו צ׳אט פרטי עם הבוט ובקשו ממנהל Toplegen להוסיף את מזהה הטלגרם המספרי שלכם תחת הגדרות → Messenger.',
    unlinkedLimit:
      'קישור עצמי וקוד אימות אינם זמינים כרגע; ההודעות לא יעובדו עד לקישור החשבון.',
    ambiguousLink:
      'חשבון הטלגרם הזה מקושר ליותר מארגון אחד. בקשו ממנהל להשאיר קישור פעיל אחד. עד אז הודעות כאן לא יעובדו.',
    afterLinkHeading: 'לאחר הקישור:',
    whatHeading: 'מה אפשר לעשות:',
    whatMessages:
      'שלחו טקסט, תמונות, הודעות קוליות ומסמכים כדי ליצור פריט בתיבת הדואר הנכנס של Toplegen.',
    whatStatus: '/status <מספר הזמנה או RFQ> — הצגת הסטטוס.',
    whenHeading: 'מתי הבוט ישלח הודעה:',
    notificationCondition:
      'רק כאשר כלל התראות פעיל כולל את Telegram והחשבון המקושר שלכם מוגדר כמקבל.',
    notificationTriggers:
      'נושאי ברירת המחדל: RFQ ללא מענה; תשלום נכנס או יוצא באיחור; התחייבות חדשה לאחר אישור הזמנת רכש על ידי הספק; עיכוב במשלוח; דגימה באיחור; תביעה באיחור.',
    numberRequired: 'יש להזין מספר הזמנה או RFQ: /status <מספר>',
    notFound: 'לא נמצאה הזמנה או RFQ:',
    orderHeading: 'הזמנה',
    rfqHeading: 'RFQ',
    statusLabel: 'סטטוס:',
    nextActionLabel: 'הפעולה הבאה:',
    noNextAction: '—',
    portalOneWay:
      'הבוט הזה שולח רק התראות פורטל של Toplegen על שינוי סטטוס הזמנה. תשובות כאן אינן מעובדות; כדי לבצע פעולות, השתמשו בפורטל.',
  },
};

export function resolveMessengerLocale(
  value: string | null | undefined,
  fallback: MessengerLocale,
): MessengerLocale {
  const primary = value?.trim().toLowerCase().split(/[-_]/)[0];
  return primary === 'ru' || primary === 'en' || primary === 'he'
    ? primary
    : fallback;
}

export function buildMessengerHelp(locale: MessengerLocale): string {
  const copy = COPY[locale];
  return [
    copy.linkedStatus,
    '',
    copy.whatHeading,
    copy.whatMessages,
    copy.whatStatus,
    '',
    copy.whenHeading,
    copy.notificationCondition,
    copy.notificationTriggers,
  ].join('\n');
}

export function buildMessengerStart(locale: MessengerLocale): string {
  return `${COPY[locale].welcome}\n\n${buildMessengerHelp(locale)}`;
}

export function buildMessengerUnlinked(locale: MessengerLocale): string {
  const copy = COPY[locale];
  return [
    copy.unlinkedStatus,
    copy.unlinkedSetup,
    copy.unlinkedLimit,
    '',
    copy.afterLinkHeading,
    copy.whatMessages,
    copy.whatStatus,
    '',
    copy.whenHeading,
    copy.notificationCondition,
    copy.notificationTriggers,
  ].join('\n');
}

export function buildMessengerPortalOneWay(locale: MessengerLocale): string {
  return COPY[locale].portalOneWay;
}

export function buildMessengerAmbiguous(locale: MessengerLocale): string {
  return COPY[locale].ambiguousLink;
}

export function buildMessengerStatusMessages(locale: MessengerLocale) {
  return COPY[locale];
}
