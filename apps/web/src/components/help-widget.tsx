'use client';

import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useLocale } from '@/components/providers';
import { getDir } from '@/lib/i18n';
import { PAGE_MANUAL_SECTIONS } from '@/lib/manual-sections';
import { getSafeHelpLinkHref } from '@/lib/help-link-policy';

// Render a subset of markdown: **bold**, [text](url), bare /app/... paths as links
function renderMarkdown(text: string): React.ReactNode[] {
  // A bare path must begin its own token, never a suffix of another URL.
  const segments = text.split(/(\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)|`\/app\/[^`]+`|(?<!\S)\/app\/\S+)/g);
  return segments.map((seg, i) => {
    // **bold**
    if (seg.startsWith('**') && seg.endsWith('**')) {
      return <strong key={i}>{seg.slice(2, -2)}</strong>;
    }
    // [label](href)
    const mdLink = seg.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (mdLink) {
      const [, label, destination] = mdLink;
      const href = getSafeHelpLinkHref(destination!);
      if (href === null) return label;
      if (href.startsWith('/')) {
        return <Link key={i} href={href} className="underline underline-offset-2 hover:opacity-80">{label}</Link>;
      }
      return <a key={i} href={href} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:opacity-80">{label}</a>;
    }
    // `/app/...` (backtick-wrapped)
    if (seg.startsWith('`/app/') && seg.endsWith('`')) {
      const destination = seg.slice(1, -1);
      const href = getSafeHelpLinkHref(destination);
      if (href === null) return destination;
      return <Link key={i} href={href} className="rounded-tag bg-surface-2 px-1 font-mono text-xs underline underline-offset-2 hover:opacity-80">{href}</Link>;
    }
    // bare /app/...
    if (seg.startsWith('/app/')) {
      const href = getSafeHelpLinkHref(seg.replace(/[.,;]$/, ''));
      if (href === null) return seg;
      return <Link key={i} href={href} className="underline underline-offset-2 hover:opacity-80">{seg}</Link>;
    }
    return seg;
  });
}

interface Message {
  role: 'user' | 'assistant';
  content: string;
  sources?: Array<{ title: string; subtitle: string }>;
  fallback?: boolean;
  sourceType?: 'docs' | 'data' | 'both';
}

interface DraftSuggestion {
  action: { name: string; description: string; targetUrl: string; riskLevel: string; requiresConfirmation: boolean };
  filledParams?: Record<string, string | number | boolean>;
  suggestedUrl: string;
  confidence: 'high' | 'medium' | 'low';
  explanation: string;
}

interface NavigationSuggestion {
  targetUrl: string;
  screenDescription: string;
  confidence: 'high' | 'medium' | 'low';
  explanation: string;
}

type WidgetTab = 'chat' | 'draft';

// Context-aware suggestions: pathname prefix → per-language questions
const PAGE_SUGGESTIONS: Array<{ prefix: string; label: Record<string, string>; questions: Record<string, string[]> }> = [
  {
    prefix: '/app/quotations',
    label: { ru: 'На этом экране:', en: 'On this page:', he: 'בדף זה:' },
    questions: {
      ru: ['Как создать новое коммерческое предложение?', 'Как отправить ревизию КП клиенту?', 'Как согласовать цену и отправить КП на утверждение?'],
      en: ['How to create a new quotation?', 'How to send a quotation revision to the client?', 'How to submit a quotation for approval?'],
      he: ['איך ליצור הצעת מחיר חדשה?', 'איך לשלוח גרסה מעודכנת של הצעת מחיר ללקוח?', 'איך להגיש הצעת מחיר לאישור?'],
    },
  },
  {
    prefix: '/app/sales-orders',
    label: { ru: 'На этом экране:', en: 'On this page:', he: 'בדף זה:' },
    questions: {
      ru: ['Как подтвердить заказ клиента?', 'Как проверить статус выполнения заказа?', 'Как установить обещанную дату поставки?'],
      en: ['How to confirm a sales order?', 'How to check order fulfillment status?', 'How to set the promised delivery date?'],
      he: ['איך לאשר הזמנת מכירה?', 'איך לבדוק את סטטוס מימוש ההזמנה?', 'איך להגדיר תאריך אספקה מובטח?'],
    },
  },
  {
    prefix: '/app/rfqs',
    label: { ru: 'На этом экране:', en: 'On this page:', he: 'בדף זה:' },
    questions: {
      ru: ['Как обработать входящий запрос на котировку?', 'Как создать КП на основе RFQ?', 'Какой норматив времени ответа на RFQ?'],
      en: ['How to process an incoming RFQ?', 'How to create a quotation from an RFQ?', 'What is the expected RFQ response time?'],
      he: ['איך לטפל בבקשת הצעת מחיר נכנסת?', 'איך ליצור הצעת מחיר מתוך RFQ?', 'מה זמן התגובה המצופה ל-RFQ?'],
    },
  },
  {
    prefix: '/app/procurement',
    label: { ru: 'На этом экране:', en: 'On this page:', he: 'בדף זה:' },
    questions: {
      ru: ['Как сравнить предложения поставщиков?', 'Как создать закупочный заказ?', 'Как запросить обновление цен у поставщика?'],
      en: ['How to compare supplier offers?', 'How to create a purchase order?', 'How to request updated prices from a supplier?'],
      he: ['איך להשוות הצעות של ספקים?', 'איך ליצור הזמנת רכש?', 'איך לבקש עדכון מחירים מספק?'],
    },
  },
  {
    prefix: '/app/shipments',
    label: { ru: 'На этом экране:', en: 'On this page:', he: 'בדף זה:' },
    questions: {
      ru: ['Как отслеживать статус отгрузки?', 'Как добавить landed cost к отгрузке?', 'Как обновить ожидаемую дату прибытия?'],
      en: ['How to track shipment status?', 'How to add landed cost to a shipment?', 'How to update the expected arrival date?'],
      he: ['איך לעקוב אחר סטטוס המשלוח?', 'איך להוסיף עלות נחיתה למשלוח?', 'איך לעדכן את תאריך ההגעה הצפוי?'],
    },
  },
  {
    prefix: '/app/inbox',
    label: { ru: 'На этом экране:', en: 'On this page:', he: 'בדף זה:' },
    questions: {
      ru: ['Как направить входящее сообщение в RFQ?', 'Как обработать сообщение из Telegram?', 'Как назначить входящий запрос менеджеру?'],
      en: ['How to route an incoming message to an RFQ?', 'How to handle a Telegram message?', 'How to assign an incoming request to a manager?'],
      he: ['איך להפנות הודעה נכנסת ל-RFQ?', 'איך לטפל בהודעת Telegram?', 'איך להקצות בקשה נכנסת למנהל?'],
    },
  },
  {
    prefix: '/app/companies',
    label: { ru: 'На этом экране:', en: 'On this page:', he: 'בדף זה:' },
    questions: {
      ru: ['Как добавить новый контакт к компании?', 'Как посмотреть баланс по клиенту?', 'Как зафиксировать активность CRM?'],
      en: ['How to add a new contact to a company?', 'How to view a client\'s balance?', 'How to log a CRM activity?'],
      he: ['איך להוסיף איש קשר חדש לחברה?', 'איך לצפות ביתרת לקוח?', 'איך לרשום פעילות CRM?'],
    },
  },
  {
    prefix: '/app/balances',
    label: { ru: 'На этом экране:', en: 'On this page:', he: 'בדף זה:' },
    questions: {
      ru: ['Как зарегистрировать входящий платёж?', 'Как посмотреть дебиторскую задолженность?', 'Как отфильтровать просроченные счета?'],
      en: ['How to record an incoming payment?', 'How to view accounts receivable?', 'How to filter overdue invoices?'],
      he: ['איך לרשום תשלום נכנס?', 'איך לצפות בחשבונות חייבים?', 'איך לסנן חשבוניות שעברו את מועד הפירעון?'],
    },
  },
  {
    prefix: '/app/claims',
    label: { ru: 'На этом экране:', en: 'On this page:', he: 'בדף זה:' },
    questions: {
      ru: ['Как открыть новую претензию?', 'Какие типы урегулирования претензий доступны?', 'Как оформить возврат товара?'],
      en: ['How to open a new claim?', 'What claim resolution types are available?', 'How to process a product return?'],
      he: ['איך לפתוח תביעה חדשה?', 'אילו סוגי יישוב תביעות זמינים?', 'איך לעבד החזרת מוצר?'],
    },
  },
  {
    prefix: '/app/trials',
    label: { ru: 'На этом экране:', en: 'On this page:', he: 'בדף זה:' },
    questions: {
      ru: ['Как зафиксировать результаты испытания?', 'Как отчитаться по пробной партии?', 'Как конвертировать испытание в продажу?'],
      en: ['How to record trial results?', 'How to report on a trial batch?', 'How to convert a trial to a sale?'],
      he: ['איך לתעד תוצאות ניסוי?', 'איך לדווח על אצווה לניסוי?', 'איך להמיר ניסוי למכירה?'],
    },
  },
  {
    prefix: '/app/compliance',
    label: { ru: 'На этом экране:', en: 'On this page:', he: 'בדף זה:' },
    questions: {
      // Compliance is English-only (not yet translated)
      ru: ['How to handle a DSAR request?', 'How to erase PII for a contact?', 'How to report a data incident?'],
      en: ['How to handle a DSAR request?', 'How to erase PII for a contact?', 'How to report a data incident?'],
      he: ['How to handle a DSAR request?', 'How to erase PII for a contact?', 'How to report a data incident?'],
    },
  },
  {
    prefix: '/app/settings',
    label: { ru: 'На этом экране:', en: 'On this page:', he: 'בדף זה:' },
    questions: {
      ru: ['Как настроить роли пользователей?', 'Как подключить email-интеграцию?', 'Как создать правила ценообразования?'],
      en: ['How to configure user roles?', 'How to set up email integration?', 'How to create pricing rules?'],
      he: ['איך להגדיר תפקידי משתמשים?', 'איך להגדיר אינטגרציית דוא"ל?', 'איך ליצור כללי תמחור?'],
    },
  },
  {
    prefix: '/app/reports',
    label: { ru: 'На этом экране:', en: 'On this page:', he: 'בדף זה:' },
    questions: {
      ru: ['Какие отчёты доступны в системе?', 'Как экспортировать отчёт в Excel?', 'Как настроить период для отчёта?'],
      en: ['What reports are available in the system?', 'How to export a report to Excel?', 'How to set the date range for a report?'],
      he: ['אילו דוחות זמינים במערכת?', 'איך לייצא דוח ל-Excel?', 'איך להגדיר טווח תאריכים לדוח?'],
    },
  },
];

const SUGGESTED: Record<string, string[]> = {
  ru: [
    'Как обработать входящий запрос от клиента?',
    'Как создать закупочный заказ?',
    'Как добавить landed cost?',
    'Как подключить личную почту (SMTP)?',
    'Как настроить правила ценообразования?',
    'Как сгенерировать PDF документ?',
  ],
  en: [
    'How to process an incoming client request?',
    'How to create a purchase order?',
    'How to add landed cost?',
    'How to connect personal email (SMTP)?',
    'How to configure pricing rules?',
    'How to generate a PDF document?',
  ],
  he: [
    'איך לטפל בבקשת לקוח נכנסת?',
    'איך ליצור הזמנת רכש?',
    'איך להוסיף עלות נחיתה?',
    'איך לחבר אימייל אישי (SMTP)?',
    'איך להגדיר כללי תמחור?',
    'איך ליצור מסמך PDF?',
  ],
};

const UI: Record<string, { heading: string; subtitle: string; frequent: string; placeholder: string; error: string; manualLink: string; closeLabel: string; draftMode: string; backToChat: string }> = {
  ru: {
    heading: 'Справка Toplegen',
    subtitle: 'Задайте вопрос — отвечаю по документации',
    frequent: 'Частые вопросы:',
    placeholder: 'Ваш вопрос...',
    error: 'Не удалось получить ответ. Проверьте соединение.',
    manualLink: 'Открыть полный мануал',
    closeLabel: 'Закрыть справку',
    draftMode: 'Режим черновика: опишите задачу — предложу действие и ссылку на нужный экран',
    backToChat: 'Вернуться к чату',
  },
  en: {
    heading: 'Toplegen Help',
    subtitle: 'Ask a question — I answer from the documentation',
    frequent: 'Frequently asked:',
    placeholder: 'Your question...',
    error: 'Could not get a response. Check your connection.',
    manualLink: 'View full manual',
    closeLabel: 'Close help',
    draftMode: 'Draft mode: describe a task and I suggest the action and the screen to open',
    backToChat: 'Back to chat',
  },
  he: {
    heading: 'עזרה Toplegen',
    subtitle: 'שאל שאלה — אני עונה לפי התיעוד',
    frequent: 'שאלות נפוצות:',
    placeholder: 'השאלה שלך...',
    error: 'לא ניתן לקבל תשובה. בדוק את החיבור.',
    manualLink: 'פתח את המדריך המלא',
    closeLabel: 'סגירת העזרה',
    draftMode: 'מצב טיוטה: תאר משימה ואציע פעולה ומסך לפתיחה',
    backToChat: "חזרה לצ'אט",
  },
};

function getScrollBehavior(): ScrollBehavior {
  if (typeof window === 'undefined') return 'auto';
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
}

function LoadingDots({ inverse = false, small = false }: { inverse?: boolean; small?: boolean }) {
  const sizeClass = small ? 'h-1 w-1' : 'h-1.5 w-1.5';
  const toneClass = inverse ? 'bg-text-inverse' : 'bg-text-3';
  const dotClass = `inline-block ${sizeClass} rounded-full ${toneClass} opacity-70 motion-safe:animate-pulse motion-safe:[animation-duration:200ms] motion-safe:[animation-timing-function:cubic-bezier(0.25,1,0.5,1)] motion-safe:[animation-iteration-count:infinite] motion-reduce:animate-none motion-reduce:opacity-100`;

  return (
    <span className="flex gap-1" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <span key={i} className={dotClass} style={{ animationDelay: `${i * 60}ms` }} />
      ))}
    </span>
  );
}

type EntityContextType = 'salesOrder' | 'purchaseOrder' | 'rfq' | 'shipment' | 'company' | 'quotation' | 'claim';
interface ResolvedEntityContext { entityType: EntityContextType; entityId: string }

const ENTITY_URL_PATTERNS: Array<{ re: RegExp; type: EntityContextType }> = [
  { re: /^\/app\/sales-orders\/([0-9a-f-]{36})/, type: 'salesOrder' },
  { re: /^\/app\/purchase-orders\/([0-9a-f-]{36})/, type: 'purchaseOrder' },
  { re: /^\/app\/rfqs\/([0-9a-f-]{36})/, type: 'rfq' },
  { re: /^\/app\/shipments\/([0-9a-f-]{36})/, type: 'shipment' },
  { re: /^\/app\/companies\/([0-9a-f-]{36})/, type: 'company' },
  { re: /^\/app\/quotations\/([0-9a-f-]{36})/, type: 'quotation' },
  { re: /^\/app\/claims\/([0-9a-f-]{36})/, type: 'claim' },
];

function resolveEntityContext(pathname: string): ResolvedEntityContext | null {
  for (const { re, type } of ENTITY_URL_PATTERNS) {
    const m = pathname.match(re);
    if (m) return { entityType: type, entityId: m[1]! };
  }
  return null;
}

export function HelpWidget() {
  const { locale } = useLocale();
  const lang = locale as 'ru' | 'en' | 'he';
  const ui = (UI[lang] ?? UI.ru)!;
  const suggested = (SUGGESTED[lang] ?? SUGGESTED.ru)!;
  const dir = getDir(locale);
  const pathname = usePathname();

  // Resolve context-aware suggestions for the current page
  const pageSuggestion = PAGE_SUGGESTIONS.find((ps) => pathname?.startsWith(ps.prefix));
  const contextQuestions = pageSuggestion ? (pageSuggestion.questions[lang] ?? pageSuggestion.questions.en ?? []) : null;
  const contextLabel = pageSuggestion ? (pageSuggestion.label[lang] ?? pageSuggestion.label.en ?? '') : '';

  // Resolve entity context from pathname (e.g. /app/sales-orders/{uuid})
  // useMemo: avoid re-running 7 regex tests on every render; only recalculate when pathname changes
  const entityContext = useMemo(() => resolveEntityContext(pathname ?? ''), [pathname]);

  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<WidgetTab>('chat');
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  // Draft mode state
  const [draftInput, setDraftInput] = useState('');
  const [draftLoading, setDraftLoading] = useState(false);
  const [draftSuggestion, setDraftSuggestion] = useState<DraftSuggestion | null>(null);
  const [draftNavigation, setDraftNavigation] = useState<NavigationSuggestion | null>(null);
  const [draftMessage, setDraftMessage] = useState('');
  const draftInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setTimeout(() => {
        if (tab === 'chat') inputRef.current?.focus();
        else draftInputRef.current?.focus();
      }, 100);
    }
  }, [open, tab]);

  // Without this the panel could only be escaped by changing route (BUG-195).
  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: getScrollBehavior() });
  }, [messages]);

  const ask = useCallback(async (question: string) => {
    if (!question.trim() || loading) return;

    setMessages((prev) => [...prev, { role: 'user', content: question }]);
    setInput('');
    setLoading(true);

    try {
      const res = await fetch('/api/proxy/help/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ question, lang, entityContext: entityContext ?? undefined }),
      });
      const data = await res.json() as { answer: string; sources?: Array<{ title: string; subtitle: string }>; fallback?: boolean; sourceType?: 'docs' | 'data' | 'both' };
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', content: data.answer, sources: data.sources, fallback: data.fallback, sourceType: data.sourceType },
      ]);
    } catch {
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', content: ui.error, fallback: true },
      ]);
    } finally {
      setLoading(false);
    }
  }, [loading, lang, ui.error, entityContext]);

  const submitDraft = useCallback(async (description: string) => {
    if (!description.trim() || draftLoading) return;
    setDraftLoading(true);
    setDraftSuggestion(null);
    setDraftNavigation(null);
    setDraftMessage('');
    try {
      const res = await fetch('/api/proxy/ai/suggest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ userMessage: description, lang, context: pathname }),
      });
      const data = await res.json() as { suggestion: DraftSuggestion | null; navigation: NavigationSuggestion | null; message: string };
      setDraftSuggestion(data.suggestion ?? null);
      setDraftNavigation(data.navigation ?? null);
      setDraftMessage(data.message ?? '');
    } catch {
      setDraftMessage(lang === 'he' ? 'שגיאה. נסה שוב.' : lang === 'en' ? 'Error. Please try again.' : 'Ошибка. Попробуйте ещё раз.');
    } finally {
      setDraftLoading(false);
    }
  }, [draftLoading, lang, pathname]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void ask(input);
  };

  const handleDraftSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitDraft(draftInput);
  };

  return (
    <>
      {/* Floating button */}
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={ui.heading}
        aria-expanded={open}
        title={ui.heading}
        className="relative flex shrink-0 items-center justify-center rounded-full p-2 text-text-3 transition hover:bg-hover hover:text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
      >
        <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M9.879 7.519c1.171-1.025 3.071-1.025 4.242 0 1.172 1.025 1.172 2.687 0 3.712-.203.179-.43.326-.67.442-.745.361-1.45.999-1.45 1.827v.75M21 12a9 9 0 11-18 0 9 9 0 0118 0zm-9 5.25h.008v.008H12v-.008z" />
        </svg>
      </button>

      {/* Panel — positioned using logical properties so it stays on-screen in both LTR and RTL */}
      {open && (
        <div dir={dir} className="fixed top-16 end-4 z-[100] flex w-[420px] max-w-[calc(100vw-2rem)] flex-col rounded-modal border border-border-1 bg-surface text-text-1 shadow-pop">
          {/* Header */}
          <div className="flex items-center justify-between rounded-t-modal border-b border-border-1 px-5 py-4">
            <div>
              <p className="text-sm font-semibold text-text-1">{ui.heading}</p>
              <p className="text-xs text-text-3">{tab === 'chat' ? ui.subtitle : (lang === 'he' ? 'תאר מה ברצונך לעשות — אציע פעולה' : lang === 'en' ? 'Describe what you want to do — I\'ll suggest an action' : 'Опишите, что хотите сделать — предложу действие')}</p>
            </div>
            <div className="flex items-center gap-1">
              {/* Draft tab toggle button */}
              <button
                type="button"
                onClick={() => setTab((t) => t === 'chat' ? 'draft' : 'chat')}
                aria-label={tab === 'chat' ? ui.draftMode : ui.backToChat}
                aria-pressed={tab === 'draft'}
                title={tab === 'chat' ? ui.draftMode : ui.backToChat}
                className={`rounded-input p-1 transition hover:bg-hover hover:text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border ${tab === 'draft' ? 'text-accent' : 'text-text-3'}`}
              >
                {/* Sparkles / wand icon for Draft */}
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9.813 15.904 9 18.75l-.813-2.846a4.5 4.5 0 0 0-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 0 0 3.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 0 0 3.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 0 0-3.09 3.09ZM18.259 8.715 18 9.75l-.259-1.035a3.375 3.375 0 0 0-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 0 0 2.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 0 0 2.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 0 0-2.456 2.456Z" />
                </svg>
              </button>
              <Link
                href="/app/help/manual"
                onClick={() => setOpen(false)}
                title={ui.manualLink}
                className="rounded-input p-1 text-text-3 transition hover:bg-hover hover:text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
              >
                {/* Book / manual icon */}
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253" />
                </svg>
              </Link>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
                aria-label={ui.closeLabel}
                title={ui.closeLabel}
                className="rounded-input p-1 text-text-3 transition hover:bg-hover hover:text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
              >
                <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          </div>

          {/* Draft mode panel */}
          {tab === 'draft' && (
            <div className="flex flex-col gap-3 px-4 py-4">
              <form onSubmit={handleDraftSubmit} className="flex items-center gap-2">
                <input
                  ref={draftInputRef}
                  type="text"
                  value={draftInput}
                  onChange={(e) => setDraftInput(e.target.value)}
                  placeholder={lang === 'he' ? 'למשל: צור הצעת מחיר ל-Acme...' : lang === 'en' ? 'e.g. create a quotation for Acme...' : 'Например: создать КП для Acme на 100 шт...'}
                  disabled={draftLoading}
                  className="flex-1 rounded-input border border-border-2 bg-surface-2 px-3.5 py-2 text-sm text-text-1 outline-none transition focus:border-accent focus:bg-surface focus:ring-2 focus:ring-accent-border disabled:opacity-50"
                />
                <button
                  type="submit"
                  disabled={draftLoading || !draftInput.trim()}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-input bg-accent text-text-inverse transition hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border disabled:opacity-40"
                >
                  {draftLoading ? (
                    <LoadingDots inverse small />
                  ) : (
                    <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M9.813 15.904 9 18.75l-.813-2.846a4.5 4.5 0 0 0-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 0 0 3.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 0 0 3.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 0 0-3.09 3.09Z" />
                    </svg>
                  )}
                </button>
              </form>

              {/* Draft suggestion result */}
              {draftSuggestion && (
                <div className="flex flex-col gap-2 rounded-card border border-accent-border bg-accent-tint p-3">
                  <p className="text-xs font-semibold text-accent">
                    {lang === 'he' ? 'הצעת AI:' : lang === 'en' ? 'AI suggests:' : 'ИИ предлагает:'}{' '}
                    <span className="rounded-tag border border-accent-border bg-surface px-1.5 py-0.5 font-mono text-[10px] text-accent">{draftSuggestion.action.name}</span>
                  </p>
                  <p className="text-xs text-text-2">{draftSuggestion.explanation}</p>
                  <div className="flex items-center gap-2">
                    <Link
                      href={draftSuggestion.suggestedUrl}
                      onClick={() => setOpen(false)}
                      className="inline-flex items-center gap-1 rounded-input bg-accent px-3 py-1.5 text-xs font-medium text-text-inverse transition hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
                    >
                      {lang === 'he' ? 'עבור לטופס' : lang === 'en' ? 'Go to form' : 'Перейти к форме'}
                      <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 4.5 21 12m0 0-7.5 7.5M21 12H3" />
                      </svg>
                    </Link>
                    <button
                      onClick={() => { setDraftSuggestion(null); setDraftNavigation(null); setDraftMessage(''); setDraftInput(''); }}
                      className="rounded-input px-1 text-xs text-text-3 transition hover:bg-hover hover:text-text-1"
                    >
                      {lang === 'he' ? 'ביטול' : lang === 'en' ? 'Cancel' : 'Отмена'}
                    </button>
                  </div>
                  {draftSuggestion.confidence !== 'high' && (
                    <p className="text-[10px] text-tone-attention-fg">
                      {lang === 'he' ? `רמת ביטחון: ${draftSuggestion.confidence}` : lang === 'en' ? `Confidence: ${draftSuggestion.confidence}` : `Уверенность: ${draftSuggestion.confidence}`}
                    </p>
                  )}
                </div>
              )}

              {/* Navigation suggestion result */}
              {!draftSuggestion && draftNavigation && (
                <div className="flex flex-col gap-2 rounded-card border border-tone-info-bd bg-tone-info-bg p-3">
                  <p className="text-xs font-semibold text-tone-info-fg">
                    {lang === 'he' ? 'מעבר:' : lang === 'en' ? 'Navigate to:' : 'Перейти:'}
                  </p>
                  <p className="text-xs text-text-2">{draftNavigation.explanation}</p>
                  <div className="flex items-center gap-2">
                    <Link
                      href={draftNavigation.targetUrl}
                      onClick={() => setOpen(false)}
                      className="inline-flex items-center gap-1 rounded-input bg-accent px-3 py-1.5 text-xs font-medium text-text-inverse transition hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
                    >
                      {lang === 'he' ? 'פתח ←' : lang === 'en' ? 'Open →' : 'Открыть →'}
                    </Link>
                    <button
                      onClick={() => { setDraftNavigation(null); setDraftMessage(''); setDraftInput(''); }}
                      className="rounded-input px-1 text-xs text-text-3 transition hover:bg-hover hover:text-text-1"
                    >
                      {lang === 'he' ? 'ביטול' : lang === 'en' ? 'Cancel' : 'Отмена'}
                    </button>
                  </div>
                  {draftNavigation.confidence !== 'high' && (
                    <p className="text-[10px] text-tone-attention-fg">
                      {lang === 'he' ? `רמת ביטחון: ${draftNavigation.confidence}` : lang === 'en' ? `Confidence: ${draftNavigation.confidence}` : `Уверенность: ${draftNavigation.confidence}`}
                    </p>
                  )}
                </div>
              )}

              {!draftSuggestion && !draftNavigation && draftMessage && (
                <p className="rounded-card bg-surface-2 px-3.5 py-2.5 text-sm text-text-2">
                  {draftMessage}
                </p>
              )}

              {!draftSuggestion && !draftNavigation && !draftMessage && !draftLoading && (
                <p className="text-xs text-text-3">
                  {lang === 'he' ? 'תאר בשפה חופשית מה ברצונך לעשות. למשל: "צור הצעת מחיר ל-Acme על 100 יח\' פריט X במחיר 50$"' :
                   lang === 'en' ? 'Describe in plain language what you want to do. E.g. "create a quotation for Acme for 100 units of Item X at $50"' :
                   'Опишите свободным текстом, что хотите сделать. Например: «создать КП для Acme на 100 единиц товара X по $50»'}
                </p>
              )}
            </div>
          )}

          {/* Chat messages */}
          {tab === 'chat' && (
          <>
          <div className="flex max-h-[calc(100vh-12rem)] min-h-[200px] flex-col gap-3 overflow-y-auto px-4 py-4">
            {messages.length === 0 && (
              <div className="flex flex-col gap-2">
                {contextQuestions ? (
                  <>
                    <p className="text-xs text-text-3">{contextLabel}</p>
                    {contextQuestions.map((q) => (
                      <button
                        key={q}
                        onClick={() => void ask(q)}
                        className="rounded-card border border-border-1 bg-surface-2 px-3 py-2 text-start text-xs text-text-2 transition hover:border-accent-border hover:bg-surface hover:text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
                      >
                        {q}
                      </button>
                    ))}
                    {pageSuggestion && PAGE_MANUAL_SECTIONS[pageSuggestion.prefix] && (
                      <Link
                        href={`/app/help/manual?locale=${lang}#${PAGE_MANUAL_SECTIONS[pageSuggestion.prefix]}`}
                        onClick={() => setOpen(false)}
                        className="mt-1 flex items-center gap-1 text-xs text-text-3 underline underline-offset-2 hover:text-text-1"
                      >
                        <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253" />
                        </svg>
                        {lang === 'he' ? 'קרא בפירוט במדריך →' : lang === 'en' ? 'Read full section in manual →' : 'Читать раздел в мануале →'}
                      </Link>
                    )}
                    <p className="mt-1 text-xs text-text-3">{ui.frequent}</p>
                    {suggested.map((q) => (
                      <button
                        key={q}
                        onClick={() => void ask(q)}
                        className="rounded-card border border-border-1 bg-surface-2 px-3 py-2 text-start text-xs text-text-3 transition hover:border-accent-border hover:bg-surface hover:text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
                      >
                        {q}
                      </button>
                    ))}
                  </>
                ) : (
                  <>
                    <p className="text-xs text-text-3">{ui.frequent}</p>
                    {suggested.map((q) => (
                      <button
                        key={q}
                        onClick={() => void ask(q)}
                        className="rounded-card border border-border-1 bg-surface-2 px-3 py-2 text-start text-xs text-text-2 transition hover:border-accent-border hover:bg-surface hover:text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
                      >
                        {q}
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}

            {messages.map((msg, i) => (
              <div key={i} className={`flex flex-col gap-1 ${msg.role === 'user' ? (dir === 'rtl' ? 'items-start' : 'items-end') : (dir === 'rtl' ? 'items-end' : 'items-start')}`}>
                <div
                  className={`max-w-[90%] rounded-card px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap ${
                    msg.role === 'user'
                      ? 'bg-accent text-text-inverse'
                      : 'bg-surface-2 text-text-1'
                  }`}
                >
                  {msg.role === 'user' ? msg.content : renderMarkdown(msg.content)}
                </div>
                {msg.role === 'assistant' && msg.fallback === true && (
                  <span className="text-[10px] text-tone-attention-fg">⚠️ Offline mode — answer may be incomplete</span>
                )}
                {msg.role === 'assistant' && (msg.sources?.length || msg.sourceType === 'data' || msg.sourceType === 'both') && (
                  <div className="flex flex-col gap-1 px-1">
                    {(msg.sourceType === 'docs' || msg.sourceType === 'both' || (!msg.sourceType && msg.sources?.length)) && (
                      <span className="text-[10px] text-text-3">📚 Documentation</span>
                    )}
                    {(msg.sourceType === 'data' || msg.sourceType === 'both') && (
                      <span className="text-[10px] text-tone-attention-fg">📊 Your data</span>
                    )}
                    {msg.sources && msg.sources.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {msg.sources.map((s, si) => (
                          <span key={si} className="rounded-full border border-border-1 bg-surface px-2 py-0.5 text-[10px] text-text-3">
                            {s.title}{s.subtitle ? ` — ${s.subtitle}` : ''}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}

            {loading && (
              <div className="flex items-start">
                <div className="rounded-card bg-surface-2 px-3.5 py-2.5">
                  <LoadingDots />
                </div>
              </div>
            )}
            <div ref={bottomRef} />
          </div>

          {/* Chat input */}
          <form
            onSubmit={handleSubmit}
            className="flex items-center gap-2 rounded-b-modal border-t border-border-1 px-4 py-3"
          >
            <input
              ref={inputRef}
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={ui.placeholder}
              disabled={loading}
              className="flex-1 rounded-input border border-border-2 bg-surface-2 px-3.5 py-2 text-sm text-text-1 outline-none transition focus:border-accent focus:bg-surface focus:ring-2 focus:ring-accent-border disabled:opacity-50"
            />
            <button
              type="submit"
              disabled={loading || !input.trim()}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-input bg-accent text-text-inverse transition hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border disabled:opacity-40"
            >
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 12L3.269 3.126A59.768 59.768 0 0121.485 12 59.77 59.77 0 013.27 20.876L5.999 12zm0 0h7.5" />
              </svg>
            </button>
          </form>
          </>
          )}
        </div>
      )}
    </>
  );
}
