import { ConflictException } from '@nestjs/common';
import type { AuthUser } from '../src/auth/auth.types';
import { CaptureService } from '../src/capture/capture.service';
import type { CaptureActor } from '../src/capture/capture.types';
import { PrismaService } from '../src/database/prisma.service';
import { RfqsService } from '../src/rfqs/rfqs.service';
import { TasksService } from '../src/tasks/tasks.service';

const enabled = process.env.CAPTURE_DATABASE_E2E === 'true';
const persistenceDescribe = enabled ? describe : describe.skip;
const tenantId = 'capture-persistence-e2e';
const actorId = '81111111-1111-4111-8111-111111111111';
const otherActorId = '82222222-2222-4222-8222-222222222222';

const actor: AuthUser = {
  id: actorId,
  tenantId,
  login: 'capture-owner@example.test',
  displayName: 'Capture Owner',
  roles: ['sales_manager'],
  permissions: ['inbox.read', 'inbox.write', 'tasks.read', 'tasks.write'],
};

const otherActor: AuthUser = {
  id: otherActorId,
  tenantId,
  login: 'capture-other@example.test',
  displayName: 'Other Worker',
  roles: ['sales_manager'],
  permissions: ['inbox.read', 'inbox.write', 'tasks.read', 'tasks.write'],
};

const captureActor = (user: AuthUser): CaptureActor => ({
  actorType: 'human',
  actorId: user.id,
  actorName: user.displayName,
  actorRoleCode: user.roles[0] ?? null,
  canOverseeTasks: user.permissions.includes('tasks.oversee'),
});

