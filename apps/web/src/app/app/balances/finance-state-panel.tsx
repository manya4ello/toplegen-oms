'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale } from '@/components/providers';
import type { LiquidityPicture, VatRecoveryPicture } from '@/lib/domain';
import { proxyPost, ProxyError } from '@/lib/proxy-api';

const VAT_NEXT = {
  calculated: 'claimable',
  claimable: 'submitted',
  submitted: 'confirmed',
  confirmed: 'expected',
  expected: 'received',
} as const;

export const FINANCE_STATE_COPY = {
  ru: {
    heading: 'Ликвидность и возмещаемый НДС',
    subtitle: 'Источник, валюта и свежесть показаны явно. Недоступное значение не считается нулём.',
    liquidity: 'Ликвидность', total: 'Итого в базовой валюте', noAccounts: 'Снимков счетов пока нет.', loadFailed: 'Не удалось загрузить финансовые данные. Обновите страницу или проверьте подключение.',
    stale: 'устарело', fresh: 'актуально', source: 'Источник', captured: 'Снято', unavailable: 'Недоступно',
    accountName: 'Название счёта', accountKey: 'Код счёта', bank: 'Банк', cash: 'Касса',
    currency: 'Валюта', amount: 'Остаток', sourceKey: 'Ключ снимка источника', sourceName: 'Источник данных',
    unavailableReason: 'Почему данные недоступны', saveSnapshot: 'Записать снимок', saving: 'Сохранение…',
    vat: 'Возмещаемый НДС', noVat: 'Записей по НДС пока нет.', addVat: 'Добавить документ в контроль НДС',
    chooseDocument: 'Выберите документ', add: 'Добавить', advance: 'Перевести в статус', revision: 'ревизия',
    states: { available: 'доступно', partial: 'частично', unavailable: 'недоступно' },
    vatStates: { calculated: 'рассчитано', claimable: 'к возмещению', submitted: 'подано', confirmed: 'подтверждено', expected: 'ожидается', received: 'получено', unavailable: 'недоступно' },
  },
  en: {
    heading: 'Liquidity and VAT recovery',
    subtitle: 'Source, currency and freshness stay explicit. Unavailable values are never treated as zero.',
    liquidity: 'Liquidity', total: 'Base-currency total', noAccounts: 'No account snapshots yet.', loadFailed: 'Finance data could not be loaded. Refresh the page or check the connection.',
    stale: 'stale', fresh: 'fresh', source: 'Source', captured: 'Captured', unavailable: 'Unavailable',
    accountName: 'Account name', accountKey: 'Account key', bank: 'Bank', cash: 'Cash',
    currency: 'Currency', amount: 'Balance', sourceKey: 'Source snapshot key', sourceName: 'Data source',
    unavailableReason: 'Why the value is unavailable', saveSnapshot: 'Record snapshot', saving: 'Saving…',
    vat: 'VAT recovery', noVat: 'No VAT recovery records yet.', addVat: 'Add a source document to VAT control',
    chooseDocument: 'Choose a document', add: 'Add', advance: 'Advance to', revision: 'revision',
    states: { available: 'available', partial: 'partial', unavailable: 'unavailable' },
    vatStates: { calculated: 'calculated', claimable: 'claimable', submitted: 'submitted', confirmed: 'confirmed', expected: 'expected', received: 'received', unavailable: 'unavailable' },
  },
  he: {
    heading: 'נזילות והחזר מע״מ',
    subtitle: 'מקור, מטבע ועדכניות מוצגים במפורש. ערך לא זמין אינו נחשב לאפס.',
    liquidity: 'נזילות', total: 'סך הכול במטבע בסיס', noAccounts: 'עדיין אין תמונות מצב לחשבונות.', loadFailed: 'לא ניתן לטעון את הנתונים הכספיים. יש לרענן את הדף או לבדוק את החיבור.',
    stale: 'מיושן', fresh: 'עדכני', source: 'מקור', captured: 'נקלט', unavailable: 'לא זמין',
    accountName: 'שם חשבון', accountKey: 'מפתח חשבון', bank: 'בנק', cash: 'מזומן',
    currency: 'מטבע', amount: 'יתרה', sourceKey: 'מפתח תמונת מקור', sourceName: 'מקור נתונים',
    unavailableReason: 'מדוע הערך אינו זמין', saveSnapshot: 'שמירת תמונת מצב', saving: 'שומר…',
    vat: 'החזר מע״מ', noVat: 'עדיין אין רשומות החזר מע״מ.', addVat: 'הוספת מסמך מקור לבקרת מע״מ',
    chooseDocument: 'בחירת מסמך', add: 'הוספה', advance: 'העברה אל', revision: 'גרסה',
    states: { available: 'זמין', partial: 'חלקי', unavailable: 'לא זמין' },
    vatStates: { calculated: 'מחושב', claimable: 'ניתן לתביעה', submitted: 'הוגש', confirmed: 'אושר', expected: 'צפוי', received: 'התקבל', unavailable: 'לא זמין' },
  },
};

