/* eslint-disable @typescript-eslint/require-await */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AuthGuard } from '../src/auth/auth.guard';
import { AuthService } from '../src/auth/auth.service';
import { PermissionsGuard } from '../src/auth/permissions.guard';
import type { AuthUser } from '../src/auth/auth.types';
import { RequestContextService } from '../src/common/request-context.service';
import { TasksController } from '../src/tasks/tasks.controller';
import { TasksService } from '../src/tasks/tasks.service';
import { WorkItemsController } from '../src/work-items/work-items.controller';
import { WorkItemsService } from '../src/work-items/work-items.service';

const tenantId = '11111111-1111-4111-8111-111111111111';

function actor(permissions: AuthUser['permissions']): AuthUser {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    tenantId,
    login: 'operator@example.test',
    displayName: 'Operator',
    roles: ['sales_manager'],
    permissions,
  };
}

describe('Managed work HTTP contract (e2e)', () => {
  let app: INestApplication<App>;
  const workItems = {
    getWorkItems: jest.fn(async () => ({
      items: [],
      total: 0,
      limit: 25,
      offset: 0,
      summary: {
        total: 0,
        open: 0,
        waiting: 0,
        overdue: 0,
        stale: 0,
        exceptions: 0,
        uncontrolled: 0,
      },
    })),
  };
  const tasks = {
    getMyTasks: jest.fn(async () => ({ items: [] })),
    listAssignees: jest.fn(async () => ({ items: [] })),
    getTasksByEntity: jest.fn(async () => []),
    getTask: jest.fn(async (id: string) => ({ id, taskNo: 'TASK-001' })),
    createTask: jest.fn(async (body: unknown) => ({
      id: 'task-1',
      ...(body as object),
    })),
    updateTask: jest.fn(async (id: string, body: unknown) => ({
      id,
      ...(body as object),
    })),
    activateControlledTask: jest.fn(async (id: string, body: unknown) => ({
      id,
      controlVersion: 1,
      ...(body as object),
    })),
  };
  const authService = {
    authenticateBearerToken: jest.fn(async (token: string) => {
      const user =
        token === 'read-write'
          ? actor(['tasks.read', 'tasks.write'])
          : token === 'read-only'
            ? actor(['tasks.read'])
            : actor([]);
      return {
        user,
        auth: { actorType: 'user', actorId: user.id, tenantId: user.tenantId },
      };
    }),
  };

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      controllers: [WorkItemsController, TasksController],
      providers: [
        AuthGuard,
        PermissionsGuard,
        { provide: AuthService, useValue: authService },
        { provide: RequestContextService, useValue: { setAuth: jest.fn() } },
        { provide: WorkItemsService, useValue: workItems },
        { provide: TasksService, useValue: tasks },
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => jest.clearAllMocks());

  it('rejects unauthenticated reads', () =>
    request(app.getHttpServer()).get('/work-items').expect(401));

  it('passes the authenticated tenant actor and validated filters to the DB read model', async () => {
    await request(app.getHttpServer())
      .get(
        '/work-items?scope=mine&status=waiting&exception=true&dueFrom=2026-07-01&dueTo=2026-07-31',
      )
      .set('Authorization', 'Bearer read-only')
      .expect(200);

    expect(workItems.getWorkItems).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId, permissions: ['tasks.read'] }),
      expect.objectContaining({
        scope: 'mine',
        status: ['waiting'],
        exception: true,
        dueFrom: '2026-07-01',
        dueTo: '2026-07-31',
      }),
    );
  });

  it.each([
    ['an unknown scope', 'scope=foreign'],
    ['an unknown status', 'status=waiting,imaginary'],
    ['a non-boolean exception flag', 'exception=perhaps'],
    ['a non-boolean stale flag', 'stale=perhaps'],
    ['a malformed dueFrom date', 'dueFrom=01-07-2026'],
    ['a malformed dueTo date', 'dueTo=tomorrow'],
    ['an unknown waiting party', 'waitingParty=nobody'],
  ])('rejects %s before the read model is queried', async (_name, query) => {
    await request(app.getHttpServer())
      .get(`/work-items?${query}`)
      .set('Authorization', 'Bearer read-only')
      .expect(400);

    expect(workItems.getWorkItems).not.toHaveBeenCalled();
  });

  it('shows my own work by default and accepts from/to as the date range', async () => {
    await request(app.getHttpServer())
      .get('/work-items?from=2026-07-01&to=2026-07-31&stale=false')
      .set('Authorization', 'Bearer read-only')
      .expect(200);

    expect(workItems.getWorkItems).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        scope: 'mine',
        dueFrom: '2026-07-01',
        dueTo: '2026-07-31',
        stale: false,
      }),
    );
  });

  it('denies users without tasks.read', () =>
    request(app.getHttpServer())
      .get('/work-items')
      .set('Authorization', 'Bearer no-permissions')
      .expect(403));

  it.each([
    ['create a task', 'post', '/tasks'],
    ['update a task', 'patch', '/tasks/task-1'],
    ['activate control of a task', 'post', '/tasks/task-1/activate-control'],
  ] as const)(
    'denies a read-only role the right to %s',
    async (_name, method, path) => {
      await request(app.getHttpServer())
        [method](path)
        .set('Authorization', 'Bearer read-only')
        .send({ title: 'Prepare quote' })
        .expect(403);

      expect(tasks.createTask).not.toHaveBeenCalled();
      expect(tasks.updateTask).not.toHaveBeenCalled();
      expect(tasks.activateControlledTask).not.toHaveBeenCalled();
    },
  );

  it('allows tasks.read roles to load active assignees without users.read', async () => {
    await request(app.getHttpServer())
      .get('/tasks/assignees')
      .set('Authorization', 'Bearer read-only')
      .expect(200)
      .expect({ items: [] });

    expect(tasks.listAssignees).toHaveBeenCalledTimes(1);
  });

  it('allows a writer to create and explicitly activate controlled work', async () => {
    await request(app.getHttpServer())
      .post('/tasks')
      .set('Authorization', 'Bearer read-write')
      .send({ title: 'Prepare quote', nextAction: 'Review RFQ' })
      .expect(201);
    expect(tasks.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Prepare quote',
        nextAction: 'Review RFQ',
      }),
      expect.objectContaining({ tenantId }),
    );

    await request(app.getHttpServer())
      .post('/tasks/task-legacy/activate-control')
      .set('Authorization', 'Bearer read-write')
      .send({
        responsibleRoleCode: 'sales_manager',
        nextAction: 'Qualify request',
      })
      .expect(201)
      .expect((response) =>
        expect(response.body).toMatchObject({
          id: 'task-legacy',
          controlVersion: 1,
        }),
      );
  });
});
