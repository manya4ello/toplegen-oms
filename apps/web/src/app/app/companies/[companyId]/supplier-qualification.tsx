'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { AutocompleteSelect } from '@/components/autocomplete-select';
import { Button } from '@/components/button';
import { apiFetch } from '@/lib/api';
import { productOptionsResponse } from '../../inbox/[threadId]/supplier-offer-review-model';

const styles = {
  panel: 'p-4 mb-4 text-[var(--text-1)] [&_h2]:mb-2 [&_h2]:text-lg [&_summary]:w-fit [&_summary]:cursor-pointer [&_summary]:py-2 [&_summary]:font-semibold',
  row: 'flex flex-wrap gap-x-4 gap-y-1 py-2 border-t border-[var(--border-1)] [&_code]:break-all',
  form: 'grid gap-3 py-2 items-end sm:grid-cols-2 [&_label]:grid [&_label]:gap-1 [&_textarea]:border [&_input:not([type=checkbox])]:border [&_select]:border [&_input]:p-2 [&_select]:p-2 [&_textarea]:p-2 [&_button]:justify-self-start',
  checkbox: 'flex! items-center gap-2',
  history: 'py-2 border-t border-[var(--border-1)] [&_dl>div]:flex [&_dl>div]:flex-wrap [&_dl>div]:gap-2 [&_dt]:text-[var(--text-2)]',
};

type Scope = { id: string; kind: string; value: string; label: string; enabled: boolean; revision: number };
type Decision = { id: string; scopeId: string; revision: number; outcome: string; criteria: string; evidence: string;
  reason: string; validFrom: string; validUntil: string | null; reviewDueAt: string | null; actorName: string };
export type QualificationWorkspace = { categories?: string[]; scopes: Scope[]; decisions: Decision[]; checks: {
  id: string; action: string; createdAt: string; subjectId: string; evidenceJson: { result: string }[];
}[] };

const copy = {
  title: ['Supplier qualification','Допуск поставщика','אישור ספק'], empty: ['No purchasing scope configured.','Область закупок ещё не задана.','טרם הוגדר תחום רכש.'],
  scope: ['Purchasing scope','Область закупок','תחום רכש'], all: ['All purchases','Все закупки','כל הרכש'],
  category: ['Catalog category','Категория каталога','קטגוריה בקטלוג'], product: ['Catalog product','Товар каталога','מוצר קטלוגי'],
  settings: ['Manage purchasing scope','Настроить область закупок','הגדרת תחום רכש'], active: ['Enforced','Контроль включён','האכיפה פעילה'],
  inactive: ['Inactive','Контроль выключен','האכיפה כבויה'], enable: ['Enforce for every supplier in this scope','Включить контроль для всех поставщиков этой области','הפעלת האכיפה לכל הספקים בתחום'],
  search: ['Search for a product','Найти товар','חיפוש מוצר'], reason: ['Reason','Основание','נימוק'],
  decision: ['Record evaluation','Записать оценку','תיעוד הערכה'], approved: ['Approved','Допущен','מאושר'],
  blocked: ['Blocked','Заблокирован','חסום'], exception: ['Temporary exception','Временное исключение','חריג זמני'],
  outcome: ['Decision','Решение','החלטה'], criteria: ['Evaluation criteria','Критерии оценки','קריטריונים להערכה'],
  evidence: ['Evidence (delivery or claim reference)','Подтверждение (номер поставки или претензии)','אסמכתה (משלוח או תלונה)'],
  until: ['Expires at','Действует до','תוקף עד'], review: ['Next review','Следующая оценка','הערכה הבאה'],
  dates: ['An approval needs a review or expiry date. An exception needs an expiry date.','Для допуска укажите дату пересмотра или окончания. Для исключения укажите дату окончания.','לאישור נדרש מועד הערכה או תום תוקף. לחריג נדרש מועד תום תוקף.'],
  from: ['Effective from','Действует с','בתוקף מ־'], unknown: ['Not evaluated','Оценки ещё нет','טרם הוערך'],
  expired: ['Expired','Срок истёк','פג תוקף'], history: ['Evaluation history','История оценок','היסטוריית הערכות'],
  checks: ['Recent purchasing checks','Последние проверки при закупке','בדיקות רכש אחרונות'],
  save: ['Save','Сохранить','שמירה'], saved: ['Saved','Сохранено','נשמר'], failed: ['Could not save','Не удалось сохранить','השמירה נכשלה'],
  initial: ['Initial evaluation','Первичная оценка','הערכה ראשונית'], repeat: ['Re-evaluation','Повторная оценка','הערכה חוזרת'],
  pending: ['Saving…','Сохранение…','השמירה מתבצעת…'], overdue: ['Review due','Пора пересмотреть','הגיע מועד ההערכה'],
  award: ['Award','Выбор предложения','בחירת הצעה'], create_from_award: ['Order creation','Создание заказа','יצירת הזמנה'],
  send: ['Order sent','Отправка заказа','שליחת הזמנה'], confirm: ['Confirmation','Подтверждение','אישור'],
  supplier_unverified: ['Supplier unidentified','Поставщик не установлен','הספק לא זוהה'],
  product_unverified: ['Product unidentified','Товар не установлен','המוצר לא זוהה'],
  record_external_issue: ['External order recorded','Зарегистрирован внешний заказ','תיעוד הזמנה חיצונית'],
  identify_external_line: ['External item identified','Товар внешнего заказа установлен','זיהוי מוצר בהזמנה חיצונית'],
  substitution: ['Substitution','Замена товара','החלפת פריט'],
} as const;

