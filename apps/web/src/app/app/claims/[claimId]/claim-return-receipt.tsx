'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/button';
import { stockFieldClass, stockInputClass, useWarehouseCommand, WarehouseCommandStatus } from '@/components/warehouse-command';
import type { ClaimReceiptOptions, ClaimStockReceipt, ClaimWorkspace } from '@/lib/domain';
import type { Locale } from '@/lib/i18n';
import { warehouseReturnCopy } from '@/lib/warehouse-return-copy';

export function ClaimReturnEvidence({ receipt, items, locale, canReadStock }: {
  receipt: ClaimStockReceipt; items: ClaimWorkspace['items']; locale: Locale; canReadStock: boolean;
}) {
  const copy = warehouseReturnCopy[locale];
  if (!receipt.requested) return <p className="text-sm text-text-2">{copy.noRequest}</p>;
  return <div className="mt-1 text-sm text-text-2">
    <strong>{copy.receiptResult} · {receipt.posted ? copy.posted : copy.notPosted}</strong>
    <ul className="grid gap-1">
      {receipt.lines.map((line, index) => <li key={line.movementId ?? index} className="flex flex-wrap items-baseline gap-x-2">
        <span>{items.find(item => item.id === line.claimItemId)?.productName} · <bdi>{line.quantity}</bdi></span>
        {line.batchNumber && <span>{copy.batch} <bdi>{line.batchNumber}</bdi></span>}
        {line.serialNumber && <span>{copy.serial} <bdi>{line.serialNumber}</bdi></span>}
        {line.outcome === 'posted' && line.movementId && line.movementNo
          ? canReadStock
            ? <Link className="text-accent underline" prefetch={false} href={'/app/inventory-movements/' + encodeURIComponent(line.movementId)}><bdi>{line.movementNo}</bdi></Link>
            : <bdi>{line.movementNo}</bdi>
          : <span>{line.reason ? copy[line.reason] : copy.notPosted}</span>}
      </li>)}
    </ul>
  </div>;
}

