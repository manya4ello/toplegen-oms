'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { DirectTradeRecordItem } from '@/lib/domain';
import type { Locale } from '@/lib/i18n';

export const contractCopy = {
  en: { partyHint: 'Link the contract party to its CRM company first. On a Historical trade, use the financial correction form to select the company.', contract: 'Contract', none: 'Choose a contract', shipments: 'Shipments', trades: 'Direct trades', save: 'Link to trade',
    empty: 'No linked records', noOptions: 'No eligible contracts', more: 'Load more', loading: 'Loading…', error: 'Could not load records.', retry: 'Retry',
    stale: 'The trade or contract changed. Reload and review the link.', failed: 'Could not save the link.', sales: 'Sales', purchase: 'Purchase' },
  ru: { partyHint: 'Сначала укажите CRM-компанию стороны договора. В исторической сделке её можно выбрать в форме исправления финансовых данных.', contract: 'Договор', none: 'Выберите договор', shipments: 'Отгрузки', trades: 'Прямые сделки', save: 'Привязать к сделке',
    empty: 'Связанных записей нет', noOptions: 'Подходящих договоров нет', more: 'Загрузить ещё', loading: 'Загрузка…', error: 'Не удалось загрузить записи.', retry: 'Повторить',
    stale: 'Сделка или договор изменились. Обновите страницу и проверьте связь.', failed: 'Не удалось сохранить связь.', sales: 'Продажа', purchase: 'Закупка' },
  he: { partyHint: 'יש לקשר תחילה את הצד לחוזה לחברה ב־CRM. בעסקה היסטורית ניתן לבחור את החברה בטופס תיקון הנתונים הכספיים.', contract: 'חוזה', none: 'בחרו חוזה', shipments: 'משלוחים', trades: 'עסקאות ישירות', save: 'קישור לעסקה',
    empty: 'אין רשומות מקושרות', noOptions: 'אין חוזים מתאימים', more: 'טעינת רשומות נוספות', loading: 'בטעינה…', error: 'טעינת הרשומות נכשלה.', retry: 'ניסיון חוזר',
    stale: 'העסקה או החוזה השתנו. יש לרענן ולבדוק את הקישור.', failed: 'שמירת הקישור נכשלה.', sales: 'מכירה', purchase: 'רכש' },
};
type Contract = NonNullable<DirectTradeRecordItem['contract']>;
type Shipment = NonNullable<DirectTradeRecordItem['contractShipments']>[number];
export type ContractChoice = { contractId: string; shipmentIds: string[] };
export const emptyContractChoice: ContractChoice = { contractId: '', shipmentIds: [] };

function useOptions<T>(path: string) {
  const [state, setState] = useState({ path: '', items: [] as T[], failed: false });
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!path) return;
    const abort = new AbortController();
    setState({ path: '', items: [], failed: false });
    async function load() {
      const items: T[] = [];
      let offset: number | null = 0;
      do {
        const response = await fetch('/api/proxy/trade-contracts/' + path + (path.includes('?') ? '&' : '?') + 'limit=200&offset=' + offset,
          { cache: 'no-store', signal: abort.signal });
        if (!response.ok) throw new Error();
        const page: { items: T[]; nextOffset: number | null } = await response.json();
        items.push(...page.items);
        offset = page.nextOffset;
      } while (offset != null);
      if (!abort.signal.aborted) setState({ path, items, failed: false });
    }
    void load().catch(() => { if (!abort.signal.aborted) setState({ path, items: [], failed: true }); });
    return () => abort.abort();
  }, [path, attempt]);
  return { items: state.path === path ? state.items : [], loading: Boolean(path && state.path !== path),
    failed: state.path === path && state.failed, retry: () => retry(value => value + 1) };
}

