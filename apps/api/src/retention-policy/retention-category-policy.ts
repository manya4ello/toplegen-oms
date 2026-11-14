/** Owner-approved operational policy; not a statement of statutory minima. */
export const RETENTION_POLICY_VERSION = '2026-10-22/v1';
export const RETENTION_REPORT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export type RetentionAction = 'payload_cleanup' | 'operator_review' | 'preserve' | 'delegated_existing';
export type RetentionPeriod =
  | { unit: 'hours' | 'days' | 'calendar_months'; value: number }
  | { unit: 'immediate' | 'none' | 'artifact_deadline' | 'backup_rotation' };

export interface RetentionCategory {
  id: string;
  action: RetentionAction;
  event: string;
  period: RetentionPeriod;
  preservation: string;
}

export const RETENTION_CATEGORIES = [
  { id: 'one_time_credentials', action: 'payload_cleanup', event: 'first_used_cancelled_or_expired', period: { unit: 'hours', value: 24 }, preservation: 'Live recovery grants and required reuse/deny markers survive.' },
  { id: 'telegram_candidates', action: 'payload_cleanup', event: 'challenge_expired_cancelled_or_completed', period: { unit: 'hours', value: 24 }, preservation: 'Active bindings and generation/replay protection survive.' },
  { id: 'credential_history', action: 'payload_cleanup', event: 'all_grant_access_refresh_and_reuse_windows_ended', period: { unit: 'days', value: 90 }, preservation: 'Active credentials, required reuse hashes, identity tombstones and security audit survive.' },
  { id: 'unused_erasure_preview', action: 'payload_cleanup', event: 'unused_preview_expired', period: { unit: 'hours', value: 24 }, preservation: 'Running/unknown outcomes and operation key/digest survive.' },
  { id: 'completed_erasure_payload', action: 'payload_cleanup', event: 'operation_successfully_completed', period: { unit: 'days', value: 30 }, preservation: 'Minimal receipts, exceptions and duplicate-execution protection survive.' },
  { id: 'temporary_uploads', action: 'payload_cleanup', event: 'last_confirmed_upload_activity', period: { unit: 'days', value: 7 }, preservation: 'Any attachment reference, active lease, upload, scan or extraction excludes cleanup.' },
  { id: 'personal_caches', action: 'payload_cleanup', event: 'source_erasure_confirmed', period: { unit: 'immediate' }, preservation: 'Invalidate within the native operation; stale workers cannot republish erased values.' },
  { id: 'expired_private_payload', action: 'payload_cleanup', event: 'contract_expires_at', period: { unit: 'hours', value: 24 }, preservation: 'Business keys/outcomes, financial/stock receipts, sent documents and supplier evidence survive.' },
  { id: 'terminal_private_payload_without_ttl', action: 'payload_cleanup', event: 'use_confirmed_completed', period: { unit: 'days', value: 7 }, preservation: 'Unknown outcomes and required business keys/outcomes survive.' },
  { id: 'diagnostic_logs', action: 'payload_cleanup', event: 'event_recorded', period: { unit: 'days', value: 30 }, preservation: 'Only diagnostics; security, business documents and audit are separate.' },
  { id: 'security_events', action: 'payload_cleanup', event: 'event_recorded', period: { unit: 'calendar_months', value: 24 }, preservation: 'Investigation/incident holds block cleanup; legal consent evidence is not a security log.' },
  { id: 'disabled_users', action: 'operator_review', event: 'later_of_explicit_disable_and_obligations_ended', period: { unit: 'days', value: 90 }, preservation: 'No automatic account deletion; historical references and identity protection survive.' },
  { id: 'inactive_business_material', action: 'operator_review', event: 'later_of_last_confirmed_contact_and_all_obligations_ended', period: { unit: 'calendar_months', value: 24 }, preservation: 'Only exact operator-selected personal fields/files; unknown dates require review.' },
  { id: 'protected_business_evidence', action: 'preserve', event: 'annual_policy_review', period: { unit: 'calendar_months', value: 12 }, preservation: 'Never auto-delete financial documents, sent quotations, legal evidence or business audit, including evidentiary IP/userAgent.' },
  { id: 'minimal_erasure_receipts', action: 'preserve', event: 'erasure_confirmed', period: { unit: 'none' }, preservation: 'No automatic deletion of the minimal proof or restore replay selectors.' },
  { id: 'supplier_evidence', action: 'delegated_existing', event: 'immutable_retention_until', period: { unit: 'artifact_deadline' }, preservation: 'Existing artifact sweep only; provenance/hash/offer/audit survive, deadline unchanged.' },
  { id: 'backups', action: 'delegated_existing', event: 'complete_set_created_utc', period: { unit: 'backup_rotation' }, preservation: '2 local; 7 daily/4 weekly/3 monthly offsite; preserve last viable set on failure. Replay confirmed erasures before admitting restored application.' },
] as const satisfies readonly RetentionCategory[];

export type RetentionCategoryId = typeof RETENTION_CATEGORIES[number]['id'];

/** UTC calendar arithmetic clamps month ends; a month is not thirty days. */
export function retentionDeadline(eventAt: Date, period: RetentionPeriod): Date | null {
  if (!Number.isFinite(eventAt.getTime())) return null;
  if (period.unit === 'immediate') return new Date(eventAt);
  if (period.unit === 'hours' || period.unit === 'days') {
    return new Date(eventAt.getTime() + period.value * (period.unit === 'hours' ? 3600000 : 86400000));
  }
  if (period.unit !== 'calendar_months') return null;
  const result = new Date(eventAt);
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + period.value);
  const lastDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
  result.setUTCDate(Math.min(day, lastDay));
  return result;
}
