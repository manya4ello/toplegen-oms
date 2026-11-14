import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AuthGuard } from '../src/auth/auth.guard';
import { AuthService } from '../src/auth/auth.service';
import { PermissionsGuard } from '../src/auth/permissions.guard';
import type { AuthUser } from '../src/auth/auth.types';
import { RequestContextService } from '../src/common/request-context.service';
import { TenantContextService } from '../src/common/tenant-context.service';
import { PrismaService } from '../src/database/prisma.service';
import { HandoffsService } from '../src/handoffs/handoffs.service';
import { TasksController } from '../src/tasks/tasks.controller';
import { TasksService } from '../src/tasks/tasks.service';
import { AuditService } from '../src/users/audit.service';
import { WorkItemsController } from '../src/work-items/work-items.controller';
import { WorkItemsService } from '../src/work-items/work-items.service';

const enabled = process.env.MANAGED_WORK_DATABASE_E2E === 'true';
const persistenceDescribe = enabled ? describe : describe.skip;
const tenantId = 'managed-work-e2e';
const otherTenantId = 'managed-work-other-e2e';
const actorId = '22222222-2222-4222-8222-222222222222';

const actor: AuthUser = {
  id: actorId,
  tenantId,
  login: 'managed-work-e2e@example.test',
  displayName: 'Managed Work E2E',
  roles: ['director'],
  permissions: ['tasks.read', 'tasks.write', 'tasks.oversee'],
};

persistenceDescribe('Managed work PostgreSQL persistence (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;

  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService();
    await prisma.connectIfConfigured();
    const tenantContext = {
      getTenantId: () => tenantId,
      getScopedTenantId: () => tenantId,
      runUnscoped: <T>(callback: () => T) => callback(),
    };
    const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
    const authService = {
      authenticateBearerToken: jest.fn().mockResolvedValue({
        user: actor,
        auth: { actorType: 'user', actorId, tenantId },
      }),
    };

    const moduleFixture = await Test.createTestingModule({
      controllers: [TasksController, WorkItemsController],
      providers: [
        AuthGuard,
        PermissionsGuard,
        TasksService,
        WorkItemsService,
        HandoffsService,
        { provide: PrismaService, useValue: prisma },
        { provide: TenantContextService, useValue: tenantContext },
        { provide: AuditService, useValue: audit },
        { provide: AuthService, useValue: authService },
        { provide: RequestContextService, useValue: { setAuth: jest.fn() } },
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();

    await prisma.authUser.create({
      data: {
        id: actorId,
        tenantId,
        login: actor.login,
        email: actor.login,
        displayName: actor.displayName,
        rolesJson: actor.roles,
        permissionsJson: actor.permissions,
      },
    });
    await prisma.task.create({
      data: {
        id: '33333333-3333-4333-8333-333333333333',
        tenantId: otherTenantId,
        taskSeq: 1,
        taskNo: 'TASK-001',
        title: 'Foreign tenant task',
        assigneeId: actorId,
        assigneeName: actor.displayName,
        creatorId: actorId,
        creatorName: actor.displayName,
      },
    });
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.$transaction([
        prisma.taskEvent.deleteMany({ where: { tenantId } }),
        prisma.handoff.deleteMany({ where: { tenantId } }),
        prisma.sysAlert.deleteMany({ where: { tenantId } }),
        prisma.task.deleteMany({
          where: { tenantId: { in: [tenantId, otherTenantId] } },
        }),
        prisma.authUser.deleteMany({ where: { tenantId } }),
      ]);
    }
    if (app) await app.close();
  });

  it('persists controlled work and keeps the read model tenant-scoped', async () => {
    const created = await request(app.getHttpServer())
      .post('/tasks')
      .set('Authorization', 'Bearer persistence-e2e')
      .send({
        title: 'Persist controlled work',
        assigneeId: actorId,
        responsibleRoleCode: 'director',
        processKey: 'sales',
        nextAction: 'Verify the persisted row',
        sourceType: 'manual',
      })
      .expect(201);
    const createdBody = created.body as {
      id: string;
      taskNo: string;
      controlVersion: number;
      assigneeId: string;
    };

    expect(createdBody).toMatchObject({
      taskNo: 'TASK-001',
      controlVersion: 1,
      assigneeId: actorId,
    });

    const work = await request(app.getHttpServer())
      .get('/work-items?scope=all&limit=25&offset=0')
      .set('Authorization', 'Bearer persistence-e2e')
      .expect(200);
    const workBody = work.body as {
      items: Array<{ id: string; title: string }>;
    };
    expect(workBody.items).toHaveLength(1);
    expect(workBody.items[0]).toMatchObject({
      id: createdBody.id,
      title: 'Persist controlled work',
    });

    const persisted = await prisma.task.findFirstOrThrow({
      where: { id: createdBody.id, tenantId },
      include: { events: true },
    });
    expect(persisted.events).toHaveLength(1);
  });

  it('rejects an invalid runtime state without changing persistence', async () => {
    const current = await prisma.task.findFirstOrThrow({
      where: { tenantId, title: 'Persist controlled work' },
    });
    await request(app.getHttpServer())
      .patch(`/tasks/${current.id}`)
      .set('Authorization', 'Bearer persistence-e2e')
      .send({ status: 'hidden' })
      .expect(400);

    await expect(
      prisma.task.findFirstOrThrow({ where: { id: current.id, tenantId } }),
    ).resolves.toMatchObject({ status: 'open' });
  });
});
