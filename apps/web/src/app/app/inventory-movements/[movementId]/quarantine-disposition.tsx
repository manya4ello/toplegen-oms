'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/button';
import { stockFieldClass, stockInputClass, useWarehouseCommand, WarehouseCommandStatus, type MovementLink } from '@/components/warehouse-command';
import type { InventoryMovementWorkspace } from '@/lib/domain';
import type { Locale } from '@/lib/i18n';
import { quarantineMovementDecisions, warehouseReturnCopy, type QuarantineDecision } from '@/lib/warehouse-return-copy';

type Quarantine = NonNullable<InventoryMovementWorkspace['quarantineDisposition']>;

export function QuarantineDisposition({ movement, disposition, actorScope, locale }: {
  movement: InventoryMovementWorkspace['movement']; disposition: Quarantine; actorScope: string | null; locale: Locale;
}) {
  const copy = warehouseReturnCopy[locale];
  return <section className="min-w-0 space-y-3 rounded-card border border-border-1 bg-surface p-4 text-text-1">
    <h2 className="font-semibold">{copy.inspect}</h2>
    <p>{copy.remaining} · <strong><bdi>{disposition.remainingQuantity} {movement.uom}</bdi></strong></p>
    <div className="flex flex-wrap gap-x-4 text-sm text-text-2">
      {movement.batchNumber && <span>{copy.batch} <bdi>{movement.batchNumber}</bdi></span>}
      {movement.serialNumber && <span>{copy.serial} <bdi>{movement.serialNumber}</bdi></span>}
    </div>
    {actorScope
      ? <DispositionForm movement={movement} remaining={disposition.remainingQuantity} actorScope={actorScope} locale={locale} />
      : disposition.remainingQuantity > 0 && <p className="text-sm text-text-2">{copy.denied}</p>}
    {!!disposition.history.length && <>
      <h3 className="text-sm font-semibold">{copy.history}</h3>
      <ul className="divide-y divide-border-1">
        {disposition.history.map(row => {
          const decision = quarantineMovementDecisions[row.movementType];
          return <li key={row.id} className="space-y-1 py-2 text-sm">
            <div className="flex flex-wrap gap-x-2">
              <Link className="text-accent underline" prefetch={false} href={'/app/inventory-movements/' + encodeURIComponent(row.id)}><bdi>{row.movementNo}</bdi></Link>
              <strong>{decision ? copy[decision] : row.movementType} · <bdi>{row.quantity} {movement.uom}</bdi></strong>
            </div>
            <p className="break-words text-text-2">{row.reason}</p>
            <p className="text-text-2"><bdi>{row.actor}</bdi> · {new Date(row.at).toLocaleString(locale)}</p>
          </li>;
        })}
      </ul>
    </>}
  </section>;
}

function DispositionForm({ movement, remaining, actorScope, locale }: {
  movement: InventoryMovementWorkspace['movement']; remaining: number; actorScope: string; locale: Locale;
}) {
  const copy = warehouseReturnCopy[locale];
  const [decision, setDecision] = useState<QuarantineDecision | ''>('');
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const command = useWarehouseCommand<MovementLink>(actorScope, '/inventory-movements/' + movement.id + '/dispositions', locale, result => {
    if (!result.id || !result.movementNo) throw Error('Missing movement reference');
    return { posted: true, links: [result] };
  });
  const valid = !!decision && reason.trim().length > 0 && Number(quantity) > 0
    && Number(quantity) <= remaining && (!movement.serialNumber || Number(quantity) === 1);

  return <div className="space-y-3">
    <WarehouseCommandStatus command={command} locale={locale} canReadStock />
    {remaining > 0 && <form className="space-y-3" onSubmit={async event => {
      event.preventDefault();
      if (!valid) return;
      const saved = await command.submit(operationId => ({ operationId, decision, quantity: Number(quantity), reason: reason.trim() }));
      if (saved) { setDecision(''); setQuantity(''); setReason(''); }
    }}>
      <fieldset disabled={!command.ready || command.busy || command.pending} className="grid gap-3 sm:grid-cols-2">
        <label className={stockFieldClass}>{copy.decision}
          <select required className={stockInputClass} value={decision} onChange={e => setDecision(e.target.value as QuarantineDecision | '')}>
            <option value="">{copy.chooseDecision}</option>
            {(['release','write_off','return_to_supplier'] as const).map(value => <option key={value} value={value}>{copy[value]}</option>)}
          </select>
        </label>
        <label className={stockFieldClass}>{copy.quantity} ({movement.uom})
          <input required type="number" min={movement.serialNumber ? 1 : 0.000001} step={movement.serialNumber ? 1 : 0.000001}
            max={remaining} className={stockInputClass} value={quantity} onChange={e => setQuantity(e.target.value)} />
        </label>
        <label className={stockFieldClass + ' sm:col-span-2'}>{copy.reason}
          <textarea required rows={2} maxLength={1000} className={stockInputClass} value={reason} onChange={e => setReason(e.target.value)} />
        </label>
      </fieldset>
      <Button variant="primary-contrast" type="submit" disabled={!command.ready || command.busy || command.pending || !valid}>
        {command.busy ? copy.busy : copy.submit}
      </Button>
    </form>}
  </div>;
}
