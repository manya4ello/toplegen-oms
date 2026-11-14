import type { ContractItem, ContractKind, ContractStatus } from '@/lib/domain';
import type { Dict, Locale } from '@/lib/i18n';

export type ContractsCopy = Dict['pages']['contracts'];

const DATE_LOCALE: Record<Locale, string> = {
  ru: 'ru-RU',
  en: 'en-GB',
  he: 'he-IL',
};

export function contractStatusLabel(
  status: ContractStatus,
  copy: ContractsCopy,
): string {
  return copy.status[status] ?? status;
}

export function contractKindLabel(kind: ContractKind, copy: ContractsCopy): string {
  return copy.kind[kind] ?? kind;
}

/**
 * StatusBadge auto-detects a tone from the raw enum value, but its built-in
 * map has no entries for `closed` or `voided` — both would silently fall
 * back to the same neutral tone as `draft`, and a voided contract reads as
 * routine rather than as a correction. Pass this explicitly instead of
 * relying on the fallback.
 */
export function contractStatusVariant(
  status: ContractStatus,
): 'success' | 'neutral' | 'danger' {
  if (status === 'active') return 'success';
  if (status === 'voided') return 'danger';
  return 'neutral';
}

export function formatContractDate(value: string | null, locale: Locale): string {
  if (!value) return '—';
  // Contract dates are calendar days stored as midnight UTC; formatting them in
  // the reader's time zone would show the previous day west of Greenwich.
  return new Intl.DateTimeFormat(DATE_LOCALE[locale], {
    dateStyle: 'medium',
    timeZone: 'UTC',
  }).format(
    new Date(value),
  );
}

/**
 * Compact "from – until" text for the contracts table, where a labeled pair
 * of rows (as on the detail page) would not fit one column.
 */
export function contractValidityRangeText(
  validFrom: string | null,
  validUntil: string | null,
  locale: Locale,
): string {
  if (!validFrom && !validUntil) return '—';
  if (validFrom && validUntil) {
    return `${formatContractDate(validFrom, locale)} – ${formatContractDate(validUntil, locale)}`;
  }
  if (validFrom) return `${formatContractDate(validFrom, locale)} –`;
  return `– ${formatContractDate(validUntil, locale)}`;
}

/**
 * `isExpired` is computed server-side from `status` and `validUntil` as of
 * "today" (D3) — this never re-derives it, only decides what marker text to
 * show for it, so the detail page and the tab table agree with each other
 * and with the server on what counts as expired.
 */
export function contractExpiredMarker(
  isExpired: boolean,
  copy: ContractsCopy,
): string | null {
  return isExpired ? copy.expiredMarker : null;
}

export function formatContractCeiling(
  ceilingAmount: string | null,
  currencyCode: string | null,
  locale: Locale,
): string {
  if (!ceilingAmount || !currencyCode) return '—';
  const amount = Number(ceilingAmount);
  if (!Number.isFinite(amount)) return `${currencyCode} ${ceilingAmount}`;
  try {
    return new Intl.NumberFormat(DATE_LOCALE[locale], {
      style: 'currency',
      currency: currencyCode,
      currencyDisplay: 'code',
    }).format(amount);
  } catch {
    // currencyCode passed the API's ^[A-Z]{3}$ shape check but is not a real
    // ISO 4217 code Intl recognizes — fall back rather than let the page throw.
    return `${currencyCode} ${amount.toFixed(2)}`;
  }
}

export function contractCreatedByText(contract: ContractItem, locale: Locale): string {
  return `${contract.createdByName} · ${formatContractDate(contract.createdAt, locale)}`;
}

export function contractVoidedByText(contract: ContractItem, locale: Locale): string {
  const who = contract.voidedByName ?? '—';
  const when = contract.voidedAt ? formatContractDate(contract.voidedAt, locale) : '';
  return when ? `${who} · ${when}` : who;
}
