'use client';

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { decideDialogFocusAction } from '@/components/compose-email-focus';
import { useLocale } from '@/components/providers';
import { getDir } from '@/lib/i18n';

interface ChannelOption {
  id: string;
  platform: string;
  externalId: string;
  label: string | null;
  capabilities: string[];
}

interface SendResult {
  platform: string;
  externalId: string;
  ok: boolean;
  state: 'sent' | 'failed_before_submission' | 'outcome_unknown';
  error?: string;
  rfcMessageId?: string;
}

interface EmailIdentityOption {
  id: string;
  fromEmail: string;
  displayName: string | null;
  ready: boolean;
}

type NotificationOwner = { tenantId: string; userId: string };
type PendingNotification = {
  owner: NotificationOwner;
  shipmentId: string;
  key: string;
  channels: ChannelOption[];
  body: { channelIds: string[]; message: string; senderIdentityId?: string };
};

const pendingStorageKey = (shipmentId: string) => `shipment-notification-pending-v1:${shipmentId}`;

export function sameNotificationOwner(left: NotificationOwner, right: NotificationOwner): boolean {
  return left.tenantId === right.tenantId && left.userId === right.userId;
}

export function isCurrentNotificationResponse(
  pendingOwner: NotificationOwner,
  currentOwner: NotificationOwner,
  responseGeneration: number,
  activeGeneration: number,
): boolean {
  return responseGeneration === activeGeneration && sameNotificationOwner(pendingOwner, currentOwner);
}

export function preserveNotificationDraftDuringOwnerCheck(dialogOpen: boolean): boolean {
  // Keep the dialog mounted so its selected channels, sender and text survive
  // a same-owner focus/visibility check. Render only the neutral loading state
  // until identity is confirmed.
  return dialogOpen;
}

export function readPendingNotification(
  storage: Storage, shipmentId: string, owner: NotificationOwner,
): PendingNotification | null {
  const key = pendingStorageKey(shipmentId);
  const raw = storage.getItem(key);
  if (!raw) return null;
  try {
    const pending = JSON.parse(raw) as Partial<PendingNotification>;
    if (pending.owner && sameNotificationOwner(pending.owner, owner) &&
      pending.shipmentId === shipmentId && typeof pending.key === 'string' &&
      pending.key.length > 0 && pending.key.length <= 160 &&
      Array.isArray(pending.channels) && pending.channels.length > 0 &&
      Array.isArray(pending.body?.channelIds) &&
      typeof pending.body?.message === 'string') return pending as PendingNotification;
  } catch {
    // Discard malformed tab state without using it as an operation identity.
  }
  storage.removeItem(key);
  return null;
}

async function fetchNotificationOwner(): Promise<NotificationOwner> {
  const response = await fetch('/api/proxy/auth/me', { credentials: 'include', cache: 'no-store' });
  if (!response.ok) throw new Error('identity_unavailable');
  const data = await response.json() as { user?: { id?: string; tenantId?: string } };
  if (!data.user?.id || !data.user.tenantId) throw new Error('identity_unavailable');
  return { tenantId: data.user.tenantId, userId: data.user.id };
}

const PLATFORM_LABEL: Record<string, string> = {
  telegram: 'Telegram',
  whatsapp: 'WhatsApp',
  max: 'Max',
  email: 'Email',
  signal: 'Signal',
  slack: 'Slack',
};

