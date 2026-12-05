const amountFormat = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatPortalAmount(value: string): string {
  const numericText = value.replace(/[^0-9.+-]/g, '');
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(numericText)) return value;
  // ECMA-402 formats decimal strings exactly. TypeScript's Intl overload omits strings.
  const format = amountFormat.format as (value: string | number | bigint) => string;
  return format(numericText);
}
