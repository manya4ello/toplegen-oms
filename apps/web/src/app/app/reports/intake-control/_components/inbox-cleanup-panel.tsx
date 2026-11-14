'use client';

import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/button';
import { useLocale } from '@/components/providers';

interface Preview {
  runId: string;
  previewToken: string;
  expiresAt: string;
  scannedCount: number;
  candidateCount: number;
  eligibleCount: number;
  excludedCount: number;
  truncated: boolean;
  samples: Array<{
    threadId: string;
    subject: string;
    sender: string;
    reasonCode: string;
    status: string;
    exclusionReason: string | null;
  }>;
}

const COPY = {
  ru: {
    title: 'Очистка исторического шума',
    help: 'Сначала получите отчёт. Изменения затронут только Toplegen — письма в исходном ящике останутся без изменений.',
    cutoff: 'Письма, полученные до', preview: 'Показать кандидатов', apply: 'Убрать из работы',
    eligible: 'можно убрать', excluded: 'защищено', scanned: 'проверено',
    confirm: 'Я проверил числа и понимаю, что операция изменит только Toplegen.',
    expired: 'Отчёт устарел. Получите новый перед применением.', done: 'Обработка завершена',
    applied: 'убрано', applyExcluded: 'защищено при применении', failed: 'ошибок',
  },
  en: {
    title: 'Historical noise cleanup',
    help: 'Preview first. This changes Toplegen only; source mailbox messages remain unchanged.',
    cutoff: 'Messages received before', preview: 'Preview candidates', apply: 'Remove from work',
    eligible: 'eligible', excluded: 'protected', scanned: 'scanned',
    confirm: 'I checked the counts and understand this changes Toplegen only.',
    expired: 'This preview expired. Create a new one before applying.', done: 'Cleanup completed',
    applied: 'removed', applyExcluded: 'protected during apply', failed: 'failed',
  },
  he: {
    title: 'ניקוי רעש היסטורי',
    help: 'תחילה מוצג דוח. השינוי חל רק ב-Toplegen והודעות בתיבת המקור אינן משתנות.',
    cutoff: 'הודעות שהתקבלו לפני', preview: 'הצג מועמדים', apply: 'הסר מהעבודה',
    eligible: 'ניתן להסיר', excluded: 'מוגן', scanned: 'נבדק',
    confirm: 'בדקתי את המספרים וברור לי שהשינוי חל רק ב-Toplegen.',
    expired: 'תוקף הדוח פג. יש ליצור דוח חדש.', done: 'הניקוי הושלם',
    applied: 'הוסר', applyExcluded: 'מוגן בעת ההחלה', failed: 'נכשל',
  },
} as const;

