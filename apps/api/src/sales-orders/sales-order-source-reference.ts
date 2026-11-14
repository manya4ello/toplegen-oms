/**
 * What "the same external reference" means for a sales order (BUG-205).
 *
 * A direct sales order carries the customer's own document number — a purchase
 * order number such as `96043195`. Two people entering that same document must
 * land on the same order, so the number needs one canonical form to compare by.
 *
 * The rule is deliberately narrow, and the narrowness is the owner's decision:
 * trim the ends, collapse runs of internal whitespace, fold case. Separators and
 * prefixes survive. `96-043-195` is not `96043195`, and `PO 96043195` is not
 * `96043195` — stripping those would let two genuinely different customer
 * documents collapse into one order, which is the more expensive mistake. The
 * cheaper one, a duplicate that slips through because someone typed the number
 * differently, is visible and correctable.
 *
 * The nearest existing shape in this repository is `normalizeIdentity` in
 * `email-connection.service.ts`, which trims and optionally lower-cases mailbox
 * identities. It does not collapse internal whitespace and carries mailbox
 * validation, so this is written fresh rather than bent to a second purpose.
 *
 * Kept free of Nest imports so it stays a pure unit and can move if the same
 * rule is later needed for purchase orders or shipments.
 */

/** Longer than any real customer document number; guards the index and logs. */
export const MAX_SOURCE_REFERENCE_LENGTH = 200;

export type SourceReferenceResult =
  | { ok: true; value: string }
  | { ok: false; reason: string };

/** Control characters have no place in a document number and break log output. */
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/**
 * The canonical form used for comparison. Returns null for input that cannot be
 * a reference at all, so callers never build a lookup key out of nothing.
 */
export function normalizeSourceReference(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const collapsed = raw.trim().replace(/\s+/g, ' ');
  if (!collapsed) return null;
  return collapsed.toLowerCase();
}

/**
 * Values to use when looking up a canonical source reference in persisted
 * rows. The original BUG-205 migration used PostgreSQL `btrim(text)`, which
 * removes ordinary spaces but not edge tabs/newlines before its whitespace
 * collapse. Those already-backfilled rows therefore have one extra edge
 * space. Search only the four possible forms, alongside the tenant/company
 * predicates; do not rewrite historical data or broaden this into a scan.
 */
export function sourceReferenceNormalizationCandidates(
  raw: unknown,
): string[] {
  const normalized = normalizeSourceReference(raw);
  if (!normalized) return [];

  return [
    ...new Set([
      normalized,
      ` ${normalized}`,
      `${normalized} `,
      ` ${normalized} `,
    ]),
  ];
}

/**
 * Validates and normalizes in one step, naming what is wrong when it is. Use
 * this at the edge; use `normalizeSourceReference` when the value is already
 * known to be present.
 */
export function parseSourceReference(raw: unknown): SourceReferenceResult {
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'sourceReference must be text' };
  }
  if (CONTROL_CHARACTERS.test(raw)) {
    return { ok: false, reason: 'sourceReference contains control characters' };
  }
  const normalized = normalizeSourceReference(raw);
  if (!normalized) {
    return { ok: false, reason: 'sourceReference is required' };
  }
  if (normalized.length > MAX_SOURCE_REFERENCE_LENGTH) {
    return {
      ok: false,
      reason: `sourceReference must be ${MAX_SOURCE_REFERENCE_LENGTH} characters or fewer`,
    };
  }
  return { ok: true, value: normalized };
}

/**
 * The same rule expressed in SQL, for the migration backfill and the read-only
 * collision check. Kept beside the TypeScript so the two cannot drift apart
 * unnoticed: if one changes, this comment and its test are the reminder.
 *
 * `btrim` trims the ends, `regexp_replace(..., '\s+', ' ', 'g')` collapses
 * internal runs, `lower` folds case. Columns in this schema are quoted
 * camelCase, not snake_case.
 */
export const SOURCE_REFERENCE_SQL_EXPRESSION =
  "lower(regexp_replace(btrim(\"sourceReference\"), '\\s+', ' ', 'g'))";
