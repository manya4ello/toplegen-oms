"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useLocale } from "@/components/providers";

export interface EmailExtractionPolicySnapshot {
  schemaVersion: 1;
  revision: number;
  confidenceThreshold: number;
  falseSkuPatterns: string[];
  policyHash: string;
  patternsHash: string;
}

const inputClass = "w-full min-w-0 rounded-input border border-border-2 bg-surface px-2 py-1.5 text-[13px] text-text-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-60";
const buttonBase = "rounded-input border px-3 py-1.5 text-[12px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-60";
const buttonClass = `${buttonBase} border-border-2 bg-surface text-text-1 hover:bg-hover`;

function isPolicy(value: unknown): value is EmailExtractionPolicySnapshot {
  if (!value || typeof value !== "object") return false;
  const policy = value as EmailExtractionPolicySnapshot;
  return policy.schemaVersion === 1 && Number.isSafeInteger(policy.revision) && policy.revision >= 0 &&
    typeof policy.confidenceThreshold === "number" && policy.confidenceThreshold >= 0 && policy.confidenceThreshold <= 1 &&
    Array.isArray(policy.falseSkuPatterns) && policy.falseSkuPatterns.every((p) => typeof p === "string") &&
    typeof policy.policyHash === "string" && /^[a-f0-9]{64}$/.test(policy.policyHash) && typeof policy.patternsHash === "string";
}

