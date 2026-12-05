"use client";
import { useState } from "react";
import { useLocale } from "@/components/providers";
import { qualityCopy } from "@/lib/quality-action-copy";
import type { QualitySourceKind, QualityStart } from "@/lib/quality-action-types";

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
  return <div className="space-y-3 sm:col-span-2">
    <label className="block text-sm font-medium">{c.sourceKind}<select name="sourceKind" className={qualityField} value={source} onChange={e => setSource(e.target.value as QualitySourceKind)}>
      {sources.map(kind => <option key={kind} value={kind}>{c[kind]}</option>)}</select></label>
    <label className="block text-sm font-medium">{c.reference}<input key={source} name="reference" className={qualityField} maxLength={500} required defaultValue={origin?.kind === source ? origin.reference : source === "claim" ? claim || "" : ""}/></label>
    {(["containment", "customerImpact"] as const).map(key => <label key={key} className="block text-sm font-medium">{c[key]}
      <textarea name={key} className={qualityField} rows={2} maxLength={4000} required /></label>)}
  </div>;
}
