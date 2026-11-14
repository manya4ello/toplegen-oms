/**
 * Pure helpers for BUG-228: naming a batch or serial on a damage report
 * (shipment-discrepancy-panel.tsx) and on a manual correction
 * (create-movement-button.tsx). Kept framework-free and defensive so a page
 * can call these with whatever the API actually sent, not what the contract
 * promises it will eventually send.
 */

export interface IdentityLike {
  serialNumber: string | null;
  batchNumber: string | null;
}

/** Stable key for a <select> option and for matching a choice back to its row. */
export function identityKey(identity: IdentityLike): string {
  return `${identity.serialNumber ?? ''}|${identity.batchNumber ?? ''}`;
}

/** The human-visible code: the serial, the batch, or both when a product tracks both. */
export function identityCode(identity: IdentityLike): string {
  return [identity.serialNumber, identity.batchNumber].filter(Boolean).join(' / ');
}

/**
 * "LOT-A · годных 3" — the option text the plan specifies, generalized to
 * whatever quantity word the caller passes in (received-and-good on a
 * shipment line; on-hand for a manual correction — two different numbers,
 * so two different words, sharing one formatter). `quantityTemplate` carries
 * a `{n}` placeholder, e.g. "годных {n}".
 */
export function formatIdentityOption(
  identity: IdentityLike,
  quantity: number,
  quantityTemplate: string,
): string {
  return `${identityCode(identity)} · ${quantityTemplate.replace('{n}', String(quantity))}`;
}

function readIdentityLike(raw: unknown): IdentityLike | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  return {
    serialNumber: typeof record.serialNumber === 'string' ? record.serialNumber : null,
    batchNumber: typeof record.batchNumber === 'string' ? record.batchNumber : null,
  };
}

function readNumber(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
}

// ---- Damage report (shipment-discrepancy-panel.tsx) --------------------

export interface ReceivedIdentityOption extends IdentityLike {
  key: string;
  /** receivedQty - damagedQty for this identity on this line (D1). */
  goodQty: number;
}

/**
 * D1: a damage report may only name an identity that actually arrived on
 * this line, and only up to how much of it is still good. `receivedIdentities`
 * comes straight off the shipment workspace response — `Array.isArray` first
 * because an API that has not shipped BUG-228 yet sends no such field at all.
 */
export function receivedIdentityOptions(receivedIdentities: unknown): ReceivedIdentityOption[] {
  const list = Array.isArray(receivedIdentities) ? receivedIdentities : [];
  const options: ReceivedIdentityOption[] = [];
  for (const raw of list) {
    const identity = readIdentityLike(raw);
    if (!identity) continue;
    const record = raw as Record<string, unknown>;
    const goodQty = readNumber(record.receivedQty) - readNumber(record.damagedQty);
    if (goodQty <= 0) continue;
    options.push({ ...identity, goodQty, key: identityKey(identity) });
  }
  return options;
}

/** Whether a shipment line's product is tracked at all (D1/D2), read defensively. */
export function isLineTracked(
  load: { tracksSerial?: unknown; tracksBatch?: unknown } | null | undefined,
): boolean {
  return Boolean(load?.tracksSerial) || Boolean(load?.tracksBatch);
}

// ---- Manual corrections (create-movement-button.tsx) --------------------

export interface OnHandIdentityOption extends IdentityLike {
  key: string;
  onHandQty: number;
}

/**
 * D3: a decrease or a stock count of a tracked product picks from what the
 * ledger already holds for that product. Only identities with stock left
 * are offered — the rest cannot be decreased further or would misreport a
 * count as finding units that are not there.
 */
export function onHandIdentityOptions(identities: unknown): OnHandIdentityOption[] {
  const list = Array.isArray(identities) ? identities : [];
  const options: OnHandIdentityOption[] = [];
  for (const raw of list) {
    const identity = readIdentityLike(raw);
    if (!identity) continue;
    const record = raw as Record<string, unknown>;
    const onHandQty = readNumber(record.onHandQty);
    if (onHandQty <= 0) continue;
    options.push({ ...identity, onHandQty, key: identityKey(identity) });
  }
  return options;
}

/** Batch numbers already on the ledger for this product, for the "suggest existing batches" datalist. */
export function existingBatchNumbers(identities: unknown): string[] {
  const list = Array.isArray(identities) ? identities : [];
  const batches = new Set<string>();
  for (const raw of list) {
    const identity = readIdentityLike(raw);
    if (identity?.batchNumber) batches.add(identity.batchNumber);
  }
  return Array.from(batches);
}

export type CreateMovementType = 'manual_adjustment' | 'write_off' | 'stock_count';
export type CreateMovementDirection = 'increase' | 'decrease';

export type IdentityQuantityRule =
  /** write-off / adjustment-decrease of a serial: exactly one, not user-editable. */
  | 'fixed_one'
  /** stock count of a serial: counted quantity is 0 or 1. */
  | 'zero_or_one'
  /** write-off / adjustment-decrease of a batch: capped by the identity's on-hand quantity. */
  | 'up_to_on_hand'
  /** stock count of a batch: any non-negative counted quantity, exactly like an untracked product. */
  | 'free';

export type IdentityRequirement =
  | { kind: 'none' }
  | { kind: 'pick_existing'; quantity: IdentityQuantityRule }
  | { kind: 'enter_new'; requireSerial: boolean; requireBatch: boolean; fixedQuantityOne: boolean };

/**
 * D3, read for the create-movement form: what a tracked product requires
 * depends on whether stock is leaving (write-off, adjustment down), being
 * counted, or arriving (adjustment up) — not on the movement type alone.
 * An untracked product always gets `{ kind: 'none' }`, so the form behaves
 * exactly as it did before BUG-228 (D3, last sentence).
 */
export function decideIdentityRequirement(params: {
  tracksSerial: boolean;
  tracksBatch: boolean;
  movementType: CreateMovementType;
  direction: CreateMovementDirection;
}): IdentityRequirement {
  const { tracksSerial, tracksBatch, movementType, direction } = params;
  if (!tracksSerial && !tracksBatch) return { kind: 'none' };

  const isDecrease =
    movementType === 'write_off' || (movementType === 'manual_adjustment' && direction === 'decrease');
  const isCount = movementType === 'stock_count';

  if (isDecrease || isCount) {
    const quantity: IdentityQuantityRule = tracksSerial
      ? isCount
        ? 'zero_or_one'
        : 'fixed_one'
      : isCount
        ? 'free'
        : 'up_to_on_hand';
    return { kind: 'pick_existing', quantity };
  }

  // The only remaining case is manual_adjustment with direction 'increase'.
  return {
    kind: 'enter_new',
    requireSerial: tracksSerial,
    requireBatch: tracksBatch,
    fixedQuantityOne: tracksSerial,
  };
}
