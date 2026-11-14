import type {
  QuotationApprovalContext,
  QuotationStatus,
} from '@/lib/domain';

export type QuotationApprovalAction = 'request' | 'approve' | 'reject';
export type QuotationApprovalDecisionBlock = 'self' | 'stale' | null;

export interface QuotationApprovalUser {
  id: string;
  roles: string[];
  permissions: string[];
}

export interface QuotationApprovalModelInput {
  approvalRequired: boolean;
  approvalState: string;
  approval: QuotationApprovalContext | null;
  currentRevision: {
    revisionId: string;
    revisionNo: number;
    status: QuotationStatus;
  };
  quotationStatus: QuotationStatus;
  user: QuotationApprovalUser;
}

export interface QuotationApprovalModel {
  canManage: boolean;
  hasApprovalAuthority: boolean;
  exactApprovalRevision: boolean;
  showRequestAction: boolean;
  canRequest: boolean;
  showDecisionActions: boolean;
  canApprove: boolean;
  canReject: boolean;
  decisionBlock: QuotationApprovalDecisionBlock;
  canSend: boolean;
}

export function buildQuotationApprovalModel(
  input: QuotationApprovalModelInput,
): QuotationApprovalModel {
  const canManage = input.user.permissions.includes('quotation.manage');
  const hasApprovalAuthority = input.user.permissions.includes(
    'quotation.approve',
  );
  const exactApprovalRevision = Boolean(
    input.approval &&
      input.approval.revisionId === input.currentRevision.revisionId &&
      input.approval.revisionNo === input.currentRevision.revisionNo,
  );
  const terminal = ['sent', 'accepted', 'expired'].includes(
    input.quotationStatus,
  );
  const activeApproval =
    input.approvalState === 'requested' || input.approvalState === 'approved';
  const canRequest =
    canManage && input.approvalRequired && !activeApproval && !terminal;
  const showDecisionActions =
    hasApprovalAuthority && input.approvalState === 'requested';

  let decisionBlock: QuotationApprovalDecisionBlock = null;
  if (showDecisionActions && !exactApprovalRevision) {
    decisionBlock = 'stale';
  } else if (
    showDecisionActions &&
    input.approval?.requestedBy.userId === input.user.id
  ) {
    decisionBlock = 'self';
  }

  const canDecide = showDecisionActions && decisionBlock === null;
  const sendableRevision = ['draft', 'approved', 'partially_revised'].includes(
    input.currentRevision.status,
  );
  const exactApprovalForSend = Boolean(
    exactApprovalRevision &&
      input.approvalState === 'approved' &&
      input.approval?.state === 'approved',
  );

  return {
    canManage,
    hasApprovalAuthority,
    exactApprovalRevision,
    showRequestAction: canManage && input.approvalRequired,
    canRequest,
    showDecisionActions,
    canApprove: canDecide,
    canReject: canDecide,
    decisionBlock,
    canSend:
      canManage &&
      sendableRevision &&
      (!input.approvalRequired || exactApprovalForSend),
  };
}

export interface QuotationApprovalIntent {
  action: QuotationApprovalAction;
  quotationId: string;
  revisionId: string;
  revisionNo: number;
  revisionSnapshotHash?: string;
  reason?: string;
}

export interface QuotationApprovalOperation {
  key: string;
  fingerprint: string;
}

function approvalIntentFingerprint(intent: QuotationApprovalIntent): string {
  return JSON.stringify({
    action: intent.action,
    quotationId: intent.quotationId,
    revisionId: intent.revisionId,
    revisionNo: intent.revisionNo,
    revisionSnapshotHash: intent.revisionSnapshotHash ?? null,
    reason: intent.reason?.trim() || null,
  });
}

export function prepareQuotationApprovalOperation(
  stored: QuotationApprovalOperation | null,
  intent: QuotationApprovalIntent,
  createKey: () => string = () => crypto.randomUUID(),
): QuotationApprovalOperation {
  const fingerprint = approvalIntentFingerprint(intent);
  if (stored?.fingerprint === fingerprint && stored.key.trim()) {
    return stored;
  }
  return { key: createKey(), fingerprint };
}

export function parseQuotationApprovalOperation(
  value: string | null,
): QuotationApprovalOperation | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as Partial<QuotationApprovalOperation>;
    return typeof parsed.key === 'string' &&
      parsed.key.length > 0 &&
      typeof parsed.fingerprint === 'string' &&
      parsed.fingerprint.length > 0
      ? { key: parsed.key, fingerprint: parsed.fingerprint }
      : null;
  } catch {
    return null;
  }
}
