import { CaptureService } from './capture.service';

describe('CaptureService.correctNonActionable', () => {
  it('appends correction evidence while preserving the controlled task link', async () => {
    const current = {
      id: 'capture-1',
      tenantId: 'tenant-1',
      sourceType: 'email',
      sourceChannel: 'gmail:connector-1',
      externalRef: 'message-1',
      sourceOccurredAt: new Date('2026-08-01T00:00:00.000Z'),
      observedAt: new Date('2026-08-01T00:00:00.000Z'),
      materializedAt: new Date('2026-08-01T00:00:00.000Z'),
      clockStartedAt: new Date('2026-08-01T00:00:00.000Z'),
      clockBasis: 'source_occurred',
      actionability: 'actionable',
      classificationStatus: 'succeeded',
      intentCode: 'other',
      ambiguityJson: null,
      disposition: 'controlled_new',
      dispositionReason: null,
      primaryEntityType: 'inbox_thread',
      primaryEntityId: 'thread-1',
      primaryEntityLabel: 'Delivery failure',
      controlledTaskId: 'task-1',
      controlledAt: new Date('2026-08-01T00:00:00.000Z'),
      escapedDetectedAt: null,
      escapedReason: null,
      version: 3,
      createdAt: new Date('2026-08-01T00:00:00.000Z'),
      updatedAt: new Date('2026-08-01T00:00:00.000Z'),
    };
    const tx = {
      captureRecord: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(current)
          .mockResolvedValueOnce({
            ...current,
            actionability: 'non_actionable',
            classificationStatus: 'not_required',
            intentCode: 'user_no_action_required',
            disposition: 'non_actionable',
            dispositionReason: 'Not business work',
            version: 4,
          }),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      captureEvent: { create: jest.fn(async () => ({})) },
    };
    const service = new CaptureService(
      {} as never,
      { getTenantId: () => 'tenant-1' } as never,
      {} as never,
    );

    const result = await service.correctNonActionable(
      'capture-1',
      {
        reasonCode: 'user_no_action_required',
        reason: 'Not business work',
      },
      {
        actorType: 'human',
        actorId: 'user-1',
        actorName: 'Oleg',
        actorRoleCode: 'system_admin',
        canOverseeTasks: true,
      },
      tx as never,
    );

    expect(result.controlledTaskId).toBe('task-1');
    expect(tx.captureRecord.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ version: 3 }),
        data: expect.objectContaining({
          actionability: 'non_actionable',
          disposition: 'non_actionable',
          version: { increment: 1 },
        }),
      }),
    );
    expect(tx.captureEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventType: 'classification_corrected',
        priorDisposition: 'controlled_new',
        newDisposition: 'non_actionable',
      }),
    });
  });

  it('accepts Inbox-scoped authorization for an employee without oversee permission', async () => {
    const current = {
      id: 'capture-1', tenantId: 'tenant-1', sourceType: 'email', sourceChannel: null,
      externalRef: null, sourceOccurredAt: null, observedAt: new Date(), materializedAt: null,
      clockStartedAt: null, clockBasis: null, actionability: 'actionable',
      classificationStatus: 'failed', intentCode: null, ambiguityJson: null,
      disposition: 'controlled_new', dispositionReason: null,
      primaryEntityType: 'inbox_thread', primaryEntityId: 'thread-1', primaryEntityLabel: null,
      controlledTaskId: null, controlledAt: null, escapedDetectedAt: null, escapedReason: null,
      version: 0, createdAt: new Date(), updatedAt: new Date(),
    };
    const tx = {
      captureRecord: {
        findFirst: jest.fn().mockResolvedValueOnce(current).mockResolvedValueOnce({
          ...current, actionability: 'non_actionable', disposition: 'non_actionable', version: 1,
        }),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      captureEvent: { create: jest.fn(async () => ({})) },
    };
    const service = new CaptureService(
      {} as never,
      { getTenantId: () => 'tenant-1' } as never,
      {} as never,
    );

    await service.correctNonActionable(
      'capture-1',
      { reasonCode: 'user_no_action_required', reason: 'Not business work' },
      {
        actorType: 'human', actorId: 'user-1', actorName: 'Employee',
        actorRoleCode: 'sales_manager', canOverseeTasks: false,
      },
      tx as never,
      { inboxThreadId: 'thread-1' },
    );

    expect(tx.captureRecord.updateMany).toHaveBeenCalledTimes(1);
  });
});
