/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { CaptureService } from './capture.service';
import type { CaptureActor, CaptureReceiveInput } from './capture.types';

const tenantId = '11111111-1111-4111-8111-111111111111';
const otherTenantId = '22222222-2222-4222-8222-222222222222';
const actor: CaptureActor = {
  actorType: 'system',
  actorName: 'Capture worker',
};

function createHarness(options: { rollbackTransactions?: boolean } = {}) {
  const records: Array<Record<string, any>> = [];
  const events: Array<Record<string, any>> = [];
  const sourceRuns: Array<Record<string, any>> = [];
  const baselines: Array<Record<string, any>> = [];
  const metrics: Array<Record<string, any>> = [];
  const evidence: Array<Record<string, any>> = [];
  const taskRows: Array<Record<string, any>> = [];

  const matchesWorkerScope = (
    record: Record<string, any>,
    where: Record<string, any>,
  ) => {
    if (!where.OR) return true;
    return where.OR.some((clause: Record<string, any>) => {
      const eventFilter = clause.events?.some;
      if (eventFilter) {
        return events.some(
          (event) =>
            event.captureId === record.id &&
            event.eventType === eventFilter.eventType &&
            event.actorId === eventFilter.actorId,
        );
      }
      const taskFilter = clause.controlledTask?.is?.OR;
      if (taskFilter) {
        const task = taskRows.find(
          (entry) => entry.id === record.controlledTaskId,
        );
        return Boolean(
          task &&
          taskFilter.some((owner: Record<string, any>) =>
            Object.entries(owner).every(([key, value]) => task[key] === value),
          ),
        );
      }
      return false;
    });
  };

  const captureRecord = {
    findFirst: jest.fn(
      async ({ where }: { where: Record<string, any> }) =>
        records.find(
          (row) =>
            (!where.id || row.id === where.id) &&
            row.tenantId === where.tenantId &&
            (!where.sourceType || row.sourceType === where.sourceType) &&
            (!where.dedupNamespace ||
              row.dedupNamespace === where.dedupNamespace) &&
            (!where.dedupKeyHash || row.dedupKeyHash === where.dedupKeyHash) &&
            matchesWorkerScope(row, where),
        ) ?? null,
    ),
    create: jest.fn(async ({ data }: { data: Record<string, any> }) => {
      if (
        records.some(
          (row) =>
            row.tenantId === data.tenantId &&
            row.sourceType === data.sourceType &&
            row.dedupNamespace === data.dedupNamespace &&
            row.dedupKeyHash === data.dedupKeyHash,
        )
      ) {
        throw Object.assign(new Error('duplicate'), { code: 'P2002' });
      }
      const now = new Date();
      const row = {
        actionability: 'unknown',
        classificationStatus: 'pending',
        disposition: null,
        ambiguityJson: null,
        controlledTaskId: null,
        controlledAt: null,
        primaryEntityType: null,
        primaryEntityId: null,
        escapedDetectedAt: null,
        escapedReason: null,
        version: 0,
        createdAt: now,
        updatedAt: now,
        observedAt: now,
        ...data,
      };
      records.push(row);
      return row;
    }),
    update: jest.fn(
      async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Record<string, any>;
      }) => {
        const row = records.find((entry) => entry.id === where.id)!;
        for (const [key, value] of Object.entries(data)) {
          if (key === 'version' && value && typeof value === 'object') {
            row.version = (row.version ?? 0) + Number(value.increment ?? 0);
          } else {
            row[key] = value;
          }
        }
        row.updatedAt = new Date();
        return row;
      },
    ),
    updateMany: jest.fn(
      async ({
        where,
        data,
      }: {
        where: Record<string, any>;
        data: Record<string, any>;
      }) => {
        const row = records.find(
          (entry) =>
            entry.id === where.id &&
            entry.tenantId === where.tenantId &&
            (where.version === undefined || entry.version === where.version) &&
            (where.materializedAt !== null || entry.materializedAt === null) &&
            (where.escapedDetectedAt !== null ||
              entry.escapedDetectedAt === null) &&
            (where.disposition !== null || entry.disposition === null) &&
            (!where.OR || entry.disposition !== 'escaped'),
        );
        if (!row) return { count: 0 };
        for (const [key, value] of Object.entries(data)) {
          if (key === 'version' && value && typeof value === 'object') {
            row.version += Number(value.increment ?? 0);
          } else {
            row[key] = value;
          }
        }
        row.updatedAt = new Date();
        return { count: 1 };
      },
    ),
    findMany: jest.fn(
      async ({
        where,
        include,
      }: {
        where: Record<string, any>;
        include?: Record<string, any>;
      }) =>
        records
          .filter(
            (row) =>
              row.tenantId === where.tenantId &&
              (!where.sourceType || row.sourceType === where.sourceType) &&
              (!where.observedAt ||
                (row.observedAt >= where.observedAt.gte &&
                  row.observedAt <= where.observedAt.lte)) &&
              matchesWorkerScope(row, where),
          )
          .map((row) => ({
            ...row,
            ...(include
              ? {
                  events: events.filter(
                    (event) =>
                      event.captureId === row.id && event.interventionCause,
                  ),
                }
              : {}),
          })),
    ),
    count: jest.fn(
      async ({ where }: { where: Record<string, any> }) =>
        records.filter(
          (row) => row.tenantId === tenantId && matchesWorkerScope(row, where),
        ).length,
    ),
  };
  const captureEvent = {
    create: jest.fn(async ({ data }: { data: Record<string, any> }) => {
      const row = { occurredAt: new Date(), ...data };
      events.push(row);
      return row;
    }),
    findFirst: jest.fn(
      async ({ where }: { where: Record<string, any> }) =>
        events.find(
          (event) =>
            event.tenantId === where.tenantId &&
            event.captureId === where.captureId &&
            event.eventType === where.eventType &&
            event.actorId === where.actorId,
        ) ?? null,
    ),
  };
  const captureSourceRun = {
    create: jest.fn(async ({ data }: { data: Record<string, any> }) => {
      const row = { startedAt: new Date(), ...data };
      sourceRuns.push(row);
      return row;
    }),
    findFirst: jest.fn(
      async ({ where }: { where: Record<string, any> }) =>
        sourceRuns.find(
          (run) => run.id === where.id && run.tenantId === where.tenantId,
        ) ?? null,
    ),
    updateMany: jest.fn(
      async ({
        where,
        data,
      }: {
        where: Record<string, any>;
        data: Record<string, any>;
      }) => {
        const run = sourceRuns.find(
          (entry) =>
            entry.id === where.id &&
            entry.tenantId === where.tenantId &&
            (where.materializedCount?.lt === undefined ||
              entry.materializedCount < where.materializedCount.lt) &&
            (where.completedAt !== null || entry.completedAt === null),
        );
        if (!run) return { count: 0 };
        if (data.materializedCount?.increment) {
          run.materializedCount += data.materializedCount.increment;
        }
        if (data.freshnessAt) run.freshnessAt = data.freshnessAt;
        if (data.completedAt) run.completedAt = data.completedAt;
        return { count: 1 };
      },
    ),
    findMany: jest.fn(async () =>
      sourceRuns.map((run) => ({
        ...run,
        captures: records
          .filter((record) => record.sourceRunId === run.id)
          .map((record) => ({
            id: record.id,
            materializedAt: record.materializedAt ?? null,
          })),
      })),
    ),
  };
  const prisma: Record<string, any> = {
    $executeRaw: jest.fn(async () => 1),
    captureRecord,
    captureEvent,
    captureOperationalLink: {
      upsert: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    captureSourceRun,
    task: {
      findFirst: jest.fn(
        async ({ where }: { where: Record<string, any> }) =>
          taskRows.find(
            (task) =>
              (!where.id || task.id === where.id) &&
              task.tenantId === where.tenantId,
          ) ?? null,
      ),
    },
    authUser: {
      findFirst: jest.fn(async ({ where }: { where: Record<string, any> }) => {
        const task = taskRows.find((entry) => entry.assigneeId === where.id);
        return task ? { rolesJson: [task.responsibleRoleCode] } : null;
      }),
    },
    captureBaseline: {
      create: jest.fn(async ({ data }: { data: Record<string, any> }) => {
        baselines.push({ createdAt: new Date(), ...data });
      }),
      findFirst: jest.fn(async ({ where }: { where: Record<string, any> }) => {
        const baseline = baselines.find(
          (row) => row.id === where.id && row.tenantId === where.tenantId,
        );
        if (!baseline) return null;
        return {
          ...baseline,
          metrics: metrics
            .filter((metric) => metric.baselineId === baseline.id)
            .map((metric) => ({
              ...metric,
              evidence: evidence.filter(
                (entry) => entry.metricId === metric.id,
              ),
            })),
        };
      }),
    },
    captureBaselineMetric: {
      create: jest.fn(async ({ data }: { data: Record<string, any> }) => {
        metrics.push({ calculatedAt: new Date(), ...data });
      }),
    },
    captureMetricEvidence: {
      createMany: jest.fn(
        async ({ data }: { data: Array<Record<string, any>> }) => {
          evidence.push(...data);
        },
      ),
    },
  };
  prisma.$transaction = jest.fn(async (input: any) => {
    if (typeof input !== 'function') return Promise.all(input);
    if (!options.rollbackTransactions) return input(prisma);
    const snapshot = {
      records: structuredClone(records),
      events: structuredClone(events),
      sourceRuns: structuredClone(sourceRuns),
      baselines: structuredClone(baselines),
      metrics: structuredClone(metrics),
      evidence: structuredClone(evidence),
      taskRows: structuredClone(taskRows),
    };
    try {
      return await input(prisma);
    } catch (error) {
      records.splice(0, records.length, ...snapshot.records);
      events.splice(0, events.length, ...snapshot.events);
      sourceRuns.splice(0, sourceRuns.length, ...snapshot.sourceRuns);
      baselines.splice(0, baselines.length, ...snapshot.baselines);
      metrics.splice(0, metrics.length, ...snapshot.metrics);
      evidence.splice(0, evidence.length, ...snapshot.evidence);
      taskRows.splice(0, taskRows.length, ...snapshot.taskRows);
      throw error;
    }
  });
  const tasks = {
    ensureCaptureTask: jest.fn(async () => {
      const task = {
        id: 'task-1',
        tenantId,
        status: 'open',
        controlVersion: 1,
        isControlled: true,
        assigneeId: 'worker-1',
        creatorId: null,
        executorId: 'worker-1',
        responsibleRoleCode: 'sales_manager',
        nextAction: 'Reply',
      };
      taskRows.push(task);
      return task;
    }),
  };
  const service = new CaptureService(
    prisma as never,
    { getTenantId: () => tenantId } as never,
    tasks as never,
  );
  const receiveInput: CaptureReceiveInput = {
    sourceType: 'email',
    sourceChannel: 'gmail',
    deduplicationKey: 'message-1',
    requestFingerprint: 'stable-body-fingerprint',
  };
  return {
    service,
    prisma,
    tasks,
    records,
    events,
    sourceRuns,
    taskRows,
    receiveInput,
  };
}

