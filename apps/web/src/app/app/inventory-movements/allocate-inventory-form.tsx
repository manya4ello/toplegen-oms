'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import type {
  InventoryBalanceIdentity,
  InventoryBalanceItem,
  InventoryAllocationOption,
} from '@/lib/domain';
import { allocationAvailability } from './stock-write-availability';

function identityKeyOf(identity: InventoryBalanceIdentity): string {
  return `${identity.serialNumber ?? ''}|${identity.batchNumber ?? ''}`;
}

interface AllocationLabels {
  action: string;
  heading: string;
  description: string;
  product: string;
  salesOrder: string;
  salesOrderLine: string;
  quantity: string;
  selectProduct: string;
  selectOrder: string;
  selectLine: string;
  submit: string;
  submitting: string;
  noEligibleLine: string;
  blockedReason: string;
  serialNumber: string;
  batchNumber: string;
  identityHint: string;
  selectIdentity: string;
  loadingOptions: string;
  loadOptionsError: string;
  retry: string;
  quantityError: string;
  allocateError: string;
  close: string;
}

export function AllocateInventoryForm({
  balances,
  labels,
  permissions,
}: {
  balances: InventoryBalanceItem[];
  labels: AllocationLabels;
  permissions: readonly string[];
}) {
  const router = useRouter();
  const availableBalances = useMemo(
    () => balances.filter((balance) => balance.availableQty > 0),
    [balances],
  );
  const [open, setOpen] = useState(false);
  const [orders, setOrders] = useState<InventoryAllocationOption[]>([]);
  const [productId, setProductId] = useState(availableBalances[0]?.productId ?? '');
  const [salesOrderId, setSalesOrderId] = useState('');
  const [salesOrderLineId, setSalesOrderLineId] = useState('');
  const [quantity, setQuantity] = useState('');
  // Chosen, not typed, whenever the ledger knows what this product holds. A
  // free-text box was a guess dressed as a choice: the operator had to already
  // know the batch number to allocate from it.
  const [identityKey, setIdentityKey] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lookupError, setLookupError] = useState(false);
  const [lookupAttempt, setLookupAttempt] = useState(0);

  useEffect(() => {
    setOrders([]);
    setSalesOrderId('');
    setSalesOrderLineId('');
    setIdentityKey('');
    setLookupError(false);
    if (!open || !productId) { setLoading(false); return; }
    let active = true;
    setLoading(true);
    fetch(`/api/proxy/inventory-movements/allocation-options?productId=${encodeURIComponent(productId)}&limit=200`, {
      credentials: 'include',
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(labels.loadOptionsError);
        return response.json() as Promise<{ items?: InventoryAllocationOption[] }>;
      })
      .then((payload) => {
        if (active) setOrders(payload.items ?? []);
      })
      .catch(() => {
        if (active) {
          setLookupError(true);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, productId, lookupAttempt, labels.loadOptionsError]);

  const eligibleLines = useMemo(
    () =>
      (orders.find((order) => order.id === salesOrderId)?.lines ?? []).filter(
        (line) => line.productId === productId && line.remainingQty > 0,
      ),
    [orders, salesOrderId, productId],
  );
  const selectedLine = eligibleLines.find((line) => line.id === salesOrderLineId);
  const selectedBalance = availableBalances.find((balance) => balance.productId === productId);
  // Only what actually has free stock: offering a quarantined batch would be
  // offering a refusal.
  const allocatableIdentities = (selectedBalance?.identities ?? []).filter(
    (identity) => identity.availableQty > 0,
  );
  const chosenIdentity = allocatableIdentities.find(
    (identity) => identityKeyOf(identity) === identityKey,
  );
  const maxQuantity = Math.min(
    selectedBalance?.availableQty ?? 0,
    selectedLine?.remainingQty ?? 0,
  );

  useEffect(() => {
    if (!eligibleLines.some((line) => line.id === salesOrderLineId)) {
      setSalesOrderLineId(eligibleLines[0]?.id ?? '');
    }
  }, [eligibleLines, salesOrderLineId]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const parsedQuantity = Number(quantity);
    if (loading || lookupError || !selectedLine || !selectedBalance || !Number.isFinite(parsedQuantity) || parsedQuantity <= 0 || parsedQuantity > maxQuantity) {
      setError(labels.quantityError.replace('{max}', String(maxQuantity)));
      return;
    }
    setSaving(true);
    setError(null);
    const response = await fetch('/api/proxy/inventory-movements/allocations', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': `inventory-allocation-${crypto.randomUUID()}`,
      },
      credentials: 'include',
      body: JSON.stringify({
        salesOrderId,
        salesOrderLineId: selectedLine.id,
        productId: selectedBalance.productId,
        quantity: parsedQuantity,
        uom: selectedLine.uom,
        ...(chosenIdentity?.serialNumber
          ? { serialNumber: chosenIdentity.serialNumber }
          : {}),
        ...(chosenIdentity?.batchNumber
          ? { batchNumber: chosenIdentity.batchNumber }
          : {}),
      }),
    });
    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as { message?: string } | null;
      setError(payload?.message ?? labels.allocateError);
      setSaving(false);
      return;
    }
    setQuantity('');
    setIdentityKey('');
    setOrders([]);
    setSalesOrderId('');
    setSalesOrderLineId('');
    setLookupAttempt((attempt) => attempt + 1);
    setSaving(false);
    router.refresh();
  }

  if (!open) {
    // Permission is reported ahead of an empty warehouse: someone who may not
    // allocate at all does not need to hear that there is nothing to allocate.
    const availability = allocationAvailability(
      permissions,
      availableBalances.length,
    );
    const blockedByPermission = availability === 'blocked_by_permission';
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={availability !== 'available'}
        title={blockedByPermission ? labels.blockedReason : undefined}
        aria-label={
          blockedByPermission
            ? `${labels.action} — ${labels.blockedReason}`
            : undefined
        }
        className="inline-flex h-8 items-center rounded-md bg-slate-950 px-3 text-[12.5px] font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {labels.action}
      </button>
    );
  }

  return (
    <form
      onSubmit={submit}
      className="grid w-full min-w-0 gap-3 rounded-lg border p-4"
      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-1)' }}
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold" style={{ color: 'var(--text-1)' }}>{labels.heading}</h2>
          <p className="mt-1 text-xs" style={{ color: 'var(--text-3)' }}>{labels.description}</p>
        </div>
        <button type="button" aria-label={labels.close} onClick={() => setOpen(false)} className="text-xs underline-offset-4 hover:underline">
          ×
        </button>
      </div>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <label className="grid min-w-0 gap-1 text-xs" style={{ color: 'var(--text-2)' }}>
          {labels.product}
          <select
            value={productId}
            onChange={(event) => {
              if (event.target.value === productId) return;
              setProductId(event.target.value); setOrders([]); setSalesOrderId(''); setSalesOrderLineId(''); setIdentityKey(''); setQuantity(''); setError(null);
            }}
            className="h-9 w-full min-w-0 rounded-md border px-2 text-sm"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-1)' }}
          >
            <option value="">{labels.selectProduct}</option>
            {availableBalances.map((balance) => (
              <option key={balance.productId} value={balance.productId}>
                {balance.productName} · {balance.availableQty}
              </option>
            ))}
          </select>
        </label>
        <label className="grid min-w-0 gap-1 text-xs" style={{ color: 'var(--text-2)' }}>
          {labels.salesOrder}
          <select
            value={salesOrderId}
            onChange={(event) => { setSalesOrderId(event.target.value); setSalesOrderLineId(''); setQuantity(''); setError(null); }}
            disabled={loading}
            className="h-9 w-full min-w-0 rounded-md border px-2 text-sm"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-1)' }}
          >
            <option value="">{labels.selectOrder}</option>
            {orders.map((order) => (
              <option key={order.id} value={order.id}>{order.orderNo}</option>
            ))}
          </select>
        </label>
        <label className="grid min-w-0 gap-1 text-xs" style={{ color: 'var(--text-2)' }}>
          {labels.salesOrderLine}
          <select
            value={salesOrderLineId}
            onChange={(event) => setSalesOrderLineId(event.target.value)}
            disabled={loading || eligibleLines.length === 0}
            className="h-9 w-full min-w-0 rounded-md border px-2 text-sm"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-1)' }}
          >
            <option value="">{eligibleLines.length === 0 ? labels.noEligibleLine : labels.selectLine}</option>
            {eligibleLines.map((line) => (
              <option key={line.id} value={line.id}>
                {line.productName} · {line.remainingQty} {line.uom}
              </option>
            ))}
          </select>
        </label>
        <label className="grid min-w-0 gap-1 text-xs" style={{ color: 'var(--text-2)' }}>
          {labels.quantity} · max {maxQuantity}
          <input
            value={quantity}
            onChange={(event) => setQuantity(event.target.value)}
            type="number"
            min="0"
            max={maxQuantity || undefined}
            step="any"
            className="h-9 w-full min-w-0 rounded-md border px-2 text-sm"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-1)' }}
          />
        </label>
        {allocatableIdentities.length > 0 && (
          <label className="grid min-w-0 gap-1 text-xs" style={{ color: 'var(--text-2)' }}>
            {labels.batchNumber}
            <select
              value={identityKey}
              onChange={(event) => setIdentityKey(event.target.value)}
              className="h-9 w-full min-w-0 rounded-md border px-2 text-sm"
              style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-1)' }}
            >
              <option value="">{labels.selectIdentity}</option>
              {allocatableIdentities.map((identity) => (
                <option key={identityKeyOf(identity)} value={identityKeyOf(identity)}>
                  {[identity.serialNumber, identity.batchNumber]
                    .filter(Boolean)
                    .join(' / ')}{' '}
                  · {identity.availableQty}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {loading && <p role="status" className="text-xs" style={{ color: 'var(--text-2)' }}>{labels.loadingOptions}</p>}
      {lookupError && <p role="alert" className="text-xs text-red-600">{labels.loadOptionsError}</p>}
      {!loading && !lookupError && productId && orders.length === 0 && <p role="status" className="text-xs" style={{ color: 'var(--text-2)' }}>{labels.noEligibleLine}</p>}
      {!loading && productId && (lookupError || orders.length === 0) && <button type="button" onClick={() => setLookupAttempt((value) => value + 1)} className="w-fit text-xs underline">{labels.retry}</button>}
      {allocatableIdentities.length > 0 && (
        <p className="text-xs" style={{ color: 'var(--text-3)' }}>{labels.identityHint}</p>
      )}
      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={saving || loading || lookupError || !selectedLine || maxQuantity <= 0}
          className="h-8 rounded-md bg-slate-950 px-3 text-[12.5px] font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {saving ? labels.submitting : labels.submit}
        </button>
        {error ? <p role="alert" className="text-xs text-red-600">{error}</p> : null}
      </div>
    </form>
  );
}
