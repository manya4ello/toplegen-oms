"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/button";
import { useLocale } from "@/components/providers";
import type { ControlledWorkDetail } from "@/lib/domain";
import { qualityCopy } from "@/lib/quality-action-copy";
import type { QualityCommand, QualityOutcome } from "@/lib/quality-action-types";
import { QualityIntake, qualityField as control, readQualityStart } from "@/components/quality-intake";

const outcomes: QualityOutcome[] = ["effective", "ineffective", "insufficient"];

export function QualityActionPanel({ task, saving, onSave }: {
  task: ControlledWorkDetail; saving: boolean; onSave: (command: QualityCommand) => Promise<void>;
}) {
  const { locale } = useLocale();
  const c = qualityCopy[locale];
  const record = task.correctiveAction;
  const editable = task.canManageCorrectiveAction === true;
  const reviewable = task.canReviewCorrectiveAction === true;
  const external = record?.sourceKind === "audit" || record?.sourceKind === "software_defect";
  const [expanded, setExpanded] = useState(false);
  const [required, setRequired] = useState(true);
  const [selection, setSelection] = useState<{ revision: number; outcome: QualityOutcome }>();
  const outcome = selection && selection.revision === record?.revision ? selection.outcome : "insufficient";
  const latestReview = record?.review;
  if (!record && (!editable || task.sourceType !== "manual" || task.sourceId || !task.isControlled || !task.assigneeId || ["done", "canceled"].includes(task.status))) return null;
  if (!record && !expanded) return <Button onClick={() => setExpanded(true)}>{c.start}</Button>;

  function textArea(name: "containment" | "customerImpact" | "rationale" | "cause" | "similarCases" | "measure" | "criterion" | "observation", initial = "") {
    return <label className="block text-sm font-medium">{c[name]}
      <textarea className={control} name={name} rows={2} maxLength={4000} required defaultValue={initial} /></label>;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const form = new FormData(event.currentTarget);
    const value = (key: string) => String(form.get(key) ?? "").trim();
    if (!record) return onSave(readQualityStart(form));
    const revision = record.revision;
    const evidence = external ? { sourceReviewed: form.has("sourceReviewed") } : {};
    if (record.phase === "assessment" && !required) return onSave({ action: "not_required", revision, rationale: value("rationale"), ...evidence });
    if (record.phase === "assessment" || record.phase === "rework") return onSave({ action: "plan", revision,
      cause: value("cause"), similarCases: value("similarCases"), measure: value("measure"), criterion: value("criterion"), dueDate: value("dueDate") });
    return onSave({ action: "verify", revision, outcome, observation: value("observation"), ...evidence,
      ...(outcome !== "effective" && { nextDueDate: value("nextDueDate") }) });
  }

  const sourcePath = record && { claim: "/app/claims/", inventory_movement: "/app/inventory-movements/", support_ticket: "/app/support/", audit: "", software_defect: "" }[record.sourceKind];
  const sourceHref = record && (sourcePath ? sourcePath + encodeURIComponent(record.reference)
    : /^https:\/\//i.test(record.reference) ? record.reference : undefined);
  const summaries = record ? [
    [c.sourceKind, sourceHref ? <a className="text-accent underline" href={sourceHref}>{record.label}</a> : record.label],
    [c.containment, record.containment], [c.customerImpact, record.customerImpact],
    ...(record.plan ? [[c.cause, record.plan.cause], [c.similarCases, record.plan.similarCases], [c.measure, record.plan.measure], [c.criterion, record.plan.criterion]] : []),
    ...(record.rationale ? [[c.rationale, record.rationale]] : []),
    ...(record.phase !== "closed" && task.dueDate ? [[c.dueDate, new Date(task.dueDate).toLocaleDateString(locale, { timeZone: "UTC" })]] : []),
  ] as const : [];
  const reviews = task.history.filter(e => e.eventType === "corrective_action_verify");
  return <section className="rounded-card border border-border-1 bg-surface p-5">
    <h2 className="text-base font-semibold">{c.title}{record && <span className="ms-2 text-sm font-normal text-text-2">{c[record.phase]}</span>}</h2>
    {latestReview && <div className="mt-3 border-b border-border-1 pb-3 text-sm">
      <h3 className="font-semibold">{c.latestReview} · {c[latestReview.outcome]}</h3>
      <p className="mt-1 whitespace-pre-wrap break-words text-text-2">{latestReview.observation}</p>
    </div>}
    {record && <dl className="mt-3 space-y-2 text-sm">{summaries.map(([label, value]) =>
      <div key={String(label)}><dt className="font-medium">{label}</dt><dd className="whitespace-pre-wrap break-words text-text-2">{value}</dd></div>)}</dl>}
    {!!reviews.length && <details className="mt-3 text-sm"><summary>{c.history}</summary><ul className="mt-2 space-y-2">{reviews.map(e => {
      const snapshot = e.detail?.correctiveAction as typeof record;
      const review = snapshot?.review;
      return review && <li key={e.id}><strong>{c[review.outcome]}</strong> · {review.actorName} · <time dateTime={review.at}>{new Date(review.at).toLocaleString(locale)}</time>
        {snapshot?.plan && <p className="whitespace-pre-wrap break-words">{c.measure} · {snapshot.plan.measure}<br/>{c.criterion} · {snapshot.plan.criterion}</p>}
        <p className="whitespace-pre-wrap break-words">{review.observation}</p></li>;
    })}</ul></details>}
    {record?.phase === "planned" && !reviewable && <p className="mt-2 text-sm text-text-2">{c.reviewer}</p>}
    {editable && record?.phase !== "closed" && (record?.phase !== "planned" || reviewable) && <form key={record?.revision ?? "start"} onSubmit={submit} className="mt-3 space-y-3">
      {!record ? <QualityIntake claim={task.claimNo || task.claimId} /> : record.phase === "assessment" || record.phase === "rework" ? <>
        {record.phase === "assessment" && <label className="block text-sm font-medium">{c.assess}<select className={control} value={required ? "yes" : "no"} onChange={e => setRequired(e.target.value === "yes")}>
          <option value="yes">{c.required}</option>{reviewable && <option value="no">{c.not_required}</option>}</select></label>}
        {record.phase === "assessment" && !required ? textArea("rationale") : <>
          {textArea("cause", record.plan?.cause)}{textArea("similarCases", record.plan?.similarCases)}
          {textArea("measure", record.plan?.measure)}{textArea("criterion", record.plan?.criterion)}
          <label className="block text-sm font-medium">{c.dueDate}<input type="date" className={control} name="dueDate" required
            defaultValue={record.phase === "rework" ? task.dueDate?.slice(0, 10) : undefined} /></label></>}
      </> : <>
        <label className="block text-sm font-medium">{c.verify}<select className={control} value={outcome}
          onChange={e => setSelection({ revision: record.revision, outcome: e.target.value as QualityOutcome })}>
          {outcomes.map(result => <option key={result} value={result}>{c[result]}</option>)}</select></label>
        {textArea("observation")}
        {outcome !== "effective" && <label className="block text-sm font-medium">{c.nextDueDate}<input className={control} type="date" name="nextDueDate" required /></label>}
      </>}
      {external && (record?.phase === "planned" || (record?.phase === "assessment" && !required)) && <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="sourceReviewed" required />{c.reviewed}</label>}
      <Button type="submit" variant="primary" disabled={saving}>{saving ? c.saving : c.save}</Button>
    </form>}
  </section>;
}
