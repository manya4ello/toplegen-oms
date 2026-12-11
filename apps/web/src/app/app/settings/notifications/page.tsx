'use client';

import { DirectoryField, useRecipientLabels } from '@/components/directory-field';

import { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { useLocale } from '@/components/providers';

// ─── Types ───────────────────────────────────────────────────────────────────

type TriggerCategory =
  | 'rfq_no_response'
  | 'low_margin'
  | 'overdue_payment_in'
  | 'overdue_payment_out'
  | 'new_payable'
  | 'shipment_delay'
  | 'trial_overdue'
  | 'incomplete_shipment_docs'
  | 'claim_overdue';

type Channel = 'in_app' | 'email' | 'telegram';
type RecipientType = 'responsible_user' | 'role' | 'specific_user';

interface NotificationRuleRecord {
  id: string;
  name: string;
  triggerCategory: TriggerCategory;
  delayMinutes: number;
  recipientType: RecipientType;
  recipientValue: string | null;
  channels: Channel[];
  senderIdentityId: string | null;
  senderActorUserId: string | null;
  isActive: boolean;
}

interface EmailIdentityOption {
  id: string;
  fromEmail: string;
  displayName: string | null;
  ownership: 'personal' | 'organization' | 'legacy';
  ready: boolean;
}

interface CreateRuleInput {
  name: string;
  triggerCategory: TriggerCategory;
  delayMinutes: number;
  recipientType: RecipientType;
  recipientValue: string | null;
  channels: Channel[];
  senderIdentityId: string | null;
}

// ─── Display maps ─────────────────────────────────────────────────────────────

const TRIGGER_LABELS: Record<TriggerCategory, string> = {
  rfq_no_response: 'RFQ without response',
  low_margin: 'Low margin alert',
  overdue_payment_in: 'Overdue incoming payment',
  overdue_payment_out: 'Overdue outgoing payment',
  new_payable: 'New payable (supplier confirmed PO)',
  shipment_delay: 'Shipment delay',
  trial_overdue: 'Trial overdue',
  incomplete_shipment_docs: 'Incomplete shipment documents',
  claim_overdue: 'Claim overdue',
};

const CHANNEL_LABELS: Record<Channel, string> = {
  in_app: 'In-app',
  email: 'Email',
  telegram: 'Telegram',
};

const RECIPIENT_TYPE_LABELS: Record<RecipientType, string> = {
  responsible_user: 'Responsible user',
  role: 'Role',
  specific_user: 'Specific user',
};

const ALL_TRIGGER_CATEGORIES = Object.keys(TRIGGER_LABELS) as TriggerCategory[];
const ALL_CHANNELS: Channel[] = ['in_app', 'email', 'telegram'];
const ALL_RECIPIENT_TYPES: RecipientType[] = ['responsible_user', 'role', 'specific_user'];

const EMAIL_SENDER_COPY = {
  ru: {
    validation: 'Выберите почту организации для email-уведомлений.', sender: 'Отправитель организации', choose: 'Выберите отправителя',
    help: 'Правило использует эту почту, только пока сохранённый оператор и его доступ остаются действующими.',
    unavailable: 'Нет готовой почты организации. Сначала подключите ящик или выдайте доступ в настройках Email.', identityLoadError: 'Не удалось загрузить доступных отправителей. Существующие правила сохранены.', label: 'Отправитель', missing: 'недоступен',
  },
  en: {
    validation: 'Choose an organization sender for email notifications.', sender: 'Organization sender', choose: 'Choose a sender',
    help: 'The rule uses this mailbox only while the saved operator and grant remain authorized.',
    unavailable: 'No ready organization mailbox is available. Connect or grant one in Email settings first.', identityLoadError: 'Available senders could not be loaded. Existing rules are still shown.', label: 'Sender', missing: 'unavailable',
  },
  he: {
    validation: 'יש לבחור שולח ארגוני להתראות אימייל.', sender: 'שולח ארגוני', choose: 'בחירת שולח',
    help: 'הכלל משתמש בתיבה זו רק כל עוד המפעיל וההרשאה השמורים עדיין מורשים.',
    unavailable: 'אין תיבת דואר ארגונית מוכנה. יש לחבר תיבה או להעניק הרשאה בהגדרות האימייל.', identityLoadError: 'לא ניתן לטעון שולחים זמינים. הכללים הקיימים עדיין מוצגים.', label: 'שולח', missing: 'לא זמין',
  },
} as const;

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatDelay(minutes: number): string {
  if (minutes <= 0) return 'Immediately';
  if (minutes < 60) return `${minutes} min`;
  const hours = minutes / 60;
  if (hours < 24) return hours === 1 ? '1 hour' : `${hours} hours`;
  const days = Math.round((hours / 24) * 10) / 10;
  return days === 1 ? '1 day' : `${days} days`;
}

async function apiFetch<T>(path: string, options?: RequestInit): Promise<T | null> {
  const res = await fetch(`/api/proxy${path}`, options);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (res.status === 204 || res.headers.get('content-length') === '0') return null;
  return res.json() as Promise<T>;
}

const BLANK_FORM: CreateRuleInput = {
  name: '',
  triggerCategory: 'rfq_no_response',
  delayMinutes: 0,
  recipientType: 'responsible_user',
  recipientValue: null,
  channels: ['in_app'],
  senderIdentityId: null,
};

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function NotificationsSettingsPage() {
  const { locale } = useLocale();
  const emailCopy = EMAIL_SENDER_COPY[locale];
  const [rules, setRules] = useState<NotificationRuleRecord[]>([]);
  const [emailIdentities, setEmailIdentities] = useState<EmailIdentityOption[]>([]);
  const [identityLoadError, setIdentityLoadError] = useState(false);
  const [loading, setLoading] = useState(true);

  // null  → add mode, string → edit mode
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formMode, setFormMode] = useState<'add' | 'edit' | 'idle'>('idle');

  const [form, setForm] = useState<CreateRuleInput>({ ...BLANK_FORM });
  const [delayHours, setDelayHours] = useState('0');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const roleLabels = useRecipientLabels('role', rules.some(rule => rule.recipientType === 'role') || form.recipientType === 'role');
  const employeeLabels = useRecipientLabels('employee', rules.some(rule => rule.recipientType === 'specific_user') || form.recipientType === 'specific_user');
  const recipientName = (kind: RecipientType, value: string) => (kind === 'role' ? roleLabels : employeeLabels)[value] ?? value;
  const senderSelectRef = useRef<HTMLSelectElement>(null);

  useEffect(() => {
    Promise.allSettled([
      apiFetch<{ items: NotificationRuleRecord[] }>('/notifications/rules'),
      apiFetch<{ items: EmailIdentityOption[] }>('/communication/email-identities'),
    ])
      .then(([rulesResult, identitiesResult]) => {
        if (rulesResult.status === 'fulfilled' && rulesResult.value) {
          setRules(rulesResult.value.items);
        } else {
          setError('Failed to load notification rules.');
        }
        if (identitiesResult.status === 'fulfilled' && identitiesResult.value) {
          setEmailIdentities(
            identitiesResult.value.items.filter(
              (item) => item.ownership === 'organization' && item.ready,
            ),
          );
        } else {
          setIdentityLoadError(true);
        }
      })
      .finally(() => setLoading(false));
  }, []);

  function openAdd() {
    setEditingId(null);
    setForm({ ...BLANK_FORM });
    setDelayHours('0');
    setFormMode('add');
    setMessage(null);
    setError(null);
  }

  function openEdit(rule: NotificationRuleRecord) {
    setEditingId(rule.id);
    setForm({
      name: rule.name,
      triggerCategory: rule.triggerCategory,
      delayMinutes: rule.delayMinutes,
      recipientType: rule.recipientType,
      recipientValue: rule.recipientValue,
      channels: [...rule.channels],
      senderIdentityId: rule.senderIdentityId,
    });
    setDelayHours(String(rule.delayMinutes / 60));
    setFormMode('edit');
    setMessage(null);
    setError(null);
  }

  function closeForm() {
    setEditingId(null);
    setFormMode('idle');
    setForm({ ...BLANK_FORM });
    setDelayHours('0');
    setError(null);
  }

  function patchForm(field: keyof CreateRuleInput, value: unknown) {
    setForm((prev) => ({ ...prev, [field]: value, ...(field === 'recipientType' ? { recipientValue: null } : {}) }));
  }

  function toggleChannel(ch: Channel) {
    setForm((prev) => ({
      ...prev,
      channels: prev.channels.includes(ch)
        ? prev.channels.filter((c) => c !== ch)
        : [...prev.channels, ch],
    }));
  }

  function handleDelayInput(raw: string) {
    setDelayHours(raw);
    const h = parseFloat(raw);
    if (!isNaN(h) && h >= 0) {
      patchForm('delayMinutes', Math.round(h * 60));
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.name.trim()) { setError('Rule name is required.'); return; }
    if (form.recipientType !== 'responsible_user' && !form.recipientValue) { setError('Select a recipient.'); return; }
    if (form.channels.length === 0) { setError('Select at least one channel.'); return; }
    if (form.channels.includes('email') && !form.senderIdentityId) {
      setError(emailCopy.validation);
      window.requestAnimationFrame(() => senderSelectRef.current?.focus());
      return;
    }

    setSaving(true);
    setError(null);
    setMessage(null);

    const body: CreateRuleInput = {
      ...form,
      recipientValue: form.recipientType === 'responsible_user' ? null : form.recipientValue,
    };

    try {
      if (formMode === 'edit' && editingId) {
        const updated = await apiFetch<NotificationRuleRecord>(
          `/notifications/rules/${editingId}`,
          { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
        );
        if (updated) setRules((prev) => prev.map((r) => (r.id === editingId ? updated : r)));
        setMessage('Rule updated.');
      } else {
        const created = await apiFetch<NotificationRuleRecord>(
          '/notifications/rules',
          { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
        );
        if (created) setRules((prev) => [...prev, created]);
        setMessage('Rule created.');
      }
      closeForm();
    } catch {
      setError(formMode === 'edit' ? 'Failed to update rule.' : 'Failed to create rule.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDeactivate(id: string) {
    setError(null);
    try {
      await apiFetch(`/notifications/rules/${id}`, { method: 'DELETE' });
      setRules((prev) => prev.map((r) => (r.id === id ? { ...r, isActive: false } : r)));
    } catch {
      setError('Failed to deactivate rule.');
    }
  }

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-3xl gap-6">

        {/* ── Header ── */}
        <header className="flex flex-col gap-4 card-surface rounded-lg border p-6 md:flex-row md:items-center md:justify-between">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">
              Settings → Notifications
            </p>
            <h1 className="mt-2 text-3xl font-semibold tracking-[-0.04em]">Notification rules</h1>
          </div>
          <Link
            href="/app"
            className="rounded-full border border-border-1 px-4 py-2 text-sm font-medium text-text-2 transition hover:border-text-1 hover:text-text-1"
          >
            Back
          </Link>
        </header>

        {/* ── Feedback banners ── */}
        {message && (
          <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 dark:border-emerald-900/40 dark:bg-emerald-950/30 dark:text-emerald-300">
            {message}
          </p>
        )}
        {error && error !== emailCopy.validation && (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900 dark:border-red-900/40 dark:bg-red-950/30 dark:text-red-300">
            {error}
          </p>
        )}

        {/* ── Rules list ── */}
        <article className="card-surface rounded-lg border p-6">
          <div className="flex items-center justify-between">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Rules</p>
            <button
              onClick={openAdd}
              className="rounded-full bg-slate-950 px-5 py-2 text-sm font-medium text-white transition hover:bg-slate-700"
            >
              + Add rule
            </button>
          </div>

          {loading ? (
            <p className="mt-6 text-sm text-text-3">Loading...</p>
          ) : rules.length === 0 ? (
            <div className="mt-6 rounded-lg border border-border-1 bg-surface-2 px-5 py-4">
              <p className="text-sm text-text-3">
                No notification rules yet. Click &ldquo;+ Add rule&rdquo; to create one.
              </p>
            </div>
          ) : (
            <ul className="mt-4 grid gap-3">
              {rules.map((rule) => (
                <li
                  key={rule.id}
                  className={`rounded-lg border px-5 py-4 transition ${
                    rule.isActive
                      ? 'border-border-1 bg-surface'
                      : 'border-border-1 bg-surface-2 opacity-60'
                  }`}
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    {/* Info */}
                    <div className="grid gap-1">
                      <div className="flex items-center gap-2">
                        <p className="font-medium text-text-1">{rule.name}</p>
                        {!rule.isActive && (
                          <span className="rounded-full bg-surface-2 px-2 py-0.5 text-xs text-text-3">
                            Inactive
                          </span>
                        )}
                      </div>
                      <p className="text-sm text-text-3">
                        {TRIGGER_LABELS[rule.triggerCategory]}
                        {rule.delayMinutes > 0 && (
                          <span className="ms-2 text-text-3">
                            · delay {formatDelay(rule.delayMinutes)}
                          </span>
                        )}
                      </p>
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        {rule.channels.map((ch) => (
                          <span
                            key={ch}
                            className="rounded-full bg-surface-2 px-2.5 py-0.5 text-xs font-medium text-text-2"
                          >
                            {CHANNEL_LABELS[ch]}
                          </span>
                        ))}
                        {rule.channels.includes('email') && (
                          <span className="rounded-full bg-surface-2 px-2.5 py-0.5 text-xs font-medium text-text-2">
                            {emailCopy.label}: {emailIdentities.find((item) => item.id === rule.senderIdentityId)?.fromEmail ?? emailCopy.missing}
                          </span>
                        )}
                        <span className="rounded-full bg-surface-2 px-2.5 py-0.5 text-xs font-medium text-text-2">
                          {RECIPIENT_TYPE_LABELS[rule.recipientType]}
                          {rule.recipientValue ? `: ${recipientName(rule.recipientType, rule.recipientValue)}` : ''}
                        </span>
                      </div>
                    </div>

                    {/* Actions */}
                    <div className="flex shrink-0 gap-2">
                      <button
                        onClick={() => openEdit(rule)}
                        className="rounded-full border border-border-1 px-4 py-2 text-sm font-medium text-text-2 transition hover:border-text-1 hover:text-text-1"
                      >
                        Edit
                      </button>
                      {rule.isActive && (
                        <button
                          onClick={() => handleDeactivate(rule.id)}
                          className="rounded-full border border-red-200 bg-white px-4 py-2 text-sm font-medium text-red-600 transition hover:border-red-500 hover:text-red-700 dark:border-red-900/40 dark:bg-transparent dark:text-red-400 dark:hover:bg-red-950/30"
                        >
                          Deactivate
                        </button>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </article>

        {/* ── Add / Edit form ── */}
        {formMode !== 'idle' && (
          <article className="card-surface rounded-lg border p-6">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">
              {formMode === 'edit' ? 'Edit rule' : 'Add new rule'}
            </p>

            <form onSubmit={handleSubmit} className="mt-5 grid gap-5">

              {/* Name */}
              <div className="grid gap-1.5">
                <label className="text-xs font-medium uppercase tracking-wide text-text-3">
                  Rule name
                </label>
                <input
                  type="text"
                  value={form.name}
                  onChange={(e) => patchForm('name', e.target.value)}
                  placeholder="e.g. Alert manager on overdue payment"
                  className="rounded-lg border border-border-1 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-text-1"
                  required
                />
              </div>

              {/* Trigger category */}
              <div className="grid gap-1.5">
                <label className="text-xs font-medium uppercase tracking-wide text-text-3">
                  Trigger
                </label>
                <select
                  value={form.triggerCategory}
                  onChange={(e) => patchForm('triggerCategory', e.target.value as TriggerCategory)}
                  className="rounded-lg border border-border-1 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-text-1"
                >
                  {ALL_TRIGGER_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {TRIGGER_LABELS[cat]}
                    </option>
                  ))}
                </select>
              </div>

              {/* Delay */}
              <div className="grid gap-1.5">
                <label className="text-xs font-medium uppercase tracking-wide text-text-3">
                  Delay (hours)
                </label>
                <div className="flex items-center gap-3">
                  <input
                    type="number"
                    min="0"
                    step="0.5"
                    value={delayHours}
                    onChange={(e) => handleDelayInput(e.target.value)}
                    className="w-32 rounded-lg border border-border-1 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-text-1"
                  />
                  <span className="text-xs text-text-3">
                    {formatDelay(form.delayMinutes)}
                  </span>
                </div>
              </div>

              {/* Channels */}
              <div className="grid gap-1.5">
                <label className="text-xs font-medium uppercase tracking-wide text-text-3">
                  Channels
                </label>
                <div className="flex flex-wrap gap-4">
                  {ALL_CHANNELS.map((ch) => (
                    <label
                      key={ch}
                      className="flex cursor-pointer items-center gap-2 text-sm text-text-2"
                    >
                      <input
                        type="checkbox"
                        checked={form.channels.includes(ch)}
                        onChange={() => toggleChannel(ch)}
                        className="h-4 w-4 rounded border-border-1 accent-slate-950"
                      />
                      {CHANNEL_LABELS[ch]}
                    </label>
                  ))}
                </div>
              </div>

              {form.channels.includes('email') && (
                <div className="grid gap-1.5">
                  <label htmlFor="notification-email-sender" className="text-xs font-medium uppercase tracking-wide text-text-3">
                    {emailCopy.sender}
                  </label>
                  <select
                    ref={senderSelectRef}
                    id="notification-email-sender"
                    value={form.senderIdentityId ?? ''}
                    onChange={(event) => {
                      patchForm('senderIdentityId', event.target.value || null);
                      if (error === emailCopy.validation) setError(null);
                    }}
                    className="min-h-11 rounded-input border border-border-1 bg-surface px-3 text-sm text-text-1 focus:outline-none focus:ring-2 focus:ring-accent-border"
                    aria-invalid={error === emailCopy.validation || undefined}
                    aria-describedby={`notification-email-sender-help${error === emailCopy.validation ? ' notification-email-sender-error' : ''}`}
                  >
                    <option value="">{emailCopy.choose}</option>
                    {emailIdentities.map((identity) => (
                      <option key={identity.id} value={identity.id}>
                        {identity.displayName ? `${identity.displayName} — ` : ''}{identity.fromEmail}
                      </option>
                    ))}
                  </select>
                  <p id="notification-email-sender-help" className="text-xs text-text-3">
                    {emailCopy.help}
                  </p>
                  {error === emailCopy.validation && (
                    <p id="notification-email-sender-error" role="alert" className="text-xs text-red-700 dark:text-red-400">
                      {error}
                    </p>
                  )}
                  {identityLoadError && (
                    <p role="alert" className="rounded-card border border-tone-attention-bd bg-tone-attention-bg px-3 py-2 text-xs text-tone-attention-fg">
                      {emailCopy.identityLoadError}
                    </p>
                  )}
                  {emailIdentities.length === 0 && !identityLoadError && (
                    <p role="alert" className="rounded-card border border-tone-attention-bd bg-tone-attention-bg px-3 py-2 text-xs text-tone-attention-fg">
                      {emailCopy.unavailable}
                    </p>
                  )}
                </div>
              )}

              {/* Recipient type */}
              <div className="grid gap-1.5">
                <label htmlFor="notification-recipient-type" className="text-xs font-medium uppercase tracking-wide text-text-3">
                  Recipient
                </label>
                <select
                  id="notification-recipient-type"
                  value={form.recipientType}
                  onChange={(e) => patchForm('recipientType', e.target.value as RecipientType)}
                  className="rounded-lg border border-border-1 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-text-1"
                >
                  {ALL_RECIPIENT_TYPES.map((rt) => (
                    <option key={rt} value={rt}>
                      {RECIPIENT_TYPE_LABELS[rt]}
                    </option>
                  ))}
                </select>
              </div>

              {/* Recipient value (conditional) */}
              {form.recipientType !== 'responsible_user' && (
                <div className="grid gap-1.5">
                  <label className="text-xs font-medium uppercase tracking-wide text-text-3">
                    {form.recipientType === 'role' ? 'Role name' : 'Employee'}
                  </label>
                  <DirectoryField kind={form.recipientType === 'role' ? 'role' : 'employee'} label={form.recipientType === 'role' ? 'Role name' : 'Employee'} required selectedLabel={form.recipientValue ? (form.recipientType === 'role' ? roleLabels : employeeLabels)[form.recipientValue] : undefined} value={form.recipientValue ?? ''} onChange={next => patchForm('recipientValue', next || null)} />
                </div>
              )}

              {/* Form actions */}
              <div className="flex flex-wrap gap-3 pt-1">
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-full bg-slate-950 px-5 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:opacity-50"
                >
                  {saving ? 'Saving…' : formMode === 'edit' ? 'Save changes' : 'Create rule'}
                </button>
                <button
                  type="button"
                  onClick={closeForm}
                  className="rounded-full border border-border-1 px-4 py-2 text-sm font-medium text-text-2 transition hover:border-text-1 hover:text-text-1"
                >
                  Cancel
                </button>
              </div>
            </form>
          </article>
        )}

      </section>
    </main>
  );
}
