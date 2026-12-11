"use client";
import { useCallback, useId, useState } from "react";
import { useLocale } from "@/components/providers";
import { qualityCopy } from "@/lib/quality-action-copy";
import type { QualitySourceKind, QualityStart } from "@/lib/quality-action-types";

import { SourceRecordPicker } from './source-record-picker';

type EvidenceRow = { id: string; claimNo?: string; clientCompanyName?: string; movementNo?: string;
  productName?: string; ticketNo?: string; subject?: string };

export const qualityField = "mt-1 w-full rounded-input border border-border-1 bg-surface px-2 py-1.5 text-sm text-text-1 focus:border-accent-border focus:outline focus:outline-accent-border";
const sources: QualitySourceKind[] = ["claim", "inventory_movement", "support_ticket", "audit", "software_defect"];

export function readQualityStart(form: FormData): QualityStart {
  const value = (key: string) => String(form.get(key) ?? "").trim();
  return { action: "start", sourceKind: value("sourceKind") as QualitySourceKind, reference: value("reference"), containment: value("containment"), customerImpact: value("customerImpact") };
}

export function QualityIntake({ claim, origin }: { claim?: string | null; origin?: { kind: QualitySourceKind; reference: string } }) {
  const { locale } = useLocale();
  const c = qualityCopy[locale];
  const [source, setSource] = useState<QualitySourceKind>(origin?.kind ?? (claim ? "claim" : "software_defect"));
  const inputId = useId();
  const initialReference = (kind: QualitySourceKind) => origin?.kind === kind ? origin.reference : kind === 'claim' ? claim || '' : '';
  const [reference, setReference] = useState(initialReference(source));
  const loadOptions = useCallback(async (query: string, signal: AbortSignal) => {
    const path = source === 'claim' ? 'claims' : source === 'inventory_movement' ? 'inventory-movements' : 'support/tickets';
    const response = await fetch(`/api/proxy/${path}?limit=50&q=${encodeURIComponent(query)}`, { signal, credentials: 'include', cache: 'no-store' });
    if (!response.ok) throw new Error('Source unavailable');
    const { items } = await response.json() as { items: EvidenceRow[] };
    return items.map(row => ({ value: row.id, label: [row.claimNo ?? row.movementNo ?? row.ticketNo,
      row.clientCompanyName ?? row.productName ?? row.subject].filter(Boolean).join(' · '), secondary: row.id }));
  }, [source]);
  return <div className="space-y-3 sm:col-span-2">
    <label className="block text-sm font-medium">{c.sourceKind}<select name="sourceKind" className={qualityField} value={source} onChange={e => { const kind = e.target.value as QualitySourceKind; setSource(kind); setReference(initialReference(kind)); }}>
      {sources.map(kind => <option key={kind} value={kind}>{c[kind]}</option>)}</select></label>
    {source === 'audit' || source === 'software_defect'
      ? <label className="block text-sm font-medium">{c.reference}<input key={source} name="reference" className={qualityField} maxLength={500} required value={reference} onChange={e => setReference(e.target.value)} /></label>
      : <SourceRecordPicker key={source} label={c[source]} locale={locale} inputId={inputId} name="reference" required
          loadOptions={loadOptions} value={reference} textValue={reference} onChange={value => setReference(value)} />}
    {(["containment", "customerImpact"] as const).map(key => <label key={key} className="block text-sm font-medium">{c[key]}
      <textarea name={key} className={qualityField} rows={2} maxLength={4000} required /></label>)}
  </div>;
}
