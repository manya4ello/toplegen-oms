import countryCodes from './company-country-codes.json';

export type CompanyCountryOption = { code: string; label: string };
export type CompanyCityOption = { id: string; value: string; label: string };

type CityRow = [number, string, string?, string?, string?, string[]?];
type CityEntry = { row: CityRow; value: string; terms: string[] };

function normalize(text: string) {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function matchRank(terms: string[], query: string): number {
  let rank = 4;
  for (const term of terms) {
    if (term === query) return 0;
    if (term.startsWith(query)) rank = Math.min(rank, 1);
    else if (term.includes(' ' + query)) rank = Math.min(rank, 2);
    else if (term.includes(query)) rank = Math.min(rank, 3);
  }
  return rank;
}

type CountryEntry = { option: CompanyCountryOption; terms: string[] };
const countriesByLocale = new Map<string, CountryEntry[]>();

function countriesForLocale(locale: string) {
  let entries = countriesByLocale.get(locale);
  if (!entries) {
    const names = [...new Set([locale, 'en', 'ru', 'he'])]
      .map(lang => new Intl.DisplayNames([lang], { type: 'region' }));
    entries = countryCodes.map(code => ({
      option: { code, label: names[0]!.of(code) ?? code },
      terms: [code, ...names.map(name => name.of(code) ?? code)].map(normalize),
    })).sort((a, b) => a.option.label.localeCompare(b.option.label, locale));
    countriesByLocale.set(locale, entries);
  }
  return entries;
}

export function searchCompanyCountries(query: string, locale: string): CompanyCountryOption[] {
  const term = normalize(query);
  const entries = countriesForLocale(locale);
  if (!term) return entries.map(entry => entry.option);
  return entries.map(entry => ({ option: entry.option, rank: matchRank(entry.terms, term) }))
    .filter(entry => entry.rank < 4)
    .sort((a, b) => a.rank - b.rank)
    .map(entry => entry.option);
}

// Keystrokes share the selected country's request; switching countries releases the old index.
let currentCountry: { code: string; request: Promise<CityEntry[]> } | undefined;

function citiesForCountry(code: string) {
  if (currentCountry?.code === code) return currentCountry.request;
  const request = fetch('/geography/' + code + '.json')
    .then(async response => {
      if (!response.ok) throw new Error('City directory unavailable');
      const rows: CityRow[] = await response.json();
      return rows.map(row => {
        const value = row[4] ? row[1] + ' (' + row[4] + ')' : row[1];
        const names = [value, row[1], row[2], row[3], ...(row[5] ?? [])];
        return { row, value, terms: [...new Set(names.filter((name): name is string => !!name).map(normalize))] };
      });
    })
    .catch(error => {
      if (currentCountry?.request === request) currentCountry = undefined;
      throw error;
    });
  currentCountry = { code, request };
  return request;
}

export async function searchCompanyCities(
  countryCode: string,
  query: string,
  locale: string,
  signal?: AbortSignal,
): Promise<CompanyCityOption[]> {
  const code = countryCode.trim().toUpperCase();
  const term = normalize(query);
  if (!term || !countryCodes.includes(code)) return [];
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const entries = await citiesForCountry(code);
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const lang = locale.split('-')[0];
  // Source rows are pre-sorted by population. Keep that order within each match rank.
  const buckets: CompanyCityOption[][] = [[], [], [], []];
  for (const { row, value, terms } of entries) {
    const rank = matchRank(terms, term);
    if (rank === 4 || buckets[rank]!.length === 30) continue;
    const [id, primary, ru, he, district] = row;
    const name = (lang === 'ru' ? ru : lang === 'he' ? he : primary) || primary;
    buckets[rank]!.push({ id: String(id), value, label: district ? name + ' (' + district + ')' : name });
    if (buckets[0]!.length === 30) break;
  }
  return buckets.flat().slice(0, 30);
}
