import type { Prisma } from '@prisma/client';
import type { AuthUser, PermissionCode } from '../auth/auth.types';

export type IntakeKind = 'customer_po' | 'supplier_po' | 'inbound_shipment';
export const INTAKE_PERMISSIONS: Record<
  IntakeKind,
  { read: PermissionCode; manage: PermissionCode }
> = {
  customer_po: { read: 'sales_order.read', manage: 'sales_order.manage' },
  supplier_po: { read: 'purchase_order.read', manage: 'purchase_order.write' },
  inbound_shipment: { read: 'shipment.read', manage: 'shipment.write' },
};
export type IntakeJson =
  | null
  | boolean
  | number
  | string
  | IntakeJson[]
  | { [key: string]: IntakeJson };
export type IntakeJsonObject = { [key: string]: IntakeJson };

/** Only attachmentId comes from the client. The manifest chain is server-derived. */
export interface IntakeSourceDescriptor {
  fileId: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  contentHash: string;
  upstreamAttachmentId?: string;
}
export interface IntakeEmailProvenance {
  kind: 'inbound_email';
  attachmentId: string;
  manifestId: string;
  threadId: string;
  messageId: string;
  provider: string;
  connectorId: string;
  providerMessageId: string;
  providerAttachmentId: string | null;
  providerPartPath: string;
  rfcMessageId: string | null;
}
export type IntakeSourceOrigin =
  | { kind: 'manual_upload' }
  | IntakeEmailProvenance;
export interface ReviewedIntakeSource extends IntakeSourceDescriptor {
  origin: IntakeSourceOrigin;
}
export interface IntakeMultipartSource {
  fileId: string;
  file: Express.Multer.File;
}

/** Kind adapters own business validation and the contents of details. */
export interface IntakeReconciliation {
  unmatchedLineIds: string[];
  blockingReasons: string[];
  details: IntakeJsonObject;
}
export interface CreateIntakePreview {
  input: IntakeJsonObject;
  reconciliation: IntakeReconciliation;
  files: IntakeSourceDescriptor[];
}
export interface IntakeCanonicalEntity {
  /** Stable adapter slot; inbound groups use one slot per actual parent PO. */
  slot: string;
  entityType: 'sales_order' | 'purchase_order' | 'shipment';
  entityId: string;
  externalReference?: string;
  parentPurchaseOrderId?: string;
}
export interface ExternalIntakePreview {
  id: string;
  kind: IntakeKind;
  tenantId: string;
  actorUserId: string;
  input: IntakeJsonObject;
  reconciliation: IntakeReconciliation;
  files: ReviewedIntakeSource[];
  previewHash: string;
  expiresAt: string;
  createdAt: string;
  status: 'previewed' | 'expired' | 'applying' | 'applied';
  canonicalEntities: IntakeCanonicalEntity[];
  receipt: IntakeReceipt | null;
}
export interface IntakeApplyRequest {
  previewId: string;
  previewHash: string;
  operationKey: string;
  acknowledgedLineIds: string[];
}
/** Internal capability; never accept this object in an HTTP DTO. */
export interface IntakeLease {
  previewId: string;
  tenantId: string;
  actorUserId: string;
  kind: IntakeKind;
  token: string;
  generation: number;
}
export type IntakeOutcome = 'created' | 'found' | 'unmatched' | 'skipped';
export interface IntakeReceiptEntry {
  outcome: IntakeOutcome;
  sourceReference?: string;
  lineId?: string;
  entity?: IntakeCanonicalEntity;
  reason?: string;
}
export interface IntakeReadySource {
  fileId: string;
  attachmentId: string;
}
export interface CompleteIntakeApply {
  entries: IntakeReceiptEntry[];
  sourceFiles: IntakeReadySource[];
}
export interface IntakeReceipt {
  previewId: string;
  previewHash: string;
  kind: IntakeKind;
  canonicalEntities: IntakeCanonicalEntity[];
  reconciliation: IntakeReconciliation;
  links: Array<IntakeCanonicalEntity & { href: string }>;
  entries: IntakeReceiptEntry[];
  counts: Record<IntakeOutcome, number>;
  files: Array<
    ReviewedIntakeSource & { attachmentId: string; provenanceHash: string }
  >;
  appliedAt: string;
}
export type BeginIntakeApply =
  | { status: 'applied'; receipt: IntakeReceipt }
  | {
      status: 'applying';
      preview: ExternalIntakePreview;
      lease: IntakeLease;
    };

/** Explicit domain adapter context, not a workflow engine or replacement command. */
export interface IntakeAdapterContext {
  preview: ExternalIntakePreview;
  actor: AuthUser;
  lease: IntakeLease;
}
export type IntakeLeasedWrite<T> = (tx: Prisma.TransactionClient) => Promise<T>;
