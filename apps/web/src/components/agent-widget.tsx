'use client';

import { useEffect, useRef, useState } from 'react';
import { useLocale } from '@/components/providers';
import { AgentDraftCard } from '@/components/agent-draft-card';
import { useAgent, type SkillId, type SkillDef } from '@/hooks/use-agent';
import type { AgentLang } from '@/hooks/use-agent';

// ── Strings ──────────────────────────────────────────────────────────
const STR = {
  ru: {
    label: 'AI-агент',
    close: 'Закрыть',
    reset: 'Сброс',
    placeholder: 'Задайте вопрос — по wiki, клиентам, заказам, процессам…',
    sending: 'Обработка…',
    send: 'Отправить',
    quickActions: 'Быстрые действия',
    loading: 'Загрузка…',
    errorHint: 'Не удалось загрузить навыки. Проверьте настройки AI-интеграции.',
    retry: 'Повторить',
    needsContext: 'Нужен контекст:',
    executor: 'Исполнитель',
    humanAssisted: 'С помощью человека',
    unavailableAction: 'Выбранный AI-сотрудник не поддерживает свободные вопросы.',
  },
  en: {
    label: 'AI Agent',
    close: 'Close',
    reset: 'Reset',
    placeholder: 'Ask anything — about the wiki, clients, orders, processes…',
    sending: 'Processing…',
    send: 'Send',
    quickActions: 'Quick actions',
    loading: 'Loading…',
    errorHint: 'Failed to load skills. Check AI integration settings.',
    retry: 'Retry',
    needsContext: 'Additional input:',
    executor: 'Executor',
    humanAssisted: 'Human assisted',
    unavailableAction: 'The selected AI employee does not support free-form questions.',
  },
  he: {
    label: 'סוכן AI',
    close: 'סגור',
    reset: 'איפוס',
    placeholder: 'שאל כל דבר — על wiki, לקוחות, הזמנות, תהליכים…',
    sending: 'מעבד…',
    send: 'שלח',
    quickActions: 'פעולות מהירות',
    loading: 'טוען…',
    errorHint: 'טעינה נכשלה. בדוק הגדרות AI.',
    retry: 'נסה שוב',
    needsContext: 'מידע נוסף:',
    executor: 'מבצע',
    humanAssisted: 'בסיוע אדם',
    unavailableAction: 'עובד ה-AI שנבחר אינו תומך בשאלות חופשיות.',
  },
} as const;

function getScrollBehavior(): ScrollBehavior {
  if (typeof window === 'undefined') return 'auto';
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
}

function LoadingDots() {
  const dotClass =
    'inline-block h-1.5 w-1.5 rounded-full bg-text-3 opacity-70 motion-safe:animate-pulse motion-safe:[animation-duration:200ms] motion-safe:[animation-timing-function:cubic-bezier(0.25,1,0.5,1)] motion-safe:[animation-iteration-count:infinite] motion-reduce:animate-none motion-reduce:opacity-100';

  return (
    <span className="flex gap-1" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <span key={i} className={dotClass} style={{ animationDelay: `${i * 60}ms` }} />
      ))}
    </span>
  );
}

// Skills that need an additional structured input (shown as a small modal
// when the quick-action button is clicked).
const NEEDS_RFQ_SKILLS: SkillId[] = ['quotation_draft'];
const NEEDS_SHIPMENT_SKILLS: SkillId[] = ['shipment_summary'];
const NEEDS_TEXT_SKILLS: SkillId[] = ['email_to_rfq', 'claim_intake'];

