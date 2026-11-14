export const DEFAULT_SUPPLIER_EVIDENCE_RETENTION_DAYS = 365 * 7;

export function supplierEvidenceRetentionUntil(
  capturedAt = new Date(),
  configured = process.env.SUPPLIER_EVIDENCE_RETENTION_DAYS,
): Date {
  const retentionDays = configured?.trim()
    ? Number(configured)
    : DEFAULT_SUPPLIER_EVIDENCE_RETENTION_DAYS;
  if (
    !Number.isInteger(retentionDays) ||
    retentionDays < 30 ||
    retentionDays > 365 * 100
  ) {
    throw new Error(
      'SUPPLIER_EVIDENCE_RETENTION_DAYS must be an integer from 30 to 36500',
    );
  }
  return new Date(capturedAt.getTime() + retentionDays * 24 * 60 * 60 * 1_000);
}
