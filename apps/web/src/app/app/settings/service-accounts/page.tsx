'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { useLocale } from '@/components/providers';
import type { Locale } from '@/lib/i18n';

interface TokenSummary {
  id: string;
  name: string;
  prefix: string;
  lastUsedAt: string | null;
  expiresAt: string;
  revokedAt: string | null;
}

interface ServiceAccount {
  id: string;
  login: string;
  displayName: string;
  isActive: boolean;
  tokens: TokenSummary[];
}

const EXPIRY_OPTIONS = [90, 180, 365] as const;

const COPY = {
  ru: {
    eyebrow: 'Настройки · Доступ', title: 'Служебные учётные записи',
    intro: 'Для внешних систем и агентов. Без пароля и входа: работают только по токену, который выпускает администратор. Читают компании, товары, запросы, предложения и заказы, а заказы поставщикам и отгрузки без цен и поставщиков. Создают задачи и черновики. Подтвердить заказ, отгрузить, оплатить и согласовать не могут.',
    add: 'Новая учётная запись', login: 'Логин', displayName: 'Название', create: 'Создать', creating: 'Создание…', required: 'Укажите логин и название.',
    empty: 'Служебных учётных записей пока нет.', loading: 'Загрузка…', loadError: 'Не удалось загрузить учётные записи.', actionError: 'Действие не выполнено.',
    active: 'Активна', inactive: 'Отключена', deactivate: 'Отключить', activate: 'Включить',
    tokenName: 'Название токена', tokenPlaceholder: 'Основной', expires: 'Срок', days: 'дней', issue: 'Выпустить токен',
    noTokens: 'Токенов нет.', prefix: 'Префикс', lastUsed: 'Использован', valid: 'Действует до', status: 'Статус', never: 'Никогда',
    tokenActive: 'Активен', tokenExpired: 'Истёк', tokenRevoked: 'Отозван', rotate: 'Заменить', revoke: 'Отозвать',
    newToken: 'Новый токен', tokenOnce: 'Он показан один раз. Скопируйте его сейчас.', copy: 'Копировать', copied: 'Скопировано', copySelected: 'Токен выделен целиком. Скопируйте его сочетанием Ctrl+C или через меню.', dismiss: 'Скрыть',
    revokeTitle: 'Отозвать токен?', revokeBody: 'Система с этим токеном сразу потеряет доступ. Действие нельзя отменить.', cancel: 'Отмена',
  },
  en: {
    eyebrow: 'Settings · Access', title: 'Service accounts',
    intro: 'For external systems and agents. No password and no sign-in: they work only with a token an administrator issues. They read companies, products, RFQs, quotations and orders, and purchase orders and shipments without prices or suppliers. They create tasks and drafts. They cannot confirm an order, ship, pay or approve.',
    add: 'New account', login: 'Login', displayName: 'Name', create: 'Create', creating: 'Creating…', required: 'Enter a login and a name.',
    empty: 'No service accounts yet.', loading: 'Loading…', loadError: 'Unable to load service accounts.', actionError: 'The action did not complete.',
    active: 'Active', inactive: 'Disabled', deactivate: 'Disable', activate: 'Enable',
    tokenName: 'Token name', tokenPlaceholder: 'Primary', expires: 'Expires', days: 'days', issue: 'Issue token',
    noTokens: 'No tokens.', prefix: 'Prefix', lastUsed: 'Last used', valid: 'Valid until', status: 'Status', never: 'Never',
    tokenActive: 'Active', tokenExpired: 'Expired', tokenRevoked: 'Revoked', rotate: 'Rotate', revoke: 'Revoke',
    newToken: 'New token', tokenOnce: 'It is shown once. Copy it now.', copy: 'Copy', copied: 'Copied', copySelected: 'The whole token is selected. Copy it with Ctrl+C or the selection menu.', dismiss: 'Dismiss',
    revokeTitle: 'Revoke this token?', revokeBody: 'The system using this token will immediately lose access. This cannot be undone.', cancel: 'Cancel',
  },
  he: {
    eyebrow: 'הגדרות · גישה', title: 'חשבונות שירות',
    intro: 'למערכות וסוכנים חיצוניים. ללא סיסמה וללא כניסה: פועלים רק באמצעות אסימון שמנפיק מנהל. קוראים חברות, מוצרים, בקשות, הצעות מחיר והזמנות, והזמנות רכש ומשלוחים ללא מחירים וספקים. יוצרים משימות וטיוטות. אינם יכולים לאשר הזמנה, לשלוח, לשלם או לאשר הצעה.',
    add: 'חשבון חדש', login: 'שם משתמש', displayName: 'שם', create: 'יצירה', creating: 'יוצר…', required: 'יש להזין שם משתמש ושם.',
    empty: 'אין חשבונות שירות.', loading: 'טוען…', loadError: 'לא ניתן לטעון את החשבונות.', actionError: 'הפעולה לא הושלמה.',
    active: 'פעיל', inactive: 'מושבת', deactivate: 'השבתה', activate: 'הפעלה',
    tokenName: 'שם האסימון', tokenPlaceholder: 'ראשי', expires: 'תוקף', days: 'ימים', issue: 'הנפקת אסימון',
    noTokens: 'אין אסימונים.', prefix: 'קידומת', lastUsed: 'שימוש אחרון', valid: 'בתוקף עד', status: 'מצב', never: 'אף פעם',
    tokenActive: 'פעיל', tokenExpired: 'פג תוקף', tokenRevoked: 'בוטל', rotate: 'החלפה', revoke: 'ביטול',
    newToken: 'אסימון חדש', tokenOnce: 'הוא מוצג פעם אחת. העתיקו אותו עכשיו.', copy: 'העתקה', copied: 'הועתק', copySelected: 'האסימון כולו נבחר. העתיקו באמצעות Ctrl+C או תפריט הבחירה.', dismiss: 'הסתרה',
    revokeTitle: 'לבטל את האסימון?', revokeBody: 'המערכת שמשתמשת באסימון תאבד מיד את הגישה. לא ניתן לבטל פעולה זו.', cancel: 'ביטול',
  },
} satisfies Record<Locale, Record<string, string>>;

