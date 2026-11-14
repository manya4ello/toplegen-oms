'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { ParticipantsSummary } from '@/components/transaction-participants';
import { useLocale } from '@/components/providers';
import type { ConversionPreview, RevisionProof } from '@/lib/transaction-participants';
import type { Dict } from '@/lib/i18n';

type Copy = Dict['pages']['quotationDetail']['convertOrder'];
type Submission = { key: string; proof: RevisionProof };
export function ConvertToOrderButton({ quotationId, canConvert, copy, actorScope }: {
  quotationId: string; canConvert: boolean; copy: Copy; actorScope: string;
}) {
  const router = useRouter();
  const { locale } = useLocale();
  const marker = `quotation-conversion:${actorScope}:${quotationId}`;
  const lock = useRef(false);
  const [preview, setPreview] = useState<ConversionPreview | null>(null);
  const [saved, setSaved] = useState<Submission | null>(null);
  const [ready, setReady] = useState(false);
  const [readAfterUnknown, setReadAfterUnknown] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);
  useEffect(() => {
    try { const raw = sessionStorage.getItem(marker); setSaved(raw ? JSON.parse(raw) as Submission : null); setReady(true); }
    catch { setError(copy.outcomeUnknown); }
  }, [marker, copy.outcomeUnknown]);
  const labels = {
    preview: { en: 'Review accepted revision', ru: 'Проверить принятую редакцию', he: 'סקירת הגרסה שאושרה' }[locale],
    confirm: { en: 'Confirm order creation', ru: 'Подтвердить создание заказа', he: 'אישור יצירת הזמנה' }[locale],
    replay: { en: 'Recover the same operation', ru: 'Восстановить ту же операцию', he: 'שחזור אותה פעולה' }[locale],
    price: { en: 'Accepted subtotal, excluding VAT', ru: 'Принятая сумма без НДС', he: 'סכום שאושר לפני מע״מ' }[locale],
  };
  async function read() {
    if (lock.current) return;
    lock.current = true; setIsPending(true); setError(null);
    try {
      const res = await fetch(`/api/quotations/${quotationId}/conversion-preview`, { cache: 'no-store', signal: AbortSignal.timeout(40_000) });
      if (!res.ok) throw new Error();
      setPreview(await res.json() as ConversionPreview);
      setReadAfterUnknown(true);
    } catch { setError(copy.failed); }
    finally { lock.current = false; setIsPending(false); }
  }
  async function confirm() {
    if (!ready || lock.current || !preview || (saved && !readAfterUnknown)) return;
    lock.current = true; setIsPending(true); setError(null); setReadAfterUnknown(false);
    const submission = saved ?? { key: crypto.randomUUID(), proof: { revisionId: preview.revisionId, revisionNo: preview.revisionNo, revisionSnapshotHash: preview.revisionSnapshotHash } };
    try {
      const raw = JSON.stringify(submission);
      sessionStorage.setItem(marker, raw);
      if (sessionStorage.getItem(marker) !== raw) throw new Error();
      setSaved(submission);
      const res = await fetch(`/api/sales-orders/from-quotation/${quotationId}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': submission.key },
        body: JSON.stringify(submission.proof), signal: AbortSignal.timeout(40_000),
      });
      const body = await res.json() as { orderId?: string };
      if (!res.ok || !body.orderId) {
        if (res.status < 500 && ![408, 409, 429].includes(res.status)) {
          sessionStorage.removeItem(marker); setSaved(null); setPreview(null); setError(copy.failed);
        } else setError(copy.outcomeUnknown);
        return;
      }
      sessionStorage.removeItem(marker); setSaved(null);
      router.push(`/app/sales-orders/${body.orderId}`); router.refresh();
    } catch { setError(copy.outcomeUnknown); }
    finally { lock.current = false; setIsPending(false); }
  }
  if (!canConvert) return null;
  const button = 'min-h-11 rounded-lg border border-border-1 bg-surface px-4 py-2 text-sm text-text-1 disabled:opacity-60';
  return <div className="grid gap-3" aria-busy={isPending}>
    {saved && <p role="status" className="text-sm">{copy.outcomeUnknown}</p>}
    <button type="button" className={button} disabled={!ready || isPending} onClick={read}>{labels.preview}</button>
    {preview && <div className="grid gap-3 rounded-lg border border-border-1 p-3">
      <ParticipantsSummary value={preview.participants} />
      <p className="text-sm">{labels.price}: <bdi>{preview.totalAmount} {preview.currencyCode}</bdi></p>
      <button type="button" className={button} disabled={isPending || !ready || (!!saved && !readAfterUnknown)} onClick={confirm}>{isPending ? copy.creating : saved ? labels.replay : labels.confirm}</button>
    </div>}
    {error && <p role="alert" className="text-sm text-tone-critical-fg">{error}</p>}
  </div>;
}
