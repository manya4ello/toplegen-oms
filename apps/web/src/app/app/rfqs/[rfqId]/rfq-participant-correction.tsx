'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/button';
import { useLocale } from '@/components/providers';

const rfqPartyCopy = {
  en: {
    title: 'Request parties', requester: 'Requester', endCustomer: 'End customer', unlinked: 'Unlinked', unset: 'Not specified',
    changeRequester: 'Change requester', changeEndCustomer: 'Change end customer', taxId: 'Exact tax ID',
    search: 'Find CRM cards', choose: 'Select a CRM card', none: 'No active CRM cards with this exact tax ID.',
    reason: 'Correction reason', save: 'Save correction', cancel: 'Cancel', loading: 'Loading…', saving: 'Saving…',
    impact: 'Linked documents', quotation: 'Quotations', order: 'Sales orders', draft: 'Draft', issued: 'Issued', unissued: 'Other unissued', denied: 'Permission required',
    scope: 'This changes the selected party on the RFQ. Existing quotations, orders and issued documents keep their saved parties.',
    portal: 'After this change, neither requester can open the live RFQ in the customer portal. Existing issued documents keep their access rules.',
    portalHidden: 'The live RFQ is already hidden from the customer portal.',
    routing: 'The transaction routing roles keep their saved companies.', stale: 'The parties have changed. Reload the RFQ and review the correction again.',
    unavailable: 'That CRM card or tax ID is no longer available. Search again.',
    failed: 'Could not complete the correction.', unchanged: 'This role already has that company.',
    pending: 'The correction is still in progress. Check the RFQ before retrying the same correction.',
    uncertain: 'The result is unknown. Retry the same correction or reload the RFQ to check.',
    retry: 'Retry same correction', reload: 'Reload RFQ', saved: 'Correction saved.',
  },
  ru: {
    title: 'Стороны запроса', requester: 'Заказчик', endCustomer: 'Конечный клиент', unlinked: 'Не привязан', unset: 'Не указан',
    changeRequester: 'Сменить заказчика', changeEndCustomer: 'Сменить конечного клиента', taxId: 'Точный налоговый номер',
    search: 'Найти карточки CRM', choose: 'Выберите карточку CRM', none: 'Нет активных карточек CRM с таким налоговым номером.',
    reason: 'Причина исправления', save: 'Сохранить исправление', cancel: 'Отмена', loading: 'Загрузка…', saving: 'Сохранение…',
    impact: 'Связанные документы', quotation: 'КП', order: 'Заказы клиентов', draft: 'Черновики', issued: 'Выпущенные', unissued: 'Другие невыпущенные', denied: 'Нужны права',
    scope: 'Выбранная сторона изменится в запросе. Существующие КП, заказы и выпущенные документы сохранят прежние стороны.',
    portal: 'После исправления прежний и новый заказчики потеряют доступ к текущему запросу в портале. Доступ к выпущенным документам сохраняется по их правилам.',
    portalHidden: 'Текущий запрос уже скрыт в портале клиента.',
    routing: 'В ролях маршрута сделки сохранятся прежние компании.', stale: 'Стороны запроса изменились. Обновите запрос и проверьте исправление.',
    unavailable: 'Карточка CRM или налоговый номер уже недоступны. Повторите поиск.',
    failed: 'Не удалось выполнить исправление.', unchanged: 'Для этой роли уже указана выбранная компания.',
    pending: 'Исправление ещё выполняется. Проверьте запрос перед повтором того же исправления.',
    uncertain: 'Результат неизвестен. Повторите то же исправление или обновите запрос для проверки.',
    retry: 'Повторить то же исправление', reload: 'Обновить запрос', saved: 'Исправление сохранено.',
  },
  he: {
    title: 'צדדים לבקשה', requester: 'מבקש', endCustomer: 'לקוח קצה', unlinked: 'ללא שיוך', unset: 'לא צוין',
    changeRequester: 'החלפת מבקש', changeEndCustomer: 'החלפת לקוח קצה', taxId: 'מספר מס מדויק',
    search: 'חיפוש כרטיסי CRM', choose: 'בחירת כרטיס CRM', none: 'אין כרטיסי CRM פעילים עם מספר המס המדויק הזה.',
    reason: 'סיבת התיקון', save: 'שמירת תיקון', cancel: 'ביטול', loading: 'טוען…', saving: 'שומר…',
    impact: 'מסמכים מקושרים', quotation: 'הצעות מחיר', order: 'הזמנות לקוח', draft: 'טיוטות', issued: 'מסמכים שהופקו', unissued: 'טרם הופקו', denied: 'נדרשת הרשאה',
    scope: 'התיקון משנה את הצד שנבחר בבקשה. הצעות, הזמנות ומסמכים שכבר הופקו שומרים את הצדדים הרשומים.',
    portal: 'לאחר התיקון הבקשה לא תהיה פתוחה למבקש הקודם או החדש בפורטל. כללי הגישה למסמכים שכבר הופקו נשמרים.',
    portalHidden: 'הבקשה כבר מוסתרת מפורטל הלקוחות.',
    routing: 'החברות המשויכות לתפקידי ניתוב העסקה נשמרות.', stale: 'צדדי הבקשה השתנו. יש לרענן ולעיין בתיקון מחדש.',
    unavailable: 'כרטיס ה-CRM או מספר המס אינם זמינים עוד. יש לחפש שוב.',
    failed: 'לא ניתן להשלים את התיקון.', unchanged: 'החברה כבר משויכת לתפקיד הזה.',
    pending: 'התיקון עדיין בעיבוד. יש לבדוק את הבקשה לפני ניסיון חוזר של אותו תיקון.',
    uncertain: 'תוצאת התיקון אינה ידועה. אפשר לחזור על אותו תיקון או לרענן את הבקשה.',
    retry: 'שליחה חוזרת של אותו תיקון', reload: 'רענון הבקשה', saved: 'התיקון נשמר.',
  },
} as const;

