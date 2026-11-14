export function truncateUnicodeText(
  value: string,
  maxCodePoints: number,
): string {
  if (!Number.isSafeInteger(maxCodePoints) || maxCodePoints < 0) {
    throw new RangeError('maxCodePoints must be a non-negative safe integer');
  }
  return Array.from(value).slice(0, maxCodePoints).join('');
}
