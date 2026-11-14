/**
 * Balances states its own rule: an unavailable value is never treated as zero.
 * Reports broke it by printing a server-supplied "0.00" for liquidity that had
 * no snapshots behind it, so cash looked zeroed instead of unknown (BUG-193).
 *
 * Returns the amount only when the picture is genuinely available; otherwise
 * the caller must render the unavailable copy.
 */
export function availableTotal(
  state: 'available' | 'partial' | 'unavailable',
  totalAmount: string | null,
): string | null {
  return state === 'available' ? totalAmount : null;
}

/**
 * One spelling for the base-currency roll-up. The dashboard printed "12,345 ₪"
 * while Balances printed "≈ 12,345 ILS" for the same number, so operators read
 * two systems instead of one figure (BUG-193). The approximation marker belongs
 * on both: the total is converted from several currencies.
 */
export function formatIlsEquivalent(amount: number): string {
  return `≈ ${Math.round(amount).toLocaleString("en-US")} ILS`;
}