export function ClaimReturnReceipt({ workspace, options, actorScope, locale, canReadStock, historyUnverified = false }: {
  workspace: ClaimWorkspace; options: ClaimReceiptOptions | null; actorScope: string;
  locale: Locale; canReadStock: boolean; historyUnverified?: boolean;
}) {
  const copy = warehouseReturnCopy[locale];
  const { claim, items } = workspace;
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState('');
  const [sourceKey, setSourceKey] = useState('');
  const [quantity, setQuantity] = useState('');
  const [batch, setBatch] = useState('');
  const [serial, setSerial] = useState('');
  const command = useWarehouseCommand<ClaimWorkspace>(actorScope, '/claims/' + claim.id + '/receipts', locale, result => {
    const receipt = result.timeline[0]?.inventoryReturn;
    if (!receipt?.requested) throw Error('Missing receipt outcome');
    return { posted: receipt.posted, links: receipt.lines.flatMap(line =>
      line.outcome === 'posted' && line.movementId && line.movementNo ? [{ id: line.movementId, movementNo: line.movementNo }] : []) };
  });
  const rows = (options?.items ?? []).flatMap(option => {
    const item = items.find(row => row.id === option.claimItemId);
    return item && option.remainingQuantity > 0 ? [{ ...item, ...option, remaining: option.remainingQuantity }] : [];
  });
  const item = rows.find(row => row.id === selection);
  const tracking = options?.items.find(row => row.claimItemId === selection);
  const sources = (options?.sources ?? []).filter(row => row.claimItemId === selection && row.remainingQuantity > 0);
  const keyOf = (line: ClaimReceiptOptions['sources'][number]) =>
    JSON.stringify([line.sourceShipmentLineId, line.batchNumber, line.serialNumber]);
  const source = sources.find(line => keyOf(line) === sourceKey);
  const maximum = Math.min(item?.remaining ?? 0, source?.remainingQuantity ?? Infinity,
    tracking?.tracksSerial ? 1 : Infinity);
  const actualBatch = options?.sourceRequired ? source?.batchNumber ?? '' : batch.trim();
  const actualSerial = options?.sourceRequired ? source?.serialNumber ?? '' : serial.trim();
  const valid = !!item?.unitMatches && !!tracking && Number(quantity) > 0 && Number(quantity) <= maximum
    && (!options?.sourceRequired || !!source) && (!tracking.tracksBatch || !!actualBatch)
    && (!tracking.tracksSerial || (!!actualSerial && Number(quantity) === 1));

  function selectItem(id: string) {
    setSelection(id); setSourceKey(''); setQuantity(''); setBatch(''); setSerial('');
  }

  return <section className="min-w-0 space-y-3 rounded-card border border-border-1 bg-surface p-4">
    <h2 className="font-semibold text-text-1">{copy.receipt}</h2>
    <WarehouseCommandStatus command={command} locale={locale} canReadStock={canReadStock} />
    {!options ? <div role="status" className="flex flex-wrap items-center gap-2 text-sm">
      {historyUnverified ? copy.historyUnverified : copy.optionsFailed}
      {historyUnverified && canReadStock && <Link className="text-accent underline" href="/app/inventory-movements">{copy.ledger}</Link>}
      <Button onClick={command.refresh}>{copy.reload}</Button>
    </div> : rows.length === 0 ? <p className="text-sm text-text-2">{copy.noItems}</p>
      : !open ? <Button onClick={() => setOpen(true)} disabled={command.pending || !command.ready}>{copy.open}</Button> : (
        <form className="space-y-3" onSubmit={async event => {
          event.preventDefault();
          if (!valid || !item) return;
          const saved = await command.submit(() => ({ expectedUpdatedAt: claim.updatedAt, lines: [{
            claimItemId: item.id, quantity: Number(quantity),
            ...(actualSerial ? { serialNumber: actualSerial } : {}),
            ...(actualBatch ? { batchNumber: actualBatch } : {}),
            ...(source ? { sourceShipmentLineId: source.sourceShipmentLineId } : {}),
          }] }));
          if (saved) { selectItem(''); setOpen(false); }
        }}>
          <fieldset disabled={!command.ready || command.busy || command.pending}
            className="grid min-w-0 gap-3 sm:grid-cols-2">
            <label className={stockFieldClass}>{copy.item}
              <select required className={stockInputClass} value={selection} onChange={e => selectItem(e.target.value)}>
                <option value="">{copy.choose}</option>
                {rows.map(row => <option key={row.id} value={row.id} disabled={!row.unitMatches}>
                  {row.lineNo} · {row.productName} · {row.remaining} {row.uomCode}
                  {!row.unitMatches && ' · ' + copy.unitMismatch + ' (' + row.uomCode + ' / ' + row.baseUomCode + ')'}
                </option>)}
              </select>
            </label>
            {item && options.sourceRequired && <label className={stockFieldClass}>{copy.source}
              <select required value={sourceKey} className={stockInputClass} onChange={e => { setSourceKey(e.target.value); setQuantity(''); }}>
                <option value="">{copy.choose}</option>
                {sources.map(line => <option key={keyOf(line)} value={keyOf(line)}>
                  {[line.loadRef, line.batchNumber, line.serialNumber, line.remainingQuantity + ' ' + item.uomCode].filter(Boolean).join(' · ')}
                </option>)}
              </select>
              {!sources.length && <span>{copy.noSource}</span>}
            </label>}
            {item && tracking && <>
              <label className={stockFieldClass}>{copy.quantity} ({item.uomCode})
                <input type="number" required min={tracking.tracksSerial ? 1 : 0.000001} max={maximum}
                  step={tracking.tracksSerial ? 1 : 0.000001} value={quantity} className={stockInputClass}
                  onChange={e => setQuantity(e.target.value)} />
                <span>{copy.available} · <bdi>{maximum} {item.uomCode}</bdi></span>
              </label>
              {tracking.tracksBatch && <label className={stockFieldClass}>{copy.batch}
                <input required maxLength={200} readOnly={options.sourceRequired} value={options.sourceRequired ? actualBatch : batch} className={stockInputClass} onChange={e => setBatch(e.target.value)} />
              </label>}
              {tracking.tracksSerial && <label className={stockFieldClass}>{copy.serial}
                <input required maxLength={200} readOnly={options.sourceRequired} value={options.sourceRequired ? actualSerial : serial} className={stockInputClass} onChange={e => setSerial(e.target.value)} />
              </label>}
            </>}
          </fieldset>
          <Button type="submit" variant="primary-contrast" disabled={!command.ready || command.busy || command.pending || !valid}>
            {command.busy ? copy.busy : copy.receive}
          </Button>
        </form>)}
  </section>;
}
