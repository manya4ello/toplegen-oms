import type { ControlledWorkItem } from '@/lib/domain';
import { isBulkCompletable } from './is-bulk-completable';

function workItem(overrides: Partial<ControlledWorkItem>): ControlledWorkItem {
  return {
    kind: 'task',
    id: 'task-1',
    taskNo: 'TASK-1',
    title: 'Follow up',
    status: 'open',
    priority: 'normal',
    dueDate: null,
    notes: null,
    assigneeId: 'user-1',
    assigneeName: 'Owner',
    creatorId: 'user-1',
    creatorName: 'Owner',
    completedAt: null,
    createdAt: '2026-08-03T06:00:00.000Z',
    updatedAt: '2026-08-03T06:00:00.000Z',
    controlVersion: 1,
    processKey: 'general',
    responsibleRoleCode: 'system_admin',
    executorType: 'human',
    executorId: 'user-1',
    executorName: 'Owner',
    nextAction: 'Call customer',
    waitingPartyType: null,
    waitingPartyId: null,
    waitingPartyName: null,
    waitingReason: null,
    sourceType: 'manual',
    sourceId: null,
    sourceLabel: null,
    exceptionReason: null,
    staleAt: null,
    activatedAt: '2026-08-03T06:00:00.000Z',
    companyId: null,
    companyName: null,
    rfqId: null,
    rfqNo: null,
    quotationId: null,
    quotationNo: null,
    salesOrderId: null,
    salesOrderNo: null,
    purchaseOrderId: null,
    purchaseOrderNo: null,
    shipmentId: null,
    shipmentNo: null,
    claimId: null,
    claimNo: null,
    isOverdue: false,
    isStale: false,
    isControlled: true,
    isException: false,
    openAlertCount: 0,
    ...overrides,
  };
}

describe('My Work bulk completion eligibility', () => {
  it('allows controlled open and in-progress tasks', () => {
    expect(isBulkCompletable(workItem({ status: 'open' }))).toBe(true);
    expect(isBulkCompletable(workItem({ status: 'in_progress' }))).toBe(true);
  });

  it('keeps waiting and legacy tasks in their explicit individual workflows', () => {
    expect(isBulkCompletable(workItem({ status: 'waiting' }))).toBe(false);
    expect(
      isBulkCompletable(workItem({ controlVersion: 0, isControlled: false })),
    ).toBe(false);
  });
});
