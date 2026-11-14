"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "@/components/providers";
import type { DirectTradeRecordItem } from "@/lib/domain";

const COPY = {
  ru: {
    title: "Исправление записи",
    evidence:
      "Ошибочную запись нельзя удалить: документы и история останутся доступны. Аннулированная запись исчезнет из рабочего списка и итогов.",
    open: "Аннулировать запись",
    reason: "Причина аннулирования",
    placeholder: "Например: дубль TRD-2026-0146",
    cancel: "Отмена",
    confirm: "Аннулировать",
    saving: "Аннулирую…",
    required: "Укажите причину — не менее 5 символов.",
    failed: "Не удалось аннулировать запись.",
    voided: "Запись аннулирована",
    confirmed: "Запись аннулирована. Обновляю страницу…",
    by: "Кто и когда",
    openRestore: "Восстановить запись",
    restoreHelp:
      "Восстановление возвращает запись в рабочий список под тем же номером. Создавать копию не нужно.",
    restoreReason: "Причина восстановления",
    restorePlaceholder: "Например: аннулирован оригинал вместо дубля",
    restoreConfirm: "Восстановить",
    restoring: "Восстанавливаю…",
    restoreRequired: "Укажите причину — не менее 5 символов.",
    restoreFailed: "Не удалось восстановить запись.",
    restored: "Запись восстановлена. Обновляю страницу…",
  },
  en: {
    title: "Record correction",
    evidence:
      "An incorrect record cannot be deleted: documents and history remain available. A voided record is removed from the working list and totals.",
    open: "Void record",
    reason: "Void reason",
    placeholder: "For example: duplicate of TRD-2026-0146",
    cancel: "Cancel",
    confirm: "Void record",
    saving: "Voiding…",
    required: "Enter a reason of at least 5 characters.",
    failed: "Could not void the record.",
    voided: "Record voided",
    confirmed: "Record voided. Refreshing the page…",
    by: "Who and when",
    openRestore: "Restore record",
    restoreHelp:
      "Restoring returns the record to the working list under its original number. Do not create another copy.",
    restoreReason: "Restore reason",
    restorePlaceholder: "For example: the original was voided instead of the duplicate",
    restoreConfirm: "Restore",
    restoring: "Restoring…",
    restoreRequired: "Enter a reason of at least 5 characters.",
    restoreFailed: "Could not restore the record.",
    restored: "Record restored. Refreshing the page…",
  },
  he: {
    title: "תיקון רשומה",
    evidence:
      "לא ניתן למחוק רשומה שגויה: המסמכים וההיסטוריה יישארו זמינים. רשומה שבוטלה לא תופיע ברשימת העבודה ובסיכומים.",
    open: "ביטול הרשומה",
    reason: "סיבת הביטול",
    placeholder: "לדוגמה: כפילות של TRD-2026-0146",
    cancel: "ביטול",
    confirm: "ביטול הרשומה",
    saving: "מבטל…",
    required: "יש להזין סיבה באורך 5 תווים לפחות.",
    failed: "לא ניתן לבטל את הרשומה.",
    voided: "הרשומה בוטלה",
    confirmed: "הרשומה בוטלה. מרענן את הדף…",
    by: "מי ומתי",
    openRestore: "שחזור הרשומה",
    restoreHelp:
      "השחזור מחזיר את הרשומה לרשימת העבודה עם המספר המקורי. אין ליצור עותק נוסף.",
    restoreReason: "סיבת השחזור",
    restorePlaceholder: "לדוגמה: בוטלה המקורית במקום הכפילות",
    restoreConfirm: "שחזור",
    restoring: "משחזר…",
    restoreRequired: "יש להזין סיבה באורך 5 תווים לפחות.",
    restoreFailed: "לא ניתן לשחזר את הרשומה.",
    restored: "הרשומה שוחזרה. מרענן את הדף…",
  },
} as const;

export async function voidDirectTradeRecord(
  fetcher: typeof fetch,
  recordId: string,
  reason: string,
  idempotencyKey: string,
): Promise<Response> {
  return fetcher(`/api/proxy/direct-trade-records/${recordId}/void`, {
    method: "PATCH",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify({ reason }),
  });
}

export async function restoreDirectTradeRecord(
  fetcher: typeof fetch,
  recordId: string,
  reason: string,
  idempotencyKey: string,
): Promise<Response> {
  return fetcher(`/api/proxy/direct-trade-records/${recordId}/restore`, {
    method: "PATCH",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify({ reason }),
  });
}

