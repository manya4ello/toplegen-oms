"use client";

import Link from "next/link";
import { useState } from "react";
import { formatWorkMatchReasons } from "../../../inbox/_components/work-match";

type MatchState = "handled" | "differences" | "new";
type PreviewItem = {
  threadId: string;
  subject: string | null;
  createdAt: string;
  state: MatchState;
  reasons: string[];
  targetNumber?: string;
  closure?: { eligible: true } | { eligible: false; reason: string };
};
type PreviewResult = {
  counts: Record<MatchState, number> & { wouldClose: number };
  items: PreviewItem[];
};
type PreviewPage = PreviewResult & { next: string | null };

const states: MatchState[] = ["handled", "differences", "new"];
const pageSize = 25;
const copy = {
  ru: {
    run: "Проверить период без закрытия писем",
    running: "Проверка…",
    failed: "Проверка не завершена. Повторите попытку.",
    resume: "Продолжить проверку",
    limited: "Достигнут лимит запросов. Продолжите проверку через минуту.",
    scope: "Открытые письма сверяются с текущими записями. Возможные закрытия входят в число совпадений. Плановая перепроверка охватывает только очередь за настроенное число рабочих дней.",
    empty: "В этот период нет открытых писем.",
    restricted: "Строки доступны только для писем, которые вы можете читать.",
    more: "Показать ещё",
    unnamed: "Без темы",
    wouldClose: "Можно закрыть автоматически",
    staysOpen: "Останется открытым",
    state: { handled: "Совпадения", differences: "Расхождения", new: "Новые" },
  },
  he: {
    run: "בדיקת התקופה ללא סגירה",
    running: "בודק…",
    failed: "הבדיקה לא הושלמה. נסו שוב.",
    resume: "להמשיך בבדיקה",
    limited: "הגעתם למגבלת הבקשות. אפשר להמשיך בבדיקה בעוד דקה.",
    scope: "הודעות פתוחות נבדקות מול הרשומות העדכניות. הודעות שניתן לסגור נכללות במספר ההתאמות. בדיקה חוזרת מתוזמנת מוגבלת לתור של ימי העבודה שהוגדרו.",
    empty: "אין הודעות פתוחות בתקופה זו.",
    restricted: "מוצגות שורות רק להודעות שיש לכם הרשאה לקרוא.",
    more: "להציג עוד",
    unnamed: "ללא נושא",
    wouldClose: "ניתן לסגור אוטומטית",
    staysOpen: "תישאר פתוחה",
    state: { handled: "התאמות", differences: "פערים", new: "חדשות" },
  },
  en: {
    run: "Preview this period without closing mail",
    running: "Checking…",
    failed: "Preview incomplete. Try again.",
    resume: "Continue preview",
    limited: "Request limit reached. Continue the preview in a minute.",
    scope: "Open emails are checked against current records. Eligible closures are included in the match count. Scheduled rechecks cover the configured working-day queue.",
    empty: "There are no open emails for this period.",
    restricted: "Rows are shown for emails you can read.",
    more: "Show more",
    unnamed: "No subject",
    wouldClose: "Eligible for automatic closure",
    staysOpen: "Stays open",
    state: { handled: "Matches", differences: "Differences", new: "New" },
  },
};

export function MatchPreview({ from, to, locale }: { from: string; to: string; locale: string }) {
  const text = copy[locale === "ru" || locale === "he" ? locale : "en"];
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<PreviewResult | null>(null);
  const [failed, setFailed] = useState<"request" | "rate" | null>(null);
  const [checkpoint, setCheckpoint] = useState<PreviewPage | null>(null);
  const [visible, setVisible] = useState(pageSize);

  async function run() {
    setRunning(true);
    setFailed(null);
    setResult(null);
    setVisible(pageSize);
    const counts = checkpoint
      ? { ...checkpoint.counts }
      : { handled: 0, differences: 0, new: 0, wouldClose: 0 };
    const items = checkpoint ? [...checkpoint.items] : [];
    let after = checkpoint?.next ?? null;
    try {
      do {
        const query = new URLSearchParams({ from, to });
        if (after) query.set("after", after);
        const response = await fetch(
          "/api/proxy/inbox/threads/work-match/preview?" + query,
          { cache: "no-store" },
        );
        if (response.status === 429) {
          setCheckpoint(after ? { counts, items, next: after } : null);
          setFailed("rate");
          return;
        }
        if (!response.ok) {
          // A cursor can expire across a release or restart.
          if (response.status === 400) after = null;
          throw new Error("Preview request failed");
        }
        const page = (await response.json()) as PreviewPage;
        for (const state of states) counts[state] += page.counts[state];
        counts.wouldClose += page.counts.wouldClose;
        items.push(...page.items);
        after = page.next;
      } while (after);
      setCheckpoint(null);
      setResult({ counts, items });
    } catch {
      setCheckpoint(after ? { counts, items, next: after } : null);
      setFailed("request");
    } finally {
      setRunning(false);
    }
  }

  const total = result ? states.reduce((sum, state) => sum + result.counts[state], 0) : 0;
  return (
    <div className="mt-3 text-sm">
      <button type="button" className="underline" disabled={running} onClick={run}>
        {text[running ? "running" : checkpoint ? "resume" : "run"]}
      </button>
      <div aria-live="polite" className="text-text-2">
        {failed && <p>{failed === "rate" ? text.limited : text.failed}</p>}
        {result && (
          <>
            <p>{states.map((state) => `${text.state[state]} ${result.counts[state]}`).join(" · ")}</p>
            <p>{text.wouldClose} {result.counts.wouldClose}</p>
            <p>{total === 0 ? text.empty : text.scope}</p>
            {total > result.items.length && <p>{text.restricted}</p>}
          </>
        )}
      </div>
      {!!result?.items.length && (
        <ul className="mt-2 divide-y divide-border-1 border-y border-border-1">
          {result.items.slice(0, visible).map((item) => (
            <li key={item.threadId} className="grid gap-1 py-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
              <div className="min-w-0">
                <Link className="break-words underline" href={`/app/inbox?thread=${item.threadId}`}>
                  {item.subject || text.unnamed}
                </Link>
                <time className="block text-text-2" dateTime={item.createdAt} dir="ltr">
                  {item.createdAt.slice(0, 10)}
                </time>
              </div>
              <div className="min-w-0 break-words text-text-2">
                <p>{[text.state[item.state], item.targetNumber].filter(Boolean).join(" · ")}</p>
                <p>{formatWorkMatchReasons(item.reasons, locale)}</p>
                {item.closure && (
                  <p>{item.closure.eligible
                    ? text.wouldClose
                    : `${text.staysOpen} · ${formatWorkMatchReasons([item.closure.reason], locale)}`}
                  </p>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {result && visible < result.items.length && (
        <button type="button" className="mt-2 underline" onClick={() => setVisible(visible + pageSize)}>
          {text.more}
        </button>
      )}
    </div>
  );
}