const COPY = {
  ru: {
    open: 'Послать клиенту', title: 'Отправить клиенту', close: 'Закрыть', results: 'Результаты:', done: 'Готово',
    channels: 'Каналы', loading: 'Загрузка…', noChannels: 'У клиента нет настроенных каналов связи. Добавьте каналы в карточке компании.',
    chooseChannels: 'Выберите каналы для этой отправки. Перед повторной отправкой проверьте, какие уведомления уже дошли.',
    sender: 'Отправитель email', chooseSender: 'Выберите отправителя', noSender: 'Нет доступного подключённого ящика. Сначала настройте Email.',
    message: 'Сообщение', cancel: 'Отмена', send: 'Отправить', sending: 'Отправка…', selectChannel: 'Выберите хотя бы один канал',
    senderRequired: 'Выберите отправителя для email', sendFailed: 'Не удалось отправить', genericError: 'Ошибка', sent: 'отправлено',
    unknown: 'результат отправки неизвестен — не отправляйте повторно', checkStatus: 'Проверить записанный результат', before: 'ошибка до отправки', loadFailed: 'Не удалось загрузить каналы или доступные почтовые ящики.',
    identity: 'Не удалось подтвердить текущего пользователя. Результат прежней сессии здесь недоступен.', checkSession: 'Проверить сессию', pending: 'Проверяем записанный результат. Пока он неизвестен, не отправляйте повторно.', retryFailed: 'Повторить только каналы с ошибкой до отправки',
  },
  en: {
    open: 'Notify customer', title: 'Notify customer', close: 'Close', results: 'Results:', done: 'Done',
    channels: 'Channels', loading: 'Loading…', noChannels: 'The customer has no configured communication channels. Add them on the company page.',
    chooseChannels: 'Select channels for this delivery. Before retrying, check which notifications already arrived.',
    sender: 'Email sender', chooseSender: 'Choose a sender', noSender: 'No connected mailbox is available. Configure Email first.',
    message: 'Message', cancel: 'Cancel', send: 'Send', sending: 'Sending…', selectChannel: 'Select at least one channel',
    senderRequired: 'Choose a sender for email', sendFailed: 'Could not send', genericError: 'Error', sent: 'sent',
    unknown: 'delivery outcome is unknown — do not resend', checkStatus: 'Check recorded outcome', before: 'failed before submission', loadFailed: 'Channels or available email identities could not be loaded.',
    identity: 'The current user could not be confirmed. The previous session’s result is unavailable here.', checkSession: 'Check session', pending: 'Checking the recorded result. Do not resend while its outcome is unknown.', retryFailed: 'Retry only channels that failed before submission',
  },
  he: {
    open: 'שליחה ללקוח', title: 'שליחה ללקוח', close: 'סגירה', results: 'תוצאות:', done: 'סיום',
    channels: 'ערוצים', loading: 'טוען…', noChannels: 'לא הוגדרו ללקוח ערוצי תקשורת. יש להוסיף אותם בכרטיס החברה.',
    chooseChannels: 'יש לבחור ערוצים לשליחה זו. לפני שליחה חוזרת יש לבדוק אילו הודעות כבר הגיעו.',
    sender: 'שולח האימייל', chooseSender: 'בחירת שולח', noSender: 'אין תיבת דואר מחוברת וזמינה. יש להגדיר תחילה אימייל.',
    message: 'הודעה', cancel: 'ביטול', send: 'שליחה', sending: 'שולח…', selectChannel: 'יש לבחור ערוץ אחד לפחות',
    senderRequired: 'יש לבחור שולח לאימייל', sendFailed: 'השליחה נכשלה', genericError: 'שגיאה', sent: 'נשלח',
    unknown: 'תוצאת השליחה אינה ידועה — אין לשלוח שוב', checkStatus: 'בדיקת התוצאה שנשמרה', before: 'נכשל לפני השליחה', loadFailed: 'לא ניתן לטעון ערוצים או זהויות אימייל זמינות.',
    identity: 'לא ניתן לאמת את המשתמש הנוכחי. תוצאת ההפעלה הקודמת אינה זמינה כאן.', checkSession: 'בדיקת ההפעלה', pending: 'בודקים את התוצאה שנשמרה. אין לשלוח שוב כל עוד התוצאה אינה ידועה.', retryFailed: 'שליחה חוזרת רק לערוצים שנכשלו לפני השליחה',
  },
} as const;

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
    .filter((element) => !element.hidden && !element.closest('[hidden]'));
}

export async function requireOkJson<T>(response: Response): Promise<T> {
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json() as Promise<T>;
}