export function InboxCleanupPanel() {
  const { locale } = useLocale();
  const copy = COPY[locale];
  const [before, setBefore] = useState(() => new Date().toISOString().slice(0, 10));
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    if (!preview) return;
    const timer = window.setInterval(() => setClock(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [preview]);
  const expired = useMemo(
    () => Boolean(preview && new Date(preview.expiresAt).getTime() <= clock),
    [clock, preview],
  );

  async function createPreview() {
    setBusy(true);
    setMessage(null);
    setConfirmed(false);
    try {
      const response = await fetch('/api/proxy/inbox/control/cleanup/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ before: `${before}T23:59:59.999Z` }),
      });
      if (!response.ok) throw new Error(await response.text());
      setPreview((await response.json()) as Preview);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Preview failed');
    } finally {
      setBusy(false);
    }
  }

  async function applyPreview() {
    if (!preview || expired || !confirmed) return;
    setBusy(true);
    setMessage(null);
    try {
      let cursor: string | undefined;
      let remaining = 1;
      let finalCounts: Record<string, number> = {};
      for (let page = 0; remaining > 0 && page < 200; page += 1) {
        const response = await fetch(`/api/proxy/inbox/control/cleanup/${preview.runId}/apply`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ previewToken: preview.previewToken, cursor, limit: 50 }),
        });
        if (!response.ok) throw new Error(await response.text());
        const result = (await response.json()) as {
          remainingCount: number;
          nextCursor: string | null;
          counts: Record<string, number>;
        };
        remaining = result.remainingCount;
        cursor = result.nextCursor ?? undefined;
        finalCounts = result.counts;
      }
      if (remaining > 0) throw new Error('Cleanup did not finish within the safe page limit');
      setMessage(
        `${copy.done}: ${copy.applied} ${finalCounts.applied ?? 0}, ` +
          `${copy.applyExcluded} ${finalCounts.excluded_at_apply ?? 0}, ` +
          `${copy.failed} ${finalCounts.failed ?? 0}.`,
      );
      setConfirmed(false);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Cleanup failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-lg border border-border-1 bg-surface" aria-labelledby="cleanup-title">
      <div className="p-4 sm:p-5">
        <div className="max-w-3xl">
          <h2 id="cleanup-title" className="text-lg font-semibold text-text-1">
            {copy.title}
          </h2>
          <p className="mt-1 text-sm leading-6 text-text-2">{copy.help}</p>
        </div>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="grid gap-1 text-sm font-medium text-text-2">
            {copy.cutoff}
            <input
              type="date"
              value={before}
              onChange={(event) => setBefore(event.target.value)}
              className="h-10 rounded-input border border-border-1 bg-surface px-3 text-text-1 focus:outline-none focus:ring-2 focus:ring-accent-border"
            />
          </label>
          <Button type="button" onClick={createPreview} disabled={busy || !before}>
            {copy.preview}
          </Button>
        </div>
      </div>
      {preview ? (
        <div className="border-t border-border-1 bg-surface-2 p-4 sm:p-5">
          <div className="flex flex-wrap divide-x divide-border-1">
            <Metric label={copy.scanned} value={preview.scannedCount} />
            <Metric label={copy.eligible} value={preview.eligibleCount} tone="success" />
            <Metric label={copy.excluded} value={preview.excludedCount} tone="neutral" />
          </div>
          <ul className="mt-4 max-h-52 divide-y divide-border-1 overflow-auto border-y border-border-1 text-xs text-text-2">
            {preview.samples.map((sample) => (
              <li key={sample.threadId} className="flex flex-wrap gap-x-2 bg-surface px-3 py-2">
                <strong className="w-full text-sm text-text-1">{sample.subject || sample.threadId}</strong>
                <span>{sample.sender}</span>
                <span>{sample.reasonCode}</span>
                {sample.exclusionReason ? <strong>{sample.exclusionReason}</strong> : null}
              </li>
            ))}
          </ul>
          {expired ? <p className="mt-4 text-sm text-tone-critical-fg">{copy.expired}</p> : (
            <label className="mt-4 flex items-start gap-3 text-sm leading-5 text-text-2">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(event) => setConfirmed(event.target.checked)}
                className="mt-0.5 size-4"
              />
              <span>{copy.confirm}</span>
            </label>
          )}
          <Button type="button" className="mt-4" onClick={applyPreview}
            disabled={busy || expired || !confirmed || preview.eligibleCount === 0}>
            {copy.apply} · {preview.eligibleCount}
          </Button>
        </div>
      ) : null}
      {message ? <p role="status" className="border-t border-border-1 px-4 py-3 text-sm text-text-2 sm:px-5">{message}</p> : null}
    </section>
  );
}

function Metric({
  label,
  value,
  tone = 'default',
}: {
  label: string;
  value: number;
  tone?: 'default' | 'success' | 'neutral';
}) {
  const color = tone === 'success' ? 'text-tone-success-fg' : tone === 'neutral' ? 'text-text-2' : 'text-text-1';
  return (
    <div className="min-w-32 px-4 first:ps-0">
      <strong className={`font-mono text-lg ${color}`}>{value}</strong>
      <p className="text-xs text-text-3">{label}</p>
    </div>
  );
}
