"use client";

import { useState } from "react";
import Decimal from "decimal.js";
import type { SupplierPriceSchedule, SupplierTierSummaryData } from "@/lib/domain";
import { useLocale } from "@/components/providers";

const labels = {
  en: { mode: "Quantity pricing", single: "Single price", all: "Reached price on all units", graduated: "Price per band of units", from: "From quantity", price: "Unit price", add: "Add tier", remove: "Remove tier", next: "Next tier", total: "Total" },
  ru: { mode: "Цена от количества", single: "Одна цена", all: "Достигнутая цена на все единицы", graduated: "Цена каждой ступени на свою часть", from: "От количества", price: "Цена за единицу", add: "Добавить ступень", remove: "Удалить ступень", next: "Следующая ступень", total: "Сумма" },
  he: { mode: "מחיר לפי כמות", single: "מחיר יחיד", all: "מחיר המדרגה לכל היחידות", graduated: "מחיר מדורג לכל קבוצת יחידות", from: "מכמות", price: "מחיר ליחידה", add: "הוספת מדרגה", remove: "הסרת מדרגה", next: "המדרגה הבאה", total: "סך הכול" },
};

export function SupplierScheduleDetails({ schedule, currency }: { schedule: SupplierPriceSchedule; currency: string }) {
  const { locale } = useLocale();
  const t = labels[locale];
  return <div className="grid gap-1 text-sm">
    <span>{schedule.mode === 'all_units' ? t.all : t.graduated}</span>
    {schedule.tiers.map(tier => <span key={tier.fromQuantity}>{t.from} {tier.fromQuantity} · {tier.unitPrice} {currency}</span>)}
  </div>;
}

export function SupplierPriceScheduleEditor({ value, firstPrice, unconfirmedTiers, onChange }: {
  value?: SupplierPriceSchedule | null;
  firstPrice: string;
  unconfirmedTiers?: SupplierPriceSchedule["tiers"];
  onChange: (schedule: SupplierPriceSchedule | null) => void;
}) {
  const { locale } = useLocale();
  const t = labels[locale];
  const field = "mt-1 block w-full rounded-md border border-border-1 bg-surface px-2 py-1.5 text-text-1";
  return <div className="col-span-full grid gap-2 text-xs text-text-2">
    <label>{t.mode}
      <select className={field} value={value?.mode ?? ""} onChange={event => {
        const mode = event.target.value as SupplierPriceSchedule["mode"] | "";
        onChange(mode ? { mode, tiers: value?.tiers ?? unconfirmedTiers ?? [{ fromQuantity: "1", unitPrice: firstPrice }] } : null);
      }}>
        <option value="">{t.single}</option>
        <option value="all_units">{t.all}</option>
        <option value="graduated">{t.graduated}</option>
      </select>
    </label>
    {!value && unconfirmedTiers?.map(tier => <span key={tier.fromQuantity}>{t.from} {tier.fromQuantity} · {t.price} {tier.unitPrice}</span>)}
    {value?.tiers.map((tier, index) => <div key={index} className="flex flex-wrap items-end gap-2">
      {(["fromQuantity", "unitPrice"] as const).map(key => <label key={key} className="min-w-20 flex-1">
        {key === "unitPrice" ? t.price : t.from}
        <input className={field} inputMode="decimal" value={tier[key]} onChange={event =>
          onChange({ ...value, tiers: value.tiers.map((row, i) => i === index ? { ...row, [key]: event.target.value } : row) })} />
      </label>)}
      {value.tiers.length > 1 && <button type="button" onClick={() => onChange({ ...value, tiers: value.tiers.filter((_, i) => i !== index) })}>{t.remove}</button>}
    </div>)}
    {value && <button className="justify-self-start text-text-1 underline" type="button" onClick={() => onChange({ ...value, tiers: [...value.tiers, { fromQuantity: "", unitPrice: "" }] })}>{t.add}</button>}
  </div>;
}

