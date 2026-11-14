'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChannelIndicator, type Channel } from '@/components/pill';
import { dict, getDir, type Locale } from '@/lib/i18n';
import type {
  CommunicationDeliveryAttemptSummary,
  CommunicationDraftSummary,
  CommunicationTransportSummary,
} from '@/lib/domain';

type ComposerMode = 'reply' | 'note';
type OutboundChannel = Extract<Channel, 'email' | 'telegram'>;

interface EmailIdentity {
  id: string;
  provider: string;
  fromEmail: string;
  displayName: string | null;
  ready: boolean;
  reason: string | null;
}

interface CommunicationState {
  drafts: CommunicationDraftSummary[];
  transports: CommunicationTransportSummary[];
  deliveryAttempts: CommunicationDeliveryAttemptSummary[];
}

interface Props {
  threadId: string;
  threadSourceType: string;
  lang?: string;
  communication?: CommunicationState;
  canSend?: boolean;
  canApprove?: boolean;
  canUseAi?: boolean;
  registerFocus?: (focus: () => void) => void;
}

function sourceToChannel(source: string): OutboundChannel {
  return source.toLowerCase().includes('telegram') ? 'telegram' : 'email';
}

function safeLocale(value: string): Locale {
  return value === 'en' || value === 'he' ? value : 'ru';
}

function errorCode(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const code = (value as { code?: unknown }).code;
  return typeof code === 'string' ? code : null;
}

function operationKey(
  ref: React.MutableRefObject<{ fingerprint: string; key: string } | null>,
  fingerprint: string,
): string {
  if (ref.current?.fingerprint === fingerprint) return ref.current.key;
  const key = `inbox-${crypto.randomUUID()}`;
  ref.current = { fingerprint, key };
  return key;
}

