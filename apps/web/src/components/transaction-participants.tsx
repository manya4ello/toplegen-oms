'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale } from './providers';
import { CompanyAutocomplete } from './company-autocomplete';
import { participantRoles, type TransactionParticipants, type TransactionScheme, type ParticipantRole } from '@/lib/transaction-participants';

const copy = {
  en: { title: 'Transaction participants', unknown: 'Roles not specified. Historical names do not establish roles.', dealer: 'Dealer / source', endCustomer: 'End customer', quoteRecipient: 'Quote recipient', buyerPayer: 'Buyer / payer', shipTo: 'Ship to', pricingParty: 'Pricing terms party', scheme: 'Transaction scheme', dealer_sale: 'Sale to dealer', direct_customer: 'Direct sale; dealer is source', customer_quote_dealer_order: 'Quote customer; order to dealer', edit: 'Edit participants', choose: 'Select a company', review: 'Review changes', confirm: 'Confirm participants and recalculate draft prices', cancel: 'Cancel', failed: 'Unavailable or access denied. Reload to try reading again.', pending: 'Processing…', uncertain: 'Acknowledgement unknown. Read current state before replaying the same request.', read: 'Read current state', replay: 'Replay the same request', reload: 'Reload', notice: 'Roles do not grant portal access or commission. Changing a released quote requires a new revision.', saved: 'Saved' },
  ru: { title: 'Участники сделки', unknown: 'Роли не указаны. Исторические названия не определяют роли.', dealer: 'Дилер / источник', endCustomer: 'Конечный клиент', quoteRecipient: 'Получатель КП', buyerPayer: 'Покупатель / плательщик', shipTo: 'Грузополучатель', pricingParty: 'Сторона ценовых условий', scheme: 'Схема сделки', dealer_sale: 'Продажа дилеру', direct_customer: 'Прямая продажа; дилер — источник', customer_quote_dealer_order: 'КП клиенту; заказ дилеру', edit: 'Изменить участников', choose: 'Выберите компанию', review: 'Просмотреть изменения', confirm: 'Подтвердить участников и пересчитать цены черновика', cancel: 'Отмена', failed: 'Недоступно или нет права доступа. Повторите чтение после обновления.', pending: 'Обработка…', uncertain: 'Результат неизвестен. Прочитайте текущее состояние перед повтором того же запроса.', read: 'Прочитать текущее состояние', replay: 'Повторить тот же запрос', reload: 'Обновить', notice: 'Роли не дают доступ в портал или комиссию. Для изменения выпущенного КП нужна новая редакция.', saved: 'Сохранено' },
  he: { title: 'משתתפי העסקה', unknown: 'התפקידים לא הוגדרו. שמות היסטוריים אינם קובעים תפקידים.', dealer: 'מפיץ / מקור', endCustomer: 'לקוח קצה', quoteRecipient: 'נמען ההצעה', buyerPayer: 'קונה / משלם', shipTo: 'נמען המשלוח', pricingParty: 'צד תנאי המחיר', scheme: 'מבנה העסקה', dealer_sale: 'מכירה למפיץ', direct_customer: 'מכירה ישירה; המפיץ כמקור', customer_quote_dealer_order: 'הצעה ללקוח; הזמנה למפיץ', edit: 'עריכת משתתפים', choose: 'בחירת חברה', review: 'סקירת שינויים', confirm: 'אישור משתתפים וחישוב מחירי הטיוטה', cancel: 'ביטול', failed: 'לא זמין או אין הרשאה. יש לרענן כדי לקרוא שוב.', pending: 'מעבד…', uncertain: 'התוצאה לא ידועה. יש לקרוא את המצב לפני ניסיון חוזר של אותה בקשה.', read: 'קריאת המצב הנוכחי', replay: 'שליחת אותה בקשה שוב', reload: 'רענון', notice: 'תפקידים אינם מעניקים גישה לפורטל או עמלה. שינוי הצעה שנשלחה דורש גרסה חדשה.', saved: 'נשמר' },
};
const control = 'min-h-10 rounded-input border border-border-2 bg-surface px-3 py-2 text-sm text-text-1 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-accent';
const rfqVersionChanged = {
  en: 'Participants changed after you opened this draft. Your selections are still here. Close the draft and review the current participants before making changes.',
  ru: 'Участники изменились после открытия черновика. Ваш выбор сохранён в форме. Закройте черновик и проверьте текущих участников перед изменением.',
  he: 'המשתתפים השתנו מאז פתיחת הטיוטה. הבחירות שלך עדיין מוצגות. סגרו את הטיוטה ובדקו את המשתתפים העדכניים לפני ביצוע שינויים.',
};
function selectedCompanies(value?: TransactionParticipants | null) {
  return Object.fromEntries(participantRoles.map(role => [role, value?.[role].companyId ?? ''])) as Record<ParticipantRole, string>;
}
export function ParticipantsSummary({ value }: { value?: TransactionParticipants | null }) {
  const { locale } = useLocale(), t = copy[locale];
  if (!value) return <p className="text-sm text-text-2">{t.unknown}</p>;
  return <div className="min-w-0 space-y-2"><p className="text-sm text-text-2">{t[value.scheme]}</p><dl className="grid min-w-0 gap-3 sm:grid-cols-2">{participantRoles.map(role => <div key={role} className="min-w-0"><dt className="text-xs text-text-2">{t[role]}</dt><dd className="break-words text-sm text-text-1"><bdi>{value[role].name}</bdi></dd></div>)}</dl></div>;
}
type Attempt = { key: string; body: Record<string, unknown> };
export function ParticipantsEditor({ value, entity, id, version, revision, canEdit, actorScope }: { value?: TransactionParticipants | null; entity: 'rfqs' | 'quotations'; id: string; version?: number; revision?: { revisionId: string; revisionNo: number; baseSnapshotHash: string }; canEdit: boolean; actorScope: string }) {
  const { locale } = useLocale(), t = copy[locale], router = useRouter();
  const companyLabels = {
    en: { loading: 'Loading…', clear: 'Clear', empty: 'No companies found', refine: 'Refine the search…' },
    ru: { loading: 'Загрузка…', clear: 'Очистить', empty: 'Компании не найдены', refine: 'Уточните поиск…' },
    he: { loading: 'טוען…', clear: 'ניקוי', empty: 'לא נמצאו חברות', refine: 'צמצמו את החיפוש…' },
  }[locale];
  const storageKey = `participants:${actorScope}:${entity}:${id}`;
  const [editing, setEditing] = useState(false), [reviewing, setReviewing] = useState(false), [busy, setBusy] = useState(false), [ready, setReady] = useState(false), [error, setError] = useState('');
  const [attempt, setAttempt] = useState<Attempt | null>(null), [readAfterUnknown, setReadAfterUnknown] = useState(false), [observed, setObserved] = useState<TransactionParticipants | null | undefined>(undefined);
  const [options, setOptions] = useState<Array<{ id: string; displayName: string }>>([]);
  const [scheme, setScheme] = useState<TransactionScheme | ''>(value?.scheme ?? '');
  const [selected, setSelected] = useState(() => selectedCompanies(value));
  const [draftVersion, setDraftVersion] = useState<number | undefined>();
  const [versionRejected, setVersionRejected] = useState(false);
  const stale = entity === 'rfqs' && (versionRejected || (editing && version !== draftVersion));
  const lock = useRef(false);
  useEffect(() => { try { const stored = sessionStorage.getItem(storageKey); if (stored) setAttempt(JSON.parse(stored)); setReady(Boolean(actorScope)); } catch { setError(t.failed); } }, [storageKey, actorScope, t.failed]);
  async function open() {
    setBusy(true); setError('');
    if (entity === 'rfqs') {
      setDraftVersion(version);
      setVersionRejected(false);
      setScheme(value?.scheme ?? '');
      setSelected(selectedCompanies(value));
    }
    try {
      const all: Array<{ id: string; displayName: string }> = [];
      const signal = AbortSignal.timeout(20000);
      for (;;) {
        const response = await fetch(`/api/proxy/companies?limit=200&offset=${all.length}`, { cache: 'no-store', signal });
        if (!response.ok) throw new Error();
        const data = await response.json() as { items: typeof all; total: number };
        all.push(...data.items);
        if (!data.items.length || all.length >= data.total) break;
      }
      setOptions(all); setEditing(true);
    } catch { setError(t.failed); } finally { setBusy(false); }
  }
  const complete = Boolean(scheme && participantRoles.every(role => selected[role] && options.some(option => option.id === selected[role])));
  async function submit(replay = false) {
    if (lock.current || !ready || !canEdit || (stale && !replay) || (attempt && (!replay || !readAfterUnknown))) return;
    const request = replay ? attempt : { key: crypto.randomUUID(), body: { ...(entity === 'rfqs' ? { expectedVersion: draftVersion } : revision), participants: { scheme, ...selected } } };
    if (!request) return;
    lock.current = true; setBusy(true); setError(''); setReadAfterUnknown(false);
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(request));
      if (sessionStorage.getItem(storageKey) !== JSON.stringify(request)) throw new Error();
      setAttempt(request);
      const response = await fetch(`/api/${entity}/${encodeURIComponent(id)}/participants`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': request.key }, body: JSON.stringify(request.body), signal: AbortSignal.timeout(40000) });
      const payload = await response.json();
      if (!response.ok) {
        if (entity === 'rfqs' && response.status === 409 && payload?.code === 'RFQ_PARTICIPANT_VERSION_CHANGED') {
          sessionStorage.removeItem(storageKey);
          setAttempt(null);
          setVersionRejected(true);
          router.refresh();
          return;
        }
        if (![408, 409, 429].includes(response.status) && response.status < 500) { sessionStorage.removeItem(storageKey); setAttempt(null); }
        throw new Error();
      }
      sessionStorage.removeItem(storageKey); setAttempt(null); setEditing(false); setReviewing(false); router.refresh();
    } catch { setError(t.failed); } finally { setBusy(false); lock.current = false; }
  }
  async function readCurrent() {
    setBusy(true); setError('');
    try {
      const response = await fetch(`/api/proxy/${entity}/${encodeURIComponent(id)}/workspace`, { cache: 'no-store', signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error();
      const data = await response.json(); setObserved(entity === 'rfqs' ? data.rfq.participants ?? null : data.currentRevision.participants ?? null); setReadAfterUnknown(true);
    } catch { setError(t.failed); } finally { setBusy(false); }
  }
  return <section className="min-w-0 space-y-3 rounded-card border border-border-1 bg-surface p-4" dir={locale === 'he' ? 'rtl' : 'ltr'} aria-busy={busy}>
    <h2 className="text-sm font-semibold text-text-1">{t.title}</h2><ParticipantsSummary value={observed === undefined ? value : observed} /><p className="text-xs text-text-2">{t.notice}</p>
    {(error || (stale && editing)) && <p role="alert" className="text-sm text-tone-critical-fg">{error || rfqVersionChanged[locale]}</p>}
    {attempt ? <div className="space-y-2"><p role="status" className="text-sm text-tone-attention-fg">{t.uncertain}</p><button className={control} disabled={busy} onClick={readCurrent}>{t.read}</button>{readAfterUnknown && <button className={control} disabled={busy || !canEdit} onClick={() => submit(true)}>{t.replay}</button>}</div> : canEdit && ready && !editing ? <button className={control} disabled={busy} onClick={open}>{busy ? t.pending : t.edit}</button> : null}
    {editing && !attempt && <div className="space-y-3"><label className="grid gap-1 text-xs text-text-2">{t.scheme}<select aria-label={t.scheme} className={control} value={scheme} disabled={busy || reviewing} onChange={event => setScheme(event.target.value as TransactionScheme)}><option value="">—</option>{(['dealer_sale', 'direct_customer', 'customer_quote_dealer_order'] as const).map(s => <option key={s} value={s}>{t[s]}</option>)}</select></label>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">{participantRoles.map(role => <div key={role} className="min-w-0 space-y-1"><p className="text-xs text-text-2">{t[role]}</p><CompanyAutocomplete labels={companyLabels} ariaLabel={t[role]} value={selected[role]} options={options} placeholder={t.choose} disabled={busy || reviewing} onChange={id => setSelected(previous => ({ ...previous, [role]: id }))} /></div>)}</div>
      {reviewing && <p role="status" className="text-sm text-text-1">{t.confirm}</p>}
      <div className="flex flex-wrap gap-2"><button className={control} disabled={busy || stale || !complete} onClick={() => reviewing ? submit() : setReviewing(true)}>{busy ? t.pending : reviewing ? t.confirm : t.review}</button><button className={control} disabled={busy} onClick={() => { setReviewing(false); setEditing(false); }}>{t.cancel}</button></div>
    </div>}
  </section>;
}