persistenceDescribe('Capture PostgreSQL persistence (e2e)', () => {
  let prisma: PrismaService;
  let service: CaptureService;

  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService();
    await prisma.connectIfConfigured();
    const tenantContext = { getTenantId: () => tenantId };
    const tasks = new TasksService(
      prisma,
      tenantContext as never,
      { recordEvent: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never,
    );
    service = new CaptureService(prisma, tenantContext as never, tasks);

    await prisma.authUser.createMany({
      data: [actor, otherActor].map((user) => ({
        id: user.id,
        tenantId,
        login: user.login,
        email: user.login,
        displayName: user.displayName,
        rolesJson: user.roles,
        permissionsJson: user.permissions,
      })),
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.captureMetricEvidence.deleteMany({ where: { tenantId } });
    await prisma.captureBaselineMetric.deleteMany({ where: { tenantId } });
    await prisma.captureBaseline.deleteMany({ where: { tenantId } });
    await prisma.captureOperationalLink.deleteMany({ where: { tenantId } });
    await prisma.captureEvent.deleteMany({ where: { tenantId } });
    await prisma.captureRecord.deleteMany({ where: { tenantId } });
    await prisma.captureSourceRun.deleteMany({ where: { tenantId } });
    await prisma.salesRfqLine.deleteMany({ where: { rfq: { tenantId } } });
    await prisma.salesRfq.deleteMany({ where: { tenantId } });
    await prisma.taskEvent.deleteMany({ where: { tenantId } });
    await prisma.task.deleteMany({ where: { tenantId } });
    await prisma.authUser.deleteMany({ where: { tenantId } });
    await prisma.$disconnect();
  });

  it('converges retries, creates controlled work, and freezes traceable evidence', async () => {
    const receive = {
      sourceType: 'phone' as const,
      sourceChannel: `manual:${actorId}`,
      dedupNamespace: `manual:${actorId}`,
      deduplicationKey: 'call-2026-07-11-001',
      requestFingerprint: 'call body v1',
      externalRef: 'call-2026-07-11-001',
    };
    const deliveries = await Promise.all([
      service.receive(receive, captureActor(actor)),
      service.receive(receive, captureActor(actor)),
    ]);
    expect(deliveries.filter((entry) => entry.reserved)).toHaveLength(1);
    expect(deliveries[0].capture.id).toBe(deliveries[1].capture.id);

    const controlled = await service.ensureControlled(
      deliveries[0].capture.id,
      {
        title: 'Qualify the phone request',
        nextAction: 'Confirm requested products with the customer',
        responsibleRoleCode: 'sales',
        processKey: 'rfq-intake',
      },
      captureActor(actor),
    );
    expect(controlled).toMatchObject({
      disposition: 'controlled_new',
      actionability: 'actionable',
    });
    expect(controlled.controlledTaskId).toBeTruthy();

    const task = await prisma.task.findFirstOrThrow({
      where: { id: controlled.controlledTaskId!, tenantId },
    });
    expect(task).toMatchObject({
      assigneeId: actorId,
      responsibleRoleCode: 'sales_manager',
      controlVersion: 1,
      sourceType: 'phone',
      sourceId: controlled.id,
    });

    const ownerView = await service.list(
      { limit: 25, offset: 0 },
      actor,
    );
    const otherView = await service.list(
      { limit: 25, offset: 0 },
      otherActor,
    );
    expect(ownerView.items.map((entry) => entry.id)).toContain(controlled.id);
    expect(otherView.items.map((entry) => entry.id)).not.toContain(controlled.id);

    const now = new Date();
    const from = new Date(now.getTime() - 86_400_000).toISOString();
    const to = new Date(now.getTime() + 86_400_000).toISOString();
    const metrics = await service.getLiveMetrics({ from, to });
    expect(metrics.metrics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'capture_completeness_rate',
          availability: 'available',
          numerator: 1,
          denominator: 1,
          numeratorCaptureIds: [controlled.id],
          denominatorCaptureIds: [controlled.id],
        }),
        expect.objectContaining({
          code: 'control_coverage_rate',
          value: 1,
          numeratorCaptureIds: [controlled.id],
          denominatorCaptureIds: [controlled.id],
        }),
      ]),
    );

    const baseline = await service.freezeBaseline(
      { label: 'Capture persistence proof', from, to },
      { ...actor, permissions: [...actor.permissions, 'tasks.oversee'] },
    );
    const coverage = baseline.metrics.find(
      (entry) => entry.code === 'control_coverage_rate',
    );
    expect(coverage).toMatchObject({ numerator: 1, denominator: 1 });
    expect(coverage?.numeratorCaptureIds).toEqual([controlled.id]);
    expect(coverage?.denominatorCaptureIds).toEqual([controlled.id]);
  });

  it('keeps escaped work terminal after a late classifier result', async () => {
    const received = await service.receive(
      {
        sourceType: 'offline',
        sourceChannel: `manual:${actorId}`,
        dedupNamespace: `manual:${actorId}`,
        deduplicationKey: 'visit-2026-07-11-001',
        requestFingerprint: 'visit body v1',
      },
      captureActor(actor),
    );
    await service.markEscaped(
      received.capture.id,
      { reason: 'Discovered outside the intake process' },
      { ...captureActor(actor), canOverseeTasks: true },
    );

    await expect(
      service.classify(
        received.capture.id,
        { actionability: 'non_actionable', status: 'succeeded' },
        captureActor(actor),
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      prisma.captureRecord.findFirstOrThrow({
        where: { id: received.capture.id, tenantId },
      }),
    ).resolves.toMatchObject({
      disposition: 'escaped',
      escapedReason: 'Discovered outside the intake process',
    });
  });

  it('measures an IMAP provider observation that fails before materialization', async () => {
    const now = new Date();
    const observed = await service.observeSourceBatch(
      {
        sourceType: 'email',
        sourceChannel: 'imap:smtp-imap:capture-owner',
        coverageKind: 'provider_poll',
        windowFrom: now.toISOString(),
        windowTo: now.toISOString(),
        observations: [
          { deduplicationKey: 'capture-owner:imap-uid-1' },
          { deduplicationKey: 'capture-owner:imap-uid-2' },
        ],
      },
      captureActor(actor),
    );
    const received = await service.receive(
      {
        sourceType: 'email',
        sourceChannel: 'imap:smtp-imap:capture-owner',
        sourceRunId: observed.sourceRunId!,
        deduplicationKey: 'capture-owner:imap-uid-1',
        requestFingerprint: 'parsed email 1',
      },
      captureActor(actor),
    );

    const metrics = await service.getLiveMetrics({
      sourceType: 'email',
      from: new Date(now.getTime() - 60_000).toISOString(),
      to: new Date(now.getTime() + 60_000).toISOString(),
    });
    expect(metrics.metrics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'capture_completeness_rate',
          value: 0.5,
          numerator: 1,
          denominator: 2,
          numeratorCaptureIds: [received.capture.id],
        }),
      ]),
    );
  });

  it('allocates distinct RFQ numbers across independent service instances', async () => {
    const tenantContext = { getTenantId: () => tenantId };
    const dependencies = {
      inbox: {} as never,
      audit: { recordEvent: jest.fn().mockResolvedValue(undefined) } as never,
      alerts: {} as never,
      handoffs: { createHandoff: jest.fn().mockResolvedValue(undefined) } as never,
    };
    const firstService = new RfqsService(
      dependencies.inbox,
      prisma,
      dependencies.audit,
      dependencies.alerts,
      tenantContext as never,
      dependencies.handoffs,
    );
    const secondService = new RfqsService(
      dependencies.inbox,
      prisma,
      dependencies.audit,
      dependencies.alerts,
      tenantContext as never,
      dependencies.handoffs,
    );
    const requestBody = (suffix: string) => ({
      requesterCompanyName: `Persistence Company ${suffix}`,
      lines: [{ requestedText: `Widget ${suffix}`, quantity: 1 }],
    });

    const [first, second] = await Promise.all([
      firstService.createManual(requestBody('A'), actor),
      secondService.createManual(requestBody('B'), actor),
    ]);
    expect(first.rfq.rfqNo).not.toBe(second.rfq.rfqNo);
    await expect(
      prisma.salesRfq.count({ where: { tenantId } }),
    ).resolves.toBe(2);
  });

  it('materializes a provider batch concurrently without losing source-run increments', async () => {
    const now = new Date();
    const keys = Array.from({ length: 8 }, (_, index) => `update-${index + 1}`);
    const observed = await service.observeSourceBatch(
      {
        sourceType: 'messenger',
        sourceChannel: 'telegram:batch-probe',
        coverageKind: 'provider_reconciliation',
        windowFrom: now.toISOString(),
        windowTo: now.toISOString(),
        observations: keys.map((deduplicationKey) => ({ deduplicationKey })),
      },
      captureActor(actor),
    );

    const results = await Promise.all(
      keys.map((deduplicationKey) =>
        service.receive(
          {
            sourceType: 'messenger',
            sourceChannel: 'telegram:batch-probe',
            sourceRunId: observed.sourceRunId!,
            deduplicationKey,
            requestFingerprint: `payload:${deduplicationKey}`,
          },
          captureActor(actor),
        ),
      ),
    );
    expect(results).toHaveLength(8);
    await expect(
      prisma.captureSourceRun.findFirstOrThrow({
        where: { id: observed.sourceRunId!, tenantId },
      }),
    ).resolves.toMatchObject({
      observedCount: 8,
      materializedCount: 8,
    });
  });
});
