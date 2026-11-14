import type { Prisma, PrismaClient } from '@prisma/client';
import type { PrismaService } from '../database/prisma.service';
import type { TaskWaitingPartyType } from '../tasks/tasks.types';

export const CAPTURE_SOURCE_TYPES = [
  'email',
  'messenger',
  'mcp',
  'portal',
  'file',
  'phone',
  'offline',
] as const;
export type CaptureSourceType = (typeof CAPTURE_SOURCE_TYPES)[number];

export const CAPTURE_ACTIONABILITY = [
  'unknown',
  'actionable',
  'non_actionable',
] as const;
export type CaptureActionability = (typeof CAPTURE_ACTIONABILITY)[number];

export const CAPTURE_CLASSIFICATION_STATUSES = [
  'pending',
  'succeeded',
  'needs_clarification',
  'failed',
  'not_required',
  'deferred',
] as const;
export type CaptureClassificationStatus =
  (typeof CAPTURE_CLASSIFICATION_STATUSES)[number];

export const CAPTURE_DISPOSITIONS = [
  'controlled_new',
  'controlled_existing',
  'clarification_visible',
  'non_actionable',
  'duplicate',
  'denied',
  'unsupported',
  'failed_visible',
  'history_deferred',
  'escaped',
] as const;
export type CaptureDisposition = (typeof CAPTURE_DISPOSITIONS)[number];

export const CAPTURE_INTERVENTION_CAUSES = [
  'product_failure',
  'missing_automation',
  'insufficient_permission',
  'model_output',
  'legitimate_manager_decision',
  'external_dependency',
  'data_quality',
  'unknown',
] as const;
export type CaptureInterventionCause =
  (typeof CAPTURE_INTERVENTION_CAUSES)[number];

export type CaptureAvailability = 'available' | 'partial' | 'unavailable';
export type CaptureActorType = 'human' | 'ai' | 'system';
export type CaptureDbClient =
  | Prisma.TransactionClient
  | PrismaClient
  | PrismaService;

export interface CaptureActor {
  actorType: CaptureActorType;
  actorId?: string | null;
  actorName: string;
  actorRoleCode?: string | null;
  canOverseeTasks?: boolean;
}

export interface CaptureReceiveInput {
  sourceType: CaptureSourceType;
  sourceChannel?: string;
  deduplicationKey: string;
  dedupNamespace?: string;
  requestFingerprint: string;
  externalRef?: string;
  sourceOccurredAt?: string;
  clockStartedAt?: string;
  clockBasis?: string;
  sourceRunId?: string;
}

export interface CaptureReceiveResult {
  capture: CaptureRecordItem;
  reserved: boolean;
  duplicate: boolean;
  requiresProcessing: boolean;
}

export interface ObserveCaptureSourceBatchInput {
  sourceType: CaptureSourceType;
  sourceChannel?: string;
  dedupNamespace?: string;
  coverageKind: string;
  windowFrom: string;
  windowTo: string;
  watermarkBefore?: string;
  watermarkAfter?: string;
  observations: Array<{
    deduplicationKey: string;
    externalRef?: string;
    sourceOccurredAt?: string;
  }>;
}

export interface ObserveCaptureSourceBatchResult {
  sourceRunId: string | null;
  observedDeduplicationKeys: string[];
}

export interface ClassifyCaptureInput {
  actionability: CaptureActionability;
  status: CaptureClassificationStatus;
  intentCode?: string | null;
  method?: string | null;
  version?: string | null;
  confidence?: number | null;
  ambiguity?: Record<string, unknown> | null;
}

export interface VisibleCaptureFailureInput {
  reason: string;
  title?: string;
  nextAction?: string;
  responsibleRoleCode?: string;
  assigneeId?: string;
  processKey?: string;
  sourceLabel?: string;
}

export interface LinkCaptureOperationalInput {
  entityType: string;
  entityId: string;
  entityLabel?: string | null;
  role: 'source' | 'primary' | 'related' | 'created';
}

export interface EnsureControlledCaptureInput {
  title: string;
  nextAction: string;
  detail?: string;
  sourceLabel?: string;
  responsibleRoleCode?: string;
  assigneeId?: string;
  processKey?: string;
  dueAt?: string;
  exceptionReason?: string;
  waitingPartyType?: TaskWaitingPartyType;
  waitingPartyId?: string;
  waitingPartyName?: string;
  waitingReason?: string;
  existingTaskId?: string;
  disposition?:
    | 'controlled_new'
    | 'controlled_existing'
    | 'clarification_visible';
}

export interface RecordCaptureInterventionInput {
  cause: CaptureInterventionCause;
  detail?: Record<string, unknown>;
}

export interface MarkCaptureEscapedInput {
  reason: string;
  detectedAt?: string;
}

export interface CaptureListQuery {
  limit: number;
  offset: number;
  sourceType?: CaptureSourceType;
  disposition?: CaptureDisposition;
  actionability?: CaptureActionability;
  from?: string;
  to?: string;
}

export interface CaptureMetricsQuery {
  from: string;
  to: string;
  sourceType?: CaptureSourceType;
}

export interface FreezeCaptureBaselineInput extends CaptureMetricsQuery {
  label: string;
}

export interface CaptureRecordItem {
  id: string;
  sourceType: CaptureSourceType;
  sourceChannel: string | null;
  externalRef: string | null;
  sourceOccurredAt: string | null;
  observedAt: string;
  materializedAt: string | null;
  clockStartedAt: string | null;
  clockBasis: string | null;
  actionability: CaptureActionability;
  classificationStatus: CaptureClassificationStatus;
  intentCode: string | null;
  ambiguity: Record<string, unknown> | null;
  disposition: CaptureDisposition | null;
  dispositionReason: string | null;
  primaryEntityType: string | null;
  primaryEntityId: string | null;
  primaryEntityLabel: string | null;
  controlledTaskId: string | null;
  controlledAt: string | null;
  escapedDetectedAt: string | null;
  escapedReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CaptureRecordDetail extends CaptureRecordItem {
  events: Array<{
    id: string;
    eventType: string;
    actorType: CaptureActorType;
    actorId: string | null;
    actorName: string;
    actorRoleCode: string | null;
    interventionCause: CaptureInterventionCause | null;
    detail: Record<string, unknown> | null;
    occurredAt: string;
  }>;
  operationalLinks: Array<{
    id: string;
    entityType: string;
    entityId: string;
    entityLabel: string | null;
    role: LinkCaptureOperationalInput['role'];
    createdAt: string;
  }>;
}

export interface CaptureListResponse {
  items: CaptureRecordItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface CaptureMetricItem {
  code: string;
  availability: CaptureAvailability;
  value: number | null;
  unit: 'ratio' | 'count' | 'milliseconds';
  numerator: number | null;
  denominator: number | null;
  sampleSize: number | null;
  unavailableReason: string | null;
  numeratorCaptureIds: string[];
  denominatorCaptureIds: string[];
  contributions: Array<{ captureId: string; value: number }>;
}

export interface CaptureMetricsResponse {
  window: { from: string; to: string };
  availability: CaptureAvailability;
  unavailableReason: string | null;
  sourceFreshnessAt: string | null;
  metrics: CaptureMetricItem[];
}

export interface CaptureBaselineDetail {
  id: string;
  label: string;
  windowFrom: string;
  windowTo: string;
  definitionVersion: string;
  availability: CaptureAvailability;
  unavailableReason: string | null;
  frozenAt: string | null;
  createdAt: string;
  createdByUserId: string | null;
  createdByName: string;
  metrics: CaptureMetricItem[];
}