export function EmailExtractionSettings() {
  const { t } = useLocale();
  const copy = t.settings.emailExtraction;
  const [permissions, setPermissions] = useState<string[]>([]);
  const [policy, setPolicy] = useState<EmailExtractionPolicySnapshot | null>(null);
  const [threshold, setThreshold] = useState("");
  const [patterns, setPatterns] = useState("");
  const [busy, setBusy] = useState<"load" | "save" | null>("load");
  const [error, setError] = useState<"forbidden" | "load" | "save" | "conflict" | null>(null);
  const [fieldError, setFieldError] = useState<"threshold" | "patterns" | null>(null);
  const [saved, setSaved] = useState(false);
  const busyRef = useRef(false);
  const sequence = useRef(0);
  const id = useId();
  const canManage = permissions.includes("settings.manage");

  async function load() {
    if (busyRef.current) return;
    busyRef.current = true;
    const request = ++sequence.current;
    setBusy("load"); setError(null); setFieldError(null); setSaved(false);
    try {
      // Independent from provider administration and its permission envelope.
      const me = await fetch("/api/proxy/auth/me", { credentials: "include", cache: "no-store" });
      if (!me.ok) throw new Error(me.status === 403 ? "forbidden" : "load");
      const actor = await me.json() as { user?: { permissions?: string[] } };
      const grants = actor.user?.permissions;
      if (!Array.isArray(grants) || !grants.includes("settings.read")) throw new Error("forbidden");
      if (request !== sequence.current) return;
      setPermissions(grants);
      const response = await fetch("/api/settings/email-extraction", { credentials: "include", cache: "no-store" });
      if (!response.ok) throw new Error(response.status === 403 ? "forbidden" : "load");
      const next: unknown = await response.json();
      if (!isPolicy(next)) throw new Error("load");
      if (request !== sequence.current) return;
      setPolicy(next); setThreshold(String(next.confidenceThreshold)); setPatterns(next.falseSkuPatterns.join("\n"));
    } catch (failure) {
      if (request === sequence.current) setError(failure instanceof Error && failure.message === "forbidden" ? "forbidden" : "load");
    } finally {
      if (request === sequence.current) { busyRef.current = false; setBusy(null); }
    }
  }

  useEffect(() => { void load(); return () => { sequence.current += 1; busyRef.current = false; }; }, []);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!canManage || !policy || busyRef.current || error === "conflict" || error === "save" || error === "load" || error === "forbidden") return;
    setFieldError(null); setError(null); setSaved(false);
    const confidenceThreshold = Number(threshold);
    if (!threshold.trim() || !Number.isFinite(confidenceThreshold) || confidenceThreshold < 0 || confidenceThreshold > 1) { setFieldError("threshold"); return; }
    const falseSkuPatterns = patterns.trim() ? patterns.split(/\r?\n/) : [];
    let total = 0;
    if (falseSkuPatterns.length > 50 || falseSkuPatterns.some((value) => {
      const length = Array.from(value.normalize("NFC").trim().toLowerCase().normalize("NFC")).length;
      total += length; return length === 0 || length > 160 || total > 8000;
    })) { setFieldError("patterns"); return; }
    busyRef.current = true; setBusy("save");
    const request = ++sequence.current;
    try {
      const response = await fetch("/api/settings/email-extraction", {
        method: "PATCH", credentials: "include", cache: "no-store", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedPolicyHash: policy.policyHash, confidenceThreshold, falseSkuPatterns }),
      });
      const next: unknown = await response.json();
      if (request !== sequence.current) return;
      if (response.status === 409 && (next as { code?: string })?.code === "EMAIL_EXTRACTION_POLICY_CONFLICT") { setError("conflict"); return; }
      if (!response.ok) { setError(response.status === 403 ? "forbidden" : "save"); return; }
      if (!isPolicy(next)) { setError("save"); return; }
      setPolicy(next); setThreshold(String(next.confidenceThreshold)); setPatterns(next.falseSkuPatterns.join("\n")); setSaved(true);
    } catch { if (request === sequence.current) setError("save"); }
    finally { if (request === sequence.current) { busyRef.current = false; setBusy(null); } }
  }

  return (
    <section aria-labelledby={`${id}-heading`} className="mx-auto max-w-6xl min-w-0 space-y-3 border-t border-border-1 px-4 py-5 text-[13px] text-text-1 sm:px-6">
      <h2 id={`${id}-heading`} className="text-base font-semibold">{copy.heading}</h2>
      <p className="max-w-prose text-text-2">{copy.description}</p>
      {busy === "load" ? <p role="status" className="text-text-2">{copy.loading}</p> : null}
      {error ? <p role="alert" className="max-w-prose">{copy.errors[error]}</p> : null}
      {saved ? <p role="status">{copy.saved}</p> : null}
      {policy && error !== "forbidden" ? (
        <form onSubmit={save} noValidate className="max-w-xl space-y-3" aria-busy={busy !== null}>
          <div className="space-y-1">
            <label htmlFor={`${id}-threshold`} className="block font-medium">{copy.threshold}</label>
            <input id={`${id}-threshold`} type="number" min="0" max="1" step="0.01" inputMode="decimal" value={threshold} onChange={(event) => setThreshold(event.target.value)} disabled={!canManage || busy !== null} aria-invalid={fieldError === "threshold"} aria-describedby={`${id}-threshold-hint${fieldError === "threshold" ? ` ${id}-threshold-error` : ""}`} className={`${inputClass} max-w-40`} />
            <p id={`${id}-threshold-hint`} className="text-[12px] text-text-2">{copy.thresholdHint}</p>
            {fieldError === "threshold" ? <p id={`${id}-threshold-error`} role="alert">{copy.thresholdError}</p> : null}
          </div>
          <div className="space-y-1">
            <label htmlFor={`${id}-patterns`} className="block font-medium">{copy.patterns}</label>
            <textarea id={`${id}-patterns`} rows={4} dir="auto" value={patterns} onChange={(event) => setPatterns(event.target.value)} disabled={!canManage || busy !== null} aria-invalid={fieldError === "patterns"} aria-describedby={`${id}-patterns-hint${fieldError === "patterns" ? ` ${id}-patterns-error` : ""}`} className={`${inputClass} resize-y [overflow-wrap:anywhere]`} />
            <p id={`${id}-patterns-hint`} className="text-[12px] text-text-2">{copy.patternsHint}</p>
            {fieldError === "patterns" ? <p id={`${id}-patterns-error`} role="alert">{copy.patternsError}</p> : null}
          </div>
          <div className="flex flex-wrap gap-2">
            {canManage ? <button type="submit" disabled={busy !== null || error !== null} className={`${buttonBase} border-transparent bg-accent-hover text-text-inverse hover:brightness-95`}>{busy === "save" ? copy.saving : copy.save}</button> : <p className="text-text-2">{copy.readOnly}</p>}
            <button type="button" disabled={busy !== null} onClick={() => void load()} className={buttonClass}>{copy.reload}</button>
          </div>
        </form>
      ) : !busy && error !== "forbidden" ? <button type="button" onClick={() => void load()} className={buttonClass}>{copy.reload}</button> : null}
    </section>
  );
}
