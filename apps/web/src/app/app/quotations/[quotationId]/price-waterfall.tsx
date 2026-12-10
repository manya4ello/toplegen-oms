'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { PriceWaterfallStep } from '@/lib/domain';
import type { Dict, Locale } from '@/lib/i18n';
import { dict } from '@/lib/i18n';
import { localizedServerMessage, readSavedQuotation, submitQuotationRows } from './quotation-lines-grid';
import { formatQuotationNumber } from './quotation-page-localization';

type Copy = Dict['pages']['quotationDetail']['priceWaterfall'];

interface Props {
  lineId: string;
  quotationId: string;
  unitPrice: string;
  // marginPct is null when scrubbed by FEAT-069 (actor lacks pricing.margin.read).
  marginPct?: number | null;
  floorBreached?: boolean;
  waterfall?: PriceWaterfallStep[];
  overridePrice?: string;
  overrideBy?: string;
  overrideReason?: string;
  canOverride: boolean;
  requiresExplicitPrice?: boolean;
  rowsCommand?: Parameters<typeof submitQuotationRows>[3];
  locale: Locale;
  copy: Copy;
}

export function PriceWaterfall({
  quotationId,
  lineId,
  rowsCommand,
  unitPrice,
  marginPct,
  floorBreached,
  waterfall,
  overridePrice,
  overrideBy,
  overrideReason,
  canOverride,
  requiresExplicitPrice,
  locale,
  copy,
}: Props) {
  const router = useRouter();
  const [expanded, setExpanded] = useState(false);
  const [showOverride, setShowOverride] = useState(false);
  const [overrideValue, setOverrideValue] = useState('');
  const [overrideReasonInput, setOverrideReasonInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [stale, setStale] = useState(false);
  const operationRef = useRef<{ key: string; command: NonNullable<Props['rowsCommand']> } | null>(null);
  const openedCommandRef = useRef(rowsCommand);
  useEffect(() => {
    // A sibling save must not replace an open editor's snapshot or retry identity.
    if (!showOverride && rowsCommand !== openedCommandRef.current) {
      openedCommandRef.current = rowsCommand;
      operationRef.current = null;
      setStale(false);
    }
  }, [rowsCommand, showOverride]);
  const errorCopy = dict[locale].pages.quotationDetail.lineEditor;
  const validPrice = Number(overrideValue);
  const validInput = overrideValue.trim() !== '' && Number.isFinite(validPrice) &&
    validPrice > 0 && validPrice <= 1_000_000_000 && Number(validPrice.toFixed(2)) === validPrice &&
    overrideReasonInput.trim().length > 0 && overrideReasonInput.trim().length <= 500;

  async function handleOverride() {
    const command = openedCommandRef.current;
    if (saving || stale || !command || !validInput) return;
    if (!operationRef.current) {
      operationRef.current = {
        key: crypto.randomUUID(),
        command: {
          ...command,
          rows: command.rows.map((row) => row.type === 'product' && row.lineId === lineId
            ? { ...row, priceOverride: { unitPrice: validPrice, reason: overrideReasonInput.trim() } }
            : row),
        },
      };
    }
    setSaving(true);
    setError(null);
    const result = await submitQuotationRows(fetch, quotationId, operationRef.current.key, operationRef.current.command);
    setSaving(false);
    if (result.kind === 'network' || result.status >= 500) {
      setLocked(true);
      setError(errorCopy.ambiguousSave);
      return;
    }
    if (!result.ok) {
      operationRef.current = null;
      setLocked(false);
      setStale(result.status === 409);
      setError(localizedServerMessage(result.payload, result.status, locale, errorCopy));
      return;
    }
    // Disable this editor until refreshed props arrive, preserving sibling drafts.
    setStale(true);
    setLocked(false);
    setShowOverride(false);
    if (requiresExplicitPrice) readSavedQuotation(router, quotationId, result.payload?.currentRevisionSnapshotHash);
    else router.refresh();
  }

  return (
    <div className="mt-2 space-y-1">
      {/* Margin indicator */}
      <div className="flex items-center gap-2">
        <span className="text-xs text-text-3">{copy.price}: {unitPrice}</span>
        {marginPct != null && (
          <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
            floorBreached ? 'bg-tone-critical-bg text-tone-critical-fg' :
            marginPct < 15 ? 'bg-tone-attention-bg text-tone-attention-fg' :
            'bg-tone-success-bg text-tone-success-fg'
          }`}>
            {formatQuotationNumber(marginPct, locale, 1)}% {copy.margin}
            {floorBreached && ` — ${copy.belowFloor}`}
          </span>
        )}
        {overridePrice && (
          <span className="rounded-full bg-tone-info-bg px-1.5 py-0.5 text-[10px] font-medium text-tone-info-fg">
            {copy.override}: {overridePrice} {copy.by} {overrideBy}
          </span>
        )}
      </div>

      {/* Expand waterfall */}
      {waterfall && waterfall.length > 0 && (
        <button
          onClick={() => setExpanded(!expanded)}
          className="text-[11px] text-accent underline-offset-2 hover:underline"
        >
          {expanded ? copy.hideBreakdown : copy.showBreakdown}
        </button>
      )}

      {expanded && waterfall && (
        <div className="rounded-lg border border-border-1 bg-surface-2 p-3">
          <div className="space-y-1">
            {waterfall.map((step, i) => (
              <div key={i} className="flex items-center justify-between text-xs">
                <div className="flex items-center gap-2">
                  <span className={`inline-block h-1.5 w-1.5 rounded-full ${
                    step.type === 'base' ? 'bg-text-3' :
                    step.type === 'discount' ? 'bg-tone-info-fg' :
                    step.type === 'override' ? 'bg-accent' :
                    'bg-tone-critical-fg'
                  }`} />
                  <span className="text-text-2">{stepLabel(step.type, copy)}</span>
                  {step.detail && <span className="text-text-3">({step.detail})</span>}
                </div>
                <div className="flex items-center gap-3 font-mono tabular-nums">
                  {step.type !== 'base' && (
                    <span className={step.value < 0 ? 'text-tone-critical-fg' : step.value > 0 ? 'text-tone-success-fg' : 'text-text-3'}>
                      {step.value >= 0 ? '+' : ''}{formatQuotationNumber(step.value, locale)}
                    </span>
                  )}
                  <span className="font-medium text-text-1">{formatQuotationNumber(step.runningTotal, locale)}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Override button */}
      {canOverride && rowsCommand && !showOverride && (
        <button
          disabled={stale}
          onClick={() => {
            openedCommandRef.current = rowsCommand;
            operationRef.current = null;
            setOverrideValue('');
            setOverrideReasonInput('');
            setShowOverride(true);
          }}
          className="text-[11px] text-text-3 hover:text-text-2"
        >
          {copy.overridePrice}
        </button>
      )}

      {canOverride && rowsCommand && showOverride && (
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="number"
            step="0.01"
            min="0.01"
            aria-label={copy.newPrice}
            disabled={saving || locked || stale}
            value={overrideValue}
            onChange={(e) => setOverrideValue(e.target.value)}
            placeholder={copy.newPrice}
            className="w-24 rounded-lg border border-border-2 bg-surface px-2 py-1 text-xs text-text-1"
          />
          <input
            aria-label={copy.reason}
            maxLength={500}
            disabled={saving || locked || stale}
            value={overrideReasonInput}
            onChange={(e) => setOverrideReasonInput(e.target.value)}
            placeholder={copy.reason}
            className="flex-1 rounded-lg border border-border-2 bg-surface px-2 py-1 text-xs text-text-1"
          />
          <button
            onClick={handleOverride}
            disabled={saving || stale || !validInput}
            className="rounded-input bg-accent px-3 py-1 text-[11px] font-medium text-text-inverse disabled:opacity-50"
          >
            {copy.apply}
          </button>
          <button
            disabled={saving || locked || stale}
            onClick={() => { setShowOverride(false); setError(null); }}
            className="text-[11px] text-text-3"
          >
            {copy.cancel}
          </button>
        </div>
      )}
      {error && <p role="alert" className="text-xs text-tone-critical-fg">{error}</p>}
      {stale && error && <button onClick={() => window.location.reload()} className="text-xs text-accent">{errorCopy.reload}</button>}

      {overrideReason && (
        <p className="text-[10px] text-text-3">{copy.overrideReason}: {overrideReason}</p>
      )}
    </div>
  );
}

function stepLabel(type: PriceWaterfallStep['type'], copy: Copy): string {
  if (type === 'base') return copy.stepBase;
  if (type === 'discount') return copy.stepDiscount;
  if (type === 'override') return copy.stepOverride;
  return copy.stepFloorCheck;
}
