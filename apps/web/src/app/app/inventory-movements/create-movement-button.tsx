'use client';

import { DirectoryField } from '@/components/directory-field';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { InventoryBalanceItem, InventoryProductOption } from '@/lib/domain';
import type { Locale } from '@/lib/i18n';
import { describeInventoryRefusal } from '@/lib/inventory-refusal';
import {
  decideIdentityRequirement,
  existingBatchNumbers,
  formatIdentityOption,
  onHandIdentityOptions,
  type CreateMovementDirection,
  type CreateMovementType,
} from '@/lib/inventory-identity';
import type { StockWriteAvailability } from './stock-write-availability';

export interface CreateMovementLabels {
  openAction: string;
  heading: string;
  cancel: string;
  productLabel: string;
  choseProduct: string;
  typeLabel: string;
  typeManualAdjustment: string;
  typeWriteOff: string;
  typeStockCount: string;
  countedQuantityLabel: string;
  countedQuantityHint: string;
  quantityLabel: string;
  directionLabel: string;
  directionDecrease: string;
  directionIncrease: string;
  uomLabel: string;
  noteLabel: string;
  notePlaceholder: string;
  saving: string;
  submit: string;
  chooseProductError: string;
  countedQuantityError: string;
  quantityPositiveError: string;
  loadProductsError: string;
  loadingProducts: string;
  noProducts: string;
  retry: string;
  createFailedError: string;
  genericError: string;
  identityLabel: string;
  identitySelectPrompt: string;
  identityOnHandQty: string;
  noIdentityAvailable: string;
  identityRequiredError: string;
  newBatchLabel: string;
  newBatchPlaceholder: string;
  newSerialLabel: string;
  newSerialPlaceholder: string;
  serialFixedNote: string;
  serialCountHint: string;
  presentLabel: string;
  absentLabel: string;
}