export type VoidSubmissionOutcome =
  | { started: false }
  | { started: true; ok: true }
  | { started: true; ok: false; message?: string };

/**
 * Runs one void attempt behind a re-entrancy guard and always releases it.
 *
 * The guard used to stay engaged after a successful void, which turned every
 * later confirm into a silent no-op: operators saw nothing happen and voided
 * the neighbouring record instead, taking out the canon (BUG-187).
 */
export async function runVoidSubmission(
  guard: { current: boolean },
  send: () => Promise<Response>,
): Promise<VoidSubmissionOutcome> {
  if (guard.current) return { started: false };
  guard.current = true;
  try {
    const response = await send();
    if (response.ok) return { started: true, ok: true };
    const body = (await response.json().catch(() => null)) as {
      message?: string;
    } | null;
    return { started: true, ok: false, message: body?.message };
  } catch (caught) {
    return {
      started: true,
      ok: false,
      message: caught instanceof Error ? caught.message : undefined,
    };
  } finally {
    guard.current = false;
  }
}

export function DirectTradeCorrectionPanel({
  record,
  canVoid,
}: {
  record: DirectTradeRecordItem;
  canVoid: boolean;
}) {
  const router = useRouter();
  const { locale } = useLocale();
  const c = COPY[locale];
  const [editing, setEditing] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [voidAccepted, setVoidAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreReason, setRestoreReason] = useState("");
  const [restoreAccepted, setRestoreAccepted] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const operationRef = useRef<{ reason: string; key: string } | null>(null);
  const restoreOperationRef = useRef<{ reason: string; key: string } | null>(
    null,
  );
  const busyRef = useRef(false);
  const restoreBusyRef = useRef(false);

  async function submitRestore() {
    const cleanReason = restoreReason.trim();
    if (cleanReason.length < 5) {
      setRestoreError(c.restoreRequired);
      return;
    }
    if (restoreBusyRef.current) return;
    setRestoreBusy(true);
    setRestoreError(null);
    if (restoreOperationRef.current?.reason !== cleanReason) {
      restoreOperationRef.current = {
        reason: cleanReason,
        key: crypto.randomUUID(),
      };
    }
    const operationKey = restoreOperationRef.current.key;
    const outcome = await runVoidSubmission(restoreBusyRef, () =>
      restoreDirectTradeRecord(fetch, record.id, cleanReason, operationKey),
    );
    setRestoreBusy(false);
    if (!outcome.started) return;
    if (outcome.ok) {
      setRestoreAccepted(true);
      setRestoring(false);
      router.refresh();
      return;
    }
    setRestoreError(outcome.message ?? c.restoreFailed);
  }

  if (record.status === "voided") {
    return (
      <section className="rounded-lg border border-[var(--border-2)] bg-[var(--surface)] p-5">
        <h2 className="text-sm font-semibold">{c.voided}</h2>
        <p className="mt-2 whitespace-pre-wrap text-sm text-[var(--text-2)]">
          {record.voidReason}
        </p>
        <dl className="mt-3 text-xs text-[var(--text-3)]">
          <dt>{c.by}</dt>
          <dd className="mt-1 text-[var(--text-2)]">
            {record.voidedByName ?? "—"}
            {record.voidedAt
              ? ` · ${new Date(record.voidedAt).toLocaleString(locale)}`
              : ""}
          </dd>
        </dl>
        {/* Without this a mistaken void was permanent and the only repair was
            a third copy of the same invoice (BUG-189). */}
        {restoreAccepted ? (
          <p
            role="status"
            className="mt-4 border-t border-[var(--border-1)] pt-4 text-sm text-[var(--text-2)]"
          >
            {c.restored}
          </p>
        ) : canVoid ? (
          <div className="mt-4 border-t border-[var(--border-1)] pt-4">
            <p className="text-sm leading-6 text-[var(--text-2)]">
              {c.restoreHelp}
            </p>
            {!restoring ? (
              <button
                type="button"
                onClick={() => setRestoring(true)}
                className="mt-3 h-8 rounded-md border border-[var(--border-2)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--text-1)] hover:bg-[var(--bg-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
              >
                {c.openRestore}
              </button>
            ) : (
              <div className="mt-3">
                <label className="block text-xs font-medium text-[var(--text-2)]">
                  {c.restoreReason}
                  <textarea
                    value={restoreReason}
                    onChange={(event) => setRestoreReason(event.target.value)}
                    placeholder={c.restorePlaceholder}
                    disabled={restoreBusy}
                    className="mt-2 min-h-20 w-full rounded-md border border-[var(--border-2)] bg-[var(--surface)] p-3 text-sm text-[var(--text-1)] outline-none placeholder:text-[var(--text-3)] focus:border-[var(--accent)] focus-visible:ring-2 focus-visible:ring-[var(--accent-border)] disabled:opacity-60"
                  />
                </label>
                {restoreError && (
                  <p role="alert" className="mt-2 text-sm text-red-700">
                    {restoreError}
                  </p>
                )}
                <div className="mt-3 flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setRestoring(false);
                      setRestoreError(null);
                    }}
                    disabled={restoreBusy}
                    className="h-8 rounded-md border border-[var(--border-2)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--text-1)] hover:bg-[var(--bg-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)] disabled:opacity-50"
                  >
                    {c.cancel}
                  </button>
                  <button
                    type="button"
                    onClick={() => void submitRestore()}
                    disabled={restoreBusy}
                    className="h-8 rounded-md bg-[var(--accent)] px-3 text-xs font-medium text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)] disabled:opacity-50"
                  >
                    {restoreBusy ? c.restoring : c.restoreConfirm}
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : null}
      </section>
    );
  }

  // The refreshed record has not arrived yet, but the void was accepted:
  // confirm it instead of leaving the form looking untouched (BUG-187).
  if (voidAccepted) {
    return (
      <section className="rounded-lg border border-[var(--border-2)] bg-[var(--surface)] p-5">
        <h2 className="text-sm font-semibold">{c.voided}</h2>
        <p role="status" className="mt-2 text-sm text-[var(--text-2)]">
          {c.confirmed}
        </p>
      </section>
    );
  }

  if (!canVoid) return null;

  async function submitVoid() {
    const cleanReason = reason.trim();
    if (cleanReason.length < 5) {
      setError(c.required);
      return;
    }
    if (busyRef.current) return;
    setBusy(true);
    setError(null);
    if (operationRef.current?.reason !== cleanReason) {
      operationRef.current = { reason: cleanReason, key: crypto.randomUUID() };
    }
    const operationKey = operationRef.current.key;
    const outcome = await runVoidSubmission(busyRef, () =>
      voidDirectTradeRecord(fetch, record.id, cleanReason, operationKey),
    );
    setBusy(false);
    if (!outcome.started) return;
    if (outcome.ok) {
      setVoidAccepted(true);
      setEditing(false);
      router.refresh();
      return;
    }
    setError(outcome.message ?? c.failed);
  }

  return (
    <section className="rounded-lg border border-[var(--border-1)] bg-[var(--surface)] p-5">
      <h2 className="text-sm font-semibold">{c.title}</h2>
      <p className="mt-2 text-sm leading-6 text-[var(--text-2)]">{c.evidence}</p>
      {!editing ? (
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="mt-4 h-8 rounded-md border border-red-300 bg-[var(--surface)] px-3 text-xs font-medium text-red-700 hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200"
        >
          {c.open}
        </button>
      ) : (
        <div className="mt-4 border-t border-[var(--border-1)] pt-4">
          <label className="block text-xs font-medium text-[var(--text-2)]">
            {c.reason}
            <textarea
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={c.placeholder}
              disabled={busy}
              className="mt-2 min-h-20 w-full rounded-md border border-[var(--border-2)] bg-[var(--surface)] p-3 text-sm text-[var(--text-1)] outline-none placeholder:text-[var(--text-3)] focus:border-[var(--accent)] focus-visible:ring-2 focus-visible:ring-[var(--accent-border)] disabled:opacity-60"
            />
          </label>
          {error && (
            <p role="alert" className="mt-2 text-sm text-red-700">
              {error}
            </p>
          )}
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setEditing(false);
                setError(null);
              }}
              disabled={busy}
              className="h-8 rounded-md border border-[var(--border-2)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--text-1)] hover:bg-[var(--bg-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)] disabled:opacity-50"
            >
              {c.cancel}
            </button>
            <button
              type="button"
              onClick={() => void submitVoid()}
              disabled={busy}
              className="h-8 rounded-md bg-red-700 px-3 text-xs font-medium text-white hover:bg-red-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200 disabled:opacity-50"
            >
              {busy ? c.saving : c.confirm}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