describe('CaptureService foundation', () => {
  it('resumes one deferred email capture only when the provider replays it', async () => {
    const { service, records, events, receiveInput } = createHarness();
    const reservation = await service.receive(receiveInput, actor);
    Object.assign(records[0], {
      classificationStatus: 'deferred',
      classificationMethod: 'inbox-history-cutoff',
      disposition: 'history_deferred',
      dispositionReason: 'pre_connection_history_opt_in_required',
      disposedAt: new Date(),
      controlledTaskId: 'task-1',
      controlledAt: new Date(),
    });

    await expect(
      service.resumeDeferredEmailHistory(reservation.capture.id, actor),
    ).resolves.toMatchObject({
      classificationStatus: 'pending',
      disposition: null,
      controlledTaskId: null,
    });
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          eventType: 'history_resumed',
          priorDisposition: 'history_deferred',
          newDisposition: null,
        }),
      ]),
    );
  });

  it('rolls back a failed post-classification Task and atomically persists the visible fallback', async () => {
    const { service, records, events, tasks, receiveInput, taskRows } =
      createHarness({ rollbackTransactions: true });
    const reservation = await service.receive(receiveInput, actor);
    let observedFailurePoint = false;
    tasks.ensureCaptureTask.mockImplementationOnce(async () => {
      observedFailurePoint = true;
      expect(records[0]).toMatchObject({
        classificationStatus: 'failed',
        disposition: null,
      });
      throw new Error('injected Task persistence failure');
    });

    const result = await service.markReservedVisibleFailure(
      reservation.capture.id,
      {
        actionability: 'actionable',
        status: 'failed',
        method: 'gmail-attachment-intake',
        version: 'v1',
      },
      { reason: 'Email attachment intake failed' },
      actor,
    );

    expect(observedFailurePoint).toBe(true);
    expect(result).toMatchObject({
      classificationStatus: 'failed',
      disposition: 'failed_visible',
      controlledTaskId: null,
    });
    expect(records[0]).toMatchObject({
      classificationStatus: 'failed',
      disposition: 'failed_visible',
      controlledTaskId: null,
    });
    expect(taskRows).toHaveLength(0);
    expect(
      events.filter((event) => event.eventType === 'classified'),
    ).toHaveLength(1);
    expect(
      events.filter((event) => event.eventType === 'failed_visible'),
    ).toHaveLength(1);
  });

  it('marks the canonical reserved Gmail capture failed and continues with the next message', async () => {
    const { service, records, tasks, events } = createHarness();
    const handled: string[] = [];
    for (const messageId of ['poison-message', 'next-message']) {
      const reservation = await service.receive(
        {
          sourceType: 'email',
          sourceChannel: 'gmail:connection-1',
          deduplicationKey: `connection-1:${messageId}`,
          requestFingerprint: `canonical-body:${messageId}`,
          externalRef: messageId,
        },
        actor,
      );
      if (messageId === 'poison-message') {
        await service.markReservedVisibleFailure(
          reservation.capture.id,
          {
            actionability: 'actionable',
            status: 'failed',
            method: 'gmail-attachment-intake',
            version: 'v1',
            ambiguity: { failureCause: 'message_materialization_failed' },
          },
          {
            reason: 'Email attachment intake failed',
            title: 'Review failed email attachment intake',
            nextAction: 'Inspect the source mailbox',
            processKey: 'inbox',
          },
          actor,
        );
      }
      handled.push(messageId);
    }

    expect(handled).toEqual(['poison-message', 'next-message']);
    expect(records).toHaveLength(2);
    expect(
      records.find((record) => record.externalRef === 'poison-message'),
    ).toMatchObject({
      classificationStatus: 'failed',
      disposition: 'clarification_visible',
      controlledTaskId: 'task-1',
    });
    expect(tasks.ensureCaptureTask).toHaveBeenCalledTimes(1);
    expect(
      events.filter(
        (event) =>
          event.eventType === 'received' &&
          records.find((record) => record.externalRef === 'poison-message')
            ?.id === event.captureId,
      ),
    ).toHaveLength(1);
    await expect(
      service.receive(
        {
          sourceType: 'email',
          sourceChannel: 'gmail:connection-1',
          deduplicationKey: 'connection-1:poison-message',
          requestFingerprint: 'different-failure-fingerprint',
        },
        actor,
      ),
    ).rejects.toThrow('different request');
  });

  it('returns one durable reservation for sequential duplicate delivery', async () => {
    const { service, receiveInput, records } = createHarness();
    const first = await service.receive(receiveInput, actor);
    const second = await service.receive(receiveInput, actor);

    expect(first).toMatchObject({
      reserved: true,
      duplicate: false,
      requiresProcessing: true,
    });
    expect(second).toMatchObject({
      reserved: false,
      duplicate: true,
      requiresProcessing: true,
    });
    expect(second.capture.id).toBe(first.capture.id);
    expect(records).toHaveLength(1);
  });

  it('deduplicates concurrent delivery without creating a second capture', async () => {
    const { service, receiveInput, records } = createHarness();
    const results = await Promise.all([
      service.receive(receiveInput, actor),
      service.receive(receiveInput, actor),
    ]);
    expect(results.filter((result) => result.reserved)).toHaveLength(1);
    expect(records).toHaveLength(1);
  });

  it('separates equal provider keys by connector/principal dedup namespace', async () => {
    const { service, receiveInput, records } = createHarness();
    const first = await service.receive(receiveInput, actor);
    const second = await service.receive(receiveInput, {
      actorType: 'system',
      actorName: 'Different connector worker',
    });

    expect(first.capture.id).not.toBe(second.capture.id);
    expect(records).toHaveLength(2);
  });

  it('materializes one complete source observation for a normal receive', async () => {
    const { service, receiveInput, sourceRuns } = createHarness();

    await service.receive(receiveInput, actor);

    expect(sourceRuns).toHaveLength(1);
    expect(sourceRuns[0]).toMatchObject({
      status: 'available',
      observedCount: 1,
      materializedCount: 1,
      coverageKind: 'event',
    });
    const metrics = await service.getLiveMetrics({
      from: '2026-07-01T00:00:00.000Z',
      to: '2026-07-31T23:59:59.999Z',
    });
    expect(metrics.metrics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'capture_completeness_rate',
          availability: 'available',
          value: 1,
          numerator: 1,
          denominator: 1,
        }),
      ]),
    );
  });

  it('rejects reuse of a deduplication key with a different request hash', async () => {
    const { service, receiveInput } = createHarness();
    await service.receive(receiveInput, actor);
    await expect(
      service.receive(
        { ...receiveInput, requestFingerprint: 'different-body' },
        actor,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('reconciles only an orphaned materialized email capture to the stable fingerprint', async () => {
    const { service, events } = createHarness();
    const legacy = {
      sourceType: 'email' as const,
      sourceChannel: 'gmail:connection-1',
      deduplicationKey: 'connection-1:message-1',
      requestFingerprint: 'email/v1:ephemeral-attachment-token',
      externalRef: 'message-1',
    };
    await service.receive(legacy, actor);

    await expect(
      service.reconcileEmailRequestFingerprint(
        {
          sourceChannel: legacy.sourceChannel,
          deduplicationKey: legacy.deduplicationKey,
          requestFingerprint: 'email/v2:stable-attachment-descriptor',
          externalRef: legacy.externalRef,
        },
        actor,
      ),
    ).resolves.toBe(true);
    await expect(
      service.receive(
        {
          ...legacy,
          requestFingerprint: 'email/v2:stable-attachment-descriptor',
        },
        actor,
      ),
    ).resolves.toMatchObject({ duplicate: true });
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          eventType: 'request_fingerprint_reconciled',
          detailJson: expect.objectContaining({
            fingerprintVersion: 'email/v2',
          }),
        }),
      ]),
    );
  });

  it('persists failed_visible when clarification task creation fails', async () => {
    const { service, receiveInput, tasks, events } = createHarness();
    const reserved = await service.receive(receiveInput, actor);
    tasks.ensureCaptureTask.mockRejectedValueOnce(
      new Error('task database failed'),
    );

    const result = await service.markVisibleFailure(
      reserved.capture.id,
      { reason: 'Classifier unavailable' },
      actor,
    );

    expect(result).toMatchObject({
      classificationStatus: 'failed',
      disposition: 'failed_visible',
      controlledTaskId: null,
    });
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ eventType: 'failed_visible' }),
      ]),
    );
  });

  it('does not return a capture from another tenant', async () => {
    const { service, records } = createHarness();
    const now = new Date();
    records.push({
      id: '33333333-3333-4333-8333-333333333333',
      tenantId: otherTenantId,
      sourceType: 'email',
      observedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await expect(
      service.getDetail('33333333-3333-4333-8333-333333333333', {
        id: 'director-1',
        tenantId,
        login: 'director@example.test',
        displayName: 'Director',
        roles: ['director'],
        permissions: ['tasks.oversee'],
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('keeps escaped disposition terminal against late classification and control', async () => {
    const { service, receiveInput } = createHarness();
    const reserved = await service.receive(receiveInput, actor);
    await service.markEscaped(
      reserved.capture.id,
      { reason: 'Found outside control' },
      actor,
    );

    await expect(
      service.classify(
        reserved.capture.id,
        { actionability: 'non_actionable', status: 'not_required' },
        actor,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.ensureControlled(
        reserved.capture.id,
        { title: 'Late retry', nextAction: 'Ignore' },
        actor,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('routes transaction client and trusted source context while keeping control terminal', async () => {
    const { service, prisma, receiveInput, tasks } = createHarness();
    const reserved = await service.receive(receiveInput, actor);
    await service.ensureControlled(
      reserved.capture.id,
      {
        title: 'Handle captured request',
        nextAction: 'Reply to the customer',
      },
      actor,
      prisma as never,
      { durableSourceId: 'message-1' },
    );
    expect(tasks.ensureCaptureTask).toHaveBeenCalledWith(
      expect.objectContaining({
        captureId: reserved.capture.id,
        durableSourceId: 'message-1',
      }),
      prisma,
    );

    await expect(
      service.classify(
        reserved.capture.id,
        { actionability: 'non_actionable', status: 'succeeded' },
        actor,
      ),
    ).rejects.toThrow('Disposed capture is terminal');
  });

  it('ignores a controller-shaped durable source id without server context', async () => {
    const { service, receiveInput, tasks } = createHarness();
    const reserved = await service.receive(receiveInput, actor);

    await service.ensureControlled(
      reserved.capture.id,
      {
        title: 'Handle captured request',
        nextAction: 'Reply to the customer',
        durableSourceId: 'another-message-task-key',
      } as never,
      actor,
    );

    expect(tasks.ensureCaptureTask).toHaveBeenCalledWith(
      expect.objectContaining({
        captureId: reserved.capture.id,
        durableSourceId: undefined,
      }),
      expect.anything(),
    );
  });

  it('does not let a repeated control overwrite a terminal disposition', async () => {
    const { service, receiveInput } = createHarness();
    const reserved = await service.receive(receiveInput, actor);
    const first = await service.ensureControlled(
      reserved.capture.id,
      { title: 'Handle request', nextAction: 'Reply' },
      actor,
    );
    const retry = await service.ensureControlled(
      reserved.capture.id,
      { title: 'Different title', nextAction: 'Different action' },
      actor,
    );
    expect(retry).toMatchObject({
      controlledTaskId: first.controlledTaskId,
      disposition: 'controlled_new',
    });

    await expect(
      service.ensureControlled(
        reserved.capture.id,
        {
          title: 'Relink request',
          nextAction: 'Continue elsewhere',
          existingTaskId: 'another-task',
        },
        actor,
      ),
    ).rejects.toThrow('Disposed capture is terminal');
  });

  it('denies autonomous AI from linking an unrelated controlled task', async () => {
    const { service, receiveInput, taskRows } = createHarness();
    const aiActor: CaptureActor = {
      actorType: 'ai',
      actorId: 'ai-worker-1',
      actorName: 'Autonomous intake agent',
    };
    const reserved = await service.receive(receiveInput, aiActor);
    taskRows.push({
      id: 'task-human-owned',
      tenantId,
      status: 'open',
      controlVersion: 1,
      assigneeId: 'worker-1',
      creatorId: 'worker-1',
      executorId: 'worker-1',
      responsibleRoleCode: 'sales_manager',
      nextAction: 'Call the customer',
    });

    await expect(
      service.ensureControlled(
        reserved.capture.id,
        {
          title: 'Link existing',
          nextAction: 'Continue',
          existingTaskId: 'task-human-owned',
        },
        aiActor,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('denies a worker mutation for a capture outside their task/event scope', async () => {
    const { service, receiveInput } = createHarness();
    const reserved = await service.receive(receiveInput, actor);

    await expect(
      service.classify(
        reserved.capture.id,
        { actionability: 'actionable', status: 'succeeded' },
        {
          actorType: 'human',
          actorId: 'worker-2',
          actorName: 'Other worker',
          canOverseeTasks: false,
        },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.linkOperational(
        reserved.capture.id,
        { entityType: 'rfq', entityId: 'rfq-1', role: 'primary' },
        {
          actorType: 'human',
          actorId: 'worker-2',
          actorName: 'Other worker',
          canOverseeTasks: false,
        },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.ensureControlled(
        reserved.capture.id,
        { title: 'Take over', nextAction: 'Review' },
        {
          actorType: 'human',
          actorId: 'worker-2',
          actorName: 'Other worker',
          canOverseeTasks: false,
        },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.markVisibleFailure(
        reserved.capture.id,
        { reason: 'Take over' },
        {
          actorType: 'human',
          actorId: 'worker-2',
          actorName: 'Other worker',
          canOverseeTasks: false,
        },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('requires existingTaskId to be controlled and authorized', async () => {
    const { service, receiveInput, taskRows } = createHarness();
    const reserved = await service.receive(receiveInput, {
      actorType: 'human',
      actorId: 'worker-1',
      actorName: 'Worker One',
    });
    taskRows.push({
      id: 'task-other',
      tenantId,
      status: 'open',
      controlVersion: 1,
      assigneeId: 'worker-2',
      creatorId: 'worker-2',
      executorId: 'worker-2',
      responsibleRoleCode: 'sales_manager',
      nextAction: 'Review',
    });

    await expect(
      service.ensureControlled(
        reserved.capture.id,
        {
          title: 'Link existing',
          nextAction: 'Review',
          existingTaskId: 'task-other',
        },
        {
          actorType: 'human',
          actorId: 'worker-1',
          actorName: 'Worker One',
        },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    taskRows[0]!.controlVersion = 0;
    await expect(
      service.ensureControlled(
        reserved.capture.id,
        {
          title: 'Link existing',
          nextAction: 'Review',
          existingTaskId: 'task-other',
        },
        {
          actorType: 'human',
          actorId: 'director-1',
          actorName: 'Director',
          canOverseeTasks: true,
        },
      ),
    ).rejects.toThrow('existingTaskId must identify active controlled work');
  });

  it('prevents materialized source counts from exceeding observed counts', async () => {
    const { service, receiveInput, sourceRuns } = createHarness();
    sourceRuns.push({
      id: 'source-run-full',
      tenantId,
      sourceType: 'email',
      sourceChannel: 'gmail',
      status: 'available',
      observedCount: 1,
      materializedCount: 1,
    });

    await expect(
      service.receive(
        { ...receiveInput, sourceRunId: 'source-run-full' },
        actor,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects a source run from a different source boundary', async () => {
    const { service, receiveInput, sourceRuns } = createHarness();
    sourceRuns.push({
      id: 'messenger-run',
      tenantId,
      sourceType: 'messenger',
      sourceChannel: null,
      status: 'available',
      observedCount: 1,
      materializedCount: 0,
    });

    await expect(
      service.receive({ ...receiveInput, sourceRunId: 'messenger-run' }, actor),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('scopes list and detail to the worker while overseers see all', async () => {
    const { service, receiveInput } = createHarness();
    const workerOne = {
      id: 'worker-1',
      tenantId,
      login: 'one@example.test',
      displayName: 'Worker One',
      roles: ['sales_manager'],
      permissions: ['inbox.read', 'inbox.write'],
    } as const;
    const workerTwo = {
      id: 'worker-2',
      tenantId,
      login: 'two@example.test',
      displayName: 'Worker Two',
      roles: ['sales_manager'],
      permissions: ['inbox.read', 'inbox.write'],
    } as const;
    const first = await service.receive(receiveInput, {
      actorType: 'human',
      actorId: workerOne.id,
      actorName: workerOne.displayName,
    });
    const second = await service.receive(
      {
        ...receiveInput,
        deduplicationKey: 'message-2',
        requestFingerprint: 'body-2',
      },
      {
        actorType: 'human',
        actorId: workerTwo.id,
        actorName: workerTwo.displayName,
      },
    );

    const scoped = await service.list(
      { limit: 20, offset: 0 },
      workerOne as never,
    );
    expect(scoped.items.map((item) => item.id)).toEqual([first.capture.id]);
    await expect(
      service.getDetail(second.capture.id, workerOne as never),
    ).rejects.toBeInstanceOf(NotFoundException);

    const overseer = await service.list({ limit: 20, offset: 0 }, {
      ...workerOne,
      permissions: ['inbox.read', 'tasks.oversee'],
    } as never);
    expect(overseer.total).toBe(2);
  });

  it('reports unavailable/null rather than zero when the denominator is empty', async () => {
    const { service } = createHarness();
    const response = await service.getLiveMetrics({
      from: '2026-07-01T00:00:00.000Z',
      to: '2026-07-31T23:59:59.999Z',
    });
    expect(response.availability).toBe('unavailable');
    expect(response.metrics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'control_coverage_rate',
          availability: 'unavailable',
          value: null,
          denominator: null,
        }),
      ]),
    );
  });

  it('reports an observed but unmaterialized input as zero completeness with traceable denominator', async () => {
    const { service, receiveInput, records, sourceRuns } = createHarness();
    const reserved = await service.receive(receiveInput, actor);
    records[0]!.materializedAt = null;
    sourceRuns[0]!.materializedCount = 0;
    sourceRuns[0]!.completedAt = null;

    const response = await service.getLiveMetrics({
      from: '2026-07-01T00:00:00.000Z',
      to: '2026-07-31T23:59:59.999Z',
    });
    expect(response.metrics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'capture_completeness_rate',
          availability: 'available',
          value: 0,
          numerator: 0,
          denominator: 1,
          numeratorCaptureIds: [],
          denominatorCaptureIds: [reserved.capture.id],
        }),
      ]),
    );
  });

  it('measures provider-observed inputs before individual materialization', async () => {
    const { service } = createHarness();
    const observed = await service.observeSourceBatch(
      {
        sourceType: 'email',
        sourceChannel: 'imap:connector-1',
        coverageKind: 'provider_poll',
        windowFrom: '2026-07-11T10:00:00.000Z',
        windowTo: '2026-07-11T10:00:00.000Z',
        observations: [
          { deduplicationKey: 'connector-1:uid-1', externalRef: 'uid-1' },
          { deduplicationKey: 'connector-1:uid-2', externalRef: 'uid-2' },
        ],
      },
      actor,
    );
    expect(observed.observedDeduplicationKeys).toHaveLength(2);

    const materialized = await service.receive(
      {
        sourceType: 'email',
        sourceChannel: 'imap:connector-1',
        sourceRunId: observed.sourceRunId!,
        deduplicationKey: 'connector-1:uid-1',
        requestFingerprint: 'parsed-message-1',
      },
      actor,
    );
    const response = await service.getLiveMetrics({
      from: '2026-07-11T00:00:00.000Z',
      to: '2026-07-12T00:00:00.000Z',
    });
    expect(response.metrics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'capture_completeness_rate',
          availability: 'available',
          value: 0.5,
          numerator: 1,
          denominator: 2,
          numeratorCaptureIds: [materialized.capture.id],
        }),
      ]),
    );
  });

  it('rejects the losing payload when concurrent materialization fingerprints differ', async () => {
    const { service } = createHarness();
    const observed = await service.observeSourceBatch(
      {
        sourceType: 'email',
        sourceChannel: 'imap:connector-1',
        coverageKind: 'provider_poll',
        windowFrom: '2026-07-11T10:00:00.000Z',
        windowTo: '2026-07-11T10:00:00.000Z',
        observations: [{ deduplicationKey: 'connector-1:uid-race' }],
      },
      actor,
    );
    const base = {
      sourceType: 'email' as const,
      sourceChannel: 'imap:connector-1',
      sourceRunId: observed.sourceRunId!,
      deduplicationKey: 'connector-1:uid-race',
    };
    const results = await Promise.allSettled([
      service.receive({ ...base, requestFingerprint: 'payload-a' }, actor),
      service.receive({ ...base, requestFingerprint: 'payload-b' }, actor),
    ]);
    expect(
      results.filter((entry) => entry.status === 'fulfilled'),
    ).toHaveLength(1);
    const rejected = results.find(
      (entry): entry is PromiseRejectedResult => entry.status === 'rejected',
    );
    expect(rejected?.reason).toBeInstanceOf(ConflictException);
  });

  it('reports an empty uncontrolled-delay sample as unavailable rather than zero', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-07-15T12:00:00.000Z'));
    try {
      const { service, receiveInput } = createHarness();
      const reserved = await service.receive(receiveInput, actor);
      await service.ensureControlled(
        reserved.capture.id,
        { title: 'Controlled request', nextAction: 'Reply' },
        actor,
      );
      const response = await service.getLiveMetrics({
        from: '2026-07-01T00:00:00.000Z',
        to: '2026-07-31T23:59:59.999Z',
      });
      expect(response.metrics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: 'uncontrolled_delay_p90_ms',
            availability: 'unavailable',
            value: null,
            unavailableReason: 'no_uncontrolled_samples',
          }),
        ]),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('freezes numerator and denominator capture evidence', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-07-15T12:00:00.000Z'));
    try {
      const { service, receiveInput, records } = createHarness();
      const first = await service.receive(receiveInput, actor);
      await service.ensureControlled(
        first.capture.id,
        { title: 'Handle email', nextAction: 'Reply' },
        actor,
      );
      const second = await service.receive(
        {
          ...receiveInput,
          deduplicationKey: 'message-2',
          requestFingerprint: 'body-2',
        },
        actor,
      );
      const escaped = records.find((row) => row.id === second.capture.id)!;
      escaped.actionability = 'actionable';
      escaped.disposition = 'escaped';
      escaped.escapedDetectedAt = new Date();

      const baseline = await service.freezeBaseline(
        {
          label: 'Delta July baseline',
          from: '2026-07-01T00:00:00.000Z',
          to: '2026-07-31T23:59:59.999Z',
        },
        {
          id: 'user-1',
          tenantId,
          login: 'owner@example.test',
          displayName: 'Owner',
          roles: ['director'],
          permissions: ['tasks.oversee'],
        },
      );
      const metric = baseline.metrics.find(
        (entry) => entry.code === 'control_coverage_rate',
      );
      expect(metric).toMatchObject({ numerator: 1, denominator: 2 });
      expect(metric?.numeratorCaptureIds).toEqual([first.capture.id]);
      expect(metric?.denominatorCaptureIds).toEqual(
        expect.arrayContaining([first.capture.id, second.capture.id]),
      );
      const completeness = baseline.metrics.find(
        (entry) => entry.code === 'capture_completeness_rate',
      );
      expect(completeness).toMatchObject({
        numerator: 2,
        denominator: 2,
        value: 1,
      });
      expect(completeness?.numeratorCaptureIds).toEqual(
        expect.arrayContaining([first.capture.id, second.capture.id]),
      );
    } finally {
      jest.useRealTimers();
    }
  });
});