export function CreateMovementButton({
  availability,
  sourceTrade,
  blockedReason,
  balances,
  labels,
  locale,
}: {
  availability: StockWriteAvailability;
  sourceTrade?: string;
  blockedReason: string;
  balances: InventoryBalanceItem[];
  labels: CreateMovementLabels;
  locale: Locale;
}) {
  const l = labels;
  const router = useRouter();
  const [open, setOpen] = useState(Boolean(sourceTrade) && availability === 'available');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // BUG-212: this used to send a free-text product name and nothing else, so
  // the server stored an empty productId and the correction moved no balance
  // anywhere. A correction has to name the product it corrects.
  const [products, setProducts] = useState<InventoryProductOption[]>([]);
  const [loadingProducts, setLoadingProducts] = useState(false);
  const [productsError, setProductsError] = useState(false);
  const [lookupAttempt, setLookupAttempt] = useState(0);
  const [form, setForm] = useState({
    productId: '',
    quantity: '',
    countedQuantity: '',
    direction: 'decrease',
    uom: 'pcs',
    movementType: 'manual_adjustment',
    note: '',
    identityKey: '',
    newSerialNumber: '',
    newBatchNumber: '',
  });
  const selectedProduct = products.find((item) => item.id === form.productId);
  const isCount = form.movementType === 'stock_count';
  const isAdjustment = form.movementType === 'manual_adjustment';

  // BUG-228 (D3): what a tracked product requires depends on whether stock is
  // leaving, arriving, or being counted. An untracked product always gets
  // `{ kind: 'none' }`, so nothing below changes what already worked.
  const requirement = decideIdentityRequirement({
    tracksSerial: selectedProduct?.tracksSerial ?? false,
    tracksBatch: selectedProduct?.tracksBatch ?? false,
    movementType: form.movementType as CreateMovementType,
    direction: form.direction as CreateMovementDirection,
  });
  const productBalance = balances.find((balance) => balance.productId === form.productId);
  const pickableIdentities =
    requirement.kind === 'pick_existing' ? onHandIdentityOptions(productBalance?.identities) : [];
  const suggestedBatches =
    requirement.kind === 'enter_new' ? existingBatchNumbers(productBalance?.identities) : [];
  const selectedIdentity = pickableIdentities.find((identity) => identity.key === form.identityKey);
  const fixedQuantityOne =
    (requirement.kind === 'pick_existing' && requirement.quantity === 'fixed_one') ||
    (requirement.kind === 'enter_new' && requirement.fixedQuantityOne);
  const zeroOrOneCount = requirement.kind === 'pick_existing' && requirement.quantity === 'zero_or_one';
  const onHandCap =
    requirement.kind === 'pick_existing' && requirement.quantity === 'up_to_on_hand'
      ? selectedIdentity?.onHandQty
      : undefined;

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoadingProducts(true);
    setProductsError(false);
    setProducts([]);
    setForm((current) => ({ ...current, productId: '', identityKey: '', newSerialNumber: '', newBatchNumber: '' }));
    fetch('/api/proxy/inventory-movements/product-options?limit=200', { credentials: 'include' })
      .then(async (res) => {
        if (!res.ok) throw new Error(l.loadProductsError);
        return res.json() as Promise<{ items?: typeof products }>;
      })
      .then((payload) => { if (active) setProducts(payload.items ?? []); })
      .catch(() => { if (active) setProductsError(true); })
      .finally(() => { if (active) setLoadingProducts(false); });
    return () => { active = false; };
  }, [open, lookupAttempt, l.loadProductsError]);

  // A different product, movement type or direction invalidates whatever
  // identity was picked or typed for the previous combination.
  useEffect(() => {
    setForm((current) => ({ ...current, identityKey: '', newSerialNumber: '', newBatchNumber: '' }));
  }, [form.productId, form.movementType, form.direction]);

  useEffect(() => {
    if (fixedQuantityOne) {
      setForm((current) => (current.quantity === '1' ? current : { ...current, quantity: '1' }));
    }
  }, [fixedQuantityOne]);

  useEffect(() => {
    if (zeroOrOneCount) {
      setForm((current) =>
        current.countedQuantity === '' ? { ...current, countedQuantity: '0' } : current,
      );
    }
  }, [zeroOrOneCount]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (loadingProducts || productsError || !selectedProduct) { setError(l.chooseProductError); return; }
    if (!form.productId) { setError(l.chooseProductError); return; }
    if (isCount) {
      if (form.countedQuantity === '' || parseFloat(form.countedQuantity) < 0) {
        setError(l.countedQuantityError);
        return;
      }
    } else if (!form.quantity || parseFloat(form.quantity) <= 0) {
      setError(l.quantityPositiveError);
      return;
    }
    if (requirement.kind === 'pick_existing' && !selectedIdentity) {
      setError(l.identityRequiredError);
      return;
    }
    if (requirement.kind === 'enter_new') {
      if (requirement.requireBatch && !form.newBatchNumber.trim()) { setError(l.identityRequiredError); return; }
      if (requirement.requireSerial && !form.newSerialNumber.trim()) { setError(l.identityRequiredError); return; }
    }
    setSaving(true);
    setError(null);

    const identityFields =
      requirement.kind === 'pick_existing' && selectedIdentity
        ? {
            ...(selectedIdentity.serialNumber ? { serialNumber: selectedIdentity.serialNumber } : {}),
            ...(selectedIdentity.batchNumber ? { batchNumber: selectedIdentity.batchNumber } : {}),
          }
        : requirement.kind === 'enter_new'
          ? {
              ...(requirement.requireSerial && form.newSerialNumber.trim()
                ? { serialNumber: form.newSerialNumber.trim() }
                : {}),
              ...(requirement.requireBatch && form.newBatchNumber.trim()
                ? { batchNumber: form.newBatchNumber.trim() }
                : {}),
            }
          : {};

    try {
      const res = await fetch('/api/proxy/inventory-movements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          ...(sourceTrade && { sourceDirectTradeNo: sourceTrade }),
          productId: form.productId,
          productName: selectedProduct?.defaultName ?? '',
          quantity: isCount ? 0 : parseFloat(form.quantity),
          ...(isCount ? { countedQuantity: parseFloat(form.countedQuantity) } : {}),
          ...(isAdjustment ? { direction: form.direction } : {}),
          uom: form.uom,
          movementType: form.movementType,
          note: form.note.trim() || undefined,
          ...identityFields,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null) as unknown;
        throw new Error(describeInventoryRefusal(data, locale, l.createFailedError));
      }
      setOpen(false);
      setForm({
        productId: '', quantity: '', countedQuantity: '', direction: 'decrease', uom: 'pcs', movementType: 'manual_adjustment', note: '',
        identityKey: '', newSerialNumber: '', newBatchNumber: '',
      });
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : l.genericError);
    } finally {
      setSaving(false);
    }
  }

  const MOVEMENT_TYPES = [
    { value: 'manual_adjustment', label: l.typeManualAdjustment },
    { value: 'write_off', label: l.typeWriteOff },
    { value: 'stock_count', label: l.typeStockCount },
  ];

  if (!open) {
    // Kept visible rather than removed: the four roles that can still read the
    // warehouse should be able to see what they would need to ask for, instead
    // of watching a control they used yesterday quietly disappear.
    const blocked = availability === 'blocked_by_permission';
    return (
      <button
        onClick={() => setOpen(true)}
        disabled={blocked}
        title={blocked ? blockedReason : undefined}
        aria-label={blocked ? `${l.openAction} — ${blockedReason}` : undefined}
        className="rounded-full bg-slate-950 px-5 py-2.5 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-slate-950"
      >
        {l.openAction}
      </button>
    );
  }

  return (
    <div className="w-full min-w-0 rounded-lg border border-slate-200 bg-white p-4 sm:p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 break-words font-mono text-xs uppercase tracking-[0.22em] text-slate-500">{l.heading}</p>
        <button onClick={() => { setOpen(false); setError(null); }} className="text-xs text-slate-400 hover:text-slate-700">{l.cancel}</button>
      </div>
      {sourceTrade && <p className="mb-3 text-sm font-medium"><bdi>{sourceTrade}</bdi></p>}
      <form onSubmit={handleSubmit} className="grid min-w-0 gap-4 [&_input]:min-w-0 [&_select]:min-w-0">
        <div className="grid min-w-0 gap-4 md:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">{l.productLabel}</label>
            <select
              aria-label={l.productLabel}
              disabled={loadingProducts || productsError}
              value={form.productId}
              onChange={(e) =>
                setForm((c) => ({
                  ...c,
                  productId: e.target.value,
                  uom:
                    products.find((item) => item.id === e.target.value)?.baseUom ??
                    c.uom,
                }))
              }
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
            >
              <option value="">{l.choseProduct}</option>
              {products.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.internalCode ? `${item.internalCode} · ` : ''}{item.defaultName}
                </option>
              ))}
            </select>
            {loadingProducts && <p role="status" className="mt-1 text-xs" style={{ color: 'var(--text-2)' }}>{l.loadingProducts}</p>}
            {productsError && <p role="alert" className="mt-1 text-xs text-red-600">{l.loadProductsError}</p>}
            {!loadingProducts && !productsError && products.length === 0 && <p role="status" className="mt-1 text-xs" style={{ color: 'var(--text-2)' }}>{l.noProducts}</p>}
            {!loadingProducts && (productsError || products.length === 0) && <button type="button" onClick={() => setLookupAttempt((value) => value + 1)} className="mt-1 text-xs underline">{l.retry}</button>}
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">{l.typeLabel}</label>
            <select value={form.movementType} onChange={(e) => setForm((c) => ({ ...c, movementType: e.target.value }))}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
              {MOVEMENT_TYPES.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </div>
        </div>

        {requirement.kind === 'pick_existing' ? (
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">{l.identityLabel}</label>
            <select
              value={form.identityKey}
              onChange={(e) => setForm((c) => ({ ...c, identityKey: e.target.value }))}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
            >
              <option value="">{l.identitySelectPrompt}</option>
              {pickableIdentities.map((identity) => (
                <option key={identity.key} value={identity.key}>
                  {formatIdentityOption(identity, identity.onHandQty, l.identityOnHandQty)}
                </option>
              ))}
            </select>
            {pickableIdentities.length === 0 && (
              <p className="mt-1 text-[11px] text-amber-700">{l.noIdentityAvailable}</p>
            )}
          </div>
        ) : null}
        {requirement.kind === 'enter_new' ? (
          <div className="grid min-w-0 gap-4 md:grid-cols-2">
            {requirement.requireBatch && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-500">{l.newBatchLabel}</label>
                <input
                  list="create-movement-existing-batches"
                  value={form.newBatchNumber}
                  onChange={(e) => setForm((c) => ({ ...c, newBatchNumber: e.target.value }))}
                  placeholder={l.newBatchPlaceholder}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
                />
                <datalist id="create-movement-existing-batches">
                  {suggestedBatches.map((batch) => <option key={batch} value={batch} />)}
                </datalist>
              </div>
            )}
            {requirement.requireSerial && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-500">{l.newSerialLabel}</label>
                <input
                  value={form.newSerialNumber}
                  onChange={(e) => setForm((c) => ({ ...c, newSerialNumber: e.target.value }))}
                  placeholder={l.newSerialPlaceholder}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
                />
              </div>
            )}
          </div>
        ) : null}

        <div className="grid min-w-0 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {isCount ? (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">{l.countedQuantityLabel}</label>
              {zeroOrOneCount ? (
                <select
                  value={form.countedQuantity}
                  onChange={(e) => setForm((c) => ({ ...c, countedQuantity: e.target.value }))}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
                >
                  <option value="1">{l.presentLabel}</option>
                  <option value="0">{l.absentLabel}</option>
                </select>
              ) : (
                <input type="number" step="0.01" min="0" value={form.countedQuantity} onChange={(e) => setForm((c) => ({ ...c, countedQuantity: e.target.value }))}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm" placeholder="0" />
              )}
              <p className="mt-1 text-[11px] text-slate-500">{zeroOrOneCount ? l.serialCountHint : l.countedQuantityHint}</p>
            </div>
          ) : (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">{l.quantityLabel}</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                max={onHandCap}
                value={form.quantity}
                disabled={fixedQuantityOne}
                onChange={(e) => setForm((c) => ({ ...c, quantity: e.target.value }))}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm disabled:opacity-60" placeholder="0" />
              {fixedQuantityOne && <p className="mt-1 text-[11px] text-slate-500">{l.serialFixedNote}</p>}
            </div>
          )}
          {isAdjustment && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">{l.directionLabel}</label>
              <select value={form.direction} onChange={(e) => setForm((c) => ({ ...c, direction: e.target.value }))}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
                <option value="decrease">{l.directionDecrease}</option>
                <option value="increase">{l.directionIncrease}</option>
              </select>
            </div>
          )}
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">{l.uomLabel}</label>
            <DirectoryField kind="unit" value={form.uom} onChange={next => setForm((c) => ({ ...c, uom: next }))} label={l.uomLabel} />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">{l.noteLabel}</label>
            <input value={form.note} onChange={(e) => setForm((c) => ({ ...c, note: e.target.value }))}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm" placeholder={l.notePlaceholder} />
          </div>
        </div>
        {error && <p className="text-xs text-red-600">{error}</p>}
        <button type="submit" disabled={saving || loadingProducts || productsError || !selectedProduct}
          className="w-fit rounded-full bg-slate-950 px-5 py-2 text-sm font-medium text-white disabled:opacity-50 hover:bg-slate-800">
          {saving ? l.saving : l.submit}
        </button>
      </form>
    </div>
  );
}