export function SupplierQualification({companyId, data, locale, canAssess, canSetScope}: {
  companyId: string; data: QualificationWorkspace; locale: string; canAssess: boolean; canSetScope: boolean;
}) {
  const router = useRouter();
  const language = locale === 'ru' ? 1 : locale === 'he' ? 2 : 0;
  const t = (key: keyof typeof copy) => copy[key][language];
  const display = (key: string) => key === 'not_evaluated' ? t('unknown') : copy[key as keyof typeof copy]?.[language] ?? key;
  const stamp = (value: string) => new Date(value).toLocaleString(locale, {
    dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC',
  }) + ' UTC';
  const scopeName = (s?: Scope) => !s ? '—' : s.kind === 'all' ? t('all') : s.label;
  const [kind, setKind] = useState('all');
  const [product, setProduct] = useState('');
  const [category, setCategory] = useState('');
  const [chosenScope, setScopeId] = useState('');
  const scopeId = chosenScope || data.scopes[0]?.id || '';
  const scopeValue = kind === 'all' ? '' : kind === 'product' ? product : category.trim().toLowerCase();
  const categoryOptions = new Map<string, string>();
  for (const scope of data.scopes) if (scope.kind === 'category') categoryOptions.set(scope.value, scope.label);
  for (const name of data.categories ?? []) categoryOptions.set(name.trim().toLowerCase(), name);
  const expectedScope = data.scopes.find((s) => s.kind === kind && s.value === scopeValue);
  const [outcome, setOutcome] = useState('approved');
  const [pending, setPending] = useState(false), [feedback, setFeedback] = useState(''), [failed, setFailed] = useState(false);
  const endpoint = '/procurement/supplier-qualifications/';
  const now = new Date();
  async function save(event: FormEvent<HTMLFormElement>, isScope: boolean) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget, fields = new FormData(form);
    const value = (key: string) => String(fields.get(key) ?? '').trim();
    const date = (key: string) => value(key) ? new Date(value(key)).toISOString() : null;
    const expectedDecision = data.decisions.find((d) => d.scopeId === scopeId);
    if (!isScope && outcome === 'approved' && !value('validUntil') && !value('reviewDueAt')) {
      setFailed(true); setFeedback(t('dates')); return;
    }
    const payload = isScope ? { kind, value: scopeValue, enabled: fields.has('enabled'),
      reason: value('reason'), expectedRevision: expectedScope?.revision ?? 0 } : {
      scopeId, outcome, expectedRevision: expectedDecision?.revision ?? 0,
      criteria: value('criteria'), evidence: value('evidence'), reason: value('reason'),
      validFrom: date('validFrom'), validUntil: date('validUntil'), reviewDueAt: date('reviewDueAt'),
    };
    setPending(true); setFeedback(''); setFailed(false);
    try {
      await apiFetch(endpoint + (isScope ? 'scopes' : companyId + '/decisions'), { method: 'POST', body: JSON.stringify(payload) });
      setFeedback(t('saved')); router.refresh(); form.reset();
    } catch (err) {
      setFailed(true); setFeedback(err instanceof Error ? err.message : t('failed'));
    } finally { setPending(false); }
  }
  return <section className={'card-surface ' + styles.panel} aria-labelledby="supplier-qualification">
    <h2 id="supplier-qualification">{t('title')}</h2>
    {!data.scopes.length && <p>{t('empty')}</p>}
    {data.scopes.map((scope) => {
      const decision = data.decisions.find((d) => d.scopeId === scope.id && new Date(d.validFrom) <= now);
      const expired = decision?.validUntil && new Date(decision.validUntil) <= now;
      return <div key={scope.id} className={styles.row}><strong>{scopeName(scope)}</strong>
        <span>{scope.enabled ? t('active') : t('inactive')}</span>
        <span>{expired ? t('expired') : decision ? display(decision.outcome) : t('unknown')}</span>
        {decision?.reviewDueAt && <span>{new Date(decision.reviewDueAt) <= now ? t('overdue') : t('review')} · {stamp(decision.reviewDueAt)}</span>}
      </div>;
    })}
    {canAssess && data.scopes.length > 0 && <details><summary>{t('decision')}</summary>
      <form className={styles.form} onSubmit={(e) => save(e, false)}>
        <label>{t('scope')}<select value={scopeId} onChange={(e) => setScopeId(e.target.value)}>
          {data.scopes.map((s) => <option key={s.id} value={s.id}>{scopeName(s)}</option>)}</select></label>
        <label>{t('outcome')}<select value={outcome} onChange={(e) => setOutcome(e.target.value)}>
          {(['approved','blocked','exception'] as const).map((key) => <option key={key} value={key}>{t(key)}</option>)}</select></label>
        {(['criteria','evidence','reason'] as const).map((key) => <label key={key}>{t(key)}<textarea name={key} required maxLength={1600}/></label>)}
        <label>{t('from')}<input type="datetime-local" name="validFrom"/></label>
        <label>{t('until')}<input type="datetime-local" name="validUntil" required={outcome === 'exception'}/></label>
        <label>{t('review')}<input type="datetime-local" name="reviewDueAt"/></label>
        <small>{t('dates')}</small><Button type="submit" disabled={pending}>{pending ? t('pending') : t('save')}</Button>
      </form></details>}
    {canSetScope && <details><summary>{t('settings')}</summary>
      <form className={styles.form} onSubmit={(e) => save(e, true)}>
        <label>{t('scope')}<select value={kind} onChange={(e) => setKind(e.target.value)}>
          {(['all','category','product'] as const).map((key) => <option key={key} value={key}>{t(key)}</option>)}</select></label>
        {kind === 'category' && <label>{t('category')}<AutocompleteSelect value={category} onChange={setCategory} required placeholder={t('category')}
          options={Array.from(categoryOptions, ([value, label]) => ({ value, label }))} /></label>}
        {kind === 'product' && <div><label htmlFor="qualification-product">{t('product')}</label>
          <AutocompleteSelect inputId="qualification-product" value={product} onChange={setProduct} required
            endpoint="/api/proxy/products?limit=50" mapResponse={productOptionsResponse} placeholder={t('search')}/></div>}
        <label className={styles.checkbox}><input key={(expectedScope?.id ?? 'new') + '-' + (expectedScope?.revision ?? 0)}
          type="checkbox" name="enabled" defaultChecked={expectedScope?.enabled ?? false}/>{t('enable')}</label>
        <label>{t('reason')}<textarea required maxLength={1600} name="reason"/></label>
        <Button type="submit" disabled={pending}>{pending ? t('pending') : t('save')}</Button>
      </form></details>}
    {feedback && <p role={failed ? 'alert' : 'status'}>{feedback}</p>}
    {data.decisions.length > 0 && <details><summary>{t('history')}</summary>
      {data.decisions.map((d) => <article key={d.id} className={styles.history}>
        <strong>{scopeName(data.scopes.find((s) => s.id === d.scopeId))} · {display(d.outcome)}</strong>
        <p>{d.revision === 1 ? t('initial') : t('repeat')} · {d.actorName} · {stamp(d.validFrom)}{d.validUntil && ' — ' + stamp(d.validUntil)}</p>
        <dl>{(['criteria','evidence','reason'] as const).map((k) => <div key={k}><dt>{t(k)}</dt><dd>{d[k]}</dd></div>)}</dl>
      </article>)}</details>}
    {data.checks.length > 0 && <details><summary>{t('checks')}</summary>
      {data.checks.map((c) => <div className={styles.row} key={c.id}><span>{stamp(c.createdAt)}</span>
        <strong>{display(c.action)}</strong><span>{[...new Set(c.evidenceJson.map((e) => display(e.result)))].join(', ')}</span>
        <code>{c.subjectId}</code></div>)}</details>}
  </section>;
}