const previewLabels = {
  en: { changed: "A different tier applies at this quantity.", preview: "Calculate supplier price", failed: "Price unavailable at this quantity.", expired: "Supplier terms have expired.", different: "The current supplier price list differs from the saved terms." },
  ru: { changed: "При этом количестве действует другая ступень.", preview: "Рассчитать цену поставщика", failed: "Цена для этого количества недоступна.", expired: "Срок действия условий поставщика истёк.", different: "Текущий прайс поставщика отличается от сохранённых условий." },
  he: { changed: "מדרגת מחיר שונה חלה על כמות זו.", preview: "חישוב מחיר הספק", failed: "אין מחיר לכמות זו.", expired: "תוקף תנאי הספק פג.", different: "המחירון הנוכחי של הספק שונה מהתנאים שנשמרו." },
};

export function SupplierTierSummary({ basis, currency, proposedQuantity, expiresAt, catalogChanged }: {
  basis: { schedule: SupplierPriceSchedule; appliedTier: SupplierPriceSchedule["tiers"][number]; nextTier: SupplierPriceSchedule["tiers"][number] | null; quantity: string; lineTotal: string };
  currency: string;
  proposedQuantity?: string;
  expiresAt?: string | null;
  catalogChanged?: boolean;
}) {
  const { locale } = useLocale();
  const t = labels[locale];
  const previewCopy = previewLabels[locale];
  const [result, setResult] = useState<{ key: string; total?: string; failed?: boolean } | null>(null);
  const key = JSON.stringify([basis.schedule, proposedQuantity, currency]);
  const qty = proposedQuantity && /^\d{1,12}(?:\.\d{1,6})?$/.test(proposedQuantity) ? new Decimal(proposedQuantity) : null;
  const tier = qty && basis.schedule.tiers.filter(row => qty.gte(row.fromQuantity)).at(-1);
  const changed = qty && !qty.eq(basis.quantity);
  async function preview() {
    try {
      const response = await fetch("/api/proxy/procurement/supplier-price-preview", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ schedule: basis.schedule, quantity: proposedQuantity }) });
      if (!response.ok) throw new Error();
      const price = await response.json() as SupplierTierSummaryData;
      setResult({ key, total: price.lineTotal });
    } catch { setResult({ key, failed: true }); }
  }
  return <div className="grid gap-1 text-xs text-text-2">
    <span>{basis.schedule.mode === "all_units" ? t.all : t.graduated}</span>
    <span>{t.from} {basis.appliedTier.fromQuantity} · {basis.appliedTier.unitPrice} {currency}</span>
    <span>{t.total} ({basis.quantity}) · {basis.lineTotal} {currency}</span>
    {expiresAt && Date.parse(expiresAt) <= Date.now() && <strong>{previewCopy.expired}</strong>}
    {catalogChanged && <strong>{previewCopy.different}</strong>}
    {changed && <div>
      {tier?.fromQuantity !== basis.appliedTier.fromQuantity && <p>{previewCopy.changed}</p>}
      <button type="button" className="underline" onClick={() => void preview()}>{previewCopy.preview} ({proposedQuantity})</button>
      {result?.key === key && <p role="status">{result.failed ? previewCopy.failed : `${t.total} (${proposedQuantity}) · ${result.total} ${currency}`}</p>}
    </div>}
    {basis.nextTier && <span>{t.next} · {basis.nextTier.fromQuantity} → {basis.nextTier.unitPrice} {currency}</span>}
  </div>;
}

export function SupplierOrderTierSummary({ award, quantity, splitChanged }: {
  award: { tierPricingBasis: SupplierTierSummaryData & { currency: string }; supplierValidUntil: string | null };
  quantity?: string; splitChanged: boolean;
}) {
  const { locale } = useLocale();
  const [share, setShare] = useState('');
  const splitLabel = {
    en: 'Order quantity changed. Enter the quantity for this supplier to check its tier.',
    ru: 'Количество в заказе изменилось. Введите долю поставщика для проверки ступени.',
    he: 'כמות ההזמנה השתנתה. לבדיקת המדרגה יש להזין את הכמות המוקצית לספק זה.',
  }[locale];
  return <div>
    {splitChanged && <label className="grid gap-1 text-xs">{splitLabel}
      <input type="number" step="any" min="0.000001" value={share} onChange={event => setShare(event.target.value)} />
    </label>}
    <SupplierTierSummary basis={award.tierPricingBasis} currency={award.tierPricingBasis.currency}
      proposedQuantity={splitChanged ? share : quantity} expiresAt={award.supplierValidUntil} />
  </div>;
}