export function Composer({
  threadId,
  threadSourceType,
  lang = 'ru',
  communication = { drafts: [], transports: [], deliveryAttempts: [] },
  canSend = true,
  canApprove = false,
  canUseAi = true,
  registerFocus,
}: Props) {
  const router = useRouter();
  const locale = safeLocale(lang);
  const copy = dict[locale].pages.inbox.composer;
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const sendOperationRef = useRef<{ fingerprint: string; key: string } | null>(null);
  const sendInFlightRef = useRef(false);
  const initialDraft = communication.drafts[0] ?? null;
  const [mode, setMode] = useState<ComposerMode>('reply');
  const [channel, setChannel] = useState<OutboundChannel>(
    () => (initialDraft?.channel === 'telegram' ? 'telegram' : sourceToChannel(threadSourceType)),
  );
  const [text, setText] = useState(initialDraft?.bodyText ?? '');
  const [draft, setDraft] = useState<CommunicationDraftSummary | null>(initialDraft);
  const [recipient, setRecipient] = useState('');
  const [identities, setIdentities] = useState<EmailIdentity[]>([]);
  const [senderIdentityId, setSenderIdentityId] = useState('');
  const [identityLoadFailed, setIdentityLoadFailed] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [contextTruncated, setContextTruncated] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [approving, setApproving] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [delivery, setDelivery] = useState<{ state: string; channel: string } | null>(null);

  const activeBinding = useMemo(
    () => communication.transports.find(
      (transport) => transport.channel === channel && transport.isActive,
    ) ?? null,
    [channel, communication.transports],
  );
  const latestAttempt = communication.deliveryAttempts[0] ?? null;
  const effectiveRecipient = activeBinding?.externalThreadRef ?? recipient.trim();
  const readyIdentities = identities.filter((identity) => identity.ready);
  const draftChanged = Boolean(draft && text.trim() !== draft.bodyText);
  const approvalRequired = draft?.autonomyMode === 'approval_required';
  const exactDraftApproved = Boolean(
    draft && draft.state === 'approved' && !draftChanged,
  );

  useEffect(() => {
    if (!registerFocus) return;
    registerFocus(() => textareaRef.current?.focus());
  }, [registerFocus]);

  useEffect(() => {
    setContextTruncated(false);
  }, [threadId]);

  useEffect(() => {
    setRecipient(activeBinding?.externalThreadRef ?? '');
  }, [activeBinding]);

  useEffect(() => {
    if (!canSend) {
      setIdentities([]);
      setSenderIdentityId('');
      return;
    }
    let cancelled = false;
    void fetch('/api/proxy/communication/email-identities', { credentials: 'include' })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json() as Promise<{ items: EmailIdentity[] }>;
      })
      .then(({ items }) => {
        if (cancelled) return;
        setIdentityLoadFailed(false);
        setIdentities(items);
        setSenderIdentityId((current) =>
          items.some((item) => item.id === current && item.ready) ? current : '',
        );
      })
      .catch(() => {
        if (cancelled) return;
        setIdentityLoadFailed(true);
        setIdentities([]);
        setSenderIdentityId('');
      });
    return () => {
      cancelled = true;
    };
  }, [canSend]);

  async function handleGenerateDraft() {
    setDrafting(true);
    setError('');
    setContextTruncated(false);
    try {
      const response = await fetch(`/api/proxy/inbox/threads/${threadId}/ai-draft`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ lang: locale, channel }),
      });
      const data = await response.json() as {
        draft?: string;
        draftId?: string;
        revision?: number;
        state?: string;
        autonomyMode?: string | null;
        contextTruncated?: boolean;
      };
      if (!response.ok || !data.draft || !data.draftId || !data.revision) {
        throw new Error('draft unavailable');
      }
      const nextDraft: CommunicationDraftSummary = {
        id: data.draftId,
        bodyText: data.draft,
        channel,
        state: data.state ?? 'draft',
        riskLevel: null,
        autonomyMode: data.autonomyMode ?? null,
        revision: data.revision,
        preparerType: 'ai_assistant',
        preparerLogin: 'communication-assistant',
        editorLogin: null,
        approverLogin: null,
        approvedAt: null,
        createdAt: new Date().toISOString(),
      };
      setDraft(nextDraft);
      setText(data.draft);
      setContextTruncated(Boolean(data.contextTruncated));
      sendOperationRef.current = null;
    } catch {
      setError(copy.generateFailed);
    } finally {
      setDrafting(false);
    }
  }

  async function persistDraft(): Promise<CommunicationDraftSummary> {
    if (!draft) throw new Error('draft unavailable');
    if (!draftChanged) return draft;
    const response = await fetch(
      `/api/proxy/inbox/threads/${threadId}/drafts/${draft.id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          expectedRevision: draft.revision,
          text: text.trim(),
        }),
      },
    );
    const updated = await response.json() as CommunicationDraftSummary;
    if (!response.ok) throw new Error('draft persistence failed');
    setDraft(updated);
    sendOperationRef.current = null;
    return updated;
  }

  async function handleSaveForApproval() {
    setSavingDraft(true);
    setError('');
    try {
      await persistDraft();
      router.refresh();
    } catch {
      setError(copy.sendFailed);
    } finally {
      setSavingDraft(false);
    }
  }

  async function handleApprove() {
    if (!draft) return;
    setApproving(true);
    setError('');
    try {
      const current = await persistDraft();
      const response = await fetch(
        `/api/proxy/inbox/threads/${threadId}/drafts/${current.id}/approve`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ expectedRevision: current.revision }),
        },
      );
      const approved = await response.json() as CommunicationDraftSummary;
      if (!response.ok) throw new Error('approval failed');
      setDraft(approved);
      sendOperationRef.current = null;
      router.refresh();
    } catch {
      setError(copy.sendFailed);
    } finally {
      setApproving(false);
    }
  }

  async function handleSend(opts: { resolve?: boolean } = {}) {
    if (sendInFlightRef.current) return;
    const trimmed = text.trim();
    if (!trimmed) return;
    if (mode === 'reply' && !effectiveRecipient) {
      setError(copy.recipientRequired);
      return;
    }
    sendInFlightRef.current = true;
    setSending(true);
    setError('');
    try {
      const isNote = mode === 'note';
      const fingerprint = JSON.stringify({
        threadId,
        mode,
        channel,
        text: trimmed,
        recipient: effectiveRecipient,
        senderIdentityId: channel === 'email' ? senderIdentityId : null,
        draftId: draft?.id ?? null,
        revision: draft?.revision ?? null,
      });
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      headers['Idempotency-Key'] = operationKey(sendOperationRef, fingerprint);
      const response = await fetch(
        `/api/proxy/inbox/threads/${threadId}/${isNote ? 'note' : 'reply'}`,
        {
          method: 'POST',
          headers,
          credentials: 'include',
          body: JSON.stringify(
            isNote
              ? { text: trimmed }
              : {
                  text: trimmed,
                  channel,
                  recipient: effectiveRecipient,
                  senderIdentityId: channel === 'email' ? senderIdentityId : undefined,
                  draftId: draft?.id,
                  expectedDraftRevision: draft?.revision,
                },
          ),
        },
      );
      const data = await response.json().catch(() => ({})) as {
        lastDelivery?: { state: string; channel: string };
        code?: string;
      };
      if (!response.ok) {
        if (errorCode(data) === 'COMMUNICATION_TELEGRAM_OUTCOME_UNKNOWN' || data.code?.includes('OUTCOME_UNKNOWN')) {
          setDelivery({ state: 'outcome_unknown', channel });
        }
        throw new Error('send failed');
      }
      if (!isNote) setDelivery(data.lastDelivery ?? { state: 'sent', channel });
      setText('');
      setDraft(null);
      setContextTruncated(false);
      sendOperationRef.current = null;
      if (opts.resolve && !isNote) {
        await fetch(`/api/proxy/inbox/threads/${threadId}/archive`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ disposition: 'non_actionable', reason: 'conversation_resolved' }),
        });
      }
      router.refresh();
    } catch {
      setError(mode === 'note' ? copy.noteFailed : copy.sendFailed);
    } finally {
      sendInFlightRef.current = false;
      setSending(false);
    }
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    const isMod = event.metaKey || event.ctrlKey;
    if (isMod && event.key === 'Enter') {
      event.preventDefault();
      void handleSend({ resolve: event.shiftKey });
    }
  }

  const isNote = mode === 'note';
  const emailReady = channel !== 'email' || Boolean(senderIdentityId);
  const sendBlockedByApproval = approvalRequired && !exactDraftApproved;
  const sendDisabled =
    drafting ||
    savingDraft ||
    approving ||
    sending ||
    !text.trim() ||
    (!isNote && (!canSend || !effectiveRecipient || !emailReady || sendBlockedByApproval));
  const shownDeliveryState = delivery?.state ?? latestAttempt?.status ?? null;

  return (
    <section
      dir={getDir(locale)}
      className="flex flex-shrink-0 flex-col border-t"
      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-1)' }}
      aria-label={copy.reply}
    >
      {shownDeliveryState === 'outcome_unknown' && (
        <div
          role="alert"
          className="mx-3 mt-3 rounded-[var(--r-3)] border px-3 py-2 text-[12px]"
          style={{
            background: 'var(--tone-attention-bg)',
            borderColor: 'var(--tone-attention-bd)',
            color: 'var(--tone-attention-fg)',
          }}
        >
          <strong>{copy.outcomeUnknown}</strong>
          <span className="ms-1">{copy.outcomeUnknownHint}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-2.5">
        <div
          className="inline-flex overflow-hidden rounded-[var(--r-3)] text-[11.5px] font-medium"
          style={{ border: '1px solid var(--border-1)' }}
          role="tablist"
          aria-label={copy.reply}
        >
          {(['reply', 'note'] as ComposerMode[]).map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={mode === item}
              onClick={() => setMode(item)}
              className="h-7 px-3 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent-border)]"
              style={{
                background: mode === item ? 'var(--accent-tint)' : 'transparent',
                color: mode === item ? 'var(--accent)' : 'var(--text-2)',
              }}
            >
              {item === 'reply' ? copy.reply : copy.internalNote}
            </button>
          ))}
        </div>

        {!isNote && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px]" style={{ color: 'var(--text-3)' }}>{copy.via}</span>
            <select
              value={channel}
              onChange={(event) => {
                setChannel(event.target.value as OutboundChannel);
                setDraft(null);
                setText('');
                setContextTruncated(false);
                sendOperationRef.current = null;
              }}
              className="h-7 rounded-[var(--r-3)] border px-2 text-[11.5px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
              style={{
                borderColor: 'var(--border-1)',
                color: 'var(--text-1)',
                background: 'var(--bg-surface-2)',
              }}
              aria-label={copy.via}
            >
              <option value="email">{copy.email}</option>
              <option value="telegram">{copy.telegram}</option>
            </select>
            <ChannelIndicator channel={channel} size={14} />
          </div>
        )}
      </div>

      {!isNote && (
        <div className="mx-3 mt-2 flex flex-wrap items-end gap-2">
          <label className="min-w-[180px] flex-1 text-[11px]" style={{ color: 'var(--text-2)' }}>
            <span className="mb-1 block">{activeBinding ? copy.boundRecipient : copy.recipient}</span>
            <input
              value={activeBinding?.externalThreadRef ?? recipient}
              onChange={(event) => setRecipient(event.target.value)}
              readOnly={Boolean(activeBinding)}
              className="h-8 w-full rounded-[var(--r-3)] border px-2.5 text-[12px] outline-none read-only:opacity-80 focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
              style={{
                background: activeBinding ? 'var(--bg-surface-2)' : 'var(--bg-surface)',
                borderColor: 'var(--border-1)',
                color: 'var(--text-1)',
              }}
              aria-label={copy.recipient}
            />
          </label>
          {channel === 'email' && (
            <label className="min-w-[180px] flex-1 text-[11px]" style={{ color: 'var(--text-2)' }}>
              <span className="mb-1 block">{copy.senderIdentity}</span>
              <select
                value={senderIdentityId}
                onChange={(event) => setSenderIdentityId(event.target.value)}
                className="h-8 w-full rounded-[var(--r-3)] border px-2 text-[12px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
                style={{
                  background: 'var(--bg-surface)',
                  borderColor: 'var(--border-1)',
                  color: 'var(--text-1)',
                }}
                aria-label={copy.senderIdentity}
              >
                <option value="">{copy.noSenderIdentity}</option>
                {readyIdentities.map((identity) => (
                  <option key={identity.id} value={identity.id}>
                    {identity.displayName ? `${identity.displayName} · ` : ''}{identity.fromEmail}
                  </option>
                ))}
              </select>
              {identityLoadFailed ? (
                <span role="alert" className="mt-1 block text-[11px] text-tone-critical-fg">
                  {locale === 'ru'
                    ? 'Не удалось загрузить доступные почтовые ящики.'
                    : locale === 'he'
                      ? 'לא ניתן לטעון את זהויות האימייל הזמינות.'
                      : 'Available email identities could not be loaded.'}
                </span>
              ) : null}
            </label>
          )}
        </div>
      )}

      <textarea
        id="inbox-composer-textarea"
        ref={textareaRef}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          sendOperationRef.current = null;
        }}
        onKeyDown={handleKeyDown}
        placeholder={isNote ? copy.typeNote : copy.typeReply}
        rows={4}
        className="m-3 mt-2 resize-y rounded-[var(--r-3)] border px-3 py-2 text-[13px] leading-6 outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
        style={{
          background: isNote ? 'var(--tone-attention-bg)' : 'var(--bg-surface-2)',
          borderColor: isNote ? 'var(--tone-attention-bd)' : 'var(--border-1)',
          color: 'var(--text-1)',
        }}
      />

      {!isNote && draft && approvalRequired && (
        <div
          className="mx-3 mb-2 flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-3)] border px-3 py-2 text-[11.5px]"
          style={{
            background: exactDraftApproved ? 'var(--tone-success-bg)' : 'var(--tone-attention-bg)',
            borderColor: exactDraftApproved ? 'var(--tone-success-bd)' : 'var(--tone-attention-bd)',
            color: exactDraftApproved ? 'var(--tone-success-fg)' : 'var(--tone-attention-fg)',
          }}
        >
          <span>
            <strong>{exactDraftApproved ? copy.approved : copy.approvalRequired}</strong>{' '}
            {!exactDraftApproved && copy.approvalHint}
          </span>
          {canApprove ? (
            <button
              type="button"
              onClick={() => void handleApprove()}
              disabled={approving || savingDraft || !text.trim() || exactDraftApproved}
              className="h-7 rounded-[var(--r-3)] border px-2.5 font-medium outline-none disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
              style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-2)', color: 'var(--text-1)' }}
            >
              {approving ? copy.approving : copy.approveExactDraft}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleSaveForApproval()}
              disabled={savingDraft || !draftChanged}
              className="h-7 rounded-[var(--r-3)] border px-2.5 font-medium outline-none disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
              style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-2)', color: 'var(--text-1)' }}
            >
              {savingDraft ? copy.savingDraft : copy.saveForApproval}
            </button>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 px-3 pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleSend()}
            disabled={sendDisabled}
            className="inline-flex h-[30px] items-center rounded-[var(--r-3)] px-3 text-[12.5px] font-medium outline-none disabled:cursor-not-allowed disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
            style={{ background: 'var(--accent)', color: 'var(--text-inverse)' }}
            title="Ctrl/⌘ + Enter"
          >
            {sending ? copy.sending : isNote ? copy.saveNote : copy.send}
          </button>
          {!isNote && (
            <button
              type="button"
              onClick={() => void handleSend({ resolve: true })}
              disabled={sendDisabled}
              className="h-[30px] rounded-[var(--r-3)] border px-3 text-[11.5px] font-medium outline-none disabled:cursor-not-allowed disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
              style={{ borderColor: 'var(--border-2)', color: 'var(--text-2)', background: 'var(--bg-surface)' }}
              title="Ctrl/⌘ + Shift + Enter"
            >
              {copy.sendAndResolve}
            </button>
          )}
          {!isNote && canUseAi && (
            <button
              type="button"
              onClick={() => void handleGenerateDraft()}
              disabled={drafting || sending}
              className="inline-flex h-[30px] items-center gap-1.5 rounded-[var(--r-3)] border px-2.5 text-[11.5px] font-medium outline-none disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
              style={{ borderColor: 'var(--ai-border)', color: 'var(--ai-fg)', background: 'var(--ai-tint)' }}
            >
              <span aria-hidden>✦</span>
              {drafting ? copy.drafting : copy.aiDraft}
            </button>
          )}
        </div>
        <div className="flex flex-col items-end gap-1 text-[10.5px]" aria-live="polite">
          {!canSend && !isNote && <span style={{ color: 'var(--tone-critical-fg)' }}>{copy.permissionDenied}</span>}
          {shownDeliveryState === 'sent' && <span style={{ color: 'var(--tone-success-fg)' }}>{copy.deliverySent}</span>}
          {shownDeliveryState === 'failed_before_send' && <span style={{ color: 'var(--tone-critical-fg)' }}>{copy.failedBeforeSend}</span>}
          {error && <span role="alert" style={{ color: 'var(--tone-critical-fg)' }}>{error}</span>}
          {contextTruncated && <span role="status" style={{ color: 'var(--tone-warning-fg)' }}>{copy.contextTruncated}</span>}
        </div>
      </div>

      {communication.transports.length > 0 && (
        <div
          className="flex flex-wrap items-center gap-1.5 border-t px-3 py-2 text-[10.5px]"
          style={{ borderColor: 'var(--border-1)', color: 'var(--text-3)' }}
        >
          <span>{copy.transportHistory}:</span>
          {communication.transports.map((transport) => (
            <span
              key={transport.id}
              className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5"
              style={{
                borderColor: transport.isActive ? 'var(--tone-success-bd)' : 'var(--border-1)',
                background: transport.isActive ? 'var(--tone-success-bg)' : 'var(--bg-surface-2)',
                color: transport.isActive ? 'var(--tone-success-fg)' : 'var(--text-3)',
              }}
            >
              {transport.channel === 'telegram' ? copy.telegram : copy.email}
              {' · '}{transport.label ?? transport.externalThreadRef}
              {' · '}{transport.isActive ? copy.active : copy.inactive}
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
