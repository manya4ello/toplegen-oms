"use client";

import { useId, useState } from "react";
import { AutocompleteSelect } from "@/components/autocomplete-select";
import { DirectoryField } from "@/components/directory-field";
import { useLocale } from "@/components/providers";
import { draftCopy } from "./direct-trade-draft";

export function DirectTradeSupplierField({ value, name, onChange, label, placeholder, disabled }: {
  value: string; name: string; label: string; placeholder: string; disabled?: boolean;
  onChange: (id: string, name: string) => void;
}) {
  const id = useId();
  return <div>
    <label htmlFor={id} className="mb-1 block text-sm font-medium">{label}</label>
    <DirectoryField kind="company" companyRole="supplier" activeSupplier inputId={id}
      value={value} selectedLabel={name} onSearchText={text => onChange("", text)}
      onChange={onChange} label={placeholder} disabled={disabled} />
  </div>;
}

export type TradeCurrency = { code: string; name?: string; symbol?: string };

export function DirectTradePurchaseCurrency({ codes, value, onChange, label }: {
  codes: Array<TradeCurrency | string>; value: string; onChange: (value: string) => void; label: string;
}) {
  const { locale } = useLocale();
  const c = draftCopy[locale];
  const id = useId();
  const [retried, setRetried] = useState<TradeCurrency[]>([]);
  const [loading, setLoading] = useState(false);
  const available = codes.length ? codes : retried;
  async function retry() {
    setLoading(true);
    try {
      const response = await fetch("/api/proxy/reference-data/bootstrap", { cache: "no-store" });
      if (response.ok) {
        const data = await response.json() as { currencies: { code: string }[] };
        setRetried(data.currencies);
      }
    } catch { /* The instructions and retry remain available while the directory is unavailable. */ }
    finally { setLoading(false); }
  }
  return <div>
    <label htmlFor={id} className="mb-1 block text-sm font-medium">{label}</label>
    <AutocompleteSelect inputId={id} value={value} textValue={value} placeholder={c.emptyCurrency}
      onChange={onChange} options={available.map(currency => typeof currency === "string" ? { value: currency, label: currency } :
        { value: currency.code, label: currency.code, secondary: [currency.name, currency.symbol].filter(Boolean).join(" · ") })} />
    {!available.length && <div className="mt-1 text-xs text-text-2">
      <span>{c.noCurrencies} </span>
      <button type="button" className="text-accent underline" disabled={loading} onClick={() => void retry()}>{c.retryCurrency}</button>
    </div>}
  </div>;
}
