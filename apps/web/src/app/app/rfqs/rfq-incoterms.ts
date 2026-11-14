export const INCOTERMS_2020_CODES = [
  "EXW",
  "FCA",
  "CPT",
  "CIP",
  "DAP",
  "DPU",
  "DDP",
  "FAS",
  "FOB",
  "CFR",
  "CIF",
] as const;

export function hasIncompleteRfqIncotermPair(
  code: string,
  place: string,
): boolean {
  return Boolean(code.trim()) !== Boolean(place.trim());
}