const INPUT = 'rounded-md border border-border-2 bg-surface px-3 py-2 text-sm outline-none focus:border-accent-border focus:ring-2 focus:ring-accent-tint';
const QUIET_BUTTON = 'rounded-md border border-border-2 px-3 py-1.5 text-xs font-medium hover:border-accent-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border';
const PRIMARY_BUTTON = 'rounded-md bg-accent px-4 py-2 text-sm font-medium text-text-inverse transition hover:bg-accent-hover disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border focus-visible:ring-offset-2';

function tokenState(token: TokenSummary): 'tokenActive' | 'tokenRevoked' | 'tokenExpired' {
  if (token.revokedAt) return 'tokenRevoked';
  return new Date(token.expiresAt).getTime() < Date.now() ? 'tokenExpired' : 'tokenActive';
}

async function send<T>(path: string, method: 'GET' | 'POST' | 'DELETE', fallback: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/proxy/service-accounts${path}`, {
    method,
    credentials: 'include',
    cache: 'no-store',
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const data = await res.json().catch(() => null) as (T & { message?: string }) | null;
  if (!res.ok || data === null) throw new Error(data?.message ?? fallback);
  return data;
}

export default function ServiceAccountsSettingsPage() {
  const { locale } = useLocale();
  const c = COPY[locale];
  const [accounts, setAccounts] = useState<ServiceAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [login, setLogin] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [creating, setCreating] = useState(false);
  const [rawToken, setRawToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copySelected, setCopySelected] = useState(false);
  const tokenInput = useRef<HTMLTextAreaElement>(null);
  const [drafts, setDrafts] = useState<Record<string, { name: string; days: number }>>({});
  const [confirmRevoke, setConfirmRevoke] = useState<{ accountId: string; tokenId: string } | null>(null);
  const date = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }), [locale]);
  const formatDate = (value: string | null) => (value ? date.format(new Date(value)) : c.never);

  async function load() {
    setLoading(true); setLoadFailed(false);
    try {
      const data = await send<{ items: ServiceAccount[] }>('', 'GET', c.loadError);
      setAccounts(data.items);
    } catch (reason) {
      setAccounts([]); setLoadFailed(true);
      setError(reason instanceof Error ? reason.message : c.loadError);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  async function act(action: () => Promise<void>) {
    setError(null);
    try {
      await action();
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : c.actionError);
    }
  }

  async function createAccount() {
    if (!login.trim() || !displayName.trim()) return setError(c.required);
    setCreating(true);
    await act(async () => {
      await send('', 'POST', c.actionError, { login: login.trim(), displayName: displayName.trim() });
      setLogin(''); setDisplayName('');
    });
    setCreating(false);
  }

  const draftOf = (accountId: string) => drafts[accountId] ?? { name: '', days: 365 };

  function issue(accountId: string) {
    const draft = draftOf(accountId);
    if (!draft.name.trim()) return setError(c.required);
    void act(async () => {
      const result = await send<{ token: string }>(`/${encodeURIComponent(accountId)}/tokens`, 'POST', c.actionError, { name: draft.name.trim(), expiresInDays: draft.days });
      setRawToken(result.token); setCopied(false); setCopySelected(false);
      setDrafts((current) => ({ ...current, [accountId]: { name: '', days: draft.days } }));
    });
  }

  function rotate(accountId: string, tokenId: string) {
    void act(async () => {
      const result = await send<{ token: string }>(`/${encodeURIComponent(accountId)}/tokens/${encodeURIComponent(tokenId)}/rotate`, 'POST', c.actionError);
      setRawToken(result.token); setCopied(false); setCopySelected(false);
    });
  }

  function revoke(accountId: string, tokenId: string) {
    void act(async () => {
      await send(`/${encodeURIComponent(accountId)}/tokens/${encodeURIComponent(tokenId)}`, 'DELETE', c.actionError);
    });
  }

  function setActive(account: ServiceAccount) {
    void act(async () => {
      await send(`/${encodeURIComponent(account.id)}/active`, 'POST', c.actionError, { isActive: !account.isActive });
    });
  }

  async function copyToken(value: string) {
    setCopied(false); setCopySelected(false);
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(value);
      if (tokenInput.current?.value !== value) return;
      setCopied(true);
    } catch {
      const input = tokenInput.current;
      if (!input || input.value !== value) return;
      input.focus(); input.select(); input.setSelectionRange(0, value.length);
      setCopySelected(true);
    }
  }

  return (
    <main className="page-bg min-h-screen min-w-0 w-full px-4 py-6 text-text-1 sm:px-6 lg:px-8">
      <div className="mx-auto grid w-full min-w-0 max-w-5xl grid-cols-[minmax(0,1fr)] gap-5">
        <header>
          <p className="font-mono text-xs uppercase tracking-[0.16em] text-text-3">{c.eyebrow}</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-[-0.02em] sm:text-3xl">{c.title}</h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-text-2">{c.intro}</p>
        </header>

        {error && <div role="alert" className="rounded-md border border-tone-critical-bd bg-tone-critical-bg px-4 py-3 text-sm text-tone-critical-fg">{error}</div>}

        {rawToken && (
          <div className="rounded-md border border-tone-warning-bd bg-tone-warning-bg p-4">
            <h2 className="text-sm font-semibold">{c.newToken}</h2>
            <p className="mt-1 text-sm text-tone-warning-fg">{c.tokenOnce}</p>
            <div className="mt-3 flex min-w-0 flex-wrap items-center gap-2">
              <textarea ref={tokenInput} aria-label={c.newToken} readOnly value={rawToken} rows={2} spellCheck={false} autoComplete="off" className="min-w-0 flex-1 resize-none rounded-md border border-tone-warning-bd bg-surface px-3 py-2 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-accent-border" dir="ltr" />
              <button type="button" onClick={() => void copyToken(rawToken)} className={`${QUIET_BUTTON} bg-surface`}>{copied ? c.copied : c.copy}</button>
              <button type="button" onClick={() => setRawToken(null)} className={`${QUIET_BUTTON} bg-surface`}>{c.dismiss}</button>
            </div>
            <p role="status" className="mt-2 text-sm text-tone-warning-fg">{copySelected ? c.copySelected : copied ? c.copied : ''}</p>
          </div>
        )}

        <section className="min-w-0 rounded-lg border border-border-1 bg-surface p-5 shadow-sm">
          <h2 className="text-base font-semibold">{c.add}</h2>
          <div className="mt-3 grid gap-3 md:grid-cols-[minmax(160px,1fr)_minmax(160px,1fr)_auto] md:items-end">
            <label className="grid gap-1.5 text-sm font-medium">{c.login}<input value={login} onChange={(event) => setLogin(event.target.value)} maxLength={64} dir="ltr" autoComplete="off" className={INPUT} /></label>
            <label className="grid gap-1.5 text-sm font-medium">{c.displayName}<input value={displayName} onChange={(event) => setDisplayName(event.target.value)} maxLength={120} autoComplete="off" className={INPUT} /></label>
            <button type="button" onClick={() => void createAccount()} disabled={creating} className={PRIMARY_BUTTON}>{creating ? c.creating : c.create}</button>
          </div>
        </section>

        {loading && accounts.length === 0 ? (
          <p className="text-sm text-text-3">{c.loading}</p>
        ) : loadFailed ? (
          <p className="text-sm text-tone-critical-fg">{c.loadError}</p>
        ) : accounts.length === 0 ? (
          <p className="text-sm text-text-3">{c.empty}</p>
        ) : accounts.map((account) => {
          const draft = draftOf(account.id);
          return (
            <section key={account.id} aria-label={account.displayName} className="min-w-0 rounded-lg border border-border-1 bg-surface p-5 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="break-words text-base font-semibold">{account.displayName}</h2>
                  <p className="mt-0.5 font-mono text-xs text-text-3" dir="ltr">{account.login}</p>
                </div>
                <div className="flex items-center gap-2">
                  <span className={`rounded-md px-2 py-1 text-xs font-medium ${account.isActive ? 'bg-tone-success-bg text-tone-success-fg' : 'bg-surface-2 text-text-2'}`}>{account.isActive ? c.active : c.inactive}</span>
                  <button type="button" onClick={() => setActive(account)} className={QUIET_BUTTON}>{account.isActive ? c.deactivate : c.activate}</button>
                </div>
              </div>

              {account.isActive && (
                <div className="mt-4 grid gap-3 md:grid-cols-[minmax(160px,1fr)_140px_auto] md:items-end">
                  <label className="grid gap-1.5 text-sm font-medium">{c.tokenName}<input value={draft.name} onChange={(event) => setDrafts((current) => ({ ...current, [account.id]: { ...draft, name: event.target.value } }))} maxLength={80} placeholder={c.tokenPlaceholder} className={INPUT} /></label>
                  <label className="grid gap-1.5 text-sm font-medium">{c.expires}<select value={draft.days} onChange={(event) => setDrafts((current) => ({ ...current, [account.id]: { ...draft, days: Number(event.target.value) } }))} className={INPUT}>{EXPIRY_OPTIONS.map((value) => <option key={value} value={value}>{value} {c.days}</option>)}</select></label>
                  <button type="button" onClick={() => issue(account.id)} className={PRIMARY_BUTTON}>{c.issue}</button>
                </div>
              )}

              {account.tokens.length === 0 ? (
                <p className="mt-4 text-sm text-text-3">{c.noTokens}</p>
              ) : (
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full min-w-[640px] text-start text-sm">
                    <thead className="border-y border-border-1 bg-surface-2 text-xs uppercase text-text-3">
                      <tr>
                        <th className="px-3 py-2 text-start font-medium">{c.tokenName}</th>
                        <th className="px-3 py-2 text-start font-medium">{c.prefix}</th>
                        <th className="whitespace-nowrap px-3 py-2 text-start font-medium">{c.lastUsed}</th>
                        <th className="whitespace-nowrap px-3 py-2 text-start font-medium">{c.valid}</th>
                        <th className="px-3 py-2 text-start font-medium">{c.status}</th>
                        <th className="px-3 py-2" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-1">
                      {account.tokens.map((token) => {
                        const state = tokenState(token);
                        return (
                          <tr key={token.id}>
                            <td className="px-3 py-2.5 font-medium">{token.name}</td>
                            <td className="px-3 py-2.5 font-mono text-xs text-text-3" dir="ltr">{token.prefix}…</td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-text-2">{formatDate(token.lastUsedAt)}</td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-text-2">{formatDate(token.expiresAt)}</td>
                            <td className="px-3 py-2.5"><span className="rounded-md bg-surface-2 px-2 py-1 text-xs font-medium text-text-2">{c[state]}</span></td>
                            <td className="px-3 py-2.5">
                              {state === 'tokenActive' && account.isActive && (
                                <div className="flex justify-end gap-2">
                                  <button type="button" onClick={() => rotate(account.id, token.id)} className={QUIET_BUTTON}>{c.rotate}</button>
                                  <button type="button" onClick={() => setConfirmRevoke({ accountId: account.id, tokenId: token.id })} className="rounded-md border border-tone-critical-bd px-3 py-1.5 text-xs font-medium text-tone-critical-fg hover:bg-tone-critical-bg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border">{c.revoke}</button>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          );
        })}
      </div>

      <ConfirmDialog
        open={confirmRevoke !== null}
        title={c.revokeTitle}
        body={c.revokeBody}
        confirmLabel={c.revoke}
        cancelLabel={c.cancel}
        onConfirm={() => { const target = confirmRevoke; setConfirmRevoke(null); if (target) revoke(target.accountId, target.tokenId); }}
        onCancel={() => setConfirmRevoke(null)}
      />
    </main>
  );
}
