"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { TaskCreateModal } from "@/app/app/my-tasks/task-create-modal";
import { Button } from "./button";
import { useLocale } from "./providers";
import { qualityCopy } from "@/lib/quality-action-copy";

type Row = { id: string; taskNo: string; title: string };

export function QualitySourceTasks({ kind, reference }: { kind: "support_ticket" | "inventory_movement"; reference: string }) {
  const { locale, t } = useLocale();
  const c = qualityCopy[locale];
  const [items, setItems] = useState<Row[]>([]);
  const [allowed, setAllowed] = useState(false);
  const [write, setWrite] = useState(false);
  const [error, setError] = useState(false);
  const [creating, setCreating] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    const fetchOptions = { signal: abort.signal };
    const key = kind === "inventory_movement" ? "inventoryMovementId" : "supportTicketId";
    setAllowed(false);
    setError(false);
    Promise.all([fetch("/api/proxy/auth/me", fetchOptions), fetch(`/api/proxy/tasks?${key}=${encodeURIComponent(reference)}`, fetchOptions)])
      .then(async ([identity, list]) => {
        if (list.status === 403 || identity.status === 403) return;
        if (!identity.ok || !list.ok) throw Error();
        const [me, rows] = await Promise.all([identity.json(), list.json()]) as [{ user: { permissions: string[] } }, Row[]];
        if (abort.signal.aborted) return;
        setWrite(me.user.permissions.includes("tasks.write"));
        setItems(rows);
        setAllowed(true);
      }).catch(() => { if (!abort.signal.aborted) setError(true); });
    return () => abort.abort();
  }, [kind, reference, refresh]);
  if (error) return <p role="alert" className="text-sm text-tone-critical-fg">{t.pages.myWork.networkError}</p>;
  if (!allowed || (!items.length && !write)) return null;
  return <section className="rounded-card border border-border-1 bg-surface p-4">
    <h2 className="text-sm font-semibold">{c.title}</h2>
    {items.length > 0 && <ul className="my-2 space-y-1 text-sm">{items.map(item => <li key={item.id}>
      <Link className="text-accent underline" href={`/app/my-tasks/${encodeURIComponent(item.id)}`}>{item.taskNo} · {item.title}</Link>
    </li>)}</ul>}
    {write && <Button className="mt-2" onClick={() => setCreating(true)}>{c.start}</Button>}
    {creating && <TaskCreateModal qualityOrigin={{ kind, reference }} onClose={() => setCreating(false)} onCreated={() => {
      setCreating(false); setRefresh(n => n + 1);
    }} />}
  </section>;
}
