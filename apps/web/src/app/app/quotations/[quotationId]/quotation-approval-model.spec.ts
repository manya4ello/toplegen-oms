import type { QuotationApprovalContext } from '@/lib/domain';
import {
  buildQuotationApprovalModel,
  prepareQuotationApprovalOperation,
} from './quotation-approval-model';

const approval: QuotationApprovalContext = {
  revisionId: 'revision-2',
  revisionNo: 2,
  revisionSnapshotHash: 'hash-2',
  state: 'requested',
  requestedBy: {
    userId: 'sales-1',
    login: 'sales',
    displayName: 'Sales Manager',
  },
  requestedAt: '2026-07-14T08:00:00.000Z',
  reasonSnapshot: 'Low margin',
  policySnapshot: {
    approvalRequired: true,
    approvalReason: 'Low margin',
    currencyCode: 'USD',
    totalAmount: '1200.00',
    watchLinesCount: 0,
    thinLinesCount: 1,
  },
};

describe('quotation approval UI model', () => {
  it('lets a sales manager request but never decide', () => {
    const model = buildQuotationApprovalModel({
      approvalRequired: true,
      approvalState: 'required',
      approval: null,
      currentRevision: { revisionId: 'revision-2', revisionNo: 2, status: 'draft' },
      quotationStatus: 'draft',
      user: {
        id: 'sales-1',
        roles: ['sales_manager'],
        permissions: ['quotation.manage'],
      },
    });

    expect(model.canRequest).toBe(true);
    expect(model.showDecisionActions).toBe(false);
    expect(model.canApprove).toBe(false);
    expect(model.canReject).toBe(false);
    expect(model.canSend).toBe(false);
  });

  it('lets an independent custom-role approver decide an exact pending revision', () => {
    const model = buildQuotationApprovalModel({
      approvalRequired: true,
      approvalState: 'requested',
      approval,
      currentRevision: {
        revisionId: approval.revisionId,
        revisionNo: approval.revisionNo,
        status: 'pending_approval',
      },
      quotationStatus: 'pending_approval',
      user: {
        id: 'custom-approver-1',
        roles: ['tenant_quotation_approver'],
        permissions: ['quotation.approve'],
      },
    });

    expect(model.hasApprovalAuthority).toBe(true);
    expect(model.showDecisionActions).toBe(true);
    expect(model.canApprove).toBe(true);
    expect(model.canReject).toBe(true);
    expect(model.decisionBlock).toBeNull();
  });

  it('does not infer approval authority from a system role without permission', () => {
    const model = buildQuotationApprovalModel({
      approvalRequired: true,
      approvalState: 'requested',
      approval,
      currentRevision: {
        revisionId: approval.revisionId,
        revisionNo: approval.revisionNo,
        status: 'pending_approval',
      },
      quotationStatus: 'pending_approval',
      user: {
        id: 'director-1',
        roles: ['director'],
        permissions: ['quotation.manage'],
      },
    });

    expect(model.hasApprovalAuthority).toBe(false);
    expect(model.showDecisionActions).toBe(false);
    expect(model.canApprove).toBe(false);
    expect(model.canReject).toBe(false);
  });

  it('shows but disables self-decision and stale-revision decisions', () => {
    const self = buildQuotationApprovalModel({
      approvalRequired: true,
      approvalState: 'requested',
      approval,
      currentRevision: {
        revisionId: approval.revisionId,
        revisionNo: approval.revisionNo,
        status: 'pending_approval',
      },
      quotationStatus: 'pending_approval',
      user: {
        id: approval.requestedBy.userId,
        roles: ['director'],
        permissions: ['quotation.manage', 'quotation.approve'],
      },
    });
    const stale = buildQuotationApprovalModel({
      approvalRequired: true,
      approvalState: 'requested',
      approval,
      currentRevision: { revisionId: 'revision-3', revisionNo: 3, status: 'draft' },
      quotationStatus: 'draft',
      user: {
        id: 'director-1',
        roles: ['director'],
        permissions: ['quotation.manage', 'quotation.approve'],
      },
    });

    expect(self.showDecisionActions).toBe(true);
    expect(self.canApprove).toBe(false);
    expect(self.decisionBlock).toBe('self');
    expect(stale.canApprove).toBe(false);
    expect(stale.decisionBlock).toBe('stale');
  });

  it('allows send only for the exact server-approved current revision', () => {
    const approved = { ...approval, state: 'approved' as const };
    const exact = buildQuotationApprovalModel({
      approvalRequired: true,
      approvalState: 'approved',
      approval: approved,
      currentRevision: {
        revisionId: approved.revisionId,
        revisionNo: approved.revisionNo,
        status: 'approved',
      },
      quotationStatus: 'approved',
      user: {
        id: 'sales-2',
        roles: ['sales_manager'],
        permissions: ['quotation.manage'],
      },
    });
    const stale = buildQuotationApprovalModel({
      approvalRequired: true,
      approvalState: 'approved',
      approval: approved,
      currentRevision: { revisionId: 'revision-3', revisionNo: 3, status: 'draft' },
      quotationStatus: 'draft',
      user: {
        id: 'sales-2',
        roles: ['sales_manager'],
        permissions: ['quotation.manage'],
      },
    });

    expect(exact.canSend).toBe(true);
    expect(stale.canSend).toBe(false);
  });
});

describe('quotation approval operation identity', () => {
  it('reuses one key for an intentional retry of the same command', () => {
    const intent = {
      action: 'reject' as const,
      quotationId: 'quotation-1',
      revisionId: 'revision-2',
      revisionNo: 2,
      revisionSnapshotHash: 'a'.repeat(64),
      reason: 'Raise the margin',
    };
    const first = prepareQuotationApprovalOperation(null, intent, () => 'key-1');
    const retry = prepareQuotationApprovalOperation(first, intent, () => 'key-2');

    expect(retry.key).toBe('key-1');
    expect(retry.fingerprint).toBe(first.fingerprint);
  });

  it('creates a new key when the revision or rejection reason changes', () => {
    const first = prepareQuotationApprovalOperation(
      null,
      {
        action: 'reject',
        quotationId: 'quotation-1',
        revisionId: 'revision-2',
        revisionNo: 2,
        revisionSnapshotHash: 'a'.repeat(64),
        reason: 'Raise the margin',
      },
      () => 'key-1',
    );
    const changed = prepareQuotationApprovalOperation(
      first,
      {
        action: 'reject',
        quotationId: 'quotation-1',
        revisionId: 'revision-2',
        revisionNo: 2,
        revisionSnapshotHash: 'a'.repeat(64),
        reason: 'Correct payment terms',
      },
      () => 'key-2',
    );

    expect(changed.key).toBe('key-2');
    expect(changed.fingerprint).not.toBe(first.fingerprint);
  });

  it('creates a new request key when the viewed revision snapshot changes', () => {
    const first = prepareQuotationApprovalOperation(
      null,
      {
        action: 'request',
        quotationId: 'quotation-1',
        revisionId: 'revision-2',
        revisionNo: 2,
        revisionSnapshotHash: 'a'.repeat(64),
      },
      () => 'key-1',
    );
    const changed = prepareQuotationApprovalOperation(
      first,
      {
        action: 'request',
        quotationId: 'quotation-1',
        revisionId: 'revision-2',
        revisionNo: 2,
        revisionSnapshotHash: 'b'.repeat(64),
      },
      () => 'key-2',
    );

    expect(changed.key).toBe('key-2');
  });
});