export function parseNotificationResults(
  payload: unknown,
  selectedChannels: ChannelOption[],
): SendResult[] | null {
  if (!payload || typeof payload !== 'object' || !('sent' in payload)) return null;
  const sent = (payload as { sent: unknown }).sent;
  if (!Array.isArray(sent) || sent.length !== selectedChannels.length || sent.length === 0) return null;
  const expected = new Map<string, number>();
  for (const channel of selectedChannels) {
    const key = JSON.stringify([channel.platform, channel.externalId]);
    expected.set(key, (expected.get(key) ?? 0) + 1);
  }
  for (const item of sent) {
    if (!item || typeof item !== 'object') return null;
    const result = item as Partial<SendResult>;
    if (typeof result.platform !== 'string' || typeof result.externalId !== 'string'
      || typeof result.ok !== 'boolean'
      || !['sent', 'failed_before_submission', 'outcome_unknown'].includes(result.state ?? '')
      || result.ok !== (result.state === 'sent')) return null;
    const key = JSON.stringify([result.platform, result.externalId]);
    const remaining = expected.get(key) ?? 0;
    if (remaining === 0) return null;
    expected.set(key, remaining - 1);
  }
  return sent as SendResult[];
}

export function parseRecordedNotificationResults(
  payload: unknown,
  selectedChannels: ChannelOption[],
): { status: 'pending' | 'recorded'; results: SendResult[] } | null {
  if (!payload || typeof payload !== 'object') return null;
  const { status, sent } = payload as { status?: unknown; sent?: unknown };
  if (status !== 'pending' && status !== 'recorded') return null;
  if (!Array.isArray(sent) || sent.length > selectedChannels.length) return null;
  const remaining = new Map(selectedChannels.map((channel) => [
    JSON.stringify([channel.platform, channel.externalId]), 1,
  ]));
  for (const item of sent) {
    if (!item || typeof item !== 'object') return null;
    const result = item as Partial<SendResult>;
    if (typeof result.platform !== 'string' || typeof result.externalId !== 'string' ||
      typeof result.ok !== 'boolean' ||
      !['sent', 'failed_before_submission', 'outcome_unknown'].includes(result.state ?? '') ||
      result.ok !== (result.state === 'sent')) return null;
    const key = JSON.stringify([result.platform, result.externalId]);
    if (remaining.get(key) !== 1) return null;
    remaining.set(key, 0);
  }
  if (status === 'recorded' && sent.length !== selectedChannels.length) return null;
  return { status, results: sent as SendResult[] };
}