export function AgentWidget() {
  const [open, setOpen] = useState(false);
  const { locale } = useLocale();
  const lang: AgentLang = (locale as AgentLang) ?? 'en';
  const s = STR[lang] ?? STR.en;

  const { messages, loading, skills, identities, skillsError, skillsLoading, invoke, loadSkills, retrySkills, reset } = useAgent(lang);

  const [input, setInput] = useState('');
  const [pendingSkill, setPendingSkill] = useState<SkillDef | null>(null);
  const [extraInput, setExtraInput] = useState('');
  const [selectedIdentityId, setSelectedIdentityId] = useState('');

  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (open) loadSkills();
  }, [open, loadSkills]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: getScrollBehavior() });
  }, [messages]);

  useEffect(() => {
    if (open && !pendingSkill) {
      // Autofocus the main input when the popup opens (not during a structured-skill prompt)
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [open, pendingSkill]);

  // Cross-component "ask AI" channel. Currently dispatched by:
  //   - global-search.tsx (`?` prefix)
  //   - procurement comparison matrix "Ask AI" toolbar button
  // The widget pops itself open and submits the question as ask_anything,
  // so the question + response land in the chat history (more useful than
  // just prefilling the input field).
  useEffect(() => {
    function onAskAi(e: Event) {
      const ce = e as CustomEvent<{ question?: string }>;
      const question = ce.detail?.question?.trim();
      if (!question) return;
      setOpen(true);
      // Wait for the panel to mount + skills load to kick off, then send.
      const identity = identities.find((item) => item.id === selectedIdentityId);
      void invoke({
        skillId: 'ask_anything',
        lang,
        userMessage: question,
        ...(identity?.allowedActions.includes('ask_anything') ? { aiEmployeeId: identity.id } : {}),
      });
    }
    window.addEventListener('toplegen:ask-ai', onAskAi);
    return () => window.removeEventListener('toplegen:ask-ai', onAskAi);
  }, [identities, invoke, lang, selectedIdentityId]);

  // Filter out the implicit "ask anything" skill from the quick-action list —
  // it's triggered by the main input, not as a button.
  const selectedIdentity = identities.find((identity) => identity.id === selectedIdentityId) ?? null;
  const quickSkills = skills.filter((sk) =>
    sk.id !== 'ask_anything' && (!selectedIdentity || selectedIdentity.allowedActions.includes(sk.id)),
  );
  const canAskAnything = !selectedIdentity || selectedIdentity.allowedActions.includes('ask_anything');

  const handleAskAnything = async () => {
    const question = input.trim();
    if (!question || loading || !canAskAnything) return;
    setInput('');
    await invoke({
      skillId: 'ask_anything',
      lang,
      userMessage: question,
      ...(selectedIdentity ? { aiEmployeeId: selectedIdentity.id } : {}),
    });
  };

  const handleQuickSkill = async (skill: SkillDef) => {
    if (loading) return;
    // Skills that need extra structured input — show inline form
    if (
      NEEDS_RFQ_SKILLS.includes(skill.id) ||
      NEEDS_SHIPMENT_SKILLS.includes(skill.id) ||
      NEEDS_TEXT_SKILLS.includes(skill.id)
    ) {
      setPendingSkill(skill);
      setExtraInput('');
      return;
    }
    // Skills with no required input (e.g. daily_digest) — fire immediately
    await invoke({
      skillId: skill.id,
      lang,
      ...(selectedIdentity ? { aiEmployeeId: selectedIdentity.id } : {}),
    });
  };

  const submitPendingSkill = async () => {
    if (!pendingSkill || loading) return;
    const skillId = pendingSkill.id;
    const val = extraInput.trim();
    if (!val) return;

    const payload: Parameters<typeof invoke>[0] = {
      skillId,
      lang,
      ...(selectedIdentity ? { aiEmployeeId: selectedIdentity.id } : {}),
    };
    if (NEEDS_TEXT_SKILLS.includes(skillId)) {
      payload.emailThreadText = val;
    } else if (NEEDS_RFQ_SKILLS.includes(skillId)) {
      payload.rfqId = val;
    } else if (NEEDS_SHIPMENT_SKILLS.includes(skillId)) {
      if (val.toUpperCase().startsWith('SH')) payload.shipmentId = val;
      else payload.companyName = val;
    }
    setPendingSkill(null);
    setExtraInput('');
    await invoke(payload);
  };

  const handleReset = () => {
    reset();
    setPendingSkill(null);
    setInput('');
    setExtraInput('');
  };

  const handleInputKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleAskAnything();
    }
  };

  return (
    <>
      {/* Trigger button */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="relative flex shrink-0 items-center justify-center rounded-full p-2 text-text-3 transition hover:bg-hover hover:text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
        aria-label={s.label}
        title={s.label}
      >
        <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09z" />
          <path strokeLinecap="round" strokeLinejoin="round" d="M18.259 8.715L18 9.75l-.259-1.035a3.375 3.375 0 00-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 002.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 002.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 00-2.456 2.456z" />
        </svg>
      </button>

      {/* Panel */}
      {open && (
        <div
          className="fixed end-4 top-16 z-[200] flex w-[min(28rem,calc(100vw-2rem))] flex-col rounded-modal border border-border-1 bg-surface text-text-1 shadow-pop"
          style={{ maxHeight: 'calc(100vh - 5rem)' }}
        >
          {/* Header */}
          <div className="flex items-center justify-between rounded-t-modal border-b border-border-1 px-5 py-3">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-text-1">{s.label}</span>
              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={handleReset}
                  className="rounded-input px-2 py-0.5 text-[10px] font-medium text-text-3 transition hover:bg-hover hover:text-text-1"
                >
                  {s.reset}
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-input p-1 text-text-3 transition hover:bg-hover hover:text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
              aria-label={s.close}
            >
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>

          {identities.length > 0 && (
            <div className="flex items-center gap-3 border-b border-border-1 bg-surface-2 px-4 py-2.5">
              <label htmlFor="agent-executor" className="shrink-0 text-[11px] font-medium text-text-3">{s.executor}</label>
              <select
                id="agent-executor"
                value={selectedIdentityId}
                onChange={(event) => setSelectedIdentityId(event.target.value)}
                className="min-w-0 flex-1 rounded-input border border-border-1 bg-surface px-2.5 py-1.5 text-xs text-text-1 outline-none focus:border-accent focus:ring-2 focus:ring-accent-border"
              >
                <option value="">{s.humanAssisted}</option>
                {identities.map((identity) => (
                  <option key={identity.id} value={identity.id}>
                    {identity.displayName} · {identity.autonomyMode.replaceAll('_', ' ')} · {identity.evaluationState}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Conversation messages */}
          <div className="flex flex-col gap-3 overflow-y-auto px-4 py-4" style={{ maxHeight: '55vh' }}>
            {messages.length === 0 && !pendingSkill && (
              <p className="text-center text-xs text-text-3">
                {lang === 'ru'
                  ? 'Задайте вопрос — получите ответ с цитированием источника (wiki, CRM, заказы).'
                  : lang === 'he'
                  ? 'שאל שאלה וקבל תשובה עם ציטוט המקור.'
                  : 'Ask a question — get a cited answer from wiki, CRM, and orders data.'}
              </p>
            )}

            {messages.map((msg, i) => (
              <div
                key={i}
                className={`flex flex-col gap-2 ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[90%] rounded-card px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap ${
                    msg.role === 'user'
                      ? 'bg-accent text-text-inverse'
                      : 'bg-surface-2 text-text-1'
                  }`}
                >
                  {msg.content}
                </div>
                {msg.draftCards && msg.draftCards.length > 0 && (
                  <div className="w-full flex flex-col gap-2">
                    {msg.draftCards.map((card, ci) => (
                      <AgentDraftCard key={ci} card={card} lang={lang} />
                    ))}
                  </div>
                )}
              </div>
            ))}

            {/* Loading indicator */}
            {loading && (
              <div className="flex items-start">
                <div className="rounded-card bg-surface-2 px-3.5 py-2.5">
                  <LoadingDots />
                </div>
              </div>
            )}

            <div ref={bottomRef} />
          </div>

          {/* Pending-skill inline prompt (for quotation_draft, shipment_summary, email_to_rfq, claim_intake) */}
          {pendingSkill && (
            <div className="border-t border-border-1 bg-accent-tint px-4 py-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-medium text-accent">
                  {pendingSkill.label[lang]}
                </span>
                <button
                  type="button"
                  onClick={() => { setPendingSkill(null); setExtraInput(''); }}
                  className="rounded-input px-1 text-[10px] text-text-3 transition hover:bg-hover hover:text-text-1"
                >
                  ✕
                </button>
              </div>
              <p className="mb-2 text-xs text-text-2">
                {s.needsContext} {pendingSkill.requiredInputs[0]?.label[lang]}
              </p>
              {NEEDS_TEXT_SKILLS.includes(pendingSkill.id) ? (
                <textarea
                  autoFocus
                  value={extraInput}
                  onChange={(e) => setExtraInput(e.target.value)}
                  rows={3}
                  className="w-full resize-none rounded-input border border-border-2 bg-surface px-3 py-2 text-sm text-text-1 outline-none transition focus:border-accent focus:ring-2 focus:ring-accent-border"
                />
              ) : (
                <input
                  type="text"
                  autoFocus
                  value={extraInput}
                  onChange={(e) => setExtraInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') { e.preventDefault(); void submitPendingSkill(); }
                  }}
                  className="w-full rounded-input border border-border-2 bg-surface px-3.5 py-2 text-sm text-text-1 outline-none transition focus:border-accent focus:ring-2 focus:ring-accent-border"
                />
              )}
              <button
                type="button"
                disabled={!extraInput.trim() || loading}
                onClick={submitPendingSkill}
                className="mt-2 rounded-input bg-accent px-4 py-1.5 text-xs font-medium text-text-inverse transition hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border disabled:opacity-40"
              >
                {loading ? s.sending : s.send}
              </button>
            </div>
          )}

          {/* Main input area — always visible, primary interaction */}
          {!pendingSkill && (
            <div className="border-t border-border-1 px-4 py-3">
              <div className="flex items-end gap-2">
                <textarea
                  ref={inputRef}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={handleInputKey}
                  placeholder={s.placeholder}
                  rows={2}
                  disabled={loading || !canAskAnything}
                  className="flex-1 resize-none rounded-input border border-border-2 bg-surface-2 px-3.5 py-2 text-sm text-text-1 outline-none transition focus:border-accent focus:bg-surface focus:ring-2 focus:ring-accent-border disabled:opacity-60"
                />
                <button
                  type="button"
                  disabled={!input.trim() || loading || !canAskAnything}
                  onClick={handleAskAnything}
                  className="rounded-input bg-accent p-2.5 text-text-inverse transition hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border disabled:cursor-not-allowed disabled:opacity-40"
                  aria-label={s.send}
                  title={s.send}
                >
                  <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 12l14-8-4 8 4 8-14-8z" />
                  </svg>
                </button>
              </div>

              {!canAskAnything && <p className="mt-2 text-xs text-tone-attention-fg">{s.unavailableAction}</p>}

              {/* Quick-action skills — compact pills below the main input */}
              {quickSkills.length > 0 && (
                <div className="mt-3">
                  <p className="mb-1.5 text-[10px] font-medium uppercase tracking-wider text-text-3">
                    {s.quickActions}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {quickSkills.map((skill) => (
                      <button
                        key={skill.id}
                        type="button"
                        disabled={loading}
                        onClick={() => handleQuickSkill(skill)}
                        className="rounded-input border border-border-1 bg-surface px-2.5 py-1 text-[11px] font-medium text-text-2 transition hover:border-accent-border hover:bg-accent-tint hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border disabled:opacity-50"
                        title={skill.description[lang]}
                      >
                        {skill.label[lang]}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Skill load status */}
              {skillsLoading && skills.length === 0 && (
                <p className="mt-2 text-[10px] text-text-3">{s.loading}</p>
              )}
              {skillsError && (
                <div className="mt-2 flex items-center justify-between gap-2 rounded-card border border-tone-critical-bd bg-tone-critical-bg px-2.5 py-1.5 text-[10px] text-tone-critical-fg">
                  <span>{s.errorHint}</span>
                  <button
                    type="button"
                    onClick={retrySkills}
                    className="rounded-input border border-tone-critical-bd px-2 py-0.5 font-medium text-tone-critical-fg transition hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
                  >
                    {s.retry}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}
