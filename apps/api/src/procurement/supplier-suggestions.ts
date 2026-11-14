/**
 * Finding the supplier a request already names (FEAT-139).
 *
 * RFQ-2026-0010 arrived with "8 Pelton cutter positions" in the covering note
 * and eight Pelton part codes in the lines. A buyer reads that in a second; the
 * screen offered nothing, because the only supplier it knew how to propose was
 * one already linked to a catalogued product.
 *
 * This is deliberately a citation, not a guess. We match whole words against
 * the names and aliases the tenant itself recorded for its suppliers, and we
 * hand back the text that matched so the buyer can see why the suggestion
 * appeared and overrule it. Nothing here selects a supplier on its own.
 */

export interface SuggestableSupplier {
  id: string;
  displayName: string;
  aliases: string[];
}

export interface NamedSupplierMatch {
  supplierCompanyId: string;
  supplierCompanyName: string;
  /** The name or alias that matched, as the tenant spelled it. */
  matchedTerm: string;
}

/**
 * Short names produce noise, not evidence: a two-letter alias matches half the
 * part codes in a metalworking catalogue.
 */
const MIN_TERM_LENGTH = 3;

/**
 * Split on everything that is not a letter or digit, so a name found inside a
 * part code (`SCRT006006CVM`) does not count while one standing on its own —
 * or separated by punctuation, as in "Pelton-cutter" — does.
 */
function tokenize(text: string): Set<string> {
  return new Set(
    text
      .toLocaleLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean),
  );
}

function candidateTerms(supplier: SuggestableSupplier): string[] {
  return [supplier.displayName, ...supplier.aliases]
    .map((term) => term?.trim())
    .filter((term): term is string => Boolean(term));
}

/**
 * A term matches when every one of its own words appears in the request. That
 * lets "Pelton" match, and "Pelton Precision Tools Ltd" match a note that spells
 * the company out, without either matching on the word "Tools" alone.
 */
function termAppearsIn(term: string, words: Set<string>): boolean {
  const termWords = [...tokenize(term)].filter(
    (word) => word.length >= MIN_TERM_LENGTH,
  );
  if (termWords.length === 0) return false;
  return termWords.every((word) => words.has(word));
}

export function findSuppliersNamedInText(
  text: string,
  suppliers: readonly SuggestableSupplier[],
): NamedSupplierMatch[] {
  const words = tokenize(text ?? '');
  if (words.size === 0) return [];

  const matches: NamedSupplierMatch[] = [];
  for (const supplier of suppliers) {
    // Prefer the longest matching term: if both "Pelton" and "Pelton Precision"
    // are recorded, the fuller one is the better evidence to show.
    const matched = candidateTerms(supplier)
      .filter((term) => termAppearsIn(term, words))
      .sort((left, right) => right.length - left.length)[0];
    if (matched) {
      matches.push({
        supplierCompanyId: supplier.id,
        supplierCompanyName: supplier.displayName,
        matchedTerm: matched,
      });
    }
  }
  return matches.sort((left, right) =>
    left.supplierCompanyName.localeCompare(right.supplierCompanyName),
  );
}