export function NotifyCustomerButton({
  shipmentId,
  defaultMessage,
}: {
  shipmentId: string;
  defaultMessage: string;
}) {
  const { locale } = useLocale();
  const copy = COPY[locale];
  const idPrefix = useId();
  const [open, setOpen] = useState(false);
  const [channels, setChannels] = useState<ChannelOption[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [emailIdentities, setEmailIdentities] = useState<EmailIdentityOption[]>([]);
  const [senderIdentityId, setSenderIdentityId] = useState('');
  const [message, setMessage] = useState(defaultMessage);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [results, setResults] = useState<SendResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outcomeUnknown, setOutcomeUnknown] = useState(false);
  const [owner, setOwner] = useState<NotificationOwner | null>(null);
  const [ownerLoading, setOwnerLoading] = useState(true);
  const openRef = useRef(false);
  openRef.current = open;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const restoreFocusRef = useRef(false);
  const idempotencyKeyRef = useRef('');
  const pendingRef = useRef<PendingNotification | null>(null);
  const identityGenerationRef = useRef(0);
  const titleId = `${idPrefix}-shipment-notification-title`;

  const invalidateIdentity = useCallback(() => {
    window.sessionStorage.removeItem(pendingStorageKey(shipmentId));
    pendingRef.current = null;
    setOwner(null);
    setResults(null);
    setChannels([]);
    setMessage('');
    setOpen(false);
    setError(copy.identity);
    setOutcomeUnknown(false);
  }, [shipmentId, copy.identity]);

  const hideUnverifiedIdentity = useCallback(() => {
    // An auth outage is not evidence that the original operation failed.
    // Hide the old actor's payload, but retain the exact pending key for them.
    pendingRef.current = null;
    setOwner(null);
    setResults(null);
    setChannels([]);
    setMessage('');
    setOpen(false);
    setError(copy.identity);
    setOutcomeUnknown(false);
  }, [copy.identity]);

  const lookupPending = useCallback(async (pending: PendingNotification, generation: number) => {
    try {
      const response = await fetch(`/api/shipments/${shipmentId}/notify-customer/outcome`, {
        method: 'POST', credentials: 'include', cache: 'no-store',
        headers: {
          'Content-Type': 'application/json', 'Idempotency-Key': pending.key,
          'X-Shipment-Notification-Expected-Tenant-Id': pending.owner.tenantId,
          'X-Shipment-Notification-Expected-User-Id': pending.owner.userId,
        },
        body: JSON.stringify(pending.body),
      });
      if (generation !== identityGenerationRef.current) return;
      const current = await fetchNotificationOwner();
      if (generation !== identityGenerationRef.current) return;
      if (!isCurrentNotificationResponse(pending.owner, current, generation, identityGenerationRef.current)) {
        invalidateIdentity(); return;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const outcome = parseRecordedNotificationResults(await response.json(), pending.channels);
      if (generation !== identityGenerationRef.current) return;
      if (!outcome) throw new Error('Invalid notification outcome receipt');
      const known = outcome.results;
      const result = pending.channels.map((channel) => known.find((item) =>
        item.platform === channel.platform && item.externalId === channel.externalId,
      ) ?? {
        platform: channel.platform, externalId: channel.externalId,
        ok: false, state: 'outcome_unknown' as const,
      });
      const unresolved = outcome.status !== 'recorded' || result.some((item) => item.state === 'outcome_unknown');
      setResults(result);
      setOutcomeUnknown(unresolved);
      setError(unresolved ? copy.pending : null);
      if (!unresolved) {
        window.sessionStorage.removeItem(pendingStorageKey(shipmentId));
        pendingRef.current = null;
      }
    } catch {
      if (generation !== identityGenerationRef.current) return;
      const current = await fetchNotificationOwner().catch(() => null);
      if (generation !== identityGenerationRef.current) return;
      if (!current) { hideUnverifiedIdentity(); return; }
      if (!isCurrentNotificationResponse(pending.owner, current, generation, identityGenerationRef.current)) {
        invalidateIdentity(); return;
      }
      setOutcomeUnknown(true);
      setError(copy.pending);
    }
  }, [shipmentId, invalidateIdentity, hideUnverifiedIdentity, copy.pending]);

  const verifyOwner = useCallback(async () => {
    const generation = ++identityGenerationRef.current;
    const wasOpen = openRef.current;
    setOwnerLoading(true);
    setOwner(null);
    if (!preserveNotificationDraftDuringOwnerCheck(wasOpen)) setOpen(false);
    try {
      const current = await fetchNotificationOwner();
      if (generation !== identityGenerationRef.current) return;
      const rawPending = window.sessionStorage.getItem(pendingStorageKey(shipmentId));
      const pending = readPendingNotification(window.sessionStorage, shipmentId, current);
      if (rawPending && !pending) { invalidateIdentity(); return; }
      setOwner(current);
      pendingRef.current = pending;
      if (pending) {
        idempotencyKeyRef.current = pending.key;
        setMessage(pending.body.message);
        setSelected(new Set(pending.body.channelIds));
        setSenderIdentityId(pending.body.senderIdentityId ?? '');
        setOutcomeUnknown(true);
        if (!wasOpen) setOpen(true);
        void lookupPending(pending, generation);
      }
    } catch {
      if (generation === identityGenerationRef.current) hideUnverifiedIdentity();
    } finally {
      if (generation === identityGenerationRef.current) setOwnerLoading(false);
    }
  }, [shipmentId, lookupPending, invalidateIdentity, hideUnverifiedIdentity]);

  useEffect(() => {
    void verifyOwner();
    const onFocus = () => { void verifyOwner(); };
    const onVisible = () => { if (document.visibilityState === 'visible') void verifyOwner(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      ++identityGenerationRef.current;
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [verifyOwner]);

  async function openDialog() {
    if (ownerLoading || !owner) return;
    const current = await fetchNotificationOwner().catch(() => null);
    if (!current) { hideUnverifiedIdentity(); return; }
    if (!sameNotificationOwner(current, owner)) { invalidateIdentity(); return; }
    const pending = readPendingNotification(window.sessionStorage, shipmentId, current);
    if (pending) {
      pendingRef.current = pending;
      setOpen(true);
      void lookupPending(pending, identityGenerationRef.current);
      return;
    }
    restoreFocusRef.current = true;
    setSelected(new Set());
    setResults(null);
    setError(null);
    setMessage(defaultMessage);
    idempotencyKeyRef.current = crypto.randomUUID();
    setOpen(true);
  }

  function closeDialog() {
    if (sending) return;
    setOpen(false);
  }

  useEffect(() => {
    if (open) {
      if (ownerLoading) return undefined;
      const frame = window.requestAnimationFrame(() => {
        (titleRef.current ?? dialogRef.current)?.focus();
      });
      return () => window.cancelAnimationFrame(frame);
    }
    if (!restoreFocusRef.current) return undefined;
    const frame = window.requestAnimationFrame(() => {
      triggerRef.current?.focus();
      restoreFocusRef.current = false;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, ownerLoading]);

  useEffect(() => {
    if (!open) return;
    const generation = identityGenerationRef.current;
    let cancelled = false;
    setLoading(true);
    Promise.all([
      fetch(`/api/proxy/shipments/${shipmentId}/customer-channels`, { credentials: 'include' })
        .then((r) => requireOkJson<{ items: ChannelOption[] }>(r)),
      fetch('/api/proxy/communication/email-identities', { credentials: 'include' })
        .then((r) => requireOkJson<{ items: EmailIdentityOption[] }>(r)),
    ])
      .then(([channelData, identityData]) => {
        if (cancelled || generation !== identityGenerationRef.current) return;
        const items = channelData.items ?? [];
        setChannels(items);
        setSelected(pendingRef.current ? new Set(pendingRef.current.body.channelIds) : new Set());
        setEmailIdentities((identityData.items ?? []).filter((item) => item.ready));
        setSenderIdentityId(pendingRef.current?.body.senderIdentityId ?? '');
      })
      .catch(() => {
        if (cancelled || generation !== identityGenerationRef.current) return;
        setChannels([]);
        setEmailIdentities([]);
        setError(copy.loadFailed);
      })
      .finally(() => { if (!cancelled && generation === identityGenerationRef.current) setLoading(false); });
    return () => { cancelled = true; };
  }, [open, shipmentId, copy.loadFailed]);

  function toggle(id: string) {
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function handleDialogKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const focusable = getFocusableElements(event.currentTarget);
    const activeElement = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const activeIndex = activeElement ? focusable.indexOf(activeElement) : -1;
    const action = decideDialogFocusAction(
      {
        key: event.key,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
      },
      { activeIndex, focusableCount: focusable.length },
    );
    if (!action) return;
    event.preventDefault();
    if (action.type === 'close') {
      closeDialog();
      return;
    }
    const target = action.nextIndex >= 0
      ? focusable[action.nextIndex]
      : titleRef.current ?? dialogRef.current;
    target?.focus();
  }

  async function handleSend() {
    if (loading || sending || outcomeUnknown || !owner) return;
    if (selected.size === 0) { setError(copy.selectChannel); return; }
    const selectedChannels = channels.filter((channel) => selected.has(channel.id));
    if (selectedChannels.length !== selected.size) { setError(copy.selectChannel); return; }
    const selectedEmail = selectedChannels.some((channel) => channel.platform === 'email');
    if (selectedEmail && !senderIdentityId) { setError(copy.senderRequired); return; }
    const current = await fetchNotificationOwner().catch(() => null);
    if (!current) { hideUnverifiedIdentity(); return; }
    if (!sameNotificationOwner(current, owner)) { invalidateIdentity(); return; }
    const generation = identityGenerationRef.current;
    const body = {
      channelIds: selectedChannels.map((channel) => channel.id),
      message,
      ...(selectedEmail ? { senderIdentityId } : {}),
    };
    const pending: PendingNotification = {
      owner: current, shipmentId, key: idempotencyKeyRef.current,
      channels: selectedChannels, body,
    };
    window.sessionStorage.setItem(pendingStorageKey(shipmentId), JSON.stringify(pending));
    pendingRef.current = pending;
    setSending(true);
    setError(null);
    try {
      const res = await fetch(`/api/shipments/${shipmentId}/notify-customer`, {
        method: 'POST',
        signal: AbortSignal.timeout(30_000),
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKeyRef.current,
          'X-Shipment-Notification-Expected-Tenant-Id': current.tenantId,
          'X-Shipment-Notification-Expected-User-Id': current.userId,
        },
        credentials: 'include',
        body: JSON.stringify(body),
      });
      if (generation !== identityGenerationRef.current) return;
      const after = await fetchNotificationOwner().catch(() => null);
      if (generation !== identityGenerationRef.current) return;
      if (!after) { hideUnverifiedIdentity(); return; }
      if (!isCurrentNotificationResponse(pending.owner, after, generation, identityGenerationRef.current)) {
        invalidateIdentity(); return;
      }
      if (!res.ok) {
        if (res.status === 401 || res.status === 403 || res.status === 408 || res.status >= 500) {
          setOutcomeUnknown(true);
          setError(copy.unknown);
          return;
        }
        const d = await res.json().catch(() => ({})) as { message?: string };
        setOutcomeUnknown(true);
        setError(d.message ?? copy.sendFailed);
        return;
      }
      const data = await res.json().catch(() => null) as unknown;
      const results = parseNotificationResults(data, selectedChannels);
      if (!results) {
        setOutcomeUnknown(true);
        setError(copy.unknown);
        return;
      }
      if (results.some((item) => item.state === 'outcome_unknown')) {
        setOutcomeUnknown(true);
      } else {
        window.sessionStorage.removeItem(pendingStorageKey(shipmentId));
        pendingRef.current = null;
      }
      setResults(results);
    } catch {
      if (generation !== identityGenerationRef.current) return;
      const currentOwner = await fetchNotificationOwner().catch(() => null);
      if (generation !== identityGenerationRef.current) return;
      if (!currentOwner) { hideUnverifiedIdentity(); return; }
      if (!isCurrentNotificationResponse(pending.owner, currentOwner, generation, identityGenerationRef.current)) {
        invalidateIdentity(); return;
      }
      setOutcomeUnknown(true);
      setError(copy.unknown);
    } finally {
      setSending(false);
    }
  }

  function retryFailedChannels() {
    if (!results || outcomeUnknown || !owner) return;
    const failed = channels.filter((channel) => results.some((result) =>
      result.platform === channel.platform && result.externalId === channel.externalId &&
      result.state === 'failed_before_submission',
    ));
    if (!failed.length) return;
    idempotencyKeyRef.current = crypto.randomUUID();
    setSelected(new Set(failed.map((channel) => channel.id)));
    setResults(null);
    setError(null);
  }

  if (!open) {
    return (
      <div className="inline-flex flex-col items-start gap-1">
        <button
          ref={triggerRef}
          type="button"
          onClick={() => void (owner ? openDialog() : verifyOwner())}
          disabled={ownerLoading}
          aria-haspopup={owner ? 'dialog' : undefined}
          aria-expanded="false"
          className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950 disabled:opacity-50"
        >
          {ownerLoading ? copy.loading : owner ? copy.open : copy.checkSession}
        </button>
        {!owner && !ownerLoading && error && <span role="status" className="text-xs text-slate-700">{error}</span>}
      </div>
    );
  }

  if (ownerLoading) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
        <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={copy.title} tabIndex={-1}
          dir={getDir(locale)} className="w-full max-w-lg rounded-lg border border-slate-200 bg-white p-6">
          <p role="status" className="text-sm text-slate-700">{copy.loading}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={handleDialogKeyDown}
        dir={getDir(locale)}
        className="w-full max-w-lg rounded-lg border border-slate-200 bg-white p-6 shadow-xl"
      >
        <div className="mb-4 flex items-center justify-between">
          <h2
            id={titleId}
            ref={titleRef}
            tabIndex={-1}
            className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500 focus:outline-none"
          >
            {copy.title}
          </h2>
          <button type="button" onClick={closeDialog} disabled={sending} className="text-xs text-slate-400 hover:text-slate-700 disabled:opacity-50">{copy.close}</button>
        </div>

        {results ? (
          <div className="grid gap-3">
            <p className="text-sm font-medium text-slate-700">{copy.results}</p>
            <ul className="grid gap-2">
              {results.map((r, i) => (
                <li key={i} className={`rounded-lg border px-3 py-2 text-xs ${r.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : r.state === 'outcome_unknown' ? 'border-amber-200 bg-amber-50 text-amber-950' : 'border-red-200 bg-red-50 text-red-900'}`}>
                  {PLATFORM_LABEL[r.platform] ?? r.platform} · {r.externalId} — {r.ok ? copy.sent : r.state === 'outcome_unknown' ? `${copy.unknown}${r.rfcMessageId ? ` (${r.rfcMessageId})` : ''}` : `${copy.before}: ${r.error}`}
                </li>
              ))}
            </ul>
            <button type="button" onClick={outcomeUnknown ? () => { if (pendingRef.current) void lookupPending(pendingRef.current, identityGenerationRef.current); } : closeDialog} className="mt-2 w-fit rounded-full bg-slate-950 px-5 py-2 text-sm font-medium text-white">
              {outcomeUnknown ? copy.checkStatus : copy.done}
            </button>
            {!outcomeUnknown && results.some((item) => item.state === 'failed_before_submission') && (
              <button type="button" onClick={retryFailedChannels} className="w-fit text-sm text-accent underline">
                {copy.retryFailed}
              </button>
            )}
          </div>
        ) : (
          <div className="grid gap-4">
            <div>
              <label className="mb-2 block text-xs font-medium text-slate-500">{copy.channels}</label>
              <p className="mb-2 text-xs text-slate-500">{copy.chooseChannels}</p>
              {loading ? (
                <p className="text-xs text-slate-400">{copy.loading}</p>
              ) : channels.length === 0 ? (
                <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  {copy.noChannels}
                </p>
              ) : (
                <div className="grid gap-2">
                  {channels.map((c) => (
                    <label key={c.id} className="flex cursor-pointer items-center gap-3 rounded-lg border border-slate-200 px-3 py-2 text-sm hover:bg-slate-50">
                      <input
                        type="checkbox"
                        checked={selected.has(c.id)}
                        onChange={() => toggle(c.id)}
                        className="rounded border-slate-300"
                      />
                      <span className="flex-1">
                        <span className="font-medium text-slate-900">{PLATFORM_LABEL[c.platform] ?? c.platform}</span>
                        {c.label && <span className="ms-2 text-xs text-slate-500">({c.label})</span>}
                        <span className="ms-2 font-mono text-xs text-slate-400">{c.externalId}</span>
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </div>

            {channels.some((channel) => selected.has(channel.id) && channel.platform === 'email') && (
              <div>
                <label htmlFor="shipment-email-sender" className="mb-1 block text-xs font-medium text-slate-500">
                  {copy.sender}
                </label>
                <select
                  id="shipment-email-sender"
                  value={senderIdentityId}
                  onChange={(event) => setSenderIdentityId(event.target.value)}
                  className="min-h-11 w-full rounded-input border border-border-1 bg-surface px-3 text-sm text-text-1 focus:outline-none focus:ring-2 focus:ring-accent-border"
                >
                  <option value="">{copy.chooseSender}</option>
                  {emailIdentities.map((identity) => (
                    <option key={identity.id} value={identity.id}>
                      {identity.displayName ? `${identity.displayName} — ` : ''}{identity.fromEmail}
                    </option>
                  ))}
                </select>
                {emailIdentities.length === 0 && (
                  <p role="alert" className="mt-2 rounded-card border border-tone-attention-bd bg-tone-attention-bg px-3 py-2 text-xs text-tone-attention-fg">
                    {copy.noSender}
                  </p>
                )}
              </div>
            )}

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">{copy.message}</label>
              <textarea
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                rows={5}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
              />
            </div>

            {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
            {outcomeUnknown && (
              <button type="button" onClick={() => { if (pendingRef.current) void lookupPending(pendingRef.current, identityGenerationRef.current); }} className="w-fit text-sm text-accent underline">
                {copy.checkStatus}
              </button>
            )}

            <div className="flex justify-end gap-2">
              <button type="button" onClick={closeDialog} disabled={sending} className="rounded-full border border-slate-300 bg-white px-4 py-2 text-xs text-slate-700 hover:border-slate-950 disabled:opacity-50">
                {copy.cancel}
              </button>
              <button onClick={handleSend} disabled={loading || sending || outcomeUnknown || channels.length === 0}
                className="rounded-full bg-slate-950 px-4 py-2 text-xs font-medium text-white disabled:opacity-50 hover:bg-slate-800">
                {sending ? copy.sending : copy.send}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
