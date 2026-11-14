export type LandingLang = 'en' | 'ru' | 'he';

export const LANDING_LANGS = {
  en: {
    label: 'EN',
    dir: 'ltr',
    navPortal: 'Customer Portal',
    navSignin: 'Sign in',
    navCta: 'Start free trial →',
    heroTag: 'The only OMS built for SMB B2B trading',
    heroH1: 'Run your trading operation.<br>Without the <span>chaos.</span>',
    heroSub:
      'Toplegen is the only trade OMS built from scratch specifically for small B2B trading companies — not a stripped-down ERP, not a hacked CRM. AI assistant, messenger inbox, and accounting integration included.',
    btnPrimary: 'Start free trial →',
    btnGhost: "See what's inside",
    heroNote1: 'Free trial',
    heroNote2: 'No credit card',
    heroNote3: 'Up and running in 15 minutes',
    trust1: 'Built in',
    trust2: 'Inbox',
    trust3: 'Integration',
    trust4: '<strong>Auto</strong> Exchange Rates',
    trust5: '<strong>Free</strong> Trial',
    painLabel: 'Sound familiar?',
    pain1: "A client asks 'where's my order?' — you spend 20 minutes digging through emails and spreadsheets to answer.",
    pain2: 'After every deal, someone copies invoice data into your accounting system by hand. Every time.',
    pain3: 'The client is in Telegram, the supplier replies by email — your team is checking four apps just to stay in the loop.',
    pain4: "When a new person joins, the entire operation is trapped in one colleague's inbox. Zero handover.",
    onlyLabel: 'Why Toplegen',
    onlyText:
      'The <em>only</em> order management system built specifically for small and mid-sized B2B trading companies — importers, distributors, and wholesalers.',
    onlySub:
      "ERPs are too complex. Generic CRMs don't understand trade operations. We built exactly what's missing — and nothing else.",
    uniqueLabel: 'What makes Toplegen different',
    uniqueTitle: "Three things your current system doesn't do.",
    unique1Title: 'An AI that knows your operation',
    unique1Desc:
      "Ask Toplegen 'what's overdue this week?' or 'summarize the status of deal #214' — and get an answer in seconds. It reads draft replies for client messages, surfaces margin alerts, and flags shipment delays before you have to chase them. Not a generic chatbot — it runs on your actual data.",
    unique1Hl: 'The only trade OMS with a built-in AI operations assistant',
    unique2Title: 'Your accounting software, but invisible',
    unique2Desc:
      "You're legally required to issue invoices through your accounting system — but that doesn't mean you have to live in it. Connect Toplegen to iCount, QuickBooks, or your existing platform. Issue tax invoices, sync clients and products, and keep your books — all without leaving the deal screen. No copy-paste, no double entry, no Friday-night reconciliation.",
    unique2Hl:
      'Issue invoices directly from Toplegen — accounting stays in sync automatically',
    unique3Title: 'Every client message. One inbox.',
    unique3Desc:
      'Telegram, email, WhatsApp (coming soon) — all client channels land in one unified inbox, each thread linked to the right deal. Reply, assign to a teammate, and close — without switching apps or losing context. Nothing falls between the cracks.',
    unique3Hl: 'Telegram + email today. WhatsApp, Slack coming next.',
    featuresLabel: 'Platform',
    featuresTitle:
      'The full cycle. From first inquiry to paid invoice.',
    feat1Title: 'RFQ & Quotations',
    feat1Desc:
      'Capture incoming requests from email and Telegram. Build competitive quotes with live margin calculations and automatic exchange rates. Send professional proposals in minutes.',
    feat2Title: 'Orders & Procurement',
    feat2Desc:
      'Convert won quotes to sales orders instantly. Issue purchase orders to suppliers, track confirmation and ETA. Everything linked — no manual reconciliation.',
    feat3Title: 'Shipment Tracking',
    feat3Desc:
      'Track every shipment by carrier, route, and ETA. Flag delays, keep your team and clients informed — from the same deal card.',
    feat4Title: 'Document Generation',
    feat4Desc:
      "Quotations, order confirmations, packing lists — generated from order data, in the client's language. No Friday-night copy-paste sessions.",
    feat5Title: 'Balances & Financials',
    feat5Desc:
      'Track receivables and payables per company in multiple currencies. See who owes what, in which currency — updated in real time.',
    feat6Title: 'AI Operations Assistant',
    feat6Desc:
      'Built-in AI that knows your pipeline. Ask questions, get summaries, draft replies. Not a generic chatbot — it runs on your actual orders, shipments, and deal history.',
    intLabel: 'Integrations',
    intTitle: 'Works with the software you already use.',
    intSub: 'Connect once. We handle the data flow both ways.',
    int1Sub: 'Tax invoices & accounting',
    int2Sub: 'OAuth email inbox',
    int3Sub: 'Messaging inbox',
    int4Sub: 'Accounting export',
    int5Sub: 'Any corporate email',
    intSoon: 'Coming soon',
    howLabel: 'How it works',
    howTitle: 'From signup to first deal in 15 minutes.',
    step1Title: 'Connect your inbox',
    step1Desc:
      'Link your Gmail or Telegram bot. Customer messages start flowing into Toplegen automatically — no manual forwarding.',
    step2Title: 'Import your contacts and catalog',
    step2Desc:
      'Bring in your customer and supplier list, product catalog, and currency settings. We help with the import — no blank-slate setup.',
    step3Title: 'Log your first RFQ',
    step3Desc:
      'A request arrives. Ask the AI to draft a reply, build a quote with live margin and auto exchange rates, win the deal, convert to an order. The full cycle from here.',
    forwhoLabel: "Who it's for",
    forwhoTitle: 'Built for trading teams that outgrew spreadsheets.',
    forwho1:
      '<strong>B2B importers and distributors</strong> managing 10–200 deals per month across multiple suppliers and buyers.',
    forwho2:
      '<strong>Operations teams</strong> currently living across email, Excel, and a messenger — with no single source of truth.',
    forwho3:
      '<strong>Trading companies</strong> required to issue tax documents through accounting software — and tired of the double-entry.',
    forwho4:
      '<strong>Small teams, 2–30 people</strong> who need enterprise visibility without enterprise complexity or price tags.',
    forwhoSideLabel: 'What you get',
    fws1: 'Minutes from signup to your first logged deal',
    fws2: 'Integrations: accounting software, messengers, email — connected',
    fws3: 'Manual exchange rate lookups — rates pull automatically from central banks worldwide',
    fws4: 'AI assistant that knows your pipeline, built in from day one',
    ctaH2: 'Your first deal.<br>In <span>15 minutes.</span>',
    ctaP: 'Full platform access. Free trial. No credit card. Connect your inbox, import your contacts, and log your first deal — today.',
    ctaBtn: 'Start free trial →',
    ctaCheck1: 'Free trial, no card required',
    ctaCheck2: 'AI assistant included from day one',
    ctaCheck3: 'Accounting software integration ready',
    footerTagline: 'B2B Trade Operations Platform',
    footerRights: 'All rights reserved.',
    chatGreeting:
      "Hi! I'm the Toplegen assistant. Ask me what the system does, who it's for, or how to get started.",
    chatTitle: 'Ask about Toplegen',
    chatOpen: 'Open assistant',
    chatClose: 'Close assistant',
    chatSend: 'Send message',
    chatWaiting: 'Waiting for a reply',
    chatSubtitle: 'AI-powered assistant',
    chatPlaceholder: 'Ask me anything…',
    chatTooMany: 'Too many requests. Please wait.',
    chatError: 'Something went wrong. Please try again.',
  },

  ru: {
    label: 'РУ',
    dir: 'ltr',
    navPortal: 'Портал клиента',
    navSignin: 'Войти',
    navCta: 'Начать бесплатно →',
    heroTag: 'Единственный OMS для малого B2B-бизнеса',
    heroH1: 'Управляйте торговлей.<br>Без <span>хаоса.</span>',
    heroSub:
      'Toplegen — единственный OMS, построенный с нуля именно для малых B2B-торговых компаний — не урезанный ERP, не собранный на коленке CRM. ИИ-ассистент, инбокс мессенджеров и интеграция с бухгалтерией — всё включено.',
    btnPrimary: 'Начать бесплатно →',
    btnGhost: 'Что внутри',
    heroNote1: 'Бесплатный период',
    heroNote2: 'Без карты',
    heroNote3: 'Готовы за 15 минут',
    trust1: 'Встроенный',
    trust2: 'Инбокс',
    trust3: 'Интеграция',
    trust4: '<strong>Авто</strong>-курсы',
    trust5: '<strong>Бесплатный</strong> период',
    painLabel: 'Узнаёте себя?',
    pain1: 'Клиент спрашивает «где мой заказ?» — вы 20 минут роетесь в письмах и таблицах, чтобы ответить',
    pain2: 'После каждой сделки кто-то вручную вбивает данные из вашей системы в бухгалтерию. Каждый раз.',
    pain3: 'Клиент пишет в Telegram, поставщик отвечает на email — команда открывает четыре приложения, чтобы оставаться в курсе',
    pain4: 'Когда приходит новый сотрудник, вся операционка заперта в инбоксе одного коллеги. Никакой передачи дел.',
    onlyLabel: 'Почему Toplegen',
    onlyText:
      'Единственная <em>система управления заказами</em>, созданная специально для малого и среднего B2B-бизнеса в сфере торговли — импортёры, дистрибьюторы, оптовики.',
    onlySub:
      'ERP — слишком тяжелые. CRM не понимают торговые операции. Мы построили именно то, чего не хватало — и ничего лишнего.',
    uniqueLabel: 'Чем отличается Toplegen',
    uniqueTitle: 'Три вещи, которых нет в вашей текущей системе.',
    unique1Title: 'ИИ, который знает вашу операционку',
    unique1Desc:
      'Спросите Toplegen «что просрочено на этой неделе?» или «статус сделки #214» — ответ за секунды. Черновики ответов клиентам, предупреждения о марже, флаги по задержанным отгрузкам — до того, как вы сами заметили. Не общий чат-бот — работает на ваших реальных данных.',
    unique1Hl: 'Единственный торговый OMS со встроенным ИИ-ассистентом операций',
    unique2Title: 'Ваша бухгалтерия — невидимой',
    unique2Desc:
      'Вы обязаны выставлять счёта через вашу бухгалтерскую систему — но не обязаны в ней жить. Подключите Toplegen к iCount, QuickBooks или вашей платформе. Выставляйте счёта прямо из карточки сделки. Без copy-paste, без двойного ввода, без сверки в пятницу вечером.',
    unique2Hl: 'Счёта выставляются из Toplegen — бухгалтерия синхронизируется автоматически',
    unique3Title: 'Все сообщения клиентов — в одном инбоксе',
    unique3Desc:
      'Telegram, email, WhatsApp (скоро) — все каналы попадают в единый инбокс, каждый тред привязан к нужной сделке. Отвечайте, назначайте коллеге, закрывайте — без переключения приложений. Ничто не теряется.',
    unique3Hl: 'Telegram + email сегодня. WhatsApp, Slack — следующими.',
    featuresLabel: 'Платформа',
    featuresTitle: 'Полный цикл. От первого запроса до оплаченного счёта.',
    feat1Title: 'RFQ и коммерческие предложения',
    feat1Desc:
      'Принимайте запросы из email и Telegram. Стройте КП с реальной маржей и автокурсами.',
    feat2Title: 'Заказы и закупки',
    feat2Desc:
      'Конвертируйте выигранные КП в заказы. Выставляйте PO поставщикам, отслеживайте ETA.',
    feat3Title: 'Отслеживание отгрузок',
    feat3Desc:
      'Отслеживайте каждую отгрузку по перевозчику, маршруту и ETA.',
    feat4Title: 'Генерация документов',
    feat4Desc:
      'КП, подтверждения заказов, упаковочные листы — на языке клиента.',
    feat5Title: 'Балансы и финансы',
    feat5Desc:
      'Отслеживайте дебиторку и кредиторку по каждой компании в нескольких валютах.',
    feat6Title: 'ИИ-ассистент операций',
    feat6Desc:
      'Встроенный ИИ, который знает ваш пайплайн. Задавайте вопросы, получайте сводки, составляйте черновики ответов. Не общий чат-бот — работает на ваших реальных заказах, отгрузках и сделках.',
    intLabel: 'Интеграции',
    intTitle: 'Работает с софтом, который у вас уже есть.',
    intSub: 'Подключите один раз. Поток данных — в обе стороны.',
    int1Sub: 'Налоговые счета и бухучёт',
    int2Sub: 'Email-инбокс через OAuth',
    int3Sub: 'Мессенджер-инбокс',
    int4Sub: 'Экспорт в бухгалтерию',
    int5Sub: 'Любой корпоративный email',
    intSoon: 'Скоро',
    howLabel: 'Как это работает',
    howTitle: 'От регистрации до первой сделки — 15 минут.',
    step1Title: 'Подключите инбокс',
    step1Desc:
      'Свяжите Gmail или Telegram-бота. Сообщения клиентов начнут поступать автоматически.',
    step2Title: 'Импортируйте контакты и каталог',
    step2Desc:
      'Загрузите список клиентов и поставщиков, каталог и настройки валют. Мы помогаем с импортом.',
    step3Title: 'Зафиксируйте первый RFQ',
    step3Desc:
      'Пришёл запрос. Попросите ИИ составить черновик ответа, стройте КП с автокурсами, выиграйте сделку, конвертируйте в заказ.',
    forwhoLabel: 'Для кого',
    forwhoTitle: 'Для торговых команд, которые переросли таблицы.',
    forwho1:
      '<strong>B2B-импортёры и дистрибьюторы</strong>, ведущие 10–200 сделок в месяц с несколькими поставщиками и покупателями.',
    forwho2:
      '<strong>Операционные команды</strong>, живущие в email, Excel и мессенджере — без единого источника правды.',
    forwho3:
      '<strong>Торговые компании</strong>, обязанные выставлять документы через бухгалтерию — и уставшие от двойного ввода.',
    forwho4:
      '<strong>Малые команды, 2–30 человек</strong>, которым нужна видимость уровня enterprise без его сложности и цены.',
    forwhoSideLabel: 'Что вы получаете',
    fws1: 'Минут от регистрации до первой зафиксированной сделки',
    fws2: 'Интеграций: бухгалтерия, мессенджеры, email — всё подключено',
    fws3: 'Ручных поисков курсов — тянутся автоматически из центробанков мира',
    fws4: 'ИИ-ассистент, знающий ваш пайплайн — встроен с первого дня',
    ctaH2: 'Ваша первая сделка.<br>За <span>15 минут.</span>',
    ctaP: 'Полный доступ к платформе. Бесплатный период. Карта не нужна. Подключите инбокс, загрузите контакты, зафиксируйте первую сделку — сегодня.',
    ctaBtn: 'Начать бесплатно →',
    ctaCheck1: 'Бесплатный период, карта не нужна',
    ctaCheck2: 'ИИ-ассистент включён с первого дня',
    ctaCheck3: 'Интеграция с бухгалтерией готова',
    footerTagline: 'Платформа операций B2B-торговли',
    footerRights: 'Все права защищены.',
    chatGreeting:
      'Привет! Я ассистент Toplegen. Спросите, что умеет система, для кого она, или как начать.',
    chatTitle: 'Спросите о Toplegen',
    chatOpen: 'Открыть помощника',
    chatClose: 'Закрыть помощника',
    chatSend: 'Отправить сообщение',
    chatWaiting: 'Ожидание ответа',
    chatSubtitle: 'ИИ-ассистент',
    chatPlaceholder: 'Задайте вопрос…',
    chatTooMany: 'Слишком много запросов. Подождите.',
    chatError: 'Что-то пошло не так. Попробуйте снова.',
  },

  he: {
    label: 'עב',
    dir: 'rtl',
    navPortal: 'פורטל לקוחות',
    navSignin: 'כניסה',
    navCta: 'התחילו בחינם ←',
    heroTag: 'ה-OMS היחידי לעסקי B2B קטנים ובינוניים',
    heroH1:
      'נהלו את פעילות המסחר שלכם.<br>ללא <span>כאוס.</span>',
    heroSub:
      'Toplegen היא ה-OMS היחידי שנבנה מהיסוד עבור חברות B2B קטנות בתחום המסחר — לא ERP בגרסה מקוצרת, לא CRM שעבר שינוי. עוזר AI, תיבת דואר למסנג׳רים ואינטגרציית חשבונאות — הכל כלול.',
    btnPrimary: 'התחילו בחינם ←',
    btnGhost: 'מה יש בפנים',
    heroNote1: 'תקופת ניסיון בחינם',
    heroNote2: 'ללא כרטיס',
    heroNote3: 'מוכן תוך 15 דקות',
    trust1: 'מובנה',
    trust2: 'תיבת דואר',
    trust3: 'אינטגרציה',
    trust4: '<strong>שערי חליפין</strong> אוטומטיים',
    trust5: '<strong>בחינם</strong> לנסות',
    painLabel: 'זה נשמע מוכר?',
    pain1: "לקוח שואל 'איפה ההזמנה שלי?' — אתם מבלים 20 דקות בחיפוש במיילים ובטבלאות כדי לענות.",
    pain2: 'אחרי כל עסקה, מישהו מעתיק נתוני חשבונית לתוכנת הנהלת החשבונות בידנית. כל פעם.',
    pain3: 'הלקוח כותב ב-Telegram, הספק עונה במייל — הצוות פותח ארבעה אפליקציות רק כדי להישאר מעודכנים.',
    pain4: 'כשמצטרף עובד חדש, כל הפעילות נעולה בתיבת הדואר של עמית אחת. אפס עבירת דיון.',
    onlyLabel: 'למה Toplegen',
    onlyText:
      'המערכת <em>היחידה</em> לניהול הזמנות שנבנתה בדיוק עבור עסקי B2B קטנים ובינוניים בתחום המסחר — יבואנים, מפיצים וסיטונאים.',
    onlySub:
      'מערכות ERP מסובכות מדי. CRM לא מבינים פעילות מסחרית. בנינו בדיוק מה שחסר בשוק — ולא כלום יותר.',
    uniqueLabel: 'מה מייחד את Toplegen',
    uniqueTitle: 'שלושה דברים שהמערכת הנוכחית שלכם לא עושה.',
    unique1Title: 'AI שמכיר את הפעילות שלכם',
    unique1Desc:
      "שאלו את Toplegen 'מה בפיגור השבוע?' או 'סכם את סטטוס עסקה #214' — וקבלו תשובה בשניות. הוא מכין טיוטותים להודעות ללקוחות, מדגיש אזהרות מרווח, ומסמן עיכובים במשלוחים לפני שתצטרכו לרדוף אחריהם. לא צאטבוט גנרי — רץ על הנתונים האמיתיים שלכם.",
    unique1Hl: 'מערכת ה-OMS היחידה עם עוזר AI מובנה לפעילות',
    unique2Title: 'תוכנת הנהלת החשבונות שלכם — שקופה',
    unique2Desc:
      'אתם מחויבים להפיק חשבוניות דרך תוכנת הנהלת החשבונות שלכם — אבל אין צורך לעבוד בתוכה. חברו את Toplegen ל-iCount, QuickBooks או למערכת שלכם. הפיקו חשבוניות מס, סנכרו לקוחות ומוצרים, ושמרו על הדיוק — הכל בלי לצאת ממסך העסקה. ללא העתקה, ללא כפל רישום, ללא התאמה בסוף השבוע.',
    unique2Hl: 'הפיקו חשבוניות ישירות מ-Toplegen — הנהלת החשבונות מתעדכנת אוטומטית',
    unique3Title: 'כל הודעות הלקוחות. תיבת דואר אחת.',
    unique3Desc:
      'Telegram, אימייל, WhatsApp (בקרוב) — כל ערוצי התקשורת עם הלקוחות מגיעים לתיבת דואר אחת, כל שרשור מקושר לעסקה הנכונה. ענו, הקצו לעמית, סגרו — בלי לעבור בין אפליקציות. שום דבר לא נופל בין הסדקים.',
    unique3Hl: 'Telegram + אימייל כיום. WhatsApp, Slack — בקרוב.',
    featuresLabel: 'הפלטפורמה',
    featuresTitle: 'המחזור המלא. מהפנייה הראשונה ועד החשבונית ששולמה.',
    feat1Title: 'RFQ והצעות מחיר',
    feat1Desc:
      'קבלו פניות ממייל ו-Telegram. בנו הצעות עם מרג׳ין בזמן אמת.',
    feat2Title: 'הזמנות ורכש',
    feat2Desc:
      'המירו הצעות שנסגרו להזמנות. הפיקו PO לספקים, עקבו ETA.',
    feat3Title: 'מעקב משלוחים',
    feat3Desc:
      'עקבו כל משלוח לפי מוביל, מסלול ו-ETA. עדכנו לקוחות.',
    feat4Title: 'יצירת מסמכים',
    feat4Desc:
      'הצעות, אישורי הזמנות, רשימות אריזה — בשפת הלקוח, ללא העתקה.',
    feat5Title: 'יתרות ופיננסים',
    feat5Desc:
      'עקבו חייבים וזכאים לכל חברה במטבעות מרובים.',
    feat6Title: 'עוזר AI לפעילות',
    feat6Desc:
      'עוזר AI מובנה שמכיר את הפייפליין שלכם. שאלו שאלות, קבלו סיכומים, כתבו טיוטותים. לא צאטבוט גנרי — רץ על הזמנות, משלוחים ועסקאות האמיתיים שלכם.',
    intLabel: 'אינטגרציות',
    intTitle: 'עובד עם התוכנות שכבר יש לכם.',
    intSub: 'חברו פעם אחת. אנחנו מטפלים בשותפי הנתונים בשני הכיוונים.',
    int1Sub: 'חשבוניות מס והנהלת חשבונות',
    int2Sub: 'תיבת דואר OAuth',
    int3Sub: 'תיבת דואר מסרים',
    int4Sub: 'ייצוא להנהלת חשבונות',
    int5Sub: 'כל אימייל ארגוני',
    intSoon: 'בקרוב',
    howLabel: 'איך זה עובד',
    howTitle: 'מהרשמה ועד עסקה ראשונה — 15 דקות.',
    step1Title: 'חברו את תיבת הדואר',
    step1Desc:
      'קשרו Gmail או Telegram bot. הודעות הלקוחות יתחילו לזרום אוטומטית.',
    step2Title: 'ייבאו אנשי קשר וקטלוג',
    step2Desc:
      'הביאו רשימת לקוחות וספקים, קטלוג והגדרות מטבע. אנחנו עוזרים.',
    step3Title: 'רשמו את ה-RFQ הראשון',
    step3Desc:
      'הגיעה בקשה. בקשו מה-AI לכתוב טיוטות, בנו הצעה עם שערי חליפין אוטומטיים, זכו בעסקה, המירו להזמנה.',
    forwhoLabel: 'למי זה מיועד',
    forwhoTitle: 'לצוותי מסחר שגדלו מעבר לגיליונות אלקטרוניים.',
    forwho1:
      '<strong>יבואנים ומפיצים B2B</strong> שמנהלים 10–200 עסקאות בחודש מול ספקים וקונים מרובים.',
    forwho2:
      '<strong>צוותי אופרציה</strong> שחיים בתוך אימייל, Excel ומסנג׳ר — בלי מקור אמת אחד.',
    forwho3:
      '<strong>חברות מסחר</strong> שמחויבות להפיק מסמכים דרך תוכנת הנהלת חשבונות — ועייפות מרישום כפול.',
    forwho4:
      '<strong>צוותים קטנים, 2–30 אנשים</strong> שצריכים נראות ברמת enterprise בלי המורכבות והעלות.',
    forwhoSideLabel: 'מה תקבלו',
    fws1: 'דקות מהרשמה עד העסקה הראשונה שנרשמתם',
    fws2: 'אינטגרציות: תוכנת חשבונאית, מסנג׳רים, אימייל — הכל מחובר',
    fws3: 'חיפושי שערי חליפין ידניים — השערים נמשכים אוטומטית מהבנקים המרכזיים',
    fws4: 'עוזר AI שמכיר את הפייפליין שלכם — מובנה מיום הראשון',
    ctaH2: 'העסקה הראשונה שלכם.<br>תוך <span>15 דקות.</span>',
    ctaP: 'גישה מלאה לפלטפורמה. תקופת ניסיון בחינם. ללא כרטיס. חברו את תיבת הדואר, ייבאו אנשי קשר, ורשמו את העסקה הראשונה — היום.',
    ctaBtn: 'התחילו בחינם ←',
    ctaCheck1: 'תקופת ניסיון בחינם, ללא כרטיס',
    ctaCheck2: 'עוזר AI כלול מיום הראשון',
    ctaCheck3: 'אינטגרציית תוכנת חשבונאית מוכנה',
    footerTagline: 'פלטפורמת פעילות מסחר B2B',
    footerRights: 'כל הזכויות שמורות.',
    chatGreeting:
      'שלום! אני העוזר של Toplegen. שאלו מה המערכת עושה, למי היא מיועדת, או איך להתחיל.',
    chatTitle: 'שאלו על Toplegen',
    chatOpen: 'פתיחת העוזר',
    chatClose: 'סגירת העוזר',
    chatSend: 'שליחת הודעה',
    chatWaiting: 'ממתינים לתשובה',
    chatSubtitle: 'עוזר AI',
    chatPlaceholder: 'שאלו אותי...',
    chatTooMany: 'יותר מדי בקשות. המתינו.',
    chatError: 'משהו השתבש. נסו שוב.',
  },
} satisfies Record<LandingLang, Record<string, string>>;

export type LandingDict = (typeof LANDING_LANGS)['en'];
