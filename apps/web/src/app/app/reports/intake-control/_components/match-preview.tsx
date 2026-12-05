"use client";
import { useState } from "react";
export function MatchPreview({
  from,
  to,
  locale,
}: {
  from: string;
  to: string;
  locale: string;
}) {
  const text =
    locale === "ru"
      ? [
          "Проверить период без закрытия писем",
          "Проверка…",
          "Были бы закрыты",
          "Расхождения",
          "Новые",
          "Проверка не завершена",
        ]
      : locale === "he"
        ? [
            "בדיקת התקופה ללא סגירה",
            "בודק…",
            "היו נסגרות",
            "פערים",
            "חדשות",
            "הבדיקה לא הושלמה",
          ]
        : [
            "Preview this period without closing mail",
            "Checking…",
            "Would close",
            "Differences",
            "New",
            "Preview incomplete",
          ];
  const [running, setRunning] = useState(false),
    [counts, setCounts] = useState<number[] | null>(null),
    [failed, setFailed] = useState(false);
  async function run() {
    setRunning(true);
    setFailed(false);
    setCounts(null);
    const n: [number, number, number] = [0, 0, 0];
    try {
      let after: string | null = null;
      do {
        const q = new URLSearchParams({ from, to });
        if (after) q.set("after", after);
        const r = await fetch(
          "/api/proxy/inbox/threads/work-match/preview?" + q,
          { cache: "no-store" },
        );
        if (!r.ok) throw Error();
        const result = (await r.json()) as {
          counts: { handled: number; differences: number; new: number };
          next: string | null;
        };
        n[0] += result.counts.handled;
        n[1] += result.counts.differences;
        n[2] += result.counts.new;
        after = result.next;
      } while (after);
      setCounts(n);
    } catch {
      setFailed(true);
    } finally {
      setRunning(false);
    }
  }
  return (
    <div className="mt-3">
      <button
        type="button"
        className="underline"
        disabled={running}
        onClick={run}
      >
        {text[running ? 1 : 0]}
      </button>
      <p aria-live="polite">
        {failed
          ? text[5]
          : counts?.map((v, i) => text[i + 2] + " " + v).join(" · ")}
      </p>
    </div>
  );
}