type Role = 'requester' | 'endCustomer';
type Party = { id: string | null; name: string | null };
type Parties = Record<Role, Party> & { version: number };
type Counts = { status: 'available'; draft: number; issued: number; unissued: number } | { status: 'permission_required' };
type Impact = {
  participantsVersion: number;
  quotations: Counts;
  salesOrders: Counts;
  routingSnapshotUnchanged: boolean;
  portalRequesterEffect: 'hide_live_rfq' | 'live_rfq_hidden';
};
type Company = { id: string; displayName: string; legalName: string; taxId: string; countryCode: string; isActive: boolean };
type Attempt = {
  key: string;
  body: { role: Role; companyId: string; taxId: string; reason: string; expectedVersion: number };
};
const control = 'min-h-9 rounded-input border border-border-2 bg-surface px-3 py-1.5 text-sm text-text-1 focus-visible:outline-2 focus-visible:outline-accent';

export function RfqParticipantCorrection({ rfqId, actorScope, requester, endCustomer, version, canEdit, canReadCompanies }: {
  rfqId: string; actorScope: string; requester: Party; endCustomer: Party; version: number; canEdit: boolean; canReadCompanies: boolean;
}) {
  const id = useId();
  const { locale } = useLocale();
  const t = rfqPartyCopy[locale];
  const router = useRouter();
  const storageKey = `rfq-participant-correction:${actorScope}:${rfqId}`;
  const endpoint = `/api/proxy/rfqs/${encodeURIComponent(rfqId)}/participant-correction`;
  const [role, setRole] = useState<Role | null>(null);
  const [impact, setImpact] = useState<Impact | null>(null);
  const [taxId, setTaxId] = useState('');
  const [reason, setReason] = useState('');
  const [companies, setCompanies] = useState<Company[] | null>(null);
  const [companyId, setCompanyId] = useState('');
  const [busy, setBusy] = useState<'impact' | 'search' | 'save' | null>(null);
  const [message, setMessage] = useState('');
  const [saved, setSaved] = useState(false);
  const [stale, setStale] = useState(false);
  const serverParties = { version, requester, endCustomer };
  const [latest, setLatest] = useState({ scope: storageKey, parties: serverParties });
  if (latest.scope !== storageKey || version > latest.parties.version) {
    setLatest({ scope: storageKey, parties: serverParties });
  }
  const parties = canEdit && latest.scope === storageKey && latest.parties.version > version
    ? latest.parties : serverParties;
  const saveLock = useRef(false);
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [readyKey, setReadyKey] = useState<string | null>(null);
  const ready = readyKey === storageKey;

  useEffect(() => {
    if (!canEdit || !actorScope) return;
    let stored: Attempt | null = null;
    try {
      stored = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null') as Attempt | null;
    } catch {
      // In-memory retries remain available when this browser denies storage.
    }
    setAttempt(stored?.key && stored.body && ['requester', 'endCustomer'].includes(stored.body.role) ? stored : null);
    setReadyKey(storageKey);
  }, [actorScope, canEdit, storageKey]);

  function remember(request: Attempt | null) {
    setAttempt(request);
    try {
      if (request) sessionStorage.setItem(storageKey, JSON.stringify(request));
      else sessionStorage.removeItem(storageKey);
    } catch {
      // Keep the current session's exact command in memory.
    }
  }

  async function open(nextRole: Role) {
    setRole(nextRole);
    setImpact(null);
    setTaxId('');
    setReason('');
    setCompanies(null);
    setCompanyId('');
    setMessage('');
    setSaved(false);
    setStale(false);
    setBusy('impact');
    try {
      const response = await fetch(`${endpoint}/impact`, { cache: 'no-store', signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error();
      setImpact(await response.json());
    } catch {
      setMessage(t.failed);
    } finally {
      setBusy(null);
    }
  }

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const exact = taxId.trim();
    if (!exact || busy || attempt || stale) return;
    setCompanyId('');
    setCompanies(null);
    setMessage('');
    setBusy('search');
    try {
      const found: Company[] = [];
      const signal = AbortSignal.timeout(20000);
      let offset = 0;
      for (;;) {
        const params = new URLSearchParams({ q: exact, limit: '200', offset: String(offset) });
        const response = await fetch(`/api/proxy/companies?${params}`, { cache: 'no-store', signal });
        if (!response.ok) throw new Error();
        const result: { items: Company[]; total: number } = await response.json();
        found.push(...result.items.filter(company => company.isActive && company.taxId.trim() === exact));
        offset += result.items.length;
        if (!result.items.length || offset >= result.total) break;
      }
      setCompanies(found);
    } catch {
      setMessage(t.failed);
    } finally {
      setBusy(null);
    }
  }

  async function save(event: FormEvent<HTMLFormElement> | null) {
    event?.preventDefault();
    if (!canEdit || !ready || busy || stale || saveLock.current) return;
    const request = attempt ?? (role && impact && companyId && reason.trim() ? {
      key: crypto.randomUUID(),
      body: { role, companyId, taxId: taxId.trim(), reason: reason.trim(), expectedVersion: impact.participantsVersion },
    } : null);
    if (!request) return;
    setMessage('');
    saveLock.current = true;
    setBusy('save');
    try {
      remember(request);
      const response = await fetch(endpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': request.key },
        body: JSON.stringify(request.body),
        signal: AbortSignal.timeout(30000),
      });
      if (response.ok) {
        const { rfq } = await response.json() as { rfq?: {
          id: string; participantsVersion: number;
          requesterCompanyId: string | null; requesterCompanyName: string | null;
          endCustomerCompanyId: string | null; endCustomerCompanyName: string | null;
        } };
        if (rfq?.id !== rfqId || !Number.isSafeInteger(rfq.participantsVersion) ||
            rfq.participantsVersion <= request.body.expectedVersion) throw new Error();
        setLatest(previous => previous.scope === storageKey && previous.parties.version > rfq.participantsVersion
          ? previous : { scope: storageKey, parties: {
            version: rfq.participantsVersion,
            requester: { id: rfq.requesterCompanyId, name: rfq.requesterCompanyName },
            endCustomer: { id: rfq.endCustomerCompanyId, name: rfq.endCustomerCompanyName },
          } });
        remember(null);
        setRole(null);
        setSaved(true);
        router.refresh();
        return;
      }
      const error = await response.json().catch(() => ({}));
      if (response.status >= 500 || [408, 429].includes(response.status)) throw new Error();
      if (error.code === 'IDEMPOTENCY_KEY_IN_PROGRESS') {
        setMessage(t.pending);
        return;
      }
      remember(null);
      if (error.code === 'RFQ_PARTICIPANT_VERSION_CHANGED') {
        setStale(true);
        setMessage(t.stale);
      } else if (error.code === 'RFQ_PARTICIPANT_COMPANY_UNAVAILABLE') {
        setCompanyId('');
        setCompanies(null);
        setMessage(t.unavailable);
      } else {
        setMessage(error.code === 'RFQ_PARTICIPANT_CORRECTION_UNCHANGED' ? t.unchanged : t.failed);
      }
    } catch {
      setMessage(t.uncertain);
    } finally {
      saveLock.current = false;
      setBusy(null);
    }
  }

  return (
    <section aria-labelledby={id} className="min-w-0 space-y-3 rounded-card border border-border-1 bg-surface p-4">
      <h2 id={id} className="text-sm font-semibold text-text-1">{t.title}</h2>
      <dl className="grid gap-3 sm:grid-cols-2">
        {([['requester', parties.requester, t.changeRequester], ['endCustomer', parties.endCustomer, t.changeEndCustomer]] as const).map(([key, party, change]) => (
          <div key={key} className="min-w-0 space-y-1">
            <dt className="text-xs font-medium text-text-2">{t[key]}</dt>
            <dd className="break-words text-sm">
              {party.id && canReadCompanies
                ? <a href={`/app/companies/${encodeURIComponent(party.id)}`} className="text-accent underline underline-offset-2"><bdi>{party.name || t[key]}</bdi></a>
                : <bdi>{party.name || t.unset}</bdi>}
              {!party.id && party.name && <span className="text-text-2"> · {t.unlinked}</span>}
            </dd>
            {canEdit && ready && !role && !attempt && <Button type="button" variant="secondary" size="sm" onClick={() => void open(key)}>{change}</Button>}
          </div>
        ))}
      </dl>
      {saved && <p role="status" className="text-sm text-tone-success-fg">{t.saved}</p>}
      {(message || (canEdit && ready && attempt && !busy)) && <p role="alert" className="text-sm text-tone-critical-fg">{message || t.uncertain}</p>}
      {canEdit && ready && attempt && <div className="flex flex-wrap gap-2">
        <Button type="button" variant="primary-contrast" size="sm" disabled={Boolean(busy)} onClick={() => void save(null)}>{busy ? t.saving : t.retry}</Button>
        <Button type="button" variant="secondary" size="sm" disabled={Boolean(busy)} onClick={() => window.location.reload()}>{t.reload}</Button>
      </div>}
      {role && <div className="space-y-3 border-t border-border-1 pt-3" aria-busy={Boolean(busy)}>
        <h3 className="text-sm font-semibold">{role === 'requester' ? t.changeRequester : t.changeEndCustomer}</h3>
        {busy === 'impact' && <p role="status" className="text-sm text-text-2">{t.loading}</p>}
        {impact && <>
          <p className="max-w-prose text-sm text-text-2">{t.scope}</p>
          {role === 'requester' && <p className="max-w-prose text-sm text-tone-attention-fg">{impact.portalRequesterEffect === 'live_rfq_hidden' ? t.portalHidden : t.portal}</p>}
          {impact.routingSnapshotUnchanged && <p className="text-sm text-text-2">{t.routing}</p>}
          <h4 className="text-sm font-medium">{t.impact}</h4>
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            {([[t.quotation, impact.quotations], [t.order, impact.salesOrders]] as const).map(([label, counts]) => (
              <div key={label}>
                <dt className="text-text-2">{label}</dt>
                <dd>{counts.status === 'available' ? <>{t.draft} · <bdi>{counts.draft}</bdi> / {t.issued} · <bdi>{counts.issued}</bdi>{counts.unissued > 0 && <> / {t.unissued} · <bdi>{counts.unissued}</bdi></>}</> : t.denied}</dd>
              </div>
            ))}
          </dl>
          <form onSubmit={search} className="flex flex-wrap items-end gap-2">
            <label htmlFor={`${id}-tax`} className="grid gap-1 text-sm">{t.taxId}
              <input id={`${id}-tax`} value={taxId} maxLength={150} dir="ltr" className={control} disabled={Boolean(busy || attempt || stale)}
                onChange={event => { setTaxId(event.target.value); setCompanies(null); setCompanyId(''); }} />
            </label>
            <Button type="submit" variant="secondary" size="sm" disabled={!taxId.trim() || Boolean(busy || attempt || stale)}>{busy === 'search' ? t.loading : t.search}</Button>
          </form>
          {companies?.length === 0 && <p role="status" className="text-sm text-text-2">{t.none}</p>}
          {companies && companies.length > 0 && <form onSubmit={event => void save(event)} className="grid justify-items-start gap-3">
            <fieldset className="grid min-w-0 gap-1" disabled={Boolean(busy || attempt || stale)}>
              <legend className="text-sm font-medium">{t.choose}</legend>
              {companies.map(company => (
                <div key={company.id} className="flex min-w-0 items-baseline gap-2 text-sm">
                  <label className="flex min-w-0 items-baseline gap-2">
                    <input type="radio" name={`${id}-company`} value={company.id} checked={companyId === company.id} onChange={() => setCompanyId(company.id)} />
                    <span className="break-words"><bdi>{company.displayName}</bdi>{company.legalName && company.legalName !== company.displayName ? <> · <bdi>{company.legalName}</bdi></> : null}{company.countryCode ? <> · <bdi>{company.countryCode}</bdi></> : null} · <bdi>{company.taxId}</bdi></span>
                  </label>
                  <a href={`/app/companies/${encodeURIComponent(company.id)}`} target="_blank" rel="noreferrer" aria-label={`CRM · ${company.displayName}`} className="text-xs text-accent underline underline-offset-2">CRM</a>
                </div>
              ))}
            </fieldset>
            <label htmlFor={`${id}-reason`} className="grid w-full max-w-lg gap-1 text-sm">{t.reason}
              <textarea id={`${id}-reason`} value={reason} className={control} rows={2} maxLength={2000} disabled={Boolean(busy || attempt || stale)} onChange={event => setReason(event.target.value)} />
            </label>
            {!attempt && <Button type="submit" variant="primary-contrast" size="sm" disabled={!companyId || !reason.trim() || Boolean(busy || stale)}>{busy === 'save' ? t.saving : t.save}</Button>}
          </form>}
        </>}
        <div className="flex flex-wrap gap-2">
          {stale && <Button type="button" variant="secondary" size="sm" disabled={Boolean(busy)} onClick={() => window.location.reload()}>{t.reload}</Button>}
          {!attempt && <Button type="button" variant="ghost" size="sm" disabled={Boolean(busy)} onClick={() => { setRole(null); setMessage(''); }}>{t.cancel}</Button>}
        </div>
      </div>}
    </section>
  );
}