function sumFixedMoney(values: string[]): string | null {
  let totalCents = 0n;
  for (const value of values) {
    const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(value);
    if (!match) return null;
    const fraction = (match[3] ?? '').padEnd(2, '0');
    const cents = BigInt(match[2]!) * 100n + BigInt(fraction || '0');
    totalCents += match[1] === '-' ? -cents : cents;
  }
  const sign = totalCents < 0n ? '-' : '';
  const absolute = totalCents < 0n ? -totalCents : totalCents;
  return `${sign}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
}

export function FinanceStatePanel({
  liquidity,
  vat,
  liquidityLoadFailed = false,
  vatLoadFailed = false,
}: {
  liquidity: LiquidityPicture;
  vat: VatRecoveryPicture;
  liquidityLoadFailed?: boolean;
  vatLoadFailed?: boolean;
}) {
  const { locale } = useLocale();
  const copy = FINANCE_STATE_COPY[locale];
  const router = useRouter();
  const operationKeys = useRef(new Map<string, string>());
  const [accountName, setAccountName] = useState('');
  const [accountKey, setAccountKey] = useState('');
  const [accountType, setAccountType] = useState<'bank' | 'cash'>('bank');
  const [currencyCode, setCurrencyCode] = useState('ILS');
  const [balanceAmount, setBalanceAmount] = useState('');
  const [status, setStatus] = useState<'available' | 'unavailable'>('available');
  const [source, setSource] = useState('manual');
  const [sourceSnapshotKey, setSourceSnapshotKey] = useState('');
  const [unavailableReason, setUnavailableReason] = useState('');
  const [vatSourceId, setVatSourceId] = useState('');
  const [liquidityAccounts, setLiquidityAccounts] = useState(liquidity.accounts);
  const [vatItems, setVatItems] = useState(vat.items);
  const [vatAvailableSources, setVatAvailableSources] = useState(
    vat.availableSources,
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function post(path: string, body: Record<string, unknown>, idempotent = false) {
    setPending(true);
    setError(null);
    const fingerprint = `${path}:${JSON.stringify(body)}`;
    const operationKey = idempotent
      ? operationKeys.current.get(fingerprint) ?? crypto.randomUUID()
      : undefined;
    if (operationKey) operationKeys.current.set(fingerprint, operationKey);
    try {
      const result = await proxyPost<{ ok: boolean; data?: unknown }>(path, body, {
        idempotencyKey: operationKey,
      });
      if (operationKey) operationKeys.current.delete(fingerprint);
      if (path === '/api/vat-rules/recoveries' && result.data) {
        const recovery = result.data as VatRecoveryPicture['items'][number];
        setVatItems((items) => [
          recovery,
          ...items.filter((item) => item.id !== recovery.id),
        ]);
        setVatAvailableSources((sources) =>
          sources.filter((item) => item.id !== recovery.sourceFiscalDocumentId),
        );
        setVatSourceId('');
      }
      if (path === '/api/balances/liquidity/snapshots' && result.data) {
        const snapshot = result.data as LiquidityPicture['accounts'][number];
        setLiquidityAccounts((accounts) => [
          snapshot,
          ...accounts.filter((item) => item.accountKey !== snapshot.accountKey),
        ]);
      }
      router.refresh();
    } catch (caught) {
      setError(caught instanceof ProxyError ? caught.message : 'Request failed');
    } finally {
      setPending(false);
    }
  }

  const capturedAt = new Date().toISOString();
  const totalBaseAmount =
    liquidityAccounts.length > 0 &&
    liquidityAccounts.every(
      (account) => account.status === 'available' && account.baseAmount !== null,
    )
      ? sumFixedMoney(
          liquidityAccounts.map((account) => account.baseAmount!),
        )
      : null;
  const liquidityState: LiquidityPicture['state'] =
    liquidityAccounts.length === 0
      ? 'unavailable'
      : totalBaseAmount === null
        ? 'partial'
        : 'available';

  return (
    <section className="rounded-card border border-border-1 bg-surface p-6 text-text-1 shadow-flat">
      <div className="max-w-3xl">
        <h2 className="text-2xl font-semibold">{copy.heading}</h2>
        <p className="mt-2 text-sm leading-6 text-text-2">{copy.subtitle}</p>
      </div>

      <div className="mt-6 grid gap-6 xl:grid-cols-2">
        <article className="rounded-card border border-border-1 bg-surface-2 p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="font-semibold">{copy.liquidity}</h3>
              <p className="mt-1 text-xs text-text-3">
                {copy.total}: {totalBaseAmount ?? copy.unavailable}{' '}
                {totalBaseAmount ? liquidity.baseCurrencyCode : ''}
              </p>
            </div>
            <span className="rounded-input border border-border-2 bg-surface px-3 py-1 text-xs font-medium text-text-2">
              {copy.states[liquidityState]}
            </span>
          </div>
          <div className="mt-4 grid gap-2">
            {liquidityLoadFailed ? (
              <p role="alert" className="text-sm text-tone-critical-fg">{copy.loadFailed}</p>
            ) : liquidityAccounts.length === 0 ? (
              <p className="text-sm text-text-3">{copy.noAccounts}</p>
            ) : liquidityAccounts.map((account) => (
              <div key={account.id} className="rounded-card border border-border-1 bg-surface p-3 text-sm">
                <div className="flex flex-wrap justify-between gap-2">
                  <p className="font-medium">{account.accountName}</p>
                  <p className="tnum">
                    {account.balanceAmount ?? copy.unavailable} {account.currencyCode}
                    {' · '}{account.baseAmount ?? '—'} {account.baseCurrencyCode}
                  </p>
                </div>
                <p className="mt-1 text-xs text-text-3">
                  {copy.source}: {account.source} · {copy.captured}:{' '}
                  {new Date(account.capturedAt).toLocaleString(locale)} ·{' '}
                  {account.freshness.stale ? copy.stale : copy.fresh}
                </p>
                {account.unavailableReason ? (
                  <p className="mt-1 text-xs text-tone-attention-fg">{account.unavailableReason}</p>
                ) : null}
              </div>
            ))}
          </div>
          <div className="mt-4 grid gap-2 sm:grid-cols-2">
            <input value={accountName} onChange={(event) => setAccountName(event.target.value)} placeholder={copy.accountName} className="rounded-input border border-border-2 bg-surface px-3 py-2 text-sm" />
            <input value={accountKey} onChange={(event) => setAccountKey(event.target.value)} placeholder={copy.accountKey} className="rounded-input border border-border-2 bg-surface px-3 py-2 text-sm" />
            <select value={accountType} onChange={(event) => setAccountType(event.target.value as 'bank' | 'cash')} className="rounded-input border border-border-2 bg-surface px-3 py-2 text-sm">
              <option value="bank">{copy.bank}</option><option value="cash">{copy.cash}</option>
            </select>
            <input value={currencyCode} onChange={(event) => setCurrencyCode(event.target.value.toUpperCase())} placeholder={copy.currency} maxLength={3} className="rounded-input border border-border-2 bg-surface px-3 py-2 text-sm" />
            <select value={status} onChange={(event) => setStatus(event.target.value as 'available' | 'unavailable')} className="rounded-input border border-border-2 bg-surface px-3 py-2 text-sm">
              <option value="available">{copy.states.available}</option><option value="unavailable">{copy.states.unavailable}</option>
            </select>
            <input value={balanceAmount} onChange={(event) => setBalanceAmount(event.target.value)} placeholder={copy.amount} disabled={status === 'unavailable'} className="rounded-input border border-border-2 bg-surface px-3 py-2 text-sm disabled:opacity-50" />
            <input value={source} onChange={(event) => setSource(event.target.value)} placeholder={copy.sourceName} className="rounded-input border border-border-2 bg-surface px-3 py-2 text-sm" />
            <input value={sourceSnapshotKey} onChange={(event) => setSourceSnapshotKey(event.target.value)} placeholder={copy.sourceKey} className="rounded-input border border-border-2 bg-surface px-3 py-2 text-sm" />
            {status === 'unavailable' ? (
              <input value={unavailableReason} onChange={(event) => setUnavailableReason(event.target.value)} placeholder={copy.unavailableReason} className="rounded-input border border-border-2 bg-surface px-3 py-2 text-sm sm:col-span-2" />
            ) : null}
          </div>
          <button
            type="button"
            disabled={pending || !accountName.trim() || !accountKey.trim() || !sourceSnapshotKey.trim() || !source.trim() || (status === 'available' ? !balanceAmount.trim() : !unavailableReason.trim())}
            onClick={() => post('/api/balances/liquidity/snapshots', {
              sourceSnapshotKey, accountKey, accountName, accountType, currencyCode, status,
              balanceAmount: status === 'available' ? balanceAmount : undefined,
              source, capturedAt, sourceFreshAt: capturedAt,
              unavailableReason: status === 'unavailable' ? unavailableReason : undefined,
            }, true)}
            className="mt-3 rounded-input border border-accent bg-accent px-4 py-2 text-sm font-medium text-text-inverse disabled:cursor-not-allowed disabled:opacity-50"
          >
            {pending ? copy.saving : copy.saveSnapshot}
          </button>
        </article>

        <article className="rounded-card border border-border-1 bg-surface-2 p-5">
          <h3 className="font-semibold">{copy.vat}</h3>
          <div className="mt-4 grid gap-2">
            {vatLoadFailed ? (
              <p role="alert" className="text-sm text-tone-critical-fg">{copy.loadFailed}</p>
            ) : vatItems.length === 0 ? (
              <p className="text-sm text-text-3">{copy.noVat}</p>
            ) : vatItems.map((item) => {
              const next = VAT_NEXT[item.status as keyof typeof VAT_NEXT];
              return (
                <div key={item.id} className="rounded-card border border-border-1 bg-surface p-3 text-sm">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="font-medium">{item.sourceFiscalDocumentNo}</p>
                      <p className="mt-1 text-xs text-text-3">
                        {item.vatAmount ?? copy.unavailable} {item.currencyCode} · {item.source} · {copy.revision} {item.revision}
                      </p>
                      <p className="mt-1 text-xs text-text-3">
                        {new Date(item.freshness.at).toLocaleString(locale)} · {item.freshness.stale ? copy.stale : copy.fresh}
                      </p>
                      {item.unavailableReason ? <p className="mt-1 text-xs text-tone-attention-fg">{item.unavailableReason}</p> : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-input border border-border-2 px-3 py-1 text-xs font-medium">{copy.vatStates[item.status]}</span>
                      {next ? (
                        <button
                          type="button"
                          disabled={pending}
                          onClick={() => post('/api/vat-rules/recoveries', {
                            sourceFiscalDocumentId: item.sourceFiscalDocumentId,
                            sourcePurchaseOrderId: item.sourcePurchaseOrderId ?? undefined,
                            status: next,
                            expectedRevision: item.revision,
                            sourceFreshAt: item.sourceFreshAt ?? undefined,
                          })}
                          className="rounded-input border border-accent bg-accent px-3 py-2 text-xs font-medium text-text-inverse disabled:opacity-50"
                        >
                          {copy.advance} {copy.vatStates[next]}
                        </button>
                      ) : null}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          {vatAvailableSources.length > 0 ? (
            <div className="mt-4 rounded-card border border-border-1 bg-surface p-4">
              <p className="text-sm font-medium">{copy.addVat}</p>
              <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                <select value={vatSourceId} onChange={(event) => setVatSourceId(event.target.value)} className="min-w-0 flex-1 rounded-input border border-border-2 bg-surface px-3 py-2 text-sm">
                  <option value="">{copy.chooseDocument}</option>
                  {vatAvailableSources.map((sourceDocument) => (
                    <option key={sourceDocument.id} value={sourceDocument.id}>
                      {sourceDocument.docNo} · {sourceDocument.companyName ?? '—'} · {sourceDocument.vatAmount} {sourceDocument.currencyCode}
                    </option>
                  ))}
                </select>
                <button type="button" disabled={pending || !vatSourceId} onClick={() => post('/api/vat-rules/recoveries', { sourceFiscalDocumentId: vatSourceId, status: 'claimable', sourceFreshAt: capturedAt })} className="rounded-input border border-accent bg-accent px-4 py-2 text-sm font-medium text-text-inverse disabled:opacity-50">
                  {copy.add}
                </button>
              </div>
            </div>
          ) : null}
        </article>
      </div>
      {error ? <p role="alert" className="mt-4 text-sm text-tone-critical-fg">{error}</p> : null}
    </section>
  );
}