export function TradeContractFields({ locale, supplierId, customerId, canReadShipments, value, onChange, linked, linkedShipments = [] }: {
  locale: Locale; supplierId?: string | null; customerId?: string | null; canReadShipments: boolean;
  value: ContractChoice; onChange: (choice: ContractChoice) => void; linked?: Contract | null; linkedShipments?: Shipment[];
}) {
  const c = contractCopy[locale];
  const query = new URLSearchParams();
  if (supplierId) query.set('supplierCompanyId', supplierId);
  if (customerId) query.set('customerCompanyId', customerId);
  const hasParty = Boolean(supplierId || customerId);
  const contracts = useOptions<Contract>(!linked && hasParty ? 'eligible?' + query : '');
  const shipments = useOptions<Shipment>(canReadShipments && value.contractId ? value.contractId + '/eligible-shipments' : '');
  const available = shipments.items.filter(s => !linkedShipments.some(current => current.id === s.id));
  if (!linked && !hasParty) return null;
  const retry = contracts.failed ? contracts.retry : shipments.retry;
  return <div className="space-y-2 text-sm">
    {!linked && <label className="grid gap-1">{c.contract}
      <select className="min-h-10 rounded-input border border-[var(--border-2)] bg-[var(--bg-surface)] px-2"
        value={value.contractId} onChange={event => onChange({ contractId: event.target.value, shipmentIds: [] })}>
        <option value="">{contracts.loading ? c.loading : contracts.items.length ? c.none : c.noOptions}</option>
        {contracts.items.map(row => <option key={row.id} value={row.id}>{row.number} · {row.contractNo} · {row.kind === 'sales' ? c.sales : c.purchase}</option>)}
      </select></label>}
    {shipments.loading && <p role="status">{c.loading}</p>}
    {(contracts.failed || shipments.failed) && <p role="alert">{c.error} <button type="button" onClick={retry} className="underline">{c.retry}</button></p>}
    {available.length > 0 && <fieldset><legend>{c.shipments}</legend>
      <div className="max-h-48 overflow-y-auto">{available.map(row => <label key={row.id} className="flex min-h-9 items-center gap-2">
        <input type="checkbox" checked={value.shipmentIds.includes(row.id)}
          onChange={event => onChange({ ...value, shipmentIds: event.target.checked ? [...value.shipmentIds, row.id] : value.shipmentIds.filter(id => id !== row.id) })} />
        <bdi>{row.shipmentNo}</bdi></label>)}</div></fieldset>}
  </div>;
}

export function TradeContractPanel({ record, locale, canWrite, canReadShipments }: {
  record: DirectTradeRecordItem; locale: Locale; canWrite: boolean; canReadShipments: boolean;
}) {
  const c = contractCopy[locale];
  const router = useRouter();
  const [choice, setChoice] = useState<ContractChoice>({ contractId: record.contract?.id ?? '', shipmentIds: [] });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const writable = canWrite && !['cancelled', 'voided'].includes(record.status) && (!record.contract || (record.contract.status === 'active' && record.contract.acceptsNewLinks !== false));
  if (!record.contract && !writable) return null;
  async function save() {
    setPending(true); setError('');
    try {
      const response = await fetch('/api/proxy/trade-contracts/trades/' + record.id + '/link', { method: 'PATCH',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...choice, expectedUpdatedAt: record.updatedAt }) });
      if (!response.ok) throw new Error(response.status === 409 ? c.stale : c.failed);
      setChoice({ ...choice, shipmentIds: [] });
      router.refresh();
    } catch (e) { setError(e instanceof Error && e.message === c.stale ? c.stale : c.failed); }
    finally { setPending(false); }
  }
  return <section className="space-y-3 rounded-card border border-[var(--border-1)] bg-[var(--bg-surface)] p-5">
    {record.contract && <><h2 className="text-sm font-semibold">{c.contract}</h2>
      <Link className="text-sm underline" href={'/app/contracts/' + record.contract.id}><bdi>{record.contract.number} · {record.contract.contractNo}</bdi></Link></>}
    {!!record.contractShipments?.length && <ul>{record.contractShipments.map(s =>
      <li key={s.id}><Link className="text-sm underline" href={'/app/shipments/' + s.id}><bdi>{s.shipmentNo}</bdi></Link></li>)}</ul>}
    {writable && !record.contract && ((!record.supplierCompanyId && record.supplierCompanyName) || (!record.customerCompanyId && record.customerCompanyName)) &&
      <p className="text-sm text-[var(--text-2)]">{c.partyHint}</p>}
    {writable && <TradeContractFields locale={locale} supplierId={record.supplierCompanyId} customerId={record.customerCompanyId}
      canReadShipments={canReadShipments} value={choice} onChange={setChoice} linked={record.contract} linkedShipments={record.contractShipments} />}
    {writable && choice.contractId && (!record.contract || choice.shipmentIds.length > 0) &&
      <button type="button" className="min-h-10 rounded-input border border-[var(--border-2)] px-3 text-sm" disabled={pending} onClick={save}>{c.save}</button>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
