'use client';

import { useLocale } from '@/components/providers';
import type { ColumnMapping, SupplierPriceSchedule } from '@/lib/domain';

type Mapping = NonNullable<ColumnMapping['priceTiers']>;
const text = {
  en: { layout: 'Supplier price format', scalar: 'Single price', rows: 'One row per tier and SKU', columns: 'Quantity and price column pairs', mode: 'Pricing method', select: 'Choose a method', all_units: 'Reached price on all units', graduated: 'Price per band of units', quantity: 'Quantity column', price: 'Price column', add: 'Add column pair', remove: 'Remove pair' },
  ru: { layout: 'Формат прайса поставщика', scalar: 'Одна цена', rows: 'По строке на ступень одного артикула', columns: 'Пары столбцов количества и цены', mode: 'Способ применения цены', select: 'Выберите способ', all_units: 'Достигнутая цена на все единицы', graduated: 'Цена каждой ступени на свою часть', quantity: 'Столбец количества', price: 'Столбец цены', add: 'Добавить пару столбцов', remove: 'Убрать пару' },
  he: { layout: 'מבנה מחירון הספק', scalar: 'מחיר יחיד', rows: 'שורה לכל מדרגה של מק״ט', columns: 'זוגות עמודות של כמות ומחיר', mode: 'שיטת תמחור', select: 'בחירת שיטה', all_units: 'מחיר המדרגה לכל היחידות', graduated: 'מחיר לכל טווח יחידות', quantity: 'עמודת כמות', price: 'עמודת מחיר', add: 'הוספת זוג עמודות', remove: 'הסרת זוג' },
} as const;

export function validTierMapping(spec?: Mapping) {
  if (!spec) return true;
  const columns = spec.columns.flatMap(pair => [pair.quantity, pair.price].map(col => col.trim().toUpperCase()));
  return !!spec.mode && columns.length > 0 && columns.every(col => /^[A-Z]{1,3}$/.test(col) && (col.length < 3 || col <= 'XFD')) &&
    new Set(columns).size === columns.length;
}

export function PriceTierMapping({ value, onChange }: { value?: Mapping; onChange: (next?: Mapping) => void }) {
  const { locale } = useLocale();
  const copy = text[locale];
  const input = 'rounded-input border border-border-2 bg-surface px-2 py-1';
  const empty = { quantity: '', price: '' };
  return <fieldset className="space-y-2 text-sm">
    <label className="flex flex-wrap items-center gap-2">{copy.layout}
      <select className={input} value={value?.layout ?? 'scalar'} onChange={event => {
        const layout = event.target.value;
        onChange(layout === 'columns' || layout === 'rows' ? { layout, mode: value?.mode ?? '', columns: [value?.columns[0] ?? empty] } : undefined);
      }}>
        {(['scalar', 'rows', 'columns'] as const).map(kind => <option key={kind} value={kind}>{copy[kind]}</option>)}
      </select>
    </label>
    {value && <>
      <label className="flex flex-wrap items-center gap-2">{copy.mode}
        <select className={input} value={value.mode} onChange={event => onChange({ ...value, mode: event.target.value as Mapping['mode'] })}>
          <option value="">{copy.select}</option>
          {(['all_units', 'graduated'] as const).map(mode => <option key={mode} value={mode}>{copy[mode]}</option>)}
        </select>
      </label>
      {value.columns.map((pair, index) => <div className="flex flex-wrap items-center gap-2" key={index}>
        {(['quantity', 'price'] as const).map(key => <label key={key} className="flex items-center gap-1">{copy[key]}
          <input className={input} dir="ltr" size={3} maxLength={3} placeholder={key === 'price' ? 'D' : 'C'} value={pair[key]}
            onChange={event => onChange({ ...value, columns: value.columns.map((cols, i) =>
              i === index ? { ...cols, [key]: event.target.value.trim().toUpperCase() } : cols) })}/>
        </label>)}
        {value.columns.length > 1 && <button type="button" className="text-accent underline" onClick={() => onChange({ ...value, columns: value.columns.filter((_, i) => i !== index) })}>{copy.remove}</button>}
      </div>)}
      {value.layout === 'columns' && value.columns.length < 100 && <button type="button" className="text-accent underline" onClick={() => onChange({ ...value, columns: [...value.columns, empty] })}>{copy.add}</button>}
    </>}
  </fieldset>;
}

export function PriceTierMappingSummary({ value }: { value: Mapping }) {
  const { locale } = useLocale();
  const copy = text[locale];
  return <div>
    <p>{copy[value.layout]} · {value.mode ? copy[value.mode] : copy.select}</p>
    <ul>{value.columns.map((pair, index) => <li key={index}>
      {copy.quantity} <bdi>{pair.quantity}</bdi> · {copy.price} <bdi>{pair.price}</bdi>
    </li>)}</ul>
  </div>;
}

export function PriceTierReadout({ schedule, currency }: { schedule: SupplierPriceSchedule; currency: string }) {
  const { locale } = useLocale();
  return <div className="text-sm"><p>{text[locale][schedule.mode]}</p>
    <ul>{schedule.tiers.map(tier => <li key={tier.fromQuantity}><bdi>{tier.fromQuantity}+</bdi> · <bdi>{tier.unitPrice} {currency}</bdi></li>)}</ul>
  </div>;
}
