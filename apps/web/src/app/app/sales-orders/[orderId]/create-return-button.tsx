'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';

// BUG-150: create a return/RMA from the order it belongs to, seeded with the
// order's delivered lines. The server (BUG-156) caps quantity at delivered minus
// already-returned, so this form offers deliveredQty as the max.
interface OrderLineOption {
  productName: string;
  uom: string;
  deliveredQty: number;
}

const REASONS = [
  { value: 'defect', label: 'Defect' },
  { value: 'wrong_item', label: 'Wrong item' },
  { value: 'quality', label: 'Quality issue' },
  { value: 'customer_change_of_mind', label: 'Change of mind' },
  { value: 'overshipment', label: 'Over-shipment' },
  { value: 'other', label: 'Other' },
];

export function CreateReturnButton({
  orderId,
  orderNo,
  customerCompanyName,
  lines,
}: {
  orderId: string;
  orderNo: string;
  customerCompanyName: string;
  lines: OrderLineOption[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // BUG-150 (Codex follow-up): one idempotency key per modal session so a retry
  // after a network failure cannot create a duplicate RMA. Rotated when the
  // dialog is reopened for a fresh return.
  const [idemKey, setIdemKey] = useState<string>('');

  const returnable = useMemo(
    () => lines.filter((l) => l.deliveredQty > 0 && l.productName),
    [lines],
  );

  // qty + reason per returnable line, keyed by index
  const [rows, setRows] = useState<Record<number, { qty: string; reason: string }>>({});

  function setRow(i: number, patch: Partial<{ qty: string; reason: string }>) {
    setRows((prev) => ({ ...prev, [i]: { qty: '', reason: 'defect', ...prev[i], ...patch } }));
  }

  async function submit() {
    setError(null);
    const payloadLines = returnable
      .map((l, i) => ({ l, row: rows[i] }))
      .filter(({ row }) => row && Number(row.qty) > 0)
      .map(({ l, row }) => ({
        productName: l.productName,
        quantity: Number(row!.qty),
        uom: l.uom,
        reason: row!.reason || 'other',
      }));

    if (payloadLines.length === 0) {
      setError('Enter a quantity for at least one line');
      return;
    }

    setSaving(true);
    let ws: { returnRequest?: { id?: string } } | null = null;
    try {
      const res = await fetch('/api/proxy/returns', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idemKey ? { 'Idempotency-Key': idemKey } : {}),
        },
        credentials: 'include',
        body: JSON.stringify({
          linkedOrderId: orderId,
          linkedOrderNo: orderNo,
          customerCompanyName,
          lines: payloadLines,
        }),
      });
      if (!res.ok) {
        const p = (await res.json().catch(() => null)) as { message?: string } | null;
        setError(p?.message ?? 'Unable to create return');
        return;
      }
      ws = (await res.json().catch(() => null)) as { returnRequest?: { id?: string } } | null;
    } catch {
      // Network failure: surface it and keep the dialog usable instead of
      // leaving the button stuck on "Creating…".
      setError('Network error — please try again');
      return;
    } finally {
      setSaving(false);
    }

    setOpen(false);
    if (ws?.returnRequest?.id) router.push(`/app/returns/${ws.returnRequest.id}`);
    else router.refresh();
  }

  if (returnable.length === 0) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setIdemKey(
            typeof crypto !== 'undefined' && 'randomUUID' in crypto
              ? crypto.randomUUID()
              : `${Date.now()}-${Math.random().toString(36).slice(2)}`,
          );
          setError(null);
          setOpen(true);
        }}
        className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950"
      >
        Create return
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => !saving && setOpen(false)}>
          <div className="w-full max-w-lg rounded-lg bg-white p-6 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-lg font-semibold">Create return for {orderNo}</h2>
              <button type="button" onClick={() => !saving && setOpen(false)} className="text-slate-400 hover:text-slate-700">✕</button>
            </div>
            <p className="mb-3 text-xs text-slate-500">Enter the quantity to return for each delivered line (max = delivered).</p>
            <div className="grid gap-3">
              {returnable.map((l, i) => (
                <div key={`${l.productName}-${i}`} className="grid grid-cols-[1fr_auto_auto] items-center gap-2">
                  <span className="text-sm">{l.productName}<span className="text-slate-400"> · {l.deliveredQty} {l.uom} delivered</span></span>
                  <input
                    type="number"
                    min={0}
                    max={l.deliveredQty}
                    placeholder="0"
                    value={rows[i]?.qty ?? ''}
                    onChange={(e) => setRow(i, { qty: e.target.value })}
                    className="w-20 rounded-lg border border-slate-300 px-2 py-1 text-sm"
                  />
                  <select
                    value={rows[i]?.reason ?? 'defect'}
                    onChange={(e) => setRow(i, { reason: e.target.value })}
                    className="rounded-lg border border-slate-300 px-2 py-1 text-sm"
                  >
                    {REASONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                  </select>
                </div>
              ))}
            </div>
            {error ? <p className="mt-3 text-sm text-red-600">{error}</p> : null}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setOpen(false)} disabled={saving} className="rounded-full border border-slate-300 px-4 py-2 text-sm">Cancel</button>
              <button type="button" onClick={() => void submit()} disabled={saving} className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white disabled:opacity-60">
                {saving ? 'Creating…' : 'Create return'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
