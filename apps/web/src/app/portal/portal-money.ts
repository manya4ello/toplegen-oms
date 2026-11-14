export function formatPortalAmount(value: string): string {
  if (!/\d/.test(value)) return value;

  const numericText = value.replace(/[^0-9.+-]/g, '');
  const amount = Number(numericText);
  if (!Number.isFinite(amount)) return value;

  return amount.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}
